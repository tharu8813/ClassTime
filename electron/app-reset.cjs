'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const groups = {
  profiles: { label: '모든 프로필의 개인 설정', detail: '테마, 편집기, 단축키, 패널 배치, 파일별 편집기 위치와 최근 명령을 초기화합니다.' },
  onboarding: { label: '시작 마법사', detail: '다음에 앱을 열면 시작 마법사를 다시 표시합니다.', files: ['startup-wizard-student.done', 'startup-wizard-teacher.done'] },
  export: { label: '기본 내보내기 폴더', detail: '파일을 저장할 때 처음 열리는 폴더를 기본값으로 되돌립니다.', files: ['app-settings.json'] },
  history: { label: '최근에 연 파일', detail: '최근 수업과 워크스페이스 목록을 비웁니다.', files: ['recent-lessons.json', 'recent-workspaces.json'] },
  login: { label: '저장된 로그인', detail: '이 PC에 기억한 학습 파일 로그인을 지웁니다. 다음에 열 때 비밀번호가 필요합니다.', files: ['login-keys.json'] },
  ai: { label: '클리오 AI 로그인과 설정', detail: '이 PC에 저장한 Claude·ChatGPT API 키와 모델·노력 레벨 설정을 지웁니다.', files: ['ai-settings.json'] },
  recovery: { label: '복구 사본과 이전 버전 학습 기록', detail: '이 PC에 자동 저장된 복구 사본과 이전 버전의 로컬 진도·학습 DB를 삭제합니다. 원본 파일에 반영되지 않은 작업도 사라질 수 있습니다.',
    files: ['recovery', 'progress', 'learning.sqlite', 'learning.sqlite-wal', 'learning.sqlite-shm', 'learning.sqlite-journal'] },
  connections: { label: '외부 도구와 대회 DB 설정', detail: '직접 지정한 Java·Eclipse 경로와 ClassTime의 대회 DB 등록 기록을 지웁니다.',
    files: ['java-runtime.json', 'external-ide.json', 'db-registry.json'] },
  cache: { label: '캐시와 진단 로그', detail: '빌드·Java 편집기·격리 실행 캐시와 앱 오류 로그를 비웁니다.',
    files: ['builds', 'jdtls', 'isolated-runtime', 'eclipse-import', 'logs'] },
  runtimes: { label: 'ClassTime에 설치한 실행 환경', detail: '학생용·교사용이 공유하는 Java, Python, C/C++ 및 .NET 사본과 버전 선택을 지웁니다. 다른 ClassTime 창을 먼저 닫아 주세요.' }
};
const resetOptions = Object.entries(groups).map(([id, { label, detail }]) => ({ id, label, detail }));

function resetSelection(id) {
  if (id === 'all') return Object.keys(groups);
  if (typeof id !== 'string' || !Object.hasOwn(groups, id)) throw new Error('지원하지 않는 초기화 항목입니다.');
  return [id];
}

async function applyReset(ids, { userData, clearProfiles, clearRuntimes, clearCache }) {
  const root = await fs.realpath(userData);
  const failures = [];
  for (const id of ids) {
    const { label, files = [] } = groups[id];
    try {
      for (const name of files) {
        const target = path.resolve(root, name);
        if (path.dirname(target) !== root) throw new Error('앱 데이터 폴더 범위를 벗어났습니다.');
        const stat = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (stat) await fs.rm(target, { recursive: stat.isDirectory(), force: true, maxRetries: 3, retryDelay: 100 });
      }
      if (id === 'profiles') await clearProfiles();
      if (id === 'cache') await clearCache();
      if (id === 'runtimes') await clearRuntimes();
    } catch (error) { failures.push({ label, message: error.message }); }
  }
  return failures;
}

async function clearManagedRuntimes(userData) {
  const { defaultStoreRoot } = require('../core/toolchain/manager.cjs');
  const { ToolchainStore } = require('../core/toolchain/store.cjs');
  const { LANGUAGE_INFO } = require('../core/toolchain/catalog.cjs');
  const store = new ToolchainStore(defaultStoreRoot({ fallback: userData }));
  const languages = Object.keys(LANGUAGE_INFO);
  const info = await fs.lstat(store.root).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!info) return;
  const root = await fs.realpath(store.root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('실행 환경 저장소 경로를 확인해 주세요.');
  for (const folder of [...languages, 'locks', 'downloads']) {
    const target = store.dir(folder);
    const resolved = await fs.realpath(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (resolved && path.relative(path.join(root, folder), resolved)) throw new Error('실행 환경 저장소에 외부 폴더 링크가 있습니다.');
  }
  const release = [];
  try {
    await fs.mkdir(store.dir('locks'), { recursive: true });
    for (const language of languages) release.push(await store.lock(language));
    for (const item of await store.list()) {
      const stat = await fs.lstat(item.root);
      if (stat.isSymbolicLink()) throw new Error('실행 환경 저장소에 외부 폴더 링크가 있습니다.');
      await store.remove(item.id);
    }
    await fs.rm(store.dir('active.json'), { force: true });
    const downloads = await fs.readdir(store.dir('downloads'), { withFileTypes: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    for (const file of downloads) {
      if (file.isFile() && /^[a-f0-9]{24}\.zip(?:\.part)?$/i.test(file.name)) await fs.rm(store.dir('downloads', file.name), { force: true });
    }
    await fs.rm(store.dir('install-runtime.log'), { force: true });
  } finally {
    await Promise.all(release.map(unlock => unlock()));
  }
}

module.exports = { resetOptions, resetSelection, applyReset, clearManagedRuntimes };
