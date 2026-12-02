# Mock ERP API contract

This contract is illustrative. It shows where structured project data would go.
It is not the PDS or any real ERP API; the field names, status codes and receipt
shape are invented for this project.

`workflows/mock-erp.json` implements the contract as a native n8n webhook, so
the demo needs no extra service. The webhook keeps no state and calls nothing.

## `POST /webhook/erp/projects`

### Request

```json
{
  "externalRef": "SF-SOL-2026-004",
  "siteId": "SOL-2026-004",
  "reportDate": "2026-11-28",
  "submittedAt": "2026-12-01T09:12:44.512Z",
  "source": "solarflow-site-report",
  "lineItems": [
    { "kind": "completed", "description": "Mounted 12 panels", "location": "south roof" },
    { "kind": "outstanding", "description": "Test inverter cabling", "location": null }
  ],
  "components": [
    { "type": "panel", "quantity": 12, "location": "south roof" }
  ],
  "blockers": ["DC isolators did not arrive"],
  "followUpActions": [
    { "action": "Call supplier about DC isolators", "owner": "Marco", "dueDate": "2026-12-01" }
  ]
}
```

| Field | Type | Rules |
|---|---|---|
| `externalRef` | string | Required. Source-system reference, unique per submission. |
| `siteId` | string | Required, non-empty. |
| `reportDate` | string | Required, `YYYY-MM-DD`. |
| `submittedAt` | string | ISO-8601 timestamp. |
| `source` | string | Fixed `solarflow-site-report`. |
| `lineItems` | array | Required. `kind` ∈ `completed` \| `outstanding`; `description` non-empty; `location` nullable. |
| `components` | array | Required. `type`, `quantity`, `location`; nullable fields may be `null`. |
| `blockers` | string[] | Required, may be empty. |
| `followUpActions` | array | Required. `action` non-empty; `owner`, `dueDate` nullable. |

A nullable field means the report did not state the value. The pipeline never
fills it with a guess; see the validation boundary in `README.md`.

### Responses

A valid payload returns `201` with
`{ "erpId": "ERP-SOL-2026-004-K3F9Q", "receivedAt": "...", "siteId": "...", "externalRef": "..." }`.
A payload that violates the contract returns `422` with
`{ "error": "invalid_payload", "details": ["siteId is required"] }`.
`erpId` is minted per call from the site ID and a timestamp; it is not
persisted.

### Limitations

- No idempotency. The submission is a plain POST with no idempotency key and no
  retry safety; a timeout after acceptance can duplicate the project.
- No persistence. The mock keeps no state, and the `erpId` cannot be read back.

A real PDS integration would add retries with idempotency keys, auth,
persistence and a schema registry. The workflow only needs a documented
boundary it can post to and get a receipt from.
