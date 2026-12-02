# Mock ERP API contract

> **Illustrative only.** This contract exists to demonstrate where structured
> project data would go. It is **not** the PDS or any real ERP API. Field names,
> status codes and the receipt shape are invented for this project.

Implemented by `workflows/mock-erp.json` as a native n8n webhook, so the demo
has no extra service to run. It keeps no state and calls nothing.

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

Nullable fields mean "not stated in the report". They are never filled with a
guess — see the validation boundary in `README.md`.

### Responses

| Status | Body | When |
|---|---|---|
| `201` | `{ "erpId": "ERP-SOL-2026-004-K3F9Q", "receivedAt": "...", "siteId": "...", "externalRef": "..." }` | Contract satisfied |
| `422` | `{ "error": "invalid_payload", "details": ["siteId is required"] }` | Contract violated |

`erpId` is minted per call from the site ID and a timestamp; it is not persisted.

### MVP limitations

- **No idempotency.** The submission is a plain POST with no idempotency key
  and no retry safety; a timeout after acceptance can duplicate the project.
- **No persistence.** The mock keeps no state; the `erpId` is minted per call
  and cannot be read back.
- **Not a real integration.** This endpoint is a mock, not PDS or any real ERP
  API; the contract above is illustrative.

### What the real integration would add

Retries with idempotency keys, auth, persistence, and a real schema registry.
Those are deliberately out of scope: the workflow only needs a documented
boundary it can post to and get a receipt from.
