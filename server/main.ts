import express from 'express';
import { SCENARIOS } from '../shared/scenarios/index';
import { LIVE_MODEL } from './claude';
import { loadSavedStudios } from './studio';
import { baselines, examples, gallery, scenarios, studioSamples, STREAMS } from './routes';
import '../shared/scenarios/india-budget';

await loadSavedStudios();

const app = express();
app.use(express.json({ limit: '8mb' }));

const fail = (res: express.Response, e: unknown) => res.status((e as { status?: number }).status ?? 500).json({ error: String((e as Error).message) });

app.get('/api/scenarios', (_req, res) => { res.json(scenarios()); });
app.get('/api/baselines/:scenarioId', async (req, res) => { try { res.json(await baselines(req.params.scenarioId)); } catch (e) { fail(res, e); } });
app.get('/api/gallery', (_req, res) => { res.json(gallery()); });
app.get('/api/studio/samples', (_req, res) => { res.json(studioSamples()); });
app.post('/api/examples', (req, res) => { try { res.json(examples(req.body)); } catch (e) { fail(res, e); } });

// Streaming endpoints: each gets the request body and a server-sent-events emitter.
for (const [route, handler] of Object.entries(STREAMS)) {
  app.post(route, async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const emit = (e: unknown) => { res.write(`data: ${JSON.stringify(e)}\n\n`); };
    try { await handler(req.body ?? {}, emit); } catch (e) { emit({ type: 'error', error: String((e as Error).message) }); }
    res.end();
  });
}

const port = Number(process.env.PORT ?? 8787);
app.listen(port, () => console.log(`enact api on :${port} — scenarios: ${SCENARIOS.map((s) => s.id).join(', ')} — live: ${process.env.NO_LIVE ? 'disabled (NO_LIVE=1)' : LIVE_MODEL}`));
