'use strict';
// Read-only PC migration preflight; never create, rotate or expose recovery key material.
const { WorkspaceStore } = require('./workspace-store.cjs');
const { createPrivateKey, createPublicKey } = require('node:crypto');
function transferStatus(filename, keyring = null) {
  const store = new WorkspaceStore(filename, { keyring });
  try {
    const { workspace, revision } = store.load();
    const count = table => store.hasTable(table) ? store.db.prepare('SELECT count(*) AS n FROM ' + table).get().n : 0;
    let recovery = 'none';
    if (store.hasTable('secrets')) {
      const row = store.db.prepare("SELECT document FROM secrets WHERE name = 'recovery'").get();
      if (row) {
        try {
          const record = JSON.parse(row.document);
          if (record.protected && !keyring?.available?.()) recovery = 'unavailable';
          else {
            let pair;
            try { pair = store.existingRecoveryKey(); } catch { recovery = 'unavailable'; }
            if (pair) {
              const key = createPrivateKey({ key: Buffer.from(pair.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
              const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
              recovery = key.asymmetricKeyType === 'x25519' && publicKey === record.publicKey ?
                (record.protected ? 'ready' : 'unprotected') : 'invalid';
            }
          }
        } catch { recovery = 'invalid'; }
      }
    }
    return { title: workspace.title, revision, lessons: workspace.lessons.length, students: count('students'),
      submissions: count('submissions'), recovery, pendingLegacy: store.pendingLegacyGrades() };
  } finally { store.close(); }
}
module.exports = { transferStatus };
