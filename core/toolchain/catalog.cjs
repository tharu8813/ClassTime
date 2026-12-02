'use strict';
// Pinned toolchain catalog and the "closest to what this PC already has" recommendation rule.
// See docs/RUNTIME_DESIGN.md §4.2.
const RAW = require('./catalog.json');

const LANGUAGE_INFO = Object.freeze({
  java: { label: 'Java', tier: 1, product: 'JDK' },
  python: { label: 'Python', tier: 1, product: 'Python' },
  csharp: { label: 'C#', tier: 1, product: '.NET SDK' },
  // R5: one GCC (WinLibs MinGW-w64) builds both C and C++ problems.
  c: { label: 'C/C++', tier: 2, product: 'GCC (MinGW-w64)' }
});
const HASH_LENGTH = { sha256: 64, sha512: 128 };

function parseVersion(text) {
  return String(text || '').split(/[.+_-]/).map(part => Number.parseInt(part, 10)).filter(Number.isFinite);
}
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] || 0) - (y[i] || 0);
    if (diff) return diff < 0 ? -1 : 1;
  }
  return 0;
}
// Series used for "same family" matching: Java 21, Python 3.14, .NET 10.0.
function seriesOf(language, version) {
  const parts = parseVersion(version);
  if (!parts.length) return '';
  return language === 'java' ? String(parts[0]) : parts.slice(0, 2).join('.');
}
// A single number per series so "closest" can be measured (3.14 → 314, 10.0 → 1000, 21 → 21).
function seriesRank(language, series) {
  const [major = 0, minor = 0] = parseVersion(series);
  return language === 'java' ? major : major * 100 + minor;
}
function satisfies(version, requirement) {
  if (!requirement) return true;
  const match = /^\s*(>=|<=|=)?\s*([\d.]+)\s*$/.exec(requirement);
  if (!match) throw new Error(`지원하지 않는 버전 조건: ${requirement}`);
  const order = compareVersions(version, match[2]);
  if (match[1] === '<=') return order <= 0;
  if (match[1] === '=') return version === match[2] || version.startsWith(match[2] + '.');
  return order >= 0;
}

function validateCatalog(raw) {
  const assert = (ok, message) => { if (!ok) throw new Error(`툴체인 카탈로그 오류: ${message}`); };
  assert(raw?.schemaVersion === 1 && Array.isArray(raw.entries) && Array.isArray(raw.hosts), '형식');
  const ids = new Set();
  for (const entry of raw.entries) {
    assert(/^[a-z0-9][a-z0-9.-]{2,80}$/.test(entry.id) && !ids.has(entry.id), `ID ${entry.id}`);
    ids.add(entry.id);
    assert(LANGUAGE_INFO[entry.language], `언어 ${entry.id}`);
    assert(seriesOf(entry.language, entry.version) === entry.series, `시리즈 ${entry.id}`);
    const url = new URL(entry.url);
    assert(url.protocol === 'https:' && raw.hosts.includes(url.hostname), `URL ${entry.id}`);
    assert(Number.isSafeInteger(entry.size) && entry.size > 0, `크기 ${entry.id}`);
    assert(HASH_LENGTH[entry.hash?.algorithm] === entry.hash.value?.length && /^[0-9a-f]+$/.test(entry.hash.value), `해시 ${entry.id}`);
    assert(entry.archive?.format === 'zip' && typeof entry.archive.root === 'string' && !entry.archive.root.includes('..'), `압축 ${entry.id}`);
  }
  for (const [language, id] of Object.entries(raw.defaults || {})) {
    assert(raw.entries.some(entry => entry.id === id && entry.language === language), `기본값 ${language}`);
  }
  return Object.freeze({ ...raw, entries: Object.freeze(raw.entries.map(entry => Object.freeze({ ...entry }))) });
}

function createCatalog(raw = RAW, platform = `${process.platform}-${process.arch}`) {
  const catalog = validateCatalog(raw);
  const entries = catalog.entries.filter(entry => entry.platform === platform);
  const forLanguage = language => entries.filter(entry => entry.language === language)
    .sort((a, b) => compareVersions(b.version, a.version));
  return {
    hosts: catalog.hosts,
    entries,
    get: id => entries.find(entry => entry.id === id) || null,
    forLanguage,
    /**
     * Pick the catalog entry closest to the runtime the PC already uses.
     * 1) same series as the primary detected runtime, 2) the nearest series (ties → newer),
     * 3) the catalog default. Every candidate must satisfy the problem's requirement.
     */
    recommend(language, { detected = [], requirement = null } = {}) {
      const options = forLanguage(language).filter(entry => satisfies(entry.version, requirement));
      if (!options.length) return null;
      const primary = detected.find(item => item.primary && item.complete) || detected.find(item => item.complete);
      if (primary) {
        const series = seriesOf(language, primary.version);
        const same = options.find(entry => entry.series === series);
        if (same) return { entry: same, reason: 'same-series', basedOn: primary };
        const target = seriesRank(language, series);
        const nearest = [...options].sort((a, b) => {
          const da = Math.abs(seriesRank(language, a.series) - target), db = Math.abs(seriesRank(language, b.series) - target);
          return da - db || compareVersions(b.version, a.version);
        })[0];
        return { entry: nearest, reason: 'nearest-series', basedOn: primary };
      }
      const fallback = options.find(entry => entry.id === catalog.defaults?.[language]) || options[0];
      return { entry: fallback, reason: 'default', basedOn: null };
    }
  };
}

module.exports = { LANGUAGE_INFO, createCatalog, validateCatalog, compareVersions, seriesOf, satisfies, parseVersion };
