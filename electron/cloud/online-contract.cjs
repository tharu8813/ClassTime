'use strict';
const { ONLINE_PROFILE } = require('./config.cjs');
const { CloudError } = require('./errors.cjs');

// A version handshake prevents accidental use with the legacy API. It grants no
// permissions. The authenticated service must authorize each operation itself.
function createOnlineFetch(config, transport) {
  const health = config.apiBaseUrl + '/v1/health';
  return async function onlineFetch(input, init = {}) {
    const url = new URL(input);
    if (url.username || url.password || url.hash ||
        ![config.apiBaseUrl, config.supabaseUrl].includes(url.origin)) {
      throw new CloudError('forbidden');
    }
    const signal = init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000);
    const probe = await transport(health, {
      method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal
    });
    const supported = probe.status === 200 && !probe.redirected &&
      probe.headers.get('X-ClassTime-Classroom') === ONLINE_PROFILE;
    if (supported && url.href === health && (init.method || 'GET') === 'GET') return probe;
    await probe.body?.cancel();
    if (!supported) throw new CloudError('upstream_unavailable');
    return transport(input, { ...init, credentials: 'omit', redirect: 'error' });
  };
}
module.exports = { createOnlineFetch };
