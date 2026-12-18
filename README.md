# Enact

**Compile a law. Run it on a city. Before it is passed.**

Built at Claude Build Day New Delhi (15 Dec 2026) · Breakthrough track.

**Try it:** https://enact-policy.vercel.app (runs in your browser, no key needed)

**Enact** takes two versions of a real government policy document—or any unseen policy you upload—compiles them into executable code with verbatim source citations, runs the compiled law deterministically over thousands of synthetic residents on a 3D daylight map, interviews a district-by-district resident swarm to surface loopholes, fits a held-out-validated behaviour model across the entire population, and stress-tests amendments before enactment.

![Enact: compile a law, run it on a city, before it is passed](docs/screenshots/enact-hero.png)

![The compiled GRAP rules running on 10,000 synthetic Delhi-NCR residents](docs/screenshots/enact-delhi.png)

## How it works

1. **Compile (Law → Code).** The lead model reads both versions of an official policy in one pass and compiles them into a single JavaScript function, `evaluate(resident, context, version)`. Every rule carries a verbatim contiguous excerpt from the source text, verified character-for-character by the server.
2. **Execute on 10,000 residents.** Both versions run in a V8 sandbox over **10,000 synthetic Delhi-NCR residents** (or **8,160 India taxpayers**). A live execution instrument panel highlights rules as they fire while outcomes sweep across the 3D map. Rupee and emission deltas come from a fixed, stated cost model in `shared/scenarios`, never from a language model.
3. **Swarm & Opinion Model.** Parallel district/state worker agents role-play named residents (167 in Delhi, 136 in India), each briefed with their exact compiled before/after legal outcome. The lead model extracts unintended loopholes, drafts a consolidated amendment, and writes an executable behaviour model `predict(resident, before, after)` scored on held-out interviews (**45/47 = 96%** on Delhi GRAP vs 25/47 baseline; **31/39 = 79%** on India Union Budget vs 18/39 baseline) before running it across the full population.
4. **Ask them anything.** One box asks the city: a yes/no question to every named resident (one agent per district answers, and the answers colour the map), a sector such as the logistics drivers talking it over together, or one person in character. Each knows only what the compiled law does to them.
5. **Amend & bring your own law.** Type a plain-English change under *Try a change* to compile version C, or drop a PDF or text file of an unseen policy. The model designs the resident schema, writes a deterministic `makeResident()` generator, populates thousands of residents, and compiles the document from scratch.
6. **What does it do to me?** The *You* card lets a visitor start from a resident like them and change any fact the law reads (job, income, vehicle, district…). The same compiled program reruns on that profile in the browser, showing the outcome, the rule that decided it and how many people like them are better or worse off. Nothing entered leaves the page.
7. **Share a finding.** Every panel has a share button: a 1200×630 image of the finding, a link that reopens the same view (`?s=…&tab=…`, `&p=<resident>` or `&me=<profile>`), and a ready-made post for X.
8. **Model Gap & Independent Cross-Check.** Compare models head-to-head on hand-written clause test cases (`Opus 5.5`, `Fable 5.2`, `Sonnet 4.6`, `Haiku 4.5`), or run two independent compiles over every resident to surface real clause-interpretation disagreements.

![A behaviour model written from 166 interviews, run on every resident](docs/screenshots/enact-opinion.png)

![A plain-English tax amendment compiled as version C and run on 8,160 taxpayers](docs/screenshots/enact-india.png)

## Included scenarios

- **Delhi-NCR · GRAP air-emergency rules** — CAQM Graded Response Action Plan (21 Nov 2025 vs 29 Sep 2026, `caqm.nic.in`). 290 wards, 10,000 synthetic residents, 36 hand-written clause test cases.
- **India · Union Budget income tax** — Finance (No. 2) Bill 2024 vs Finance Bill 2025 (`indiabudget.gov.in`). All states, 8,160 synthetic taxpayers, 8 hand-computed tax test cases.
- **Built in Scenario Studio from official documents** (`data/policies/studio-samples/`, sources in its `SOURCES.md`). For each one the lead model designed the population and compiled the text, every resident was interviewed, and a behaviour model was scored on held-out interviews:

| Example | Documents | Population | Rules (quotes verified) | Behaviour model, held out |
| --- | --- | ---: | ---: | ---: |
| India · GST 2.0 rate cuts | 56th GST Council rate synopsis, Sept 2025 | 4,080 | 43 (40) | 30/39 |
| India · The four Labour Codes | PIB release, 21 Nov 2025 | 4,080 | 28 (28) | 32/39 |
| Delhi · Odd-even road rationing | GNCTD notification, April 2016 | 5,000 | 15 (15) | 41/50 |
| Delhi · Electric Vehicles Policy | Delhi EV Policy 2020 vs 2026 | 5,000 | 25 (25) | 47/51 |
| India · Online gaming ban | Online Gaming Bill 2025 (Gazette) | 4,080 | 18 (18) | 34/39 |
| India · Unified Pension Scheme | Cabinet decision, Aug 2024 | 4,080 | 5 (5) | 38/39 |
| India · VB-G RAM G rural jobs law | MGNREGA 2005 vs PIB explainer of the 2025 Act | 4,080 | 6 (6) | 36/39 |
| India · PM-KISAN income support | Operational guidelines 2018 vs 2020 | 4,080 | 25 (25) | 33/39 |
| Delhi-NCR · End-of-Life Vehicles | CAQM Direction No. 89 + July 2025 amendment | 5,000 | 7 (7) | — |

The home page compares every example (share worse and better off, typical rupee change, interview stance, loopholes) and collects their most serious loopholes on one wall, from `data/gallery.json` (`npx tsx scripts/gallery.ts` rebuilds it from the saved runs).

Source texts and provenance URLs live in `data/policies/`. Residents and taxpayers are synthetic. Ground basemap tiles © OpenStreetMap contributors, cached locally in `web/public/tiles/`.

## Run locally

```bash
npm install
npm run dev
```

Open **http://127.0.0.1:5175** (API on `:8787`; set `WEB_PORT`, `API_PORT` and `PORT` to run a second copy).

**Using it.** The home screen is a gallery of examples, each framed as a question. Opening one runs the law once; after that nothing is forced. The map stays in view, and a strip of cards along the bottom answers a question each: who it affects, which sectors of the economy carry it (a treemap), who pays by income fifth, which districts, how statuses shift (a Sankey), the spread of rupee losses, what people say and will do, the loopholes, a change to try, and whether to trust it. Click a card for its full chart in the side panel; click a sector, income band or district to see only those people on the map. Cards can be hidden, and a *People* tab shows the named residents as faces. The *Ask the city* box at the top guesses whom you are asking from what you type (`ask the drivers …`, `ask Vikas …`, `what if …`). *Tour* walks through the same cards in order. Every suggestion is tagged *instant* (a saved run that replays) or *live* (a model call, with a time estimate; on the static site, *your key*). Open an example directly with `?s=<scenario id>`.

**Launch video.** With the app running, `node scripts/record-x.mjs demo/enact-x.mp4 --port 5175` records a 1080p walkthrough with captions and title cards (gallery → Delhi run → sectors, incomes, places → residents → models → India amendment → upload). It drives the page through `window.enact` and the page's own buttons.

- **Instant offline replay:** Cached flagship runs in `data/cache/` replay immediately through the live V8 sandbox, residents, and test cases (every count and test score is recomputed live). Run with `NO_LIVE=1 npm run dev` to disable live API spend.
- **Live compiles, custom amendments & Scenario Studio:** Set `OPENAI_API_KEY` (uses `gpt-6.2-sol` by default via `OPENAI_LIVE_MODEL`) or `ANTHROPIC_API_KEY` (with `LIVE_PROVIDER=anthropic`) in `.env`.
- **Add an official example:** put `<slug>-B.md` (and `<slug>-A.md` for an earlier version) in `data/policies/studio-samples/` with a `Title:`/`Place:`/`Source:` header, build it in Scenario Studio, run the interviews and behaviour model, then seed it (below) and run `npx tsx scripts/gallery.ts`.
- **Save answers for every visitor:** with live calls on, `node scripts/seed-examples.mjs --port 5175` asks every question the page suggests for both examples once (polls, resident questions, sector group chats, suggested amendments) and saves the answers to `data/cache/`. `LIVE_PROVIDER=claude-cli npm run dev` sends live calls through the local `claude` CLI and its logged-in subscription instead of an API key.

## Deploy as a static site

```bash
npm run build:static     # → dist/, no server needed
npm run preview:static   # serve it on :5187 with the production headers
```

The static build runs the same handlers as the Express server (`server/routes.ts`) inside the visitor's browser, over a bundle of every saved run (`enact-data.json`). Saved runs replay for everyone at no cost. To ask something new, change a law or upload a document, a visitor pastes their own Anthropic (`sk-ant-…`) or OpenAI key: it stays in their browser (session only, unless they tick *remember*), goes only to the model provider, and their new answers are kept on their device. Code the model writes runs in a throwaway Web Worker with a time limit, which cannot see the key or the page, and the Content-Security-Policy only lets the page connect to itself and the two model APIs.

On Vercel: import the repository; `vercel.json` sets the build command, output folder and headers. Link previews use `SITE_URL`, or the Vercel production domain when that is not set.

## Repository layout

- `server/claude.ts` — Anthropic + OpenAI (`gpt-6.2-sol`) streaming provider and JSON-schema adapter
- `server/routes.ts` — the API itself, shared by the Express server (`server/main.ts`) and the static site (`web/src/local/`)
- `server/sandbox.ts` — runs model-written code: a fresh V8 context on the server, a Web Worker in the static site
- `server/compile.ts` — joint multi-version legal compiler, verbatim quote verifier, golden test runner
- `server/run.ts` — live resident-by-resident execution stream
- `server/swarm.ts` — parallel district/state worker fan-out and loophole synthesis
- `server/opinion.ts` — held-out validated `predict()` behaviour model compiler & crowd runner
- `server/studio.ts` — Scenario Studio (unseen document → schema → population generator → compiled law) & independent cross-check
- `shared/scenarios/` — synthetic populations, fixed cost models, clause test cases
- `web/src/scene.ts` — Three.js daylight 3D map, extruded wards, instanced crowd, volumetric smog & execution pings
- `web/src/exec.ts` — live 3-column execution instrument panels for both compiled laws and opinion models
- `web/src/main.ts` — interactive frontend
