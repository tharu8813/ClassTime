'use strict';

const assert = require('node:assert/strict');

module.exports = async function reviewAdmin({ win, origin, input, lines, until, mark, setStage }) {
  const run = script => win.webContents.executeJavaScript(script);
  const ready = expression => until(win, expression);
  const nextCode = async () => {
    const code = (await lines.next()).value;
    if (!/^\d{6}$/.test(code ?? '')) throw Error('Fixture code missing');
    return code;
  };
  const login = async ({ email, password }) => {
    if (!email.endsWith('@example.invalid')) throw Error('Invalid fixture account');
    await ready("!document.getElementById('login-button').disabled");
    await run(`(() => {
      document.getElementById('login-email').value = ${JSON.stringify(email)};
      document.getElementById('login-password').value = ${JSON.stringify(password)};
      document.getElementById('login-form').requestSubmit();
    })()`);
    await ready("!document.getElementById('logout-button').hidden && !document.getElementById('issue-code').disabled");
    assert.equal(await run("document.getElementById('login-password').value === '' && document.getElementById('applications-panel').hidden"), true);
  };
  const logout = async () => {
    await run("document.getElementById('logout-button').click()");
    await ready("!document.getElementById('login-button').disabled");
    assert.equal(await run(`document.getElementById('applications-panel').hidden &&
      document.getElementById('verify-code').value === '' &&
      localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === ''`), true);
  };
  const issue = async () => {
    await run("document.getElementById('issue-code').click()");
    await ready("!document.getElementById('verify-form').hidden && !document.getElementById('verify-button').disabled");
  };
  const verify = async code => {
    await run(`(() => {
      document.getElementById('verify-code').value = ${JSON.stringify(code)};
      document.getElementById('verify-form').requestSubmit();
    })()`);
  };
  const failedVerification = () => ready(`document.getElementById('action-status').textContent === '코드가 일치하지 않습니다.' &&
    document.getElementById('applications-panel').hidden && document.getElementById('verify-code').value === ''`);

  setStage('admin-load');
  await win.loadURL(origin + '/admin/teacher-local/');
  setStage('admin-denial');
  for (const account of input.denied) {
    await login(account);
    await run("document.getElementById('issue-code').click()");
    await ready(`document.getElementById('action-status').textContent === '관리 권한 또는 추가 인증을 확인하세요.' &&
      document.getElementById('applications-panel').hidden && document.getElementById('verify-form').hidden`);
    await logout();
  }

  setStage('admin-proof');
  await login(input);
  await issue();
  mark('REVIEW_ADMIN_EXPIRE_CODE');
  await verify(await nextCode());
  await failedVerification();
  mark('REVIEW_ADMIN_CODE_REJECTED');

  await issue();
  const code = await nextCode();
  await verify(code === '000000' ? '000001' : '000000');
  await failedVerification();
  await verify(code);
  await ready("!document.getElementById('applications-panel').hidden && !document.getElementById('refresh-button').disabled");
  assert.equal(await run(`document.getElementById('verify-form').hidden && document.getElementById('verify-code').value === '' &&
    localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === ''`), true);

  setStage('admin-decisions');
  // Accept the real page's confirmation dialog in this synthetic review.
  await run('void (window.confirm = () => true)');
  for (const [name, label] of [['Synthetic browser approval', '승인'], ['Synthetic browser rejection', '거절']]) {
    const findRow = `[...document.querySelectorAll('#applications-list .ops-card-sub')].find(row => row.querySelector('strong').textContent === ${JSON.stringify(name)})`;
    await ready(`Boolean(${findRow})`);
    await run(`(${findRow}).querySelectorAll('button')[${label === '승인' ? 0 : 1}].click()`);
    await ready(`!document.getElementById('refresh-button').disabled && !(${findRow})`);
  }
  mark('REVIEW_ADMIN_DECISIONS');
  assert.equal((await lines.next()).value, 'expired-proof');
  await run("document.getElementById('refresh-button').click()");
  await ready(`document.getElementById('action-status').textContent === '관리 권한 또는 추가 인증을 확인하세요.' &&
    document.getElementById('applications-panel').hidden`);

  setStage('admin-logout');
  await logout();
};
