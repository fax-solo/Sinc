/** Resolves once the work ended, well or badly, or after `ms` at the latest. */
export function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

/** Whether a reload failed. Queries report that in their result, not by throwing. */
export async function hasFailed(work: Promise<unknown>): Promise<boolean> {
  try {
    const results = [await work].flat();
    return results.some(
      (result) => (result as { isError?: boolean } | undefined)?.isError === true
    );
  } catch {
    return true;
  }
}
