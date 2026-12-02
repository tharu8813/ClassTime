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
    const inspected = candidates.find(item => path.resolve(item.root).toLowerCase() === path.resolve(root).toLowerCase() && (!version || item.version === version));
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
}

module.exports = { ToolchainManager, defaultStoreRoot };
