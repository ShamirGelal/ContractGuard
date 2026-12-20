export function loadCourse(): Promise<{credits: unknown}> {
  return fetch('https://catalog.example/courses/101').then(response => response.json());
}
