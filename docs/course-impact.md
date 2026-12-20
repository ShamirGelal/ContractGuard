## ContractGuard breaking (complete, fail)

### 🔴 Breaking change · `CG014`

**Endpoint** `GET /courses/{courseId}`

**Location** `Response 200 · application/json` · `credits`

| Previous | New |
| --- | --- |
| `integer` | `string` |

**What changed**

The API can now return credits as text. The old contract specified an integer.

**Why it matters**

Clients may reject the response while decoding it, even when the HTTP request succeeds.

**Illustrative example**

In JavaScript without a type check, 3 + 3 gives 6, but "3" + 3 gives "33".

**Recommended fix**

Keep credits as an integer in the schema and in responses to existing callers.

**Alternative**

Introduce a versioned endpoint for the new behavior and keep the original endpoint available during migration.

**Consumer migration**

Test client decoding with both representations before switching versions. This only helps updated clients.

**Limitations**

Only registered source patterns were checked. Live traffic was not analyzed.

## Downstream impact (analyzed)

### `ContractGuard/sample-api` · `sha256:b384f9e6287e`

**Conflicting check** · `CG014` · `GET /courses/{courseId}` · `credits`

`consumer.ts:11:11` → `projectedCredits()` · `{ credits }`

This function rejects string values before performing arithmetic. It throws an error for the new type.

Source `consumer.ts:2:26` (fetch)

Data flow

- Bind value in `projectedCredits()` at `consumer.ts:2:9`
- Decode JSON in `projectedCredits()` at `consumer.ts:7:42`
- Bind value in `projectedCredits()` at `consumer.ts:7:9`
- Read field in `projectedCredits()` at `consumer.ts:11:11`

Guard `consumer.ts:12:7` · `typeof credits !== 'number' || !Number.isInteger(credits)`

Arithmetic `consumer.ts:15:10`

Static evidence covers registered code only. Other callers and runtime behavior remain unknown.

1 of 1 baseline operations matched.
