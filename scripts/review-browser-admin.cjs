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
    setStage('admin-denial-login');
    await login(account);
    setStage('admin-denial-issue');
    await run("document.getElementById('issue-code').click()");
    await ready(`document.getElementById('action-status').textContent === '관리 권한 또는 추가 인증을 확인하세요.' &&
      document.getElementById('applications-panel').hidden && document.getElementById('verify-form').hidden`);
    setStage('admin-denial-logout');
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

  await run("document.getElementById('restore-refresh').click()");
  await ready("!document.getElementById('restore-panel').hidden && document.getElementById('restore-rows').textContent.includes('없습니다')");
  const filter = async (query,status='') => {
    await run(`(() => {
      document.getElementById('teacher-query').value = ${JSON.stringify(query)};
      document.getElementById('teacher-status').value = ${JSON.stringify(status)};
      document.getElementById('directory-search').requestSubmit();
    })()`);
    await ready("!document.getElementById('refresh-button').disabled");
  };
  const open = async name => {
    const findRow = `[...document.querySelectorAll('#applications-list .ops-card-sub')].find(row => row.querySelector('strong').textContent === ${JSON.stringify(name)})`;
    await ready(`Boolean(${findRow})`);
    await run(`(${findRow}).querySelector('button').click()`);
    await ready(`document.getElementById('teacher-details').textContent.includes(${JSON.stringify(name)}) &&
      document.activeElement.id === 'teacher-detail-title'`);
  };
  const clickAction = label => run(`[...document.querySelectorAll('#teacher-actions button')]
    .find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  const change = async label => {
    await clickAction(label);
    await ready("document.getElementById('confirm-action').open && document.activeElement.value === 'cancel'");
    await run("document.querySelector('#confirm-action [value=apply]').click()");
    await ready(`document.getElementById('action-status').textContent.includes(${JSON.stringify(label+' 작업을 완료했습니다.')})`);
  };

  setStage('admin-pagination');
  await filter('Synthetic browser page','pending');
  await ready("document.querySelectorAll('#applications-list .ops-card-sub').length === 20 && !document.getElementById('next-page').disabled");
  await run("document.getElementById('next-page').click()");
  await ready("document.querySelectorAll('#applications-list .ops-card-sub').length === 1 && !document.getElementById('previous-page').disabled");
  await run("document.getElementById('previous-page').click()");
  await ready("document.querySelectorAll('#applications-list .ops-card-sub').length === 20");

  setStage('admin-decisions');
  const approval='Synthetic browser approval';
  await filter(approval,'pending');
  await open(approval);
  await clickAction('승인');
  await ready("document.getElementById('confirm-action').open && document.activeElement.value === 'cancel'");
  await run("document.querySelector('#confirm-action [value=cancel]').click()");
  await ready("!document.getElementById('confirm-action').open");
  await change('승인');
  mark('REVIEW_ADMIN_APPROVED');
  assert.equal((await lines.next()).value,'approval-observed');
  for(const [status,label] of [['active','권한 정지'],['suspended','권한 복구'],['active','권한 철회']]){
    await filter(approval,status);
    await open(approval);
    await change(label);
  }
  await filter(approval,'revoked');
  await open(approval);
  assert.equal(await run(`document.querySelectorAll('#teacher-actions button').length === 0 &&
    document.querySelectorAll('#teacher-audit li').length === 4 &&
    document.getElementById('teacher-audit').textContent.includes('권한 복구')`),true);
  const rejection='Synthetic browser rejection';
  await filter(rejection,'pending');
  await open(rejection);
  await change('거절');
  await filter(rejection,'rejected');
  await open(rejection);
  assert.equal(await run("document.getElementById('teacher-audit').textContent.includes('신청 거절')"),true);
  mark('REVIEW_ADMIN_DECISIONS');
  assert.equal((await lines.next()).value, 'expired-proof');
  await run("document.getElementById('refresh-button').click()");
  await ready(`document.getElementById('action-status').textContent === '관리 권한 또는 추가 인증을 확인하세요.' &&
    document.getElementById('applications-panel').hidden`);

  setStage('admin-logout');
  await logout();
};
