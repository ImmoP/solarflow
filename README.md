# SolarFlow

Turn unstructured construction-site reports from PV installation crews into
structured, ERP-ready project data — with a human in the loop whenever the
report does not say enough.

Portfolio project. **All data is synthetic.**

## What it does

```mermaid
flowchart TD
    A["Crew posts a site report<br/>POST /webhook/site-report"] --> B["Prepare report text"]
    B --> C{"report text?"}
    C -->|no| C1["400 Bad Request"]
    C -->|yes| D["Extract facts<br/>Information Extractor + JSON Schema"]
    D --> E["Validate + build ERP payload<br/>(deterministic Code node)"]
    E --> F{"valid?"}
    F -->|yes| G["POST /webhook/erp/projects"]
    G --> H{"ERP accepted?"}
    H -->|yes| H1["201 + ERP receipt"]
    H -->|no| H2["502 + error detail"]
    F -->|no| I{"already reviewed?"}
    I -->|no| J["202 Accepted + reviewUrl<br/>nothing submitted"]
    I -->|yes| K["Outcome page:<br/>still incomplete, not submitted"]
    J --> L["Review form:<br/>Freigeben / Ablehnen"]
    L -->|Freigeben + correction| M["Re-extract corrected text<br/>(exactly once)"]
    M --> E
    L -->|Ablehnen| N["Outcome page:<br/>rejected, nothing submitted"]
    H1 --> O["Reviewer sees outcome on the form"]
```

Two workflows, both importable:

| File | Role |
|---|---|
| `workflows/site-report-to-erp.json` | Main pipeline |
| `workflows/mock-erp.json` | Illustrative ERP contract |

`workflows/validate.js` is the single source of truth for validation. It is
embedded into the workflow JSON by `npm run build`, and the tests read it back
out of that JSON — so tested code and shipped code cannot drift.

## Requirements

- Docker Desktop (Windows/macOS) or Docker Engine + Compose v2
- An OpenAI-compatible chat model. The default points at
  [Ollama](https://ollama.com) on the host, which is free and offline:

  ```bash
  ollama pull qwen3:4b-instruct-2507-q4_K_M
  ```

  Any OpenAI-compatible endpoint works — see [LLM configuration](#llm-configuration).

**Windows note:** Docker Desktop must be able to reach the host. The compose
file sets `host.docker.internal:host-gateway` for exactly this.

## Quick start

```bash
docker compose up -d          # start n8n on 127.0.0.1:5678
node scripts/import.mjs       # import + publish both workflows, load the credential
```

Open <http://localhost:5678> and create the owner account when prompted. The
workflows are already published; the webhook URLs below are live.

> `n8n import:workflow` alone leaves workflows unpublished (no webhook
> registered). `scripts/import.mjs` publishes them for you.

Send a report:

```bash
curl -s -X POST http://localhost:5678/webhook/site-report \
  -H 'Content-Type: application/json' \
  -d '{"report":"Site SOL-2026-004, report for 2026-11-28. We mounted 12 panels on the south roof. Inverter installed. All done, no issues."}'
```

## API

### `POST /webhook/site-report`

Request body: `{ "report": "<unstructured text>" }`, or a bare text body.

| Outcome | HTTP | Body |
|---|---|---|
| Auto-accepted | `201` | `{ "status": "submitted", "erp": {...}, "receipt": { "erpId": "..." } }` |
| Needs a human | `202` | `{ "status": "needs_review", "failure": "extraction" \| "data" \| null, "reviewUrl": "...", "issues": [...] }` |
| Missing report text | `400` | `{ "status": "rejected", "reason": "..." }` |
| ERP refused the payload | `502` | `{ "status": "erp_error", "error": {...} }` |

The `202` is sent **exactly once**, immediately. The reviewer may take minutes,
so the final outcome is rendered on the review form — never on the original
request, which has already completed. Two separate Respond nodes serve these
two requests; the workflow never answers the same request twice.

Each issue carries a `de` (German) text for the review form in addition to the
English `message`, which stays for machine callers.

The review form and the outcome pages are German, because the reviewers are the
employees who wrote the reports. The form asks for `Entscheidung`
(`Freigeben` / `Ablehnen`), an optional `Korrigierter Bericht`, and an optional
`Prüfernotiz`; those labels are also the JSON keys in the resumed execution.
The original report is shown to the reviewer as escaped plain text inside a
`<pre>` block — no Markdown, no HTML interpretation — and the outcome page is
served as `text/html; charset=utf-8` with every report- and model-derived value
escaped the same way.

### `POST /webhook/erp/projects` (mock)

See [`docs/erp-api.md`](docs/erp-api.md).

## LLM configuration

The workflows reference a credential named **Local LLM (OpenAI-compatible)**,
shipped in `credentials/local-llm.credential.json` with base URL
`http://host.docker.internal:11434/v1` and the placeholder key `ollama`.

For a hosted provider, create the credential in the n8n UI
(**Credentials → New → OpenAI**: API key + base URL), then select it on the
**Chat model** node. Or from the CLI without leaving the key on disk:

```bash
node scripts/set-llm.mjs --base-url https://api.openai.com/v1 --api-key sk-...
```

`.gitignore` excludes everything under `credentials/` except the placeholder.
Never commit a real key.

Default model: `qwen3:4b-instruct-2507-q4_K_M`, with the Responses API disabled
on the **Chat model** node (temperature 0, max tokens 2048). The repo's workflow
JSON plus `scripts/build-workflows.mjs` are the source of truth and were synced
to the config verified against live runs: `npm run build && node
scripts/import.mjs` reproduces it. Change it on the **Chat model** node.

## Tests

| Command | Covers | Needs |
|---|---|---|
| `npm test` | 26 regression cases: validator logic, the installed-component cross-check, the model-config sync, the prompt rules, the single-issue extraction failure, the German form and outcome page, fixture expectations | Node only |
| `node scripts/smoke.mjs` | Full pipeline + review round-trip, all fixtures | Docker + model |

`npm test` extracts the validator's JavaScript out of the shipped workflow JSON.
The smoke run asserts the *facts* the model extracted — site ID, report date,
component quantities, blockers and follow-up mentions — against the ERP payload,
not just the HTTP status and JSON shape. A fixture whose correct handling
depends on the model (`08`, the demo correction) passes either as a
factually correct submission or as a route to human review; it never passes with
a wrong payload.

## Design decisions

- **Extraction shape vs. truth.** Nullable JSON Schema fields force the model to
  emit `null` rather than a guess, and every field is `required`.
  `additionalProperties: false` blocks invented keys. The prompt restates the
  rule in prose. This bounds the *shape* of the output; it cannot guarantee a
  stated quantity is correct.
- **Prompt rules for what counts as a problem.** An *ambiguity* is only a
  material fact the report leaves unstated, contradictory or self-inconsistent
  (site ID, report date, component, quantity, or whether work was completed).
  Optional detail the report simply does not mention — panel model, roof
  section, cable route, contact person — is **not** an ambiguity; those fields
  stay `null`. A part that has not been delivered and therefore cannot be
  installed is a *blocker* even if a new date has been agreed — and that
  pending installation is also *outstanding work*. Every follow-up action must
  name the component or task it is about, never a vague "another appointment".
- **Validation is the gate.** `workflows/validate.js` is deterministic and runs
  after extraction *and* after any correction. Besides required fields and
  date/quantity rules it cross-checks that a component reported as installed
  also appears in `installedComponents`, because the local model regularly
  dropped it. A human "approve" cannot skip it: the corrected report is
  re-extracted and re-validated. If it is still invalid, the outcome page says
  so and nothing is submitted.
- **One human pass.** No re-review loop. A second bad extraction ends in a clear
  outcome instead of an endless loop.
- **Technical failures are separate from data problems.** A failure of the
  extraction itself (unparseable JSON, missing keys) is reported as exactly one
  technical issue with `field: "extraction"` and the `202` carries
  `failure: "extraction"`. Checking the fields of an extraction that never
  happened only adds noise for the reviewer. Business-data validation issues
  are distinct: each one names its field and carries both an English `message`
  (machine API) and German `de` text (the form), and the response carries
  `failure: "data"`. The outcome page shows the two kinds under separate
  headings.
- **Native nodes only.** Webhook, Code, If, Information Extractor, Chat Model,
  Wait (form), Respond to Webhook, HTTP Request. No custom service, no queue, no
  database, no frontend.

## Limitations

- **The model is the weak link.** It is schema-constrained, not fact-checked.
  Observed in testing: a small local model put "missing DC isolators" into
  `installedComponents`. That is exactly why every ambiguous extraction is
  forced through review, and why quantities are never inferred.
- **Prompt injection is mitigated structurally, not solved.** An injected
  instruction can distort field values. The model has no tools, no network and
  no side effects; its output is schema-validated, then deterministically
  validated, and anything it flags as unclear stops auto-submission. Worst case
  is a wrong-but-valid payload reaching the mock ERP, which is why real
  deployments need cross-checks against work orders.
  `test-data/06-prompt-injection.json` covers this.
- **A valid-looking wrong number can pass.** Deterministic checks catch missing,
  contradictory and malformed facts, not confidently wrong ones.
- **No ERP idempotency.** The submission is a plain POST with no idempotency key
  and no retry safety: a timeout after the ERP accepted the payload can produce
  a duplicate project.
- **No persistent ERP state.** The mock keeps nothing; the receipt `erpId` is
  minted per call and cannot be read back.
- **No real PDS/ERP integration.** The endpoint is a mock with an illustrative
  invented contract — see [`docs/erp-api.md`](docs/erp-api.md).
- **SQLite, single instance.** Demo topology. Postgres and task runners are
  documented n8n upgrades, not done here.
- **No auth on the webhooks.** Bound to `127.0.0.1`. Add authentication before
  exposing them.
- **Local inference is slow.** Expect 10–90 s per extraction depending on model
  and hardware. The first call after a model load is slowest.

## Repository layout

```
docker-compose.yml          n8n, localhost-only
workflows/                  two importable workflows + validator source
credentials/                placeholder credential (no secrets)
test-data/                  eight synthetic fixtures
scripts/build-workflows.mjs regenerates workflow JSON from validate.js
  (single source of truth for validator, prompt and model config)
scripts/import.mjs          import + publish + credential
scripts/set-llm.mjs         point at another OpenAI-compatible endpoint
scripts/smoke.mjs           end-to-end tests against the running stack
tests/validate.test.mjs     offline validator tests
docs/erp-api.md             illustrative contract
```

## Implementation notes

Behaviour verified against a live n8n 2.49.9 instance during development:

- `$execution.resumeFormUrl` is available in a Code node **before** the Wait
  node, so the `202` carries a working review link.
- Two Respond-to-Webhook nodes coexist in one execution (202 to the caller,
  200 to the form POST) without a double-response error.
- Form submissions arrive as `{ Entscheidung, "Korrigierter Bericht",
  "Prüfernotiz" }`, keyed by `fieldLabel`.
- The review form's description and the outcome page are rendered as HTML
  (newlines included): expressions are **not** evaluated, so the markup is
  built in the Code node that precedes the Wait/Respond nodes, with every
  report- and model-derived value escaped first.
- `Installed Components` validation checks `type`, not `description` — the
  schema field differs per list.
- `onError: continueRegularOutput` plus `retryOnFail` on the Information
  Extractor: a small local model intermittently emits unparseable JSON. Retries
  make it reliable; a persistent failure becomes a review case, never a 500.

### Why `workflows/validate.js` plus a build step

The validator is the only logic that decides whether the ERP is written to. It
is kept as a readable file, embedded into the workflow JSON by
`node scripts/build-workflows.mjs`, and the tests read it back **out of the
JSON**. Editing `validate.js` without re-running the build leaves the workflow
unchanged, which is why `npm test` reads the artifact rather than the source.
