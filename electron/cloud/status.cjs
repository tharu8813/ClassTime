'use strict';
// Connection state for the account panel and the title-bar badge (AUTH_ARCHITECTURE.md 8 `cloud:status`).
// It is a hint, never a gate for local features: running, grading, saving and file submission work offline.
// The app makes no network call at start-up; check() runs only when the account panel asks for it.
const CONNECTIVITY = Object.freeze(['unknown', 'online', 'offline', 'not_configured', 'maintenance', 'upgrade_required']);

function createCloudStatus({ config, isOnline = () => true, now = Date.now, onChange = () => {} } = {}) {
  let state = config?.authConfigured || config?.apiConfigured ? 'unknown' : 'not_configured';
  let lastError = null, checkedAt = null, checking = null, compat = null;
  const queueProviders = new Map();
  const set = (next, error = null) => {
    if (state === 'not_configured') return;
    const changed = next !== state || error !== lastError;
    state = next; lastError = error; checkedAt = new Date(now()).toISOString();
    if (changed) { try { onChange(snapshot()); } catch { /* ignore */ } }
  };
  const systemOffline = () => { try { return isOnline() === false; } catch { return false; } };
  function readQueueSnapshot() {
    if (!queueProviders.size) return { available: false, pending: 0 };
    let available = false;
    let pending = 0;
    for (const provider of queueProviders.values()) {
      try {
        const res = provider();
        if (res && typeof res === 'object') {
          if (res.available === true) available = true;
          if (Number.isSafeInteger(res.pending) && res.pending > 0) pending += res.pending;
        }
      } catch {
        /* ignore broken provider */
      }
    }
    return { available, pending };
  }
  function snapshot() {
    return { connectivity: systemOffline() && state !== 'not_configured' ? 'offline' : state, lastError, checkedAt,
      maintenance: compat?.maintenance === true, upgradeRequired: compat?.upgradeRequired === true,
      queue: readQueueSnapshot() };
  }
  // GET /v1/client-compat (public, implemented in Phase 1 but not deployed): reachability, maintenance, minimum version.
  function check(api) {
    if (state === 'not_configured' || !api || !config?.apiConfigured) return Promise.resolve(snapshot());
    if (systemOffline()) { set('offline', 'network_unavailable'); return Promise.resolve(snapshot()); }
    if (checking) return checking;
    checking = (async () => {
      try {
        const result = await api.request('GET', '/v1/client-compat', { auth: false, retry: false });
        const data = result.data || {};
        compat = { maintenance: data.maintenance === true, upgradeRequired: data.upgradeRequired === true };
        set(compat.maintenance ? 'maintenance' : compat.upgradeRequired ? 'upgrade_required' : 'online');
      } catch (error) {
        const code = error?.code || 'internal';
        if (code === 'client_upgrade_required') set('upgrade_required', code);
        else if (code === 'maintenance') set('maintenance', code);
        else if (['network_unavailable', 'network_timeout'].includes(code)) set('offline', code);
        else set('online', code); // reachable, answered with an error
      } finally { checking = null; }
      return snapshot();
    })();
    return checking;
  }
  return {
    snapshot, check, systemOffline,
    reportOnline: () => { if (!['maintenance', 'upgrade_required'].includes(state)) set('online'); },
    reportOffline: code => set('offline', code || 'network_unavailable'),
    setQueueProvider: provider => {
      if (typeof provider === 'function') queueProviders.set('default', provider);
      else queueProviders.delete('default');
    },
    addQueueProvider: (name, provider) => {
      if (typeof name !== 'string' || !name.trim()) throw new TypeError('queue provider name is required');
      if (typeof provider === 'function') queueProviders.set(name, provider);
      else queueProviders.delete(name);
      return () => { queueProviders.delete(name); };
    }
  };
}
module.exports = { createCloudStatus, CONNECTIVITY };
