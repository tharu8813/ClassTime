import { api, el, action, labeled, clear, showError, toast, badge } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { describeVerifications, runtimeSummary } from './shared/verification-view.mjs';
import { readIdeSettings } from './shared/ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor } from './shared/editor-style.mjs';
import { formDialog } from './shared/student-auth.mjs';
const SIGNATURE = { signed: ['학생 서명 확인', 'success'], 'key-changed': ['다른 학습 파일에서 만든 제출', 'danger'], unsigned: ['서명 없음(이전 버전)', 'warn'] };
/** A student forgot the password of their .classtime file: open it with this workspace's recovery key. */
async function resetStudentPassword() {
  const opened = await api.invoke('teacher:student-file', { op: 'open' });
  if (!opened) return;
  const { profile } = opened;
  const done = await formDialog({ title: '학생 비밀번호 재설정', icon: 'key', submitLabel: '새 비밀번호로 저장',
    lead: `${profile.grade ? `${profile.grade}학년 ` : ''}${profile.className}반 ${profile.number}번 ${profile.name} · 「${opened.title}」\n새 비밀번호를 정하면 파일의 암호화 키도 바뀌어, 이전 비밀번호와 다른 PC에 저장된 로그인으로는 열 수 없습니다.`,
    groups: [[{ key: 'password', label: '새 비밀번호', type: 'password', autocomplete: 'new-password', maxLength: 128 }, { key: 'confirm', label: '새 비밀번호 확인', type: 'password', autocomplete: 'new-password', maxLength: 128 }]],
    validate: values => values.password.length < 4 ? { field: 'password', message: '비밀번호는 4자 이상이어야 합니다.' } : values.password !== values.confirm ? { field: 'confirm', message: '비밀번호 확인이 다릅니다.' } : null,
    submit: ({ password }) => api.invoke('teacher:student-file', { op: 'reset', password }) });
  if (done) toast(`${done.name} 학생 파일의 비밀번호를 바꿨습니다. 파일을 학생에게 돌려주세요.`, 'success');
}
// Same wording as the CSV export (core/gradebook.cjs exportRows).
const STATUS_LABEL = { verified: '검증 완료', unavailable: '검증 불가', 'pending-approval': '승인 대기', 'pending-verification': '검증 대기', rejected: '등록 거절' };
const statusLabel = status => STATUS_LABEL[status] || status;
let diff = null, models = [];
export function disposeGradebook() { diff?.dispose(); diff = null; models.forEach(m => m.dispose()); models = []; }
export async function renderGradebook(outer, monaco, query = '') {
  disposeGradebook(); const page = el('main', 'results-page gradebook-page'); outer.append(page);
  let data;
  try { data = await api.invoke('teacher:gradebook'); } catch {
    const empty = el('div', 'teacher-empty');
    empty.append(svgIcon('chart', 'illustration-symbol'), el('h1', '', '공식 성적'),
      el('p', 'muted', '워크스페이스 탭에서 교사의 작업 파일을 먼저 열어 주세요.'));
    page.append(empty);
    return;
  }
  const selected = new Set(), top = el('div', 'row-buttons');
  const header = el('header', 'gradebook-header'), heading = el('div');
  heading.append(el('h1', '', '공식 성적'));
  if (data.workspace) heading.append(el('p', 'muted', data.workspace.title));
  header.append(heading, top);
  const metrics = el('dl', 'gradebook-metrics');
  for (const [label, value] of [['승인 학생', data.students.filter(s => s.status === 'approved').length],
    ['승인 대기', data.students.filter(s => s.status === 'pending').length], ['받은 제출', data.records.length]]) {
    const metric = el('div');
    metric.append(el('dt', '', label), el('dd', '', String(value)));
    metrics.append(metric);
  }
  const filter = el('label', 'gradebook-filter');
  const search = el('input', 'field-input');
  search.type = 'search'; search.placeholder = '이름·반·번호로 검색'; search.value = query;
  search.setAttribute('aria-label', '학생 및 제출 검색');
  filter.append(svgIcon('search'), search);
  const noMatches = el('p', 'empty-message muted', '일치하는 학생과 제출이 없습니다.');
  noMatches.setAttribute('role', 'status');
  page.append(header, metrics, filter, noMatches);
  const refresh = async () => { if (!page.isConnected) return; disposeGradebook(); clear(page); page.remove(); await renderGradebook(outer, monaco, search.value); };
  top.append(action('제출 파일 가져오기 · 자동 재채점', async () => {
    const status = el('p', '', '제출 파일을 검사하고 재채점하고 있습니다…'); page.append(status);
    const unsubscribe = api.onVerificationProgress?.(p => { status.textContent = `제출 검증 ${p.completed} / ${p.total}`; });
    try {
      const result = await api.invoke('teacher:import-results');
      if (result) for (const entry of result) if (entry.error) toast(entry.error, 'error');
      await refresh();
    } finally { unsubscribe?.(); status.remove(); }
  }, 'button primary', 'import'), action('학생 비밀번호 재설정', resetStudentPassword, 'button subtle', 'key'), action('새로 고침', refresh, 'button subtle', 'refresh'));
  const exportScope = el('select', 'field-input gradebook-export-scope'); exportScope.setAttribute('aria-label', '성적표 내보내기 범위');
  for (const [value, label] of [['latest', '승인 학생별 최신 제출'], ['all', '전체 제출 이력']]) { const option = el('option', '', label); option.value = value; exportScope.append(option); }
  exportScope.value = 'latest';
  const exportOptions = el('section', 'answer-card'), exportActions = el('div', 'row-buttons');
  exportOptions.append(el('h3', '', '성적표 내보내기'), exportActions);
  exportActions.append(exportScope, action('공식 성적표 CSV 저장', async () => {
    const result = await api.invoke('teacher:export-csv', { scope: exportScope.value });
    if (result) toast(`${result.count}개 기록을 CSV로 저장했습니다.`, 'success');
  }, 'button subtle', 'export'));
  exportOptions.append(el('p', 'small-muted', '학생별 최신 제출은 접수 순서 기준입니다. 미승인·미확정 점수는 비워 둡니다.'));
  page.append(exportOptions);
  const comparisonHost = el('section', 'result-cards'); page.append(comparisonHost);
  const registration = el('section', 'test-card gradebook-register'); registration.append(el('h3', '', '학생 등록'));
  const fields = Object.fromEntries([['name', '이름'], ['grade', '학년'], ['className', '반'], ['number', '번호']].map(([key, label]) => [key, labeled(label)]));
  Object.values(fields).forEach(f => registration.append(f.wrap));
  registration.append(action('학생 등록', async () => {
    await api.invoke('teacher:student-save', Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, f.input.value]))); await refresh();
  }, 'button primary', 'plus')); page.append(registration);
  const students = el('section', 'result-cards gradebook-group');
  students.append(el('h2', '', '학생'));
  const rows = [];
  page.append(students);
  if (!data.students.length) students.append(el('p', 'empty-message muted', '등록된 학생이 없습니다.'));
  else {
    const wrap = el('div', 'gradebook-table-wrap'), table = el('table', 'gradebook-table'), body = el('tbody');
    const head = el('thead'), headRow = el('tr');
    for (const label of ['이름', '학년', '반', '번호', '상태', '']) headRow.append(el('th', '', label));
    head.append(headRow); table.append(head, body); wrap.append(table); students.append(wrap);
    for (const student of data.students) {
      const row = el('tr');
      const status = student.status === 'approved' ? '승인' : student.status === 'rejected' ? '거절' : '승인 대기';
      const statusCell = el('td', '', status);
      if (!student.publicKey) statusCell.append(el('span', 'small-muted', ' · 서명 키 없음'));
      const tools = el('div', 'gradebook-row-actions');
      tools.append(action('정보 수정', async () => {
        const saved = await formDialog({ title: '학생 정보', icon: 'user', submitLabel: '저장',
          groups: [
            [{ key: 'name', label: '이름', value: student.name || '' }],
            [{ key: 'grade', label: '학년', value: student.grade || '', required: false }, { key: 'className', label: '반', value: student.className || '', required: false }, { key: 'number', label: '번호', value: student.number || '', required: false }]
          ],
          submit: values => api.invoke('teacher:student-save', { id: student.id, ...values }) });
        if (saved !== null) await refresh();
      }, 'button subtle compact'));
      tools.append(action('학생 기록 삭제', async () => {
        const result = await api.invoke('teacher:student-delete', { id: student.id });
        if (result) { await refresh(); toast(`학생 기록을 삭제했습니다. 복구용 백업: ${result.backup}`, 'success'); }
      }, 'button danger compact'));
      if (student.status !== 'approved') {
        const targets = el('select', 'field-input'); targets.setAttribute('aria-label', '기존 학생 연결');
        for (const target of [student, ...data.students.filter(s => s.id !== student.id && s.status === 'approved')]) {
          const option = el('option', '', target.id === student.id ? '신규 학생으로 승인' : `${target.className}반 ${target.number}번 ${target.name}에게 연결`); option.value = target.id; targets.append(option);
        }
        tools.append(targets, action('승인 / 연결', async () => { await api.invoke('teacher:approve', { profileId: student.id, targetId: targets.value }); await refresh(); }, 'button primary compact'),
          action('등록 거절', async () => { await api.invoke('teacher:approve', { profileId: student.id, reject: true }); await refresh(); }, 'button danger compact'));
      }
      const actionsCell = el('td'); actionsCell.append(tools);
      row.append(el('td', '', student.name || ''), el('td', '', student.grade || ''), el('td', '', student.className || ''), el('td', '', student.number || ''), statusCell, actionsCell);
      rows.push({ node: row, profile: student });
      body.append(row);
    }
  }
  const approvalHistory = el('section', 'test-card');
  approvalHistory.append(el('h3', '', `학생 승인 처리 이력 (${(data.approvals || []).length})`),
    el('p', 'small-muted', '최근 처리부터 표시합니다. 학생 이름·반·번호는 현재 등록 정보를 기준으로 표시합니다.'));
  const studentLabel = id => {
    const student = data.students.find(item => item.id === id);
    return student ? `${student.className}반 ${student.number}번 ${student.name}` : '학생 정보 없음';
  };
  if (!data.approvals?.length) approvalHistory.append(el('p', 'muted', '아직 승인 처리 이력이 없습니다.'));
  for (const entry of data.approvals || []) {
    const row = el('div', 'answer-card');
    const decision = entry.action === 'reject' ? '등록 거절' : entry.profile_id === entry.target_id ? '신규 학생 승인' : '기존 학생 연결';
    row.append(el('strong', '', decision), el('p', '', studentLabel(entry.profile_id)));
    if (entry.action !== 'reject' && entry.profile_id !== entry.target_id) row.append(el('p', '', `연결 대상: ${studentLabel(entry.target_id)}`));
    const time = el('time', 'small-muted', new Date(entry.created_at).toLocaleString()); time.setAttribute('datetime', entry.created_at); row.append(time);
    row.title = `요청 프로필: ${entry.profile_id} · 대상: ${entry.target_id}`;
    approvalHistory.append(row);
  }
  page.append(approvalHistory);
  const list = el('section', 'result-cards gradebook-group');
  list.append(el('h2', '', '제출 기록'));
  page.append(list);
  if (!data.records.length) list.append(el('p', 'muted', '가져온 제출이 없습니다. 제출 파일을 가져오면 공식 점수와 코드 비교를 확인할 수 있습니다.'));
  for (const record of data.records) {
    const card = el('article', 'result-card'), summary = el('header', 'result-summary');
    summary.append(el('strong', '', `${record.profile.name} · 제출 ${record.sequence}`),
      el('span', '', record.studentId && record.score !== null ? `공식 ${record.score}점` : '점수 미확정'),
      badge(statusLabel(record.status), record.status === 'verified' ? 'success' : record.status === 'rejected' ? 'danger' : 'warn'),
      badge(...(SIGNATURE[record.signature] || SIGNATURE.unsigned)),
      el('span', 'muted', new Date(record.receivedAt).toLocaleString()));
    card.append(summary);
    const compare = labeled('코드 비교 대상으로 선택'); compare.input.type = 'checkbox'; compare.input.addEventListener('change', () => { if (compare.input.checked) selected.add(record.id); else selected.delete(record.id); }); card.append(compare.wrap);
    card.append(action('배포 당시 기준 재채점', async () => { await api.invoke('teacher:regrade', { id: record.id }); await refresh(); }, 'button subtle'),
      action('현재 문제 기준으로 재채점', async () => { await api.invoke('teacher:regrade', { id: record.id, currentCriteria: true }); await refresh(); }, 'button subtle'),
      action('검증 이력', async () => {
        const history = await api.invoke('teacher:verification-history', { id: record.id }), host = el('div', 'result-cards');
        for (const { verification, runtimeLabel, changed } of describeVerifications(history)) {
          const entry = el('details', 'answer-card');
          const summaryRow = el('summary', '', `${new Date(verification.createdAt).toLocaleString()} · ${statusLabel(verification.status)} · ${verification.score ?? '검증 불가'}점`);
          summaryRow.append(el('span', 'small-muted', ` ${runtimeLabel}`));
          // A score produced on a different JDK is not comparable, so say so instead of hiding it.
          if (changed) summaryRow.append(badge('실행 환경 다름', 'warn'));
          entry.append(summaryRow, el('pre', 'code-preview', JSON.stringify(verification, null, 2)));
          host.append(entry);
        }
        card.append(host);
      }, 'button subtle'));
    card.append(action('제출 기록 삭제', async () => {
      const result = await api.invoke('teacher:submission-delete', { id: record.id });
      if (result) { await refresh(); toast(`제출 기록을 삭제했습니다. 복구용 백업: ${result.backup}`, 'success'); }
    }, 'button danger'));
    rows.push({ node: card, profile: data.students.find(student => student.id === record.studentId) || record.profile,
      label: record.profile.name });
    list.append(card);
  }
  function filterRows() {
    const words = search.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    let found = false;
    for (const { node, profile, label = '' } of rows) {
      const terms = `${profile.name} ${label} ${profile.className || ''}반 ${profile.number || ''}번`.toLocaleLowerCase();
      node.hidden = !words.every(word => terms.includes(word));
      found ||= !node.hidden;
    }
    noMatches.hidden = !words.length || found;
  }
  search.addEventListener('input', filterRows);
  filterRows();
  let comparing = false;
  top.append(action('선택한 두 제출 코드 비교', async () => {
    if (comparing) return;
    if (selected.size !== 2) throw new Error('같은 학생의 제출 두 개를 선택하세요.');
    comparing = true;
    try {
      const [first, second] = [...selected], comparison = await api.invoke('teacher:compare', { first, second });
      if (!page.isConnected) return;
      const { files, before, after, scoreChange } = comparison;
      disposeGradebook(); clear(comparisonHost);
      const section = el('section', 'result-cards'); comparisonHost.append(section);
      section.append(el('h3', '', `제출 ${before.sequence} → 제출 ${after.sequence} · 코드와 공식 점수 비교`),
        el('p', 'small-muted', '교사가 파일을 가져온 순서로 이전·이후를 정합니다. 왼쪽은 이전, 오른쪽은 이후 제출입니다.'));
      for (const [label, item] of [['이전', before], ['이후', after]]) {
        section.append(el('p', '', `${label} 제출 ${item.sequence} · ${item.score === null ? '공식 점수 미확정' : `공식 ${item.score}점`}`),
          el('p', 'small-muted', runtimeSummary(item)));
        if (item.score !== null && item.status !== 'verified') section.append(el('p', 'warning-note', `${label} 제출은 최근 검증을 완료하지 못해 이전 공식 점수를 유지하고 있습니다.`));
      }
      const change = el('p', scoreChange.notice ? 'warning-note' : 'notification', scoreChange.notice || `점수 변화: ${scoreChange.delta > 0 ? '+' : ''}${scoreChange.delta}점`);
      change.setAttribute('role', 'status'); section.append(change);
      section.append(action('비교 닫기', () => { disposeGradebook(); clear(comparisonHost); }, 'button subtle'));
      if (!files.length) { section.append(el('p', 'muted', '비교할 소스 파일이 없습니다.')); return; }
      const selector = el('select', 'field-input'); selector.setAttribute('aria-label', '비교 파일');
      for (let i = 0; i < files.length; i++) {
        const file = files[i], renamed = file.beforePath && file.afterPath && file.beforePath !== file.afterPath;
        const label = renamed ? `${file.beforePath} → ${file.afterPath} (이름 변경)` : file.path;
        const option = el('option', '', label + (file.before === null ? ' (추가)' : file.after === null ? ' (삭제)' : ''));
        option.value = String(i); selector.append(option);
      }
      const host = el('div', 'diff-host'); section.append(selector, host);
      const settings = readIdeSettings(), look = editorOptionsFor(settings, 'java');
      diff = monaco.editor.createDiffEditor(host, { theme: applySyntaxTheme(monaco, settings), readOnly: true, automaticLayout: true, renderSideBySide: true,
        fontSize: look.fontSize, fontFamily: look.fontFamily, fontLigatures: look.fontLigatures, lineHeight: look.lineHeight });
      const display = () => {
        const file = files[Number(selector.value) || 0], previous = models;
        models = [monaco.editor.createModel(file.before || '', 'java'), monaco.editor.createModel(file.after || '', 'java')];
        diff.setModel({ original: models[0], modified: models[1] }); previous.forEach(model => model.dispose());
      };
      selector.addEventListener('change', display); if (files.length) display();
      section.scrollIntoView?.({ block: 'nearest' });
    } finally { comparing = false; }
  }, 'button subtle'));
}
