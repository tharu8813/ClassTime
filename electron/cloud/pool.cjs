'use strict';
// Bounded parallel map for blob transfers: at most `limit` calls at once, results in input order.
// After the first failure no further item is started and the error is thrown.
const BLOB_CONCURRENCY = 6;

async function mapPool(items, worker, limit = BLOB_CONCURRENCY) {
  const results = new Array(items.length);
  let next = 0, failed = false;
  async function run() {
    while (!failed && next < items.length) {
      const index = next++;
      try { results[index] = await worker(items[index], index); }
      catch (error) { failed = true; throw error; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

module.exports = { mapPool, BLOB_CONCURRENCY };
