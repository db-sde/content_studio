// Calls `worker` for each of `items`, at most `limit` at a time, and returns the results in order. A
// small pool made by hand: no queue library is needed for batches this size.
export async function runWithConcurrencyLimit(items, worker, limit) {
  const results = new Array(items.length);
  let next = 0;

  async function run() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
