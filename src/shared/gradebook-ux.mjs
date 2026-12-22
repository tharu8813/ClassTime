// Presentation-only helpers. The authoritative eligibility and scores come from the teacher IPC.
export function searchKey(profile, label = '') {
  return `${profile.name || ''} ${label} ${profile.grade || ''}학년 ${profile.className || ''}반 ${profile.number || ''}번`.toLocaleLowerCase();
}
export function searchWords(query) {
  return String(query || '').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
}
export function recordMatchesScope(record, scope) {
  return !scope || record.studentId === scope;
}
export function clampPage(page, count, size) {
  return Math.max(0, Math.min(Number.isInteger(page) ? page : 0, Math.max(0, Math.ceil(count / size) - 1)));
}
/** Which student and problem is being graded now, after a count such as "제출 1/30건": '' between submissions. */
export function gradingStep({ student, problem } = {}) {
  return problem ? ` · ${student ? `${student} ` : ''}${problem.index}/${problem.total}번째 문제 채점 중` : '';
}
/** Everything that can be graded was graded; only 추후 채점 problems are left. Not a failure and not worth retrying as is. */
export function awaitsDeferred({ status, scoreBreakdown } = {}) {
  return status === 'pending-verification' && scoreBreakdown?.deferred > 0 && !scoreBreakdown.unavailable;
}
export function gradebookImportReport(entries) {
  const result = { kind: 'import', added: 0, duplicate: 0, verified: 0, deferred: 0, pending: 0, failed: 0, details: [] };
  // Thirty files from one folder: the file name tells them apart, the folder path only makes the line long.
  const name = entry => String(entry.filename || '').split(/[\\/]/).pop() || '파일';
  for (const entry of entries) {
    if (entry.error) {
      result.failed++;
      result.details.push(`${name(entry)}: ${entry.error}`);
    } else if (entry.duplicate) result.duplicate++;
    else if (entry.id) {
      result.added++;
      if (entry.verificationStatus === 'verified') result.verified++;
      else if (awaitsDeferred({ status: entry.verificationStatus, scoreBreakdown: entry.scoreBreakdown })) result.deferred++;
      else result.pending++;
      if (entry.verificationError) result.details.push(`${name(entry)}: 등록 완료 · 재채점 필요: ${entry.verificationError}`);
      // Registered but not counted: easy to miss at the deadline unless it is said here.
      if (entry.signature === 'key-changed') result.details.push(`${name(entry)}: 등록된 서명 키와 다른 학습 파일에서 만든 제출이라 공식 성적에 반영되지 않습니다. 학생을 확인한 뒤 학생 관리의 [서명 키 재등록]을 사용하세요.`);
      if (entry.linkedStudent) result.details.push(`${name(entry)}: 직접 등록해 둔 같은 이름·반·번호의 학생에 연결했습니다.`);
    }
    if (entry.warning) result.details.push(entry.warning);
  }
  return result;
}
export function operationSummary(report) {
  if (report.unknown) return '가져오기 결과 미확인 · 새로 고쳐 등록 여부를 확인하세요.';
  if (report.kind === 'import') return `등록 ${report.added}건 · 중복(기존 기록 유지) ${report.duplicate}건 · 검증 완료 ${report.verified}건${report.deferred ? ` · 추후 채점만 남음 ${report.deferred}건` : ''} · 검증 미완료 ${report.pending}건 · 등록 실패 ${report.failed}건`;
  return `검증 완료 ${report.verified}건 · 검증 미완료 ${report.unavailable}건 · 요청 실패 ${report.failed}건 · 결과 미확인 ${report.remaining}건`;
}
export function scorePresentation(record) {
  if (!Number.isFinite(record?.score)) return '점수 미확정';
  if (record.scoreEligible === false) return '채점 결과(성적 미반영)';
  if (record.status !== 'verified') return '이전 점수(최근 검증 미완료)';
  return record.official === true ? '공식 점수' : record.official === false ? '이전 제출 점수' : '채점 점수(반영 여부 미확인)';
}
export function checkCaseLabel(detail) {
  if (detail.passed) return '통과';
  if (detail.stage === 'compile') return '빌드 실패';
  if (detail.canceled) return '실행 중지';
  if (detail.timedOut) return '시간 초과';
  if (detail.memoryLimited) return '메모리 초과';
  if (detail.overflow) return '출력 한도 초과';
  if (Number.isFinite(detail.exitCode) && detail.exitCode !== 0) return '실행 오류';
  return '미통과';
}

/** Display-only aggregation of recorded problem states. No missing result is a zero or a wrong answer. */
export function problemStatistics(results, expectedCount) {
  const counts = { correct: 0, wrong: 0, unattempted: 0, deferred: 0, error: 0, unknown: 0 };
  let scoreCount = 0, scoreSum = 0;
  for (const result of results) {
    const key = Object.hasOwn(counts, result.state) ? result.state : 'unknown';
    counts[key]++;
    if (Number.isFinite(result.score)) { scoreCount++; scoreSum += result.score; }
  }
  return { ...counts, recorded: results.length, missing: Math.max(0, expectedCount - results.length),
    attempted: results.length - counts.unattempted,
    accuracy: results.length ? Math.round(100 * counts.correct / results.length) : null,
    average: scoreCount ? Math.round(10 * scoreSum / scoreCount) / 10 : null, scoreCount };
}
/** Keep the authoritative official selection and stored score separate from receipt/verification. */
export function studentGradeStatus(latest, received) {
  if (!received) return '미제출';
  if (!latest) return '성적 반영 대상 없음';
  if (awaitsDeferred(latest)) return '추후 채점 남음';
  if (latest.status === 'pending-verification') return Number.isFinite(latest.score) ? '검증 대기 · 이전 점수 유지' : '검증 대기';
  if (latest.status === 'unavailable') return Number.isFinite(latest.score) ? '검증 불가 · 이전 점수 유지' : '검증 불가';
  return Number.isFinite(latest.score) ? '점수 확정' : '점수 미확정';
}

/** Reuse only overlapping read requests, never retain a stale official-grade snapshot. */
export function createReviewLoader(invoke) {
  let inFlightBook = null;
  return async id => {
    if (!inFlightBook) {
      const pending = Promise.resolve().then(() => invoke('teacher:gradebook'));
      inFlightBook = pending;
      const release = () => { if (inFlightBook === pending) inFlightBook = null; };
      pending.then(release, release);
    }
    const [detail, book] = await Promise.all([invoke('teacher:submission-detail', { id }), inFlightBook]);
    const mine = book.records.find(record => record.id === id);
    return { detail, mine, history: mine ? book.records.filter(record => record.studentId === mine.studentId) : [] };
  };
}
export function gradebookLoadMessage(error) {
  return String(error?.message || error || '').includes('워크스페이스를 먼저 열어 주세요')
    ? '워크스페이스 탭에서 교사의 작업 파일을 먼저 열어 주세요.'
    : '성적 데이터를 불러오지 못했습니다. 작업 파일이 열려 있는지 확인하고 다시 시도하세요.';
}
