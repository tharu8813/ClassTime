'use strict';
// Per-file operation queue for the local cloud stores, shared by every store instance in this main process.
// Atomic rename alone does not make a read-modify-write transaction atomic, and on Windows two renames onto the
// same file at once fail with EPERM. Serialize the complete transaction.
const fileTails = new Map();
function serializeFile(file, operation) {
  const previous = fileTails.get(file) || Promise.resolve();
  const run = previous.catch(() => {}).then(operation);
  fileTails.set(file, run);
  return run.finally(() => {
    if (fileTails.get(file) === run) fileTails.delete(file);
  });
}
module.exports = { serializeFile };
