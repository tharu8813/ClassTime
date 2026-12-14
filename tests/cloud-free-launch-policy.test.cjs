'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.isConnected = true;
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.inert = false;
    this.className = '';
    const classes = new Set();
    this.classList = {
      add: (...names) => { for (const n of names) if (n) classes.add(n); this.className = [...classes].join(' '); },
      remove: (...names) => { for (const n of names) classes.delete(n); this.className = [...classes].join(' '); },
      toggle: (n, on) => { const next = on === undefined ? !classes.has(n) : !!on; if (next) classes.add(n); else classes.delete(n); this.className = [...classes].join(' '); return next; },
      contains: n => classes.has(n)
    };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (!node || typeof node === 'string') continue;
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node);
      node.parentElement = this;
      this.children.push(node);
      if (this.tag === 'select' && !this.value && node.tag === 'option' && node.value) this.value = node.value;
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  get firstChild() { return this.children[0] || null; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  select() {}
  remove() {
    this.isConnected = false;
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this);
  }
  all(pred) { return [...(pred(this) ? [this] : []), ...this.children.flatMap(c => c.all(pred))]; }
  find(pred) { return this.all(pred)[0]; }
  text() { return [this.textContent, ...this.children.map(c => c.text())].join(' '); }
}

function installDom(t, invoke) {
  const original = { window: global.window, document: global.document, confirm: global.confirm };
  const savedTimeout = global.setTimeout;
  t.after(() => { Object.assign(global, original); global.setTimeout = savedTimeout; });
  global.setTimeout = (fn, ms) => { const timer = savedTimeout(fn, ms); timer.unref?.(); return timer; };

  const cloudListeners = [];
  const wsListeners = [];
  const body = new Element('body');
  const doc = {
    body,
    documentElement: new Element('html'),
    activeElement: null,
    createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    getElementById: () => body
  };
  global.document = doc;
  global.confirm = () => true;
  global.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    close: () => {},
    classTime: {
      invoke,
      onCloudChange: cb => { cloudListeners.push(cb); return () => { const i = cloudListeners.indexOf(cb); if (i >= 0) cloudListeners.splice(i, 1); }; },
      onCloudWorkspaceChange: cb => { wsListeners.push(cb); return () => { const i = wsListeners.indexOf(cb); if (i >= 0) wsListeners.splice(i, 1); }; }
    }
  };
  return { body, doc };
}

test('computeQuotaSummary handles free_open_launch mode and standard mode consistently', async () => {
  const { computeQuotaSummary } = await import('../src/shared/cloud-workspace-client.mjs');

  const freeLaunch = computeQuotaSummary(
    {
      serviceMode: 'free_open_launch',
      planCode: 'free',
      accessState: 'free',
      canWrite: true,
      launchNotice: '무료 교육 안내 문구',
      limits: {
        storageBytes: 200_000_000,
        maxWorkspaceStorageBytes: 50_000_000,
        maxFileBytes: 10_000_000,
        maxPublishedWorkspaces: 5,
        maxStudentsPerWorkspace: 40,
        maxWorkspaces: null
      }
    },
    { usedBytes: 100_000_000 }
  );

  assert.equal(freeLaunch.isFreeLaunch, true);
  assert.equal(freeLaunch.serviceMode, 'free_open_launch');
  assert.equal(freeLaunch.planLabel, '무료 교육');
  assert.equal(freeLaunch.accessLabel, '무료 교육 정책 적용');
  assert.equal(freeLaunch.isShared, false);
  assert.equal(freeLaunch.upgradeComingSoon, false);
  assert.equal(freeLaunch.limitBytes, 200_000_000);
  assert.equal(freeLaunch.maxWorkspaceStorageBytes, 50_000_000);
  assert.equal(freeLaunch.maxFileBytes, 10_000_000);
  assert.equal(freeLaunch.maxPublishedWorkspaces, 5);
  assert.equal(freeLaunch.maxStudentsPerWorkspace, 40);
  assert.equal(freeLaunch.percent, 50);

  const standardPro = computeQuotaSummary(
    { serviceMode: 'standard', planCode: 'pro', accessState: 'active' },
    { usedBytes: 9 * 1024 ** 3 }
  );
  assert.equal(standardPro.isFreeLaunch, false);
  assert.equal(standardPro.planLabel, 'Pro');
  assert.equal(standardPro.upgradeComingSoon, true);
});

test('renderStorageQuotaCard hides subscription/upgrade/org UI in free_open_launch mode', async (t) => {
  const { doc } = installDom(t, async () => ({ ok: true }));
  const { computeQuotaSummary } = await import('../src/shared/cloud-workspace-client.mjs');
  const { renderStorageQuotaCard } = await import('../src/shared/cloud-workspace-ui.mjs');

  const host = doc.createElement('div');
  const summary = computeQuotaSummary(
    {
      serviceMode: 'free_open_launch',
      planCode: 'free',
      accessState: 'free',
      canWrite: true,
      launchNotice: '무료 교육 정책 공지입니다.',
      limits: {
        storageBytes: 200_000_000,
        maxWorkspaceStorageBytes: 50_000_000,
        maxFileBytes: 10_000_000,
        maxPublishedWorkspaces: 5,
        maxStudentsPerWorkspace: 40
      }
    },
    { usedBytes: 200_000_000 }
  );

  renderStorageQuotaCard(host, summary, { compact: false });
  const text = host.text();

  assert.ok(text.includes('저장 공간'));
  assert.equal(text.includes('결제'), false, 'no billing wording in private classroom use');
  assert.ok(text.includes('동시 게시 5개'));
  assert.ok(text.includes('수업당 학생 40명'));
  assert.ok(text.includes('무료 교육 정책 공지입니다.'));
  assert.ok(text.includes('로컬 편집(.classtime/.classworkspace)과 오프라인 저장은 한도 없이'));

  assert.equal(text.includes('플랜 업그레이드'), false);
  assert.equal(text.includes('Pro 플랜'), false);
  assert.equal(text.includes('Education 플랜'), false);
  assert.equal(text.includes('기관 공유 50 GB'), false);
});

test('renderCloudAccount shows free-launch notice for student and teacher without billing/org controls', async (t) => {
  for (const role of ['teacher', 'student']) {
    const { doc } = installDom(t, async (channel) => {
      if (channel === 'cloud:auth-state') {
        return {
          configured: true,
          webConfigured: true,
          signedIn: true,
          verified: true,
          email: `${role}@example.com`,
          displayName: role === 'teacher' ? '교사' : '학생',
          profileStatus: 'loaded',
          roles: [role],
          remembered: true,
          rememberAvailable: true
        };
      }
      if (channel === 'cloud:status') return { connectivity: 'online' };
      if (channel === 'cloud:entitlements') {
        return {
          ok: true,
          entitlements: {
            serviceMode: 'free_open_launch',
            planCode: 'free',
            accessState: 'free',
            canWrite: true,
            launchNotice: '비공개 교육 운영을 목표로 안정화 중입니다.',
            features: ['grading.hidden_tests'],
            limits: { storageBytes: 200_000_000, maxPublishedWorkspaces: 5, maxStudentsPerWorkspace: 40 }
          }
        };
      }
      if (channel === 'cloud:workspace-quota') {
        return { ok: true, usage: { usedBytes: 10_000_000, limitBytes: 200_000_000 } };
      }
      return { ok: true };
    });

    const host = doc.createElement('div');
    doc.body.append(host);

    const { renderCloudAccount } = await import('../src/shared/cloud-account.mjs');
    const dispose = renderCloudAccount(host, { role });
    await flush();

    const text = host.text();
    assert.ok(text.includes('비공개 교육 운영을 목표로 안정화 중입니다.'));
    assert.equal(text.includes('플랜 업그레이드'), false);
    assert.equal(text.includes('구독'), false);
    assert.equal(text.includes('결제 수단'), false);
    assert.equal(text.includes('기관 관리'), false);
    dispose();
  }
});
