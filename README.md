# SolarFlow

SolarFlow turns unstructured construction-site reports from PV installation
crews into structured project data for an ERP. A report that leaves out a fact
the ERP needs goes to a human reviewer.

Portfolio project. All data is synthetic.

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

Two workflows are importable: `workflows/site-report-to-erp.json` is the main
pipeline, and `workflows/mock-erp.json` implements the illustrative ERP
contract.

![The main workflow in the n8n editor](docs/screenshots/workflow-overview.png)

*The main pipeline in the n8n editor: webhook, extraction, deterministic
validation, and the review branch.*

`workflows/validate.js` is the single source of truth for validation.
`npm run build` embeds it into the workflow JSON, and the tests read it back out
of that JSON, so the tested code and the shipped code cannot drift. Editing
`validate.js` without running the build leaves the workflow unchanged.

## Requirements

- Node.js for `scripts/` and `tests/`. There is no install step and no
  dependencies beyond the Node standard library.
- Docker Desktop (Windows/macOS) or Docker Engine with Compose v2.
- An OpenAI-compatible chat model. The default is
  [Ollama](https://ollama.com) on the host, which runs locally at no cost:

  ```bash
  ollama pull qwen3:4b-instruct-2507-q4_K_M
  ```

  Any OpenAI-compatible endpoint works; see [LLM configuration](#llm-configuration).

On Windows, Docker Desktop must be able to reach the host. The compose file
sets `host.docker.internal:host-gateway` for this.

## Quick start

From the repository root:

```bash
docker compose up -d          # start n8n on 127.0.0.1:5678
node scripts/import.mjs       # import + publish both workflows, load the credential
```

`docker compose up -d` returns while n8n is still starting, and the import runs
`docker compose exec`. Wait until `docker compose ps` reports the container
`healthy` before running the second command.

Open <http://localhost:5678> and create the owner account when prompted. The
workflows are already published and the webhook URLs below are live.

`n8n import:workflow` alone leaves workflows unpublished, with no webhook
registered. After the import, `scripts/import.mjs` publishes them itself.

Send a report:

```bash
curl -s -X POST http://localhost:5678/webhook/site-report \
  -H 'Content-Type: application/json' \
  -d '{"report":"Site SOL-2026-004, report for 2026-11-28. We mounted 12 panels on the south roof. Inverter installed. All done, no issues."}'
```

## API

### `POST /webhook/site-report`

The request body is `{ "report": "<unstructured text>" }`, or a bare text body.

| Outcome | HTTP | Body |
|---|---|---|
| Auto-accepted | `201` | `{ "status": "submitted", "erp": {...}, "receipt": { "erpId": "..." } }` |
| Needs a human | `202` | `{ "status": "needs_review", "failure": "extraction" \| "data" \| null, "reviewUrl": "...", "issues": [...] }` |
| Missing report text | `400` | `{ "status": "rejected", "reason": "..." }` |
| ERP refused the payload | `502` | `{ "status": "erp_error", "error": {...} }` |

The `202` is sent exactly once, immediately. The reviewer may take minutes, so
the final outcome is rendered on the review form, never on the original request,
which has already completed.

Each issue carries a German `de` text for the review form in addition to the
English `message` used by machine callers.

The review form and the outcome pages are German, because the reviewers are the
employees who wrote the reports. The form asks for `Entscheidung`
(`Freigeben` / `Ablehnen`), an optional `Korrigierter Bericht` and an optional
`Prüfernotiz`; those labels are also the JSON keys in the resumed execution. The
original report appears as escaped plain text in a `<pre>` block, with no
Markdown or HTML interpretation. The outcome page is served as
`text/html; charset=utf-8`, with every report- and model-derived value escaped
the same way.

![The German review form with a failed validation](docs/screenshots/human-review.png)

*The review form: the missing site ID is listed, and the original report is
shown as plain text. Nothing reached the ERP yet.*

### `POST /webhook/erp/projects` (mock)

See [`docs/erp-api.md`](docs/erp-api.md).

![ERP receipt on the outcome page](docs/screenshots/erp-success.png)

*After an automatic submission, the outcome page shows the mock ERP's reference
and what was booked.*

## LLM configuration

The workflows reference a credential named Local LLM (OpenAI-compatible),
shipped in `credentials/local-llm.credential.json` with base URL
`http://host.docker.internal:11434/v1` and the placeholder key `ollama`.

For a hosted provider, create the credential in the n8n UI (Credentials → New →
OpenAI: API key and base URL), then select it on the Chat model node. You can
also set it from the CLI without leaving the key on disk:

```bash
node scripts/set-llm.mjs --base-url https://api.openai.com/v1 --api-key sk-...
```

`.gitignore` excludes everything under `credentials/` except the placeholder.
Never commit a real key.

Default model: `qwen3:4b-instruct-2507-q4_K_M`, with temperature 0, max tokens
2048 and the Responses API disabled on the Chat model node. The repository's
workflow JSON is generated from `validate.js`, the prompt and the model config
by `scripts/build-workflows.mjs`; `npm run build && node scripts/import.mjs`
reproduces the configuration verified against live runs. Change model settings
on the Chat model node.

## Tests

`npm test` runs 26 regression cases on Node alone: validator logic, the
installed-component cross-check, the model-config sync, the prompt rules, the
single-issue extraction failure, the German form and outcome page, and the
fixture expectations. `node scripts/smoke.mjs` runs the full pipeline and the
review round-trip over all fixtures. It needs Docker with the stack running,
the model, `curl` on the host, and up to 300 s per request
(`SMOKE_TIMEOUT_S`).

`npm test` extracts the validator's JavaScript from the shipped workflow JSON.
The smoke run asserts the facts the model extracted (site ID, report date,
component quantities, blockers and follow-up mentions) against the ERP payload,
not just the HTTP status and JSON shape. A fixture whose correct handling
depends on the model (`08`, the demo correction) passes either as a factually
correct submission or as a route to human review; it never passes with a wrong
payload.

## Design decisions

- Nullable JSON Schema fields force the model to emit `null` instead of
  guessing, and every field is `required`. `additionalProperties: false` blocks
  invented keys, and the prompt restates the rule in prose. This constrains the
  shape of the output; it cannot verify that a stated quantity is correct.
- An ambiguity is a material fact the report leaves unstated, contradictory or
  self-inconsistent: site ID, report date, component, quantity, or whether work
  was completed. Optional detail the report does not mention (panel model, roof
  section, cable route, contact person) is not an ambiguity; those fields stay
  `null`. A part that has not been delivered and cannot be installed is a
  blocker even if a new date has been agreed, and the pending installation is
  also outstanding work. Every follow-up action names the component or task it
  concerns.
- `workflows/validate.js` is deterministic and runs after extraction and after
  any correction. Besides required fields and date/quantity rules, it
  cross-checks that a component reported as installed also appears in
  `installedComponents`, because the local model regularly dropped it. A human
  approval cannot skip this check: the corrected report is re-extracted and
  re-validated. If it is still invalid, the outcome page says so and nothing is
  submitted.
- One human pass. There is no re-review loop; a second bad extraction ends on a
  clear outcome page instead of looping.
- Technical failures are separate from data problems. A failure of the
  extraction itself (unparseable JSON, missing keys) is reported as one
  technical issue with `field: "extraction"`, and the `202` carries
  `failure: "extraction"`. Business-data issues each name their field and carry
  an English `message` for machine callers plus German `de` text for the form;
  the response carries `failure: "data"`. The outcome page shows the two kinds
  under separate headings.
- The workflows use native nodes only: Webhook, Code, If, Information
  Extractor, Chat Model, Wait (form), Respond to Webhook, HTTP Request. There is
  no custom service, queue, database or frontend.

## Limitations

- The model is the weak link. It is schema-constrained, not fact-checked.
  During testing a small local model listed "missing DC isolators" under
  `installedComponents`. That is why ambiguous extractions go to review and
  quantities are never inferred.
- Prompt injection is mitigated structurally, not solved. An injected
  instruction can distort field values. The model has no tools, network access
  or side effects; its output is schema-validated and then deterministically
  validated, and anything it flags as unclear stops auto-submission. The worst
  case is a wrong but valid payload reaching the mock ERP, so a real deployment
  needs cross-checks against work orders.
  `test-data/06-prompt-injection.json` covers this.
- A valid-looking wrong number can pass. Deterministic checks catch missing,
  contradictory and malformed facts, not confidently wrong ones.
- There is no ERP idempotency. The submission is a plain POST with no
  idempotency key and no retry safety; a timeout after the ERP accepted the
  payload can produce a duplicate project.
- The mock keeps no ERP state. The receipt `erpId` is minted per call and cannot
  be read back.
- There is no real PDS or ERP integration. The endpoint is a mock with an
  illustrative contract; see [`docs/erp-api.md`](docs/erp-api.md).
- SQLite, single instance. This is a demo topology; Postgres and task runners
  are documented n8n upgrades, not done here.
- The webhooks have no authentication and are bound to `127.0.0.1`. Add
  authentication before exposing them.
- Local inference is slow. Expect 10 to 90 s per extraction depending on model
  and hardware; the first call after a model load is the slowest.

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
docs/screenshots/           README screenshots
```

## Implementation notes

These were verified against a live n8n 2.49.9 instance during development:

- `$execution.resumeFormUrl` is available in a Code node before the Wait node,
  so the `202` carries a working review link.
- Two Respond to Webhook nodes coexist in one execution (202 to the caller, 200
  to the form POST) without a double-response error.
- Form submissions arrive as `{ Entscheidung, "Korrigierter Bericht",
  "Prüfernotiz" }`, keyed by `fieldLabel`.
- The review form's context and the outcome page are rendered as HTML, with
  every report- and model-derived value escaped first. The context is a Custom
  HTML form field, not the description: n8n sanitizes the description and drops
  `style` attributes and never delivers `options.customCss` on a Wait node,
  while an HTML field is styled by n8n itself (left-aligned, indented list
  items). The report is escaped text with newlines turned into `<br>`, so it
  wraps inside the card instead of overflowing it.
- `Installed Components` validation checks `type`, not `description`; the
  schema field differs per list.
- `onError: continueRegularOutput` and `retryOnFail` are set on the Information
  Extractor because a small local model intermittently emits unparseable JSON.
  Retries make it reliable, and a persistent failure becomes a review case
  instead of a 500.

## License

MIT, copyright 2026 Immo Primus. See [`LICENSE`](LICENSE).
