'use strict';

const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(id);
const validVersion = version => typeof version === 'string' && version.length <= 100 && /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(version);
const short = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const INDEX = 'https://api.nuget.org/v3/index.json';

async function json(url, fetcher, signal) {
  const response = await fetcher(url, { signal, redirect: 'error', headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('NuGet 서버 응답 오류 (' + response.status + ')');
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) throw new Error('NuGet 응답이 너무 큽니다.');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel().catch(() => {}); }
}

async function searchNuget(payload, fetcher = globalThis.fetch) {
  const query = payload?.query;
  const skip = payload?.skip ?? 0;
  if (typeof query !== 'string' || !query.trim() || query.length > 120 ||
      !Number.isInteger(skip) || skip < 0 || skip > 1000 ||
      (payload.prerelease !== undefined && typeof payload.prerelease !== 'boolean')) {
    throw new Error('NuGet 검색 조건이 올바르지 않습니다.');
  }
  const signal = AbortSignal.timeout(15000);
  const index = await json(INDEX, fetcher, signal);
  const endpoints = (Array.isArray(index.resources) ? index.resources : [])
    .filter(item => typeof item?.['@type'] === 'string' && /^SearchQueryService(?:\/|$)/.test(item['@type']))
    .map(item => { try { return new URL(item['@id']); } catch { return null; } })
    .filter(url => url && url.protocol === 'https:' && url.hostname.endsWith('.nuget.org') && !url.username && !url.password && !url.port);
  if (!endpoints.length) throw new Error('공식 NuGet 검색 서버를 찾지 못했습니다.');
  const url = endpoints[0];
  for (const [key, value] of Object.entries({ q: query.trim(), skip, take: 20, prerelease: payload.prerelease === true, semVerLevel: '2.0.0' })) {
    url.searchParams.set(key, String(value));
  }
  const result = await json(url.href, fetcher, signal);
  if (!Array.isArray(result.data)) throw new Error('NuGet 검색 응답 형식이 올바르지 않습니다.');
  const packages = result.data.slice(0, 20).filter(item => validId(item?.id)).map(item => {
    const versions = [...new Set([item.version, ...(Array.isArray(item.versions) ? item.versions.map(v => v?.version).reverse() : [])])]
      .filter(version => validVersion(version) && (payload.prerelease === true || !version.includes('-')));
    return { id: item.id, description: short(item.description, 1200), authors: short(Array.isArray(item.authors) ? item.authors.join(', ') : item.authors, 200),
      downloads: Number.isSafeInteger(item.totalDownloads) && item.totalDownloads >= 0 ? item.totalDownloads : null,
      versions };
  }).filter(item => item.versions.length);
  return { packages, hasMore: Number.isSafeInteger(result.totalHits) && skip + 20 < result.totalHits && skip < 1000 };
}

module.exports = { searchNuget };
