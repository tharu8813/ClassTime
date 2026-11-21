// Verification history is only trustworthy together with the environment that produced it:
// the same submission can score differently on another JDK, so the list says which one ran
// and marks every entry that did not run where the newest one did.
export function runtimeSummary(verification) {
  const runtime = verification?.runtime;
  if (!runtime) return '실행 환경 기록 없음';
  const parts = [runtime.javaVersion && runtime.javaVersion !== 'unknown' ? `Java ${runtime.javaVersion}` : 'Java 버전 미상'];
  if (runtime.jdk && runtime.jdk !== 'system') parts.push('지정 JDK');
  if (runtime.isolated === true) parts.push('격리 실행');
  else if (runtime.isolated === false) parts.push('격리 없음');
  if (runtime.platform) parts.push(runtime.platform);
  return parts.join(' · ');
}
// Two runs count as the same environment when the Java version and the isolation match;
// the platform is reported but a submission never moves between machines mid-history.
function environmentKey(verification) {
  const runtime = verification?.runtime || {};
  return JSON.stringify([runtime.javaVersion ?? null, runtime.isolated ?? null, runtime.platform ?? null]);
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
