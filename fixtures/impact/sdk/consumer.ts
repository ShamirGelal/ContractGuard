import { CourseClient } from '@example/school';

const client = new CourseClient();

async function loadCourse(courseId: string) {
  const response = await client.rest.courses.get({ courseId });
  return response.data;
}

export async function totalCredits() {
  const [first, second] = await Promise.all([loadCourse('101'), loadCourse('102')]);
  const { credits } = first;
  if (typeof credits !== 'number') {
    throw new Error('Expected numeric credits');
  }
  return credits + second.credits;
}
