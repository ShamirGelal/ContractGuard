export async function projectedCredits(baseUrl: string): Promise<number> {
  const response = await fetch(new URL('/courses/101', baseUrl));
  if (!response.ok) {
    throw new Error(`Course lookup returned HTTP ${response.status}`);
  }

  const course: unknown = await response.json();
  if (typeof course !== 'object' || course === null || !('credits' in course)) {
    throw new Error('Course response is missing credits');
  }
  const { credits } = course;
  if (typeof credits !== 'number' || !Number.isInteger(credits)) {
    throw new Error(`Expected integer credits, received ${JSON.stringify(credits)}`);
  }
  return credits + 3;
}

if (import.meta.main) {
  const [baseUrl = 'http://127.0.0.1:3000'] = process.argv.slice(2);
  try {
    console.log(`Projected credits: ${await projectedCredits(baseUrl)}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
