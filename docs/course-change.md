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

Downstream code and live traffic were not analyzed.

1 of 1 baseline operations matched.
