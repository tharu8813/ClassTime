import { api, el, action, labeled, clear, showError, toast, badge } from './shared/dom.mjs';
import { describeVerifications } from './shared/verification-view.mjs';
import { readIdeSettings } from './shared/ide-settings.mjs';
let diff = null, models = [];
export function disposeGradebook() { diff?.dispose(); diff = null; models.forEach(m => m.dispose()); models = []; }
export async function renderGradebook(outer, monaco) {
  disposeGradebook(); const page = el('main', 'results-page'); outer.append(page);
  let data;
  try { data = await api.invoke('teacher:gradebook'); } catch { page.append(el('p', '', '워크스페이스 탭에서 교사의 작업 파일을 먼저 열어 주세요.')); return; }
  const selected = new Set(), top = el('div', 'row-buttons');
  page.append(el('h2', '', '학생 승인 · 공식 성적'), el('p', 'muted', '파일을 받은 순서로 제출 이력을 표시합니다. 공식 점수는 교사 테스트로 검증한 결과이며 승인 전에는 성적을 확정하지 않습니다.'), top);
  const refresh = async () => { if (!page.isConnected) return; disposeGradebook(); clear(page); page.remove(); await renderGradebook(outer, monaco); };
  top.append(action('제출 파일 가져오기 · 자동 재채점', async () => {
    const status = el('p', '', '제출 파일을 검사하고 재채점하고 있습니다…'); page.append(status);
    const unsubscribe = api.onVerificationProgress?.(p => { status.textContent = `제출 검증 ${p.completed} / ${p.total}`; });
    try {
      const result = await api.invoke('teacher:import-results');
      if (result) for (const entry of result) if (entry.error) toast(entry.error, 'error');
      await refresh();
    } finally { unsubscribe?.(); status.remove(); }
  }, 'button primary'), action('새로 고침', refresh, 'button subtle'));
  const registration = el('details', 'test-card'); registration.append(el('summary', '', '학생 등록'));
  const fields = Object.fromEntries([['name', '이름'], ['className', '반'], ['number', '번호']].map(([key, label]) => [key, labeled(label)]));
  Object.values(fields).forEach(f => registration.append(f.wrap));
  registration.append(action('학생 등록', async () => {
    await api.invoke('teacher:student-save', Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, f.input.value]))); await refresh();
  }, 'button primary')); page.append(registration);
  for (const student of data.students) {
    const section = el('details', 'result-card'); section.append(el('summary', '', `${student.className}반 ${student.number}번 ${student.name} · ${student.status === 'approved' ? '승인' : student.status === 'rejected' ? '거절' : '승인 대기'}`));
    const edits = Object.fromEntries([['name', '이름'], ['className', '반'], ['number', '번호']].map(([key, title]) => [key, labeled(title, student[key])]));
    Object.values(edits).forEach(f => section.append(f.wrap));
    section.append(action('학생 정보 저장', async () => { await api.invoke('teacher:student-save', { id: student.id, ...Object.fromEntries(Object.entries(edits).map(([key, f]) => [key, f.input.value])) }); await refresh(); }, 'button subtle'));
    if (student.status !== 'approved') {
      const targets = el('select', 'field-input'); targets.setAttribute('aria-label', '기존 학생 연결');
      for (const target of [student, ...data.students.filter(s => s.id !== student.id && s.status === 'approved')]) {
        const option = el('option', '', target.id === student.id ? '신규 학생으로 승인' : `${target.className}반 ${target.number}번 ${target.name}에게 연결`); option.value = target.id; targets.append(option);
      }
      section.append(targets, action('승인 / 연결', async () => { await api.invoke('teacher:approve', { profileId: student.id, targetId: targets.value }); await refresh(); }, 'button primary'),
        action('등록 거절', async () => { await api.invoke('teacher:approve', { profileId: student.id, reject: true }); await refresh(); }, 'button danger'));
    }
    page.append(section);
  }
  const list = el('section', 'result-cards'); page.append(list);
  for (const record of data.records) {
    const card = el('details', 'result-card'), summary = el('summary', 'result-summary');
    summary.append(el('strong', '', `${record.profile.name} · 제출 ${record.sequence}`), el('span', '', record.studentId && record.score !== null ? `공식 ${record.score}점 · ${record.status}` : `미확정 · ${record.status}`), el('span', 'muted', new Date(record.receivedAt).toLocaleString()));
    card.append(summary);
    const compare = labeled('코드 비교 대상으로 선택'); compare.input.type = 'checkbox'; compare.input.addEventListener('change', () => { if (compare.input.checked) selected.add(record.id); else selected.delete(record.id); }); card.append(compare.wrap);
    card.append(action('배포 당시 기준 재채점', async () => { await api.invoke('teacher:regrade', { id: record.id }); await refresh(); }, 'button subtle'),
      action('현재 문제 기준으로 재채점', async () => { await api.invoke('teacher:regrade', { id: record.id, currentCriteria: true }); await refresh(); }, 'button subtle'),
      action('검증 이력', async () => {
        const history = await api.invoke('teacher:verification-history', { id: record.id }), host = el('div', 'result-cards');
        for (const { verification, runtimeLabel, changed } of describeVerifications(history)) {
          const entry = el('details', 'answer-card');
          const summaryRow = el('summary', '', `${new Date(verification.createdAt).toLocaleString()} · ${verification.status} · ${verification.score ?? '검증 불가'}점`);
          summaryRow.append(el('span', 'small-muted', ` ${runtimeLabel}`));
          // A score produced on a different JDK is not comparable, so say so instead of hiding it.
          if (changed) summaryRow.append(badge('실행 환경 다름', 'warn'));
          entry.append(summaryRow, el('pre', 'code-preview', JSON.stringify(verification, null, 2)));
          host.append(entry);
        }
        card.append(host);
      }, 'button subtle'));
    list.append(card);
  }
  top.append(action('선택한 두 제출 코드 비교', async () => {
    if (selected.size !== 2) throw new Error('같은 학생의 제출 두 개를 선택하세요.');
    const [first, second] = [...selected], files = await api.invoke('teacher:compare', { first, second });
    disposeGradebook(); const section = el('section', 'result-cards'); page.append(section);
    const selector = el('select', 'field-input'); selector.setAttribute('aria-label', '비교 파일');
    for (let i = 0; i < files.length; i++) { const option = el('option', '', files[i].path + (files[i].before === null ? ' (추가)' : files[i].after === null ? ' (삭제)' : '')); option.value = String(i); selector.append(option); }
    const host = el('div', 'diff-host'); section.append(selector, host);
    diff = monaco.editor.createDiffEditor(host, { theme: readIdeSettings().theme, readOnly: true, automaticLayout: true, renderSideBySide: true });
    const display = () => {
      models.forEach(m => m.dispose()); const file = files[Number(selector.value) || 0];
      models = [monaco.editor.createModel(file.before || '', 'java'), monaco.editor.createModel(file.after || '', 'java')]; diff.setModel({ original: models[0], modified: models[1] });
    };
    selector.addEventListener('change', display); if (files.length) display();
  }, 'button subtle'));
}
