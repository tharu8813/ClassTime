'use strict';
// ToolchainManager: the single answer to "which Java/Python/.NET does ClassTime run?"
// docs/RUNTIME_DESIGN.md §4. Resolution order: chosen store entry → newest healthy store
// entry → runtime bundled with the installer. The system PATH is never consulted here.
const path = require('node:path');
const fsSync = require('node:fs');
const { ToolchainStore } = require('./store.cjs');
const { createCatalog, LANGUAGE_INFO } = require('./catalog.cjs');
const { createDetector } = require('./detector.cjs');
const { createInstaller } = require('./installer.cjs');
const { inspect } = require('./layout.cjs');

// Two paths can name the same folder: Windows 8.3 short names (RUNNER~1), junctions, and
// case differences. Resolve both sides before comparing a picked folder with a detected one.
function canonicalFolder(value) {
  const resolved = path.resolve(value);
  try { return fsSync.realpathSync.native(resolved).toLowerCase(); } catch { return resolved.toLowerCase(); }
}

function defaultStoreRoot({ env = process.env, platform = process.platform, fallback } = {}) {
  if (env.CLASSTIME_TOOLCHAINS) return path.resolve(env.CLASSTIME_TOOLCHAINS);
  if (platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'ClassTime', 'toolchains');
  return path.join(fallback, 'toolchains');
}

class ToolchainManager {
  constructor({ root, catalog = createCatalog(), detector = createDetector(), store, installer, bundled = {}, platform = process.platform } = {}) {
    this.catalog = catalog;
    this.detector = detector;
    this.platform = platform;
    this.store = store || new ToolchainStore(root, { platform });
    this.installer = installer || createInstaller({ store: this.store, catalog, platform });
    this.bundled = {};
    for (const [language, folder] of Object.entries(bundled)) {
      const found = folder && fsSync.existsSync(folder) ? inspect(language, folder, platform).find(item => item.complete) : null;
      if (found) this.bundled[language] = { id: `bundled-${language}`, language, root: folder, version: found.version, source: { kind: 'bundled' }, healthy: true };
    }
    this.active = {};
    this.detection = null;
    this.jobs = new Map();
  }
  async init() { await this.store.init(); await this.refresh(); return this; }
  async refresh() {
    for (const language of Object.keys(LANGUAGE_INFO)) this.active[language] = await this.store.active(language);
  }

  /** Synchronous: used on every run, so it only reads the in-memory cache. */
  resolve(language) {
    const chosen = this.active[language] || this.bundled[language] || null;
    return chosen ? { id: chosen.id, root: chosen.root, version: chosen.version, source: chosen.source?.kind || 'store' } : null;
  }

  async forGrading(language, previous) {
    const installed = (await this.store.list()).filter(item => item.language === language && item.healthy);
    const chosen = this.resolve(language);
    const candidates = [chosen, ...installed, this.bundled[language]].filter(Boolean);
    const version = item => /^\d+/.exec(item?.version || '')?.[0];
    const exact = candidates.find(item => item.id === previous.toolchainId && item.version === previous.version);
    if (exact) return exact;
    const major = version(previous);
    return major ? candidates.find(item => item.version === previous.version) || candidates.find(item => version(item) === major) || null : chosen;
  }

  async overview({ refresh = false } = {}) {
    if (refresh || !this.detection) this.detection = this.detector.detectAll();
    const installed = await this.store.list();
    const languages = Object.entries(LANGUAGE_INFO).map(([language, info]) => {
      const detected = this.detection[language] || [];
      const recommendation = this.catalog.recommend(language, { detected });
      return {
        language, ...info,
        active: this.resolve(language),
        installed: installed.filter(item => item.language === language),
        bundled: this.bundled[language] || null,
        detected: detected.map(({ root, version, vendor, complete, missing, primary, origins, features }) => ({ root, version, vendor, complete, missing, primary, origins, features })),
        recommended: recommendation ? { id: recommendation.entry.id, reason: recommendation.reason, basedOn: recommendation.basedOn?.version || null } : null,
        catalog: this.catalog.forLanguage(language).map(({ id, version, series, vendor, size, license }) => ({ id, version, series, vendor, size, license })),
        busy: this.jobs.has(language)
      };
    });
    return { storeRoot: this.store.root, platform: this.platform, languages };
  }

  async runJob(language, task) {
    if (this.jobs.has(language)) throw new Error('이 언어의 실행 환경 작업이 이미 진행 중입니다.');
    const controller = new AbortController();
    this.jobs.set(language, controller);
    try {
      const record = await task(controller.signal);
      // The first toolchain of a language becomes the one ClassTime uses.
      if (!(await this.store.activeMap())[language]) await this.store.setActive(language, record.id);
      await this.refresh();
      return record;
    } finally { this.jobs.delete(language); }
  }
  cancel(language) { const job = this.jobs.get(language); if (job) job.abort(); return !!job; }

  install(catalogId, { onProgress } = {}) {
    const entry = this.catalog.get(catalogId);
    if (!entry) throw new Error('카탈로그에 없는 실행 환경입니다.');
    return this.runJob(entry.language, signal => this.installer.installCatalog(catalogId, { signal, onProgress }));
  }
  /** Import a detected runtime (root + version must come from the latest detection) or a hand-picked folder. */
  importDetected(language, root, version, { onProgress, manual = false } = {}) {
    const candidates = manual ? this.detector.inspectFolder(language, root) : (this.detection?.[language] || []);
    const wanted = canonicalFolder(root);
    const inspected = candidates.find(item => canonicalFolder(item.root) === wanted && (!version || item.version === version));
    if (!inspected) throw new Error(manual ? '선택한 폴더에서 사용할 수 있는 실행 환경을 찾지 못했습니다.' : '감지된 실행 환경 목록에 없는 경로입니다. 다시 검색하세요.');
    if (!inspected.complete) throw new Error(`필요한 파일이 없습니다: ${inspected.missing.join(', ')}`);
    return this.runJob(language, signal => this.installer.importFolder(language, inspected, { signal, onProgress }));
  }
  async activate(language, id) { await this.store.setActive(language, id); await this.refresh(); return this.resolve(language); }
  async remove(id) {
    const item = await this.store.get(id);
    if (!item) throw new Error('설치된 실행 환경이 없습니다.');
    if (this.jobs.has(item.language)) throw new Error('작업이 끝난 후 제거하세요.');
    const removed = await this.store.remove(id);
    await this.refresh();
    return removed;
  }
  verify(id, options) { return this.installer.verify(id, options); }

  // ---- R6: offline runtime packs (core/toolchain/pack.cjs) ------------------------------------
  async packJob(task) {
    if (this.jobs.has('pack') || this.jobs.size) throw new Error('다른 실행 환경 작업이 끝난 뒤 다시 시도하세요.');
    const controller = new AbortController();
    this.jobs.set('pack', controller);
    try { return await task(controller.signal); } finally { this.jobs.delete('pack'); }
  }
  async createPack(ids, destination, { onProgress, appVersion = null, fetchImpl } = {}) {
    const items = (await this.store.list()).filter(item => ids.includes(item.id) && item.healthy);
    if (!items.length) throw new Error('팩에 넣을 정상 실행 환경을 고르세요.');
    const { createPack } = require('./pack.cjs');
    return this.packJob(signal => createPack({ store: this.store, catalog: this.catalog, items, destination, appVersion, fetchImpl, signal, onProgress }));
  }
  inspectPack(file) { return require('./pack.cjs').readPack(file, { catalog: this.catalog }); }
  async installPack(file, { allowUnverified = false, onProgress } = {}) {
    const { installPack } = require('./pack.cjs');
    const outcome = await this.packJob(signal => installPack(file, { store: this.store, catalog: this.catalog, installer: this.installer, allowUnverified, signal, onProgress }));
    // A language that had nothing yet uses what the pack brought.
    const active = await this.store.activeMap();
    for (const result of outcome.results) if (result.status === 'installed' && !active[result.language]) { await this.store.setActive(result.language, result.id); active[result.language] = result.id; }
    await this.refresh();
    return outcome;
  }
  cancelPack() { const job = this.jobs.get('pack'); if (job) job.abort(); return !!job; }
}

module.exports = { ToolchainManager, defaultStoreRoot };
