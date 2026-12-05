import { createServer, type ServerResponse } from 'node:http';

type Version = 'v1' | 'v2';

const course = { id: 101, name: 'Introduction to Engineering', credits: 3 };

function sendJson(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

export function createCourseServer(version: Version) {
  return createServer((request, response) => {
    const path = request.url?.split('?', 1)[0] ?? '';
    const match = /^\/courses\/([^/]+)$/.exec(path);
    if (!match) {
      return sendJson(response, 404, { error: 'Route not found' });
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      return sendJson(response, 405, { error: 'Method not allowed' });
    }

    let courseId: string;
    try {
      courseId = decodeURIComponent(match[1]);
    } catch {
      return sendJson(response, 400, { error: 'Invalid course ID' });
    }
    const id = Number(courseId);
    if (!/^\d+$/.test(courseId) || id < 1 || id > 2147483647) {
      return sendJson(response, 400, { error: 'Invalid course ID' });
    }
    if (id !== course.id) {
      return sendJson(response, 404, { error: 'Course not found' });
    }

    const credits = version === 'v1' ? course.credits : String(course.credits);
    sendJson(response, 200, { ...course, credits });
  });
}

if (import.meta.main) {
  const [version = 'v1', portText = '3000', ...extra] = process.argv.slice(2);
  const port = Number(portText);
  if ((version !== 'v1' && version !== 'v2') || !/^\d+$/.test(portText) ||
      port < 1 || port > 65535 || extra.length > 0) {
    console.error('Usage: node apps/sample-api/server.ts [v1|v2] [port 1-65535]');
    process.exitCode = 1;
  } else {
    const server = createCourseServer(version);
    server.on('error', (error) => {
      console.error(`Could not start course API: ${error.message}`);
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(`Course API ${version} listening at http://127.0.0.1:${port}/courses/101`);
    });
  }
}
