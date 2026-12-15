# Enact

**Compile a law. Run it on a city. Before it is passed.**

Built at Claude Build Day New Delhi (15 Dec 2026) · Breakthrough track.

**Enact** takes two versions of a real government policy document—or any unseen policy you upload—compiles them into executable code with verbatim source citations, runs the compiled law deterministically over thousands of synthetic residents on a 3D daylight map, interviews a district-by-district resident swarm to surface loopholes, fits a held-out-validated behaviour model across the entire population, and stress-tests amendments before enactment.

![Enact running Delhi-NCR GRAP compiled law and opinion model across 10,000 residents](docs/screenshots/enact-delhi.png)

## How it works

1. **Compile (Law → Code).** The lead model reads both versions of an official policy in one pass and compiles them into a single JavaScript function, `evaluate(resident, context, version)`. Every rule carries a verbatim contiguous excerpt from the source text, verified character-for-character by the server.
2. **Execute on 10,000 residents.** Both versions run in a V8 sandbox over **10,000 synthetic Delhi-NCR residents** (or **8,160 India taxpayers**). A live execution instrument panel highlights rules as they fire while outcomes sweep across the 3D map. Rupee and emission deltas come from a fixed, stated cost model in `shared/scenarios`, never from a language model.
3. **Swarm & Opinion Model.** Parallel district/state worker agents role-play named residents (167 in Delhi, 136 in India), each briefed with their exact compiled before/after legal outcome. The lead model extracts unintended loopholes, drafts a consolidated amendment, and writes an executable behaviour model `predict(resident, before, after)` scored on held-out interviews (**45/47 = 96%** on Delhi GRAP vs 25/47 baseline; **31/39 = 79%** on India Union Budget vs 18/39 baseline) before running it across the full population.
4. **Amend & Scenario Studio.** Type any plain-English policy change in the dock to compile version C live, or click **＋ Document → A different law** to feed in an unseen policy—the model designs the resident schema, writes a deterministic `makeResident()` generator, populates thousands of residents, and compiles the document from scratch.
5. **Model Gap & Independent Cross-Check.** Compare models head-to-head on hand-written clause test cases (`Opus 5.5`, `Fable 5.2`, `Sonnet 4.6`, `Haiku 4.5`), or run two independent compiles over every resident to surface real clause-interpretation disagreements.

![Enact running India Union Budget across 8,160 taxpayers](docs/screenshots/enact-india.png)

## Included scenarios

- **Delhi-NCR · GRAP air-emergency rules** — CAQM Graded Response Action Plan (21 Nov 2025 vs 29 Sep 2026, `caqm.nic.in`). 290 wards, 10,000 synthetic residents, 36 hand-written clause test cases.
- **India · Union Budget income tax** — Finance (No. 2) Bill 2024 vs Finance Bill 2025 (`indiabudget.gov.in`). All states, 8,160 synthetic taxpayers, 8 hand-computed tax test cases.
- **Delhi-NCR · End-of-Life Vehicles (CAQM Dir. 89)** — Built end-to-end via Scenario Studio from official CAQM Direction No. 89 + July 2025 PIB amendment (5,000 model-designed residents, 7/7 verified quotes, 0 runtime errors).
- **Additional official policy packs ready in Scenario Studio (`data/policies/studio-samples/`):** Delhi EV Policy (2020 → 2026) and All-India PM-KISAN Operational Guidelines (2018 → 2020).

Source texts and provenance URLs live in `data/policies/`. Residents and taxpayers are synthetic. Ground basemap tiles © OpenStreetMap contributors, cached locally in `web/public/tiles/`.

![Enact Scenario Studio compiling Delhi End-of-Life Vehicles live from scratch](docs/screenshots/enact-studio.png)

## Run locally

```bash
npm install
npm run dev
```

Open **http://127.0.0.1:5175** (API on `:8787`).

- **Instant offline replay:** Cached flagship runs in `data/cache/` replay immediately through the live V8 sandbox, residents, and test cases (every count and test score is recomputed live). Run with `NO_LIVE=1 npm run dev` to disable live API spend.
- **Live compiles, custom amendments & Scenario Studio:** Set `OPENAI_API_KEY` (uses `gpt-6.2-sol` by default via `OPENAI_LIVE_MODEL`) or `ANTHROPIC_API_KEY` (with `LIVE_PROVIDER=anthropic`) in `.env`.

## Repository layout

- `server/claude.ts` — Anthropic + OpenAI (`gpt-6.2-sol`) streaming provider and JSON-schema adapter
- `server/compile.ts` — joint multi-version legal compiler, verbatim quote verifier, V8 sandbox, golden test runner
- `server/run.ts` — live resident-by-resident execution stream
- `server/swarm.ts` — parallel district/state worker fan-out and loophole synthesis
- `server/opinion.ts` — held-out validated `predict()` behaviour model compiler & crowd runner
- `server/studio.ts` — Scenario Studio (unseen document → schema → population generator → compiled law) & independent cross-check
- `shared/scenarios/` — synthetic populations, fixed cost models, clause test cases
- `web/src/scene.ts` — Three.js daylight 3D map, extruded wards, instanced crowd, volumetric smog & execution pings
- `web/src/exec.ts` — live 3-column execution instrument panels for both compiled laws and opinion models
- `web/src/main.ts` — interactive frontend
