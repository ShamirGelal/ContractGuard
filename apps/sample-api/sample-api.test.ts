import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import v1 from '../../fixtures/sample/course-v1.openapi.json' with { type: 'json' };
import v2 from '../../fixtures/sample/course-v2.openapi.json' with { type: 'json' };
import { projectedCredits } from './consumer.ts';
import { createCourseServer } from './server.ts';

const route = '/courses/{courseId}';

test('the new contract changes only the version, credits type, and matching example', () => {
  const expected = structuredClone<typeof v1 | typeof v2>(v1);
  const details = expected.paths[route].get.responses['200'].content['application/json'];
  assert.equal(details.schema.properties.credits.type, 'integer');
  assert.deepEqual(details.schema.required, ['id', 'name', 'credits']);
  assert.equal(details.example.credits, 3);
  expected.info.version = '2.0.0';
  details.schema.properties.credits.type = 'string';
  details.example.credits = '3';
  assert.deepEqual(v2, expected);
});

for (const version of ['v1', 'v2'] as const) {
  test(`${version} course API`, async (t) => {
    const server = createCourseServer(version);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server[Symbol.asyncDispose]());
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    await t.test('serves the documented JSON over HTTP', async () => {
      const contract = version === 'v1' ? v1 : v2;
      const media = contract.paths[route].get.responses['200'].content['application/json'];
      const response = await fetch(`${baseUrl}/courses/101`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.deepEqual(await response.json(), media.example);
    });

    await t.test('the original consumer adds numeric credits and rejects a string', async () => {
      if (version === 'v1') {
        assert.equal(await projectedCredits(baseUrl), 6);
      } else {
        await assert.rejects(projectedCredits(baseUrl), /Expected integer credits, received "3"/);
      }
    });

    await t.test('distinguishes invalid IDs, missing courses, and unknown routes', async () => {
      const cases = [
        ['/courses/abc', 400, 'Invalid course ID'],
        ['/courses/1.5', 400, 'Invalid course ID'],
        ['/courses/0', 400, 'Invalid course ID'],
        ['/courses/2147483648', 400, 'Invalid course ID'],
        ['/courses/%xx', 400, 'Invalid course ID'],
        ['/courses/102', 404, 'Course not found'],
        ['/courses', 404, 'Route not found']
      ] as const;
      for (const [path, status, message] of cases) {
        const response = await fetch(baseUrl + path);
        assert.equal(response.status, status, path);
        assert.deepEqual(await response.json(), { error: message }, path);
      }
    });

    await t.test('advertises GET when a caller uses an unsupported method', async () => {
      const response = await fetch(`${baseUrl}/courses/101`, { method: 'POST' });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('allow'), 'GET');
      assert.deepEqual(await response.json(), { error: 'Method not allowed' });
    });
  });
}
