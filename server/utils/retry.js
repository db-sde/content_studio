export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Runs `attempt` until it succeeds. After an error `canRetry` accepts, it waits out the next of
// `delaysMs` and tries again; any other error, or the last one, is thrown.
export async function withRetries(attempt, { delaysMs, canRetry }) {
  for (let tries = 0; ; tries++) {
    try {
      return await attempt();
    } catch (e) {
      if (!canRetry(e) || tries >= delaysMs.length) throw e;
      await sleep(delaysMs[tries]);
    }
  }
}
