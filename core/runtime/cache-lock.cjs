'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

// One exclusive mutation/use lease per cache root, shared by cooperating processes.
// The lock is a sibling, not a child of the cache: clearing the cache must not erase it.
// Never steal a lock based on elapsed time or PID alone (a live program can wait for input).
async function withCacheLock(root, operation, { signal, waitMs = 10000, pollMs = 50 } = {}) {
  const lock = path.resolve(root) + '.lock';
  const started = performance.now();
  await fs.mkdir(path.dirname(lock), { recursive: true });
  let handle;
  for (;;) {
    signal?.throwIfAborted();
    try {
      handle = await fs.open(lock, 'wx');
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const remaining = waitMs - (performance.now() - started);
      if (remaining <= 0) throw Object.assign(new Error('빌드 캐시가 잠겨 있습니다. 다른 ClassTime 실행을 종료한 뒤 다시 시도하세요. 비정상 종료 후에도 계속 잠겨 있다면 모든 실행 도우미가 종료되었는지 확인해야 합니다.'), { code: 'CACHE_BUSY' });
      await delay(Math.min(pollMs, remaining), undefined, { signal });
    }
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), 'utf8');
    signal?.throwIfAborted();
    return await operation();
  } finally {
    // Windows will not remove an open file. Release the handle before unlinking.
    try { await handle.close(); }
    finally { await fs.unlink(lock); }
  }
}

module.exports = { withCacheLock };
