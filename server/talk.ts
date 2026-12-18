// Talking to the population: one resident answering follow-up questions, and a question put to every interviewed resident.
// Both are briefed with the legal outcome the compiled law gave them, and both cache their answers so a replay is instant.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Compiled, Persona, Reaction } from '../shared/types';
import type { AskEvent, GroupEvent, GroupLine, PollAnswer, PollEvent, PollResult } from '../shared/talk-types';
import { scenarioById, type ScenarioDef } from '../shared/scenarios/index';
import { callText, LIVE_MODEL, USE_OPENAI_LIVE, WORKER } from './claude';
import { DATA, getCompiled, keyOf } from './compile';
import { trickle } from './replay';

const CACHE = path.join(DATA, 'cache');
const PROMPT_VERSION = 't1';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (parts: unknown[]) => crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
const liveModel = () => (USE_OPENAI_LIVE ? LIVE_MODEL : WORKER);

function outcomeBrief(p: Persona, c: Compiled | undefined, k: string, s: ScenarioDef) {
  const o = c?.outcomes[k]?.[p.id];
  return o && { status: o.status, flags: Object.keys(o.flags).filter((f) => o.flags[f]).map((f) => s.flagLabels[f] ?? f), effects: o.effects.map((e) => e.text), moneyINR: s.impact(p, o).moneyINR };
}
function profileOf(p: Persona) {
  const { id, lon, lat, group, ...profile } = p;
  void id; void lon; void lat; void group;
  return profile;
}
function load(body: { scenarioId: string; aKey: string; bKey: string }) {
  const s = scenarioById(body.scenarioId);
  const a = getCompiled(body.aKey), b = getCompiled(body.bKey);
  if (!s || !a || !b) throw new Error('run the law first: both versions must be compiled');
  return { s, a, b };
}

const RESIDENT_SYSTEM = `You are one resident of a real place, answering questions about a rule change that affects you. You know exactly what the old and new rules do to you (given below) and nothing more about the law. Stay inside those facts: never claim you are banned, fined, taxed or exempt unless your outcome says so. Talk the way someone with your job in your place really talks, in Roman script: natural Hinglish for working-class residents of Hindi-speaking regions, English with the Hindi or regional words you would really use otherwise. Be specific about your own week, money and plans. Two to four sentences. No slogans, no lists.`;

/** One resident answers a question in character, streamed; the same question with the same history replays from cache. */
export async function handleAsk(body: { scenarioId: string; aKey: string; bKey: string; ctx?: Record<string, string | number>; personaId: string; question: string; history?: { q: string; a: string }[]; reaction?: Reaction; fresh?: boolean }, emit: (e: AskEvent) => void): Promise<void> {
  const { s, a, b } = load(body);
  const p = s.personas.find((x) => x.id === body.personaId);
  if (!p) throw new Error('unknown resident');
  const q = String(body.question ?? '').trim().slice(0, 400);
  if (!q) throw new Error('ask a question');
  const k = keyOf(s.controls, body.ctx ?? {});
  const history = (body.history ?? []).slice(-6);
  const file = path.join(CACHE, `ask-${hash([PROMPT_VERSION, s.id, a.key, b.key, k, p.id, history, q.toLowerCase()])}.json`);
  if (!body.fresh && fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { answer: string; model: string };
    emit({ type: 'start', model: saved.model, cached: true });
    for (let i = 0; i < saved.answer.length; i += 6) { emit({ type: 'delta', text: saved.answer.slice(i, i + 6) }); await sleep(14); }
    emit({ type: 'done', answer: saved.answer, model: saved.model, cached: true });
    return;
  }
  emit({ type: 'start', model: liveModel(), cached: false });
  const user = `You are ${p.name}, ${p.age}, ${p.occupation} in ${p.locality} (${s.place}).
Your profile: ${JSON.stringify(profileOf(p))}
The rule change: ${a.title} → ${b.title}. ${b.summary}
What the OLD rules do to you: ${JSON.stringify(outcomeBrief(p, a, k, s))}
What the NEW rules do to you: ${JSON.stringify(outcomeBrief(p, b, k, s))}
${body.reaction ? `Earlier you said: "${body.reaction.quote}"${body.reaction.workaround ? ` Your plan: ${body.reaction.workaround}` : ''}` : ''}
${history.length ? `Conversation so far:\n${history.map((h) => `Q: ${h.q}\nYou: ${h.a}`).join('\n')}\n` : ''}
Question: ${q}`;
  const r = await callText({ model: WORKER, system: RESIDENT_SYSTEM, user, effort: 'low', maxTokens: 1200, onDelta: (t) => emit({ type: 'delta', text: t }) });
  const answer = r.text.trim();
  fs.writeFileSync(file, JSON.stringify({ answer, model: r.model, scenarioId: s.id, ctxKey: k, personaId: p.id, question: q, at: new Date().toISOString() }, null, 1));
  emit({ type: 'done', answer, model: r.model, cached: false });
}

const PollSchema = z.object({
  answers: z.array(z.object({ id: z.string(), answer: z.enum(['yes', 'no', 'unsure']), reason: z.string() })),
});
const POLL_SYSTEM = `You simulate real residents answering one question about a rule change that affects them. Each resident knows only their own profile and the exact legal outcome the old and new rules give them. Answer as each of them would, given their money, work and household, not as an analyst. reason: one short sentence in their own voice, Roman script (Hinglish where they would speak it), at most 14 words.`;

/** Puts one question to every named resident, one worker per district or state, and streams the answers back. */
export async function handlePoll(body: { scenarioId: string; aKey: string; bKey: string; ctx?: Record<string, string | number>; question: string; fresh?: boolean }, emit: (e: PollEvent) => void): Promise<void> {
  const { s, a, b } = load(body);
  const q = String(body.question ?? '').trim().slice(0, 300);
  if (!q) throw new Error('ask a question');
  const k = keyOf(s.controls, body.ctx ?? {});
  const file = path.join(CACHE, `poll-${hash([PROMPT_VERSION, s.id, a.key, b.key, k, q.toLowerCase()])}.json`);
  const byGroup = new Map<string, Persona[]>();
  for (const p of s.personas) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
  const batches = [...byGroup].map(([group, personas]) => ({ group, personas }));
  const cached = !body.fresh && fs.existsSync(file);
  emit({ type: 'plan', question: q, groups: batches.map((x) => ({ group: x.group, personaIds: x.personas.map((p) => p.id) })), model: cached ? WORKER : liveModel(), cached });

  if (cached) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as PollResult;
    await trickle(batches.map((x) => ({ group: x.group, items: x.personas.map((p) => saved.answers[p.id]).filter(Boolean) as PollAnswer[] })), { active: 4, chunk: 3, gapMs: 105 }, {
      start: (group) => emit({ type: 'group_start', group }),
      items: (group, answers) => emit({ type: 'group_done', group, answers, ms: 0 }),
      done: () => {},
    });
    emit({ type: 'done', result: { ...saved, cached: true } });
    return;
  }

  const t0 = Date.now();
  const answers: Record<string, PollAnswer> = {};
  let model = WORKER;
  let cursor = 0;
  const change = `${a.title} → ${b.title}. ${b.summary}`;
  const worker = async () => {
    while (cursor < batches.length) {
      const x = batches[cursor++];
      emit({ type: 'group_start', group: x.group });
      const tw = Date.now();
      try {
        const r = await callText({
          model: WORKER, system: POLL_SYSTEM, effort: 'low', maxTokens: 6000, format: zodOutputFormat(PollSchema),
          user: `The rule change: ${change}\n\nQuestion put to every resident: "${q}"\n\nResidents of ${x.group} (${s.place}):\n${JSON.stringify(x.personas.map((p) => ({ id: p.id, name: p.name, profile: profileOf(p), oldRules: outcomeBrief(p, a, k, s), newRules: outcomeBrief(p, b, k, s) })))}\n\nOne answer per resident, same ids.`,
        });
        model = r.model;
        const got = PollSchema.parse(JSON.parse(r.text)).answers.filter((y) => x.personas.some((p) => p.id === y.id));
        for (const y of got) answers[y.id] = y;
        emit({ type: 'group_done', group: x.group, answers: got, ms: Date.now() - tw });
      } catch (e) {
        emit({ type: 'group_error', group: x.group, error: String((e as Error).message).slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(USE_OPENAI_LIVE ? 6 : 12, batches.length) }, worker));
  const result: PollResult = { scenarioId: s.id, ctxKey: k, question: q, answers, model, ms: Date.now() - t0 };
  if (Object.keys(answers).length) fs.writeFileSync(file, JSON.stringify(result, null, 1));
  emit({ type: 'done', result });
}

const GroupSchema = z.object({ lines: z.array(z.object({ id: z.string(), text: z.string() })) });
const GROUP_SYSTEM = `You write a short, real conversation among a few residents who share a line of work, after someone asks them a question about a rule change. Each resident knows only their own profile and the exact legal outcome the old and new rules give them; never claim an outcome they do not have. They answer the question, then react to each other: agree, disagree, share a trick, complain about who has it easier. Roman script, natural Hinglish where they would speak it. 6 to 9 lines in total, each one or two sentences, every resident speaks at least once, no narration.`;

/** A few residents of one sector talk it over together; cached like everything else. */
export async function handleGroup(body: { scenarioId: string; aKey: string; bKey: string; ctx?: Record<string, string | number>; sector: string; personaIds: string[]; question: string; fresh?: boolean }, emit: (e: GroupEvent) => void): Promise<void> {
  const { s, a, b } = load(body);
  const q = String(body.question ?? '').trim().slice(0, 300);
  if (!q) throw new Error('ask a question');
  const people = (body.personaIds ?? []).slice(0, 6).map((id) => s.personas.find((p) => p.id === id)).filter(Boolean) as Persona[];
  if (people.length < 2) throw new Error('a group needs at least two residents');
  const k = keyOf(s.controls, body.ctx ?? {});
  const file = path.join(CACHE, `group-${hash([PROMPT_VERSION, s.id, a.key, b.key, k, people.map((p) => p.id), q.toLowerCase()])}.json`);
  const play = async (lines: GroupLine[], model: string, cached: boolean) => {
    // A saved conversation plays at the pace of one: each message after about the time it takes to read the last.
    for (const [i, line] of lines.entries()) { if (cached && i) await sleep(Math.min(2000, Math.max(900, 300 + lines[i - 1].text.length * 9))); emit({ type: 'line', line }); }
    emit({ type: 'done', lines, model, cached });
  };
  if (!body.fresh && fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { lines: GroupLine[]; model: string };
    emit({ type: 'start', model: saved.model, cached: true });
    await play(saved.lines, saved.model, true);
    return;
  }
  emit({ type: 'start', model: liveModel(), cached: false });
  const r = await callText({
    model: WORKER, system: GROUP_SYSTEM, effort: 'low', maxTokens: 4000, format: zodOutputFormat(GroupSchema),
    user: `The rule change: ${a.title} → ${b.title}. ${b.summary}\n\nThe group: ${body.sector} in ${s.place}.\n${JSON.stringify(people.map((p) => ({ id: p.id, name: p.name, profile: profileOf(p), oldRules: outcomeBrief(p, a, k, s), newRules: outcomeBrief(p, b, k, s) })))}\n\nThe question put to them: "${q}"\n\nUse their ids for id.`,
  });
  const lines = GroupSchema.parse(JSON.parse(r.text)).lines.filter((l) => people.some((p) => p.id === l.id));
  fs.writeFileSync(file, JSON.stringify({ lines, model: r.model, scenarioId: s.id, ctxKey: k, sector: body.sector, personaIds: people.map((p) => p.id), question: q, at: new Date().toISOString() }, null, 1));
  await play(lines, r.model, false);
}

/** Questions that already have saved answers for this run, so the page can offer them as instant examples. */
export function savedTalk(scenarioId: string, ctxKey?: string): { polls: string[]; asks: { personaId: string; question: string }[]; groups: { sector: string; personaIds: string[]; question: string }[] } {
  const polls: string[] = [], asks: { personaId: string; question: string }[] = [], groups: { sector: string; personaIds: string[]; question: string }[] = [];
  try {
    for (const f of fs.readdirSync(CACHE)) {
      if (!f.startsWith('poll-') && !f.startsWith('ask-') && !f.startsWith('group-')) continue;
      const j = JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8'));
      if (j.scenarioId !== scenarioId || (ctxKey && j.ctxKey && j.ctxKey !== ctxKey)) continue;
      if (f.startsWith('poll-')) polls.push(j.question);
      else if (f.startsWith('group-')) groups.push({ sector: j.sector, personaIds: j.personaIds, question: j.question });
      else asks.push({ personaId: j.personaId, question: j.question });
    }
  } catch { /* no cache yet */ }
  return { polls, asks, groups };
}
