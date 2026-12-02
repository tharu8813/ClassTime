// Verification history is only trustworthy together with the environment that produced it:
// the same submission can score differently on another JDK, so the list says which one ran
// and marks every entry that did not run where the newest one did.
export function runtimeSummary(verification) {
  const runtime = verification?.runtime;
  if (!runtime) return '실행 환경 기록 없음';
  const labels = { java: 'Java', python: 'Python', csharp: '.NET SDK', c: 'GCC', cpp: 'GCC' };
  const parts = runtime.environments ? [...new Set(runtime.environments.map(item => `${labels[item.language] || 'Java'} ${item.javaVersion || item.version || '버전 미상'}`))]
    : [runtime.javaVersion && runtime.javaVersion !== 'unknown' ? `Java ${runtime.javaVersion}` : 'Java 버전 미상'];
  if (!runtime.environments && runtime.jdk && runtime.jdk !== 'system') parts.push('지정 JDK');
  if (runtime.environmentChanged) parts.push('학생과 실행 환경 다름');
  if (runtime.isolated === true) parts.push('격리 실행');
  else if (runtime.isolated === false) parts.push('격리 없음');
  if (runtime.platform) parts.push(runtime.platform);
  return parts.join(' · ');
}
function environmentKey(verification) {
  const runtime = verification?.runtime || {};
  return JSON.stringify((runtime.environments || [runtime]).map(item =>
    [item.language || 'java', item.javaVersion ?? item.version ?? null, item.toolchainId ?? null, item.isolated ?? null, item.platform ?? null]));
}
export function describeVerifications(history = []) {
  const list = [...history];
  const newest = list[0];
  return list.map(verification => ({
    verification,
    runtimeLabel: runtimeSummary(verification),
    // Only a verification that actually ran can differ: an unavailable one has no environment.
    changed: Boolean(newest && verification !== newest && verification.runtime && newest.runtime
      && environmentKey(verification) !== environmentKey(newest))
  }));
}
