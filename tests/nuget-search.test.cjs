'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { searchNuget } = require('../core/nuget-search.cjs');

test('NuGet search discovers official endpoint and filters invalid or prerelease versions', async () => {
  const requests = [];
  const fetcher = async (url, options) => {
    requests.push(new URL(url)); assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify(requests.length === 1 ? { resources: [
      { '@type': 'SearchQueryService', '@id': 'https://example.org/query' },
      { '@type': 'SearchQueryService/3.5.0', '@id': 'https://azuresearch-usnc.nuget.org/query' }
    ] } : { totalHits: 25, data: [
      { id: 'Example.Json', version: '2.0.0', versions: [{ version: '1.0.0' }, { version: '2.1.0-preview' }, { version: 'bad' }], description: 'JSON', totalDownloads: 5 },
      { id: '../bad', version: '1.0.0' }
    ] }));
  };
  const result = await searchNuget({ query: 'JSON & parser' }, fetcher);
  assert.equal(requests[1].hostname, 'azuresearch-usnc.nuget.org');
  assert.equal(requests[1].searchParams.get('q'), 'JSON & parser');
  assert.equal(requests[1].searchParams.get('prerelease'), 'false');
  assert.deepEqual(result.packages.map(p => [p.id, p.versions]), [['Example.Json', ['2.0.0', '1.0.0']]]);
  assert.equal(result.hasMore, true);
});
test('NuGet search rejects invalid input and untrusted service URL', async () => {
  await assert.rejects(searchNuget({ query: '', skip: -1 }, () => assert.fail('network')), /검색 조건/);
  await assert.rejects(searchNuget({ query: 'json' }, async () => new Response(JSON.stringify({ resources: [
    { '@type': 'SearchQueryService', '@id': 'https://nuget.org.example.com/query' }
  ] }))), /검색 서버/);
});
