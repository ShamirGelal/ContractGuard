# ContractGuard

Phase 1 demonstrates a breaking API change. A course planner fetches course 101 and adds three credits to its total. Both versions of the API return HTTP 200, but v2 sends the course credits as text. The planner checks the type before adding because JavaScript would evaluate `"3" + 3` as `"33"`.

| Server | Response to `GET /courses/101` | Result from the same planner |
| --- | --- | --- |
| v1 | `{"id":101,"name":"Introduction to Engineering","credits":3}` | `Projected credits: 6` (exit 0) |
| v2 | `{"id":101,"name":"Introduction to Engineering","credits":"3"}` | `Expected integer credits, received "3"` (exit 1) |

## Run the demonstration

Use Node.js 24.12 or later in the 24.x series. The project pins 24.22.1 for reproduction and uses only built-in modules. Run the commands from the project root.

1. In one terminal, start the original server. Leave it running.

   ```sh
   node apps/sample-api/server.ts v1
   ```

2. Open `http://127.0.0.1:3000/courses/101` in a browser to see the JSON. In a second terminal, run the planner.

   ```sh
   node apps/sample-api/consumer.ts
   ```

3. In the first terminal, press Ctrl+C and start the changed server on the same port.

   ```sh
   node apps/sample-api/server.ts v2
   ```

4. Run the same planner command in the second terminal. The error shown in the table demonstrates how the change affects an existing client. Press Ctrl+C in the server terminal when finished.

The server listens on `127.0.0.1:3000` by default. To use another port, start it with `node apps/sample-api/server.ts v1 3100` and run `node apps/sample-api/consumer.ts http://127.0.0.1:3100`.

## Fixtures and tests

The sample contains one fixed course. A valid but unknown ID returns 404, and a malformed or out-of-range ID returns 400. Each response carries JSON. The two OpenAPI 3.0.3 documents specify the same operation and can serve as inputs to the Phase 2 parser. [Original contract](fixtures/sample/course-v1.openapi.json) · [Changed contract](fixtures/sample/course-v2.openapi.json)

Run the tests with the demo servers stopped or running. Each test server uses its own temporary port.

```sh
node --test apps/sample-api/sample-api.test.ts
```

The tests check the intended difference between fixtures, each server's response against its documented example, both outcomes for the original planner, and error handling for invalid requests.
