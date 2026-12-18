import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Compiled, Persona, Reaction, SwarmEvent, SwarmResult, SwarmSynthesis } from '../shared/types';
import type { ScenarioDef } from '../shared/scenarios/index';
import { callText, LEAD, LIVE_MODEL, USE_OPENAI_LIVE, WORKER } from './claude';
import { DATA, keyOf } from './compile';
import { trickle } from './replay';

const CACHE = path.join(DATA, 'cache');
const PROMPT_VERSION = 's4';

const ReactionsSchema = z.object({
  reactions: z.array(z.object({
    id: z.string(),
    bubble: z.string(),
    stance: z.enum(['support', 'oppose', 'mixed']),
    quote: z.string(),
    willComply: z.boolean(),
    workaround: z.string().nullable(),
    workaroundType: z.enum(['none', 'compliance', 'substitution', 'evasion', 'protest']),
  })),
});

const SynthesisSchema = z.object({
  headline: z.string(),
  loopholes: z.array(z.object({
    title: z.string(),
    mechanism: z.string(),
    personaIds: z.array(z.string()),
    clauseGap: z.string(),
    severity: z.enum(['low', 'medium', 'high']),
    patch: z.string(),
  })),
  amendmentText: z.string(),
  townhall: z.object({ group: z.string(), lines: z.array(z.object({ personaId: z.string(), text: z.string() })) }),
});

const WORKER_SYSTEM = `You simulate real residents reacting to a change in the rules that govern their daily life. You are given each resident's profile and the exact legal outcome a compiled version of the old and new rules produced for them. Stay strictly inside those facts: never claim a resident is banned, fined, taxed or exempt unless their outcome says so. Each resident speaks in their own voice, the way someone with that job in that place really talks, always in Roman script: working-class residents of Hindi-speaking regions in natural Hinglish, professionals in English with the Hindi or regional words they would really use. No stereotypes, no slogans. A workaround is the concrete thing this person would actually do next, legal or not; null if they would simply carry on or comply.`;

const LEAD_SYSTEM = `You are the lead analyst of a policy stress-test. Worker agents have simulated how residents react to a rule change. You find the loopholes the rule-makers did not anticipate: patterns of workaround that defeat the intent of the new text, each tied to the specific clause whose wording leaves the gap. Then you draft one consolidated amendment, in the drafting style of the source document, that closes the most serious gaps without hurting residents who are complying in good faith. Be concrete and brief.`;

function brief(p: Persona, a: Compiled, b: Compiled, k: string, s: ScenarioDef) {
  const oa = a.outcomes[k]?.[p.id];
  const ob = b.outcomes[k]?.[p.id];
  const { id, name, lon, lat, group, ...profile } = p;
  void lon; void lat; void group;
  return {
    id, name, profile,
    underOldRules: oa && { status: oa.status, flags: oa.flags, effects: oa.effects.map((e) => e.text), money: s.impact(p, oa).moneyINR },
    underNewRules: ob && { status: ob.status, flags: ob.flags, effects: ob.effects.map((e) => e.text), money: s.impact(p, ob).moneyINR },
  };
}

/** Where a saved interview run for this scenario, pair of programs and setting lives. */
export function swarmCacheFile(s: ScenarioDef, a: Compiled, b: Compiled, ctx: Record<string, string | number>): string {
  const k = keyOf(s.controls, ctx);
  return path.join(CACHE, `swarm-${crypto.createHash('sha1').update([PROMPT_VERSION, s.id, a.key, b.key, k].join('|')).digest('hex').slice(0, 16)}.json`);
}

export async function runSwarm(opts: { scenario: ScenarioDef; a: Compiled; b: Compiled; ctx: Record<string, string | number>; fresh?: boolean; emit: (e: SwarmEvent) => void }): Promise<SwarmResult> {
  const { scenario: s, a, b, ctx, emit } = opts;
  const k = keyOf(s.controls, ctx);
  const key = crypto.createHash('sha1').update([PROMPT_VERSION, s.id, a.key, b.key, k].join('|')).digest('hex').slice(0, 16);
  const file = path.join(CACHE, `swarm-${key}.json`);

  const byGroup = new Map<string, Persona[]>();
  for (const p of s.personas) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
  // keep each worker's batch small enough to answer fast
  const batches: { group: string; personas: Persona[] }[] = [];
  for (const [group, ps] of byGroup) {
    const parts = Math.ceil(ps.length / 14);
    for (let i = 0; i < parts; i++) batches.push({ group: parts > 1 ? `${group} · ${i + 1}` : group, personas: ps.filter((_, j) => j % parts === i) });
  }
  const isCached = !opts.fresh && fs.existsSync(file);
  emit({ type: 'plan', groups: batches.map((x) => ({ group: x.group, personaIds: x.personas.map((p) => p.id) })), workerModel: isCached ? WORKER : (USE_OPENAI_LIVE ? LIVE_MODEL : WORKER), leadModel: isCached ? LEAD : LIVE_MODEL, cached: isCached });

  if (isCached) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as SwarmResult;
    // Replay as it ran: a few district workers at a time, each handing back its residents' reactions as they come.
    await trickle(batches.map((x) => ({ group: x.group, items: x.personas.map((p) => saved.reactions[p.id]).filter(Boolean) })), { active: 4, chunk: 2, gapMs: 95 }, {
      start: (group) => emit({ type: 'worker_start', group }),
      items: (group, reactions) => emit({ type: 'reactions', group, reactions }),
      done: (group, reactions) => emit({ type: 'worker_done', group, reactions, ms: 0 }),
    });
    // Then what the lead found, one finding at a time.
    emit({ type: 'lead_start' });
    const syn = saved.synthesis;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await pause(700);
    emit({ type: 'lead_delta', text: `${syn.headline}\n` });
    for (const [i, l] of syn.loopholes.entries()) {
      await pause(650);
      emit({ type: 'lead_delta', text: `\nLoophole ${i + 1} · ${l.severity}: ${l.title}\n  ${l.clauseGap}\n` });
    }
    await pause(650);
    emit({ type: 'lead_delta', text: `\nAmendment drafted: ${syn.amendmentText.split(/\s+/).length} words, closing the gaps above.\n` });
    await pause(500);
    const res = { ...saved, cached: true };
    emit({ type: 'done', result: res });
    return res;
  }

  const t0 = Date.now();
  let tokens = 0;
  const ctxLine = s.controls.map((c) => `${c.label}: ${c.options.find((o) => String(o.value) === String(ctx[c.key] ?? c.default))?.label}`).join('; ');
  const change = `OLD RULES — ${a.title}\n${a.summary}\n\nNEW RULES — ${b.title}\n${b.summary}\nNew rules in force:\n${b.rules.map((r) => `- [${r.id}] ${r.clause}: ${r.plain}`).join('\n')}\n\nSituation: ${ctxLine || 'in force now'}`;

  const reactions: Record<string, Reaction> = {};
  let actualWorkerModel = WORKER;
  const concurrency = USE_OPENAI_LIVE ? 6 : batches.length;
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < batches.length) {
      const x = batches[cursor++];
      emit({ type: 'worker_start', group: x.group });
      const tw = Date.now();
      try {
        const r = await callText({
          model: WORKER, system: WORKER_SYSTEM, effort: 'low', maxTokens: 8000, format: zodOutputFormat(ReactionsSchema),
          user: `${change}\n\nResidents of ${x.group} (${s.place}):\n${JSON.stringify(x.personas.map((p) => brief(p, a, b, k, s)))}\n\nReturn one reaction per resident, same ids. quote: at most 2 sentences, first person. bubble: the same feeling as a 3 to 7 word thought bubble in their voice.`,
        });
        actualWorkerModel = r.model;
        tokens += r.inputTokens + r.outputTokens;
        const parsed = ReactionsSchema.parse(JSON.parse(r.text));
        const mine = parsed.reactions.filter((q) => x.personas.some((p) => p.id === q.id));
        for (const q of mine) reactions[q.id] = q;
        emit({ type: 'worker_done', group: x.group, reactions: mine, ms: Date.now() - tw });
      } catch (e) {
        emit({ type: 'worker_error', group: x.group, error: String((e as Error).message).slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, runWorker));

  emit({ type: 'lead_start' });
  const evidence = s.personas.filter((p) => reactions[p.id]).map((p) => {
    const q = reactions[p.id];
    const ob = b.outcomes[k]?.[p.id];
    return { id: p.id, who: `${p.occupation}, ${p.locality}`, group: p.group, newStatus: ob?.status, flags: ob ? Object.keys(ob.flags).filter((f) => ob.flags[f]) : [], stance: q.stance, willComply: q.willComply, workaround: q.workaround, type: q.workaroundType, said: q.quote };
  });
  const lead = await callText({
    model: LEAD, system: LEAD_SYSTEM, effort: 'medium', fast: true, maxTokens: 12000, format: zodOutputFormat(SynthesisSchema),
    onDelta: (t) => emit({ type: 'lead_delta', text: t }),
    user: `${change}\n\nSimulated resident reactions (${evidence.length}):\n${JSON.stringify(evidence)}\n\nProduce:\n- headline: one sentence on what the new rules actually do on the ground.\n- loopholes: the top 4 or 5, most serious first. personaIds = residents whose reaction shows it. clauseGap = the rule id and clause whose wording leaves the gap. patch = one sentence of amendment that closes it.\n- amendmentText: one consolidated amendment (numbered clauses, under 180 words) in the source document's drafting style.\n- townhall: pick the group with the sharpest disagreement and write a 6-line argument between 3 of its residents (use their ids), each line under 30 words, in their own voice, citing what actually happens to them.`,
  });
  tokens += lead.inputTokens + lead.outputTokens;
  const synthesis = SynthesisSchema.parse(JSON.parse(lead.text)) as SwarmSynthesis;
  const result: SwarmResult = { key, reactions, synthesis, stats: { ms: Date.now() - t0, workers: batches.length, workerModel: actualWorkerModel, leadModel: lead.model, tokens } };
  if (!fs.existsSync(file) || lead.model === LEAD) {
    fs.writeFileSync(file, JSON.stringify(result, null, 1));
  }
  emit({ type: 'done', result });
  return result;
}
