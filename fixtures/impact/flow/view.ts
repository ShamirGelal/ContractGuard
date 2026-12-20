import { loadCourse } from './catalog.ts';

function projectedCredits(value: unknown) {
  if (typeof value !== 'number') throw new TypeError('Expected numeric credits');
  return value + 3;
}

export async function renderCourse() {
  const course = await loadCourse();
  return projectedCredits(course.credits);
}
