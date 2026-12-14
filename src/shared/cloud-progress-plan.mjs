// Decide what the student app does with each item of cloud:learning-sync-progress.
// - conflicts: both sides changed (or a recorded conflict) -> the student chooses.
// - fastForward: only the cloud is newer and this PC has no unsaved change -> apply the cloud
//   draft (the main process backs up the local snapshot first). An edit made while the
//   progress request was in flight turns the item back into a conflict.
// - recover: only this PC changed -> upload again.
export function planCloudProgress(items, { editedSince = new Set(), knownConflicts = new Set() } = {}) {
  const conflicts = [];
  const fastForward = [];
  const recover = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item?.problemId) continue;
    if (item.hasConflict || knownConflicts.has(item.problemId)) conflicts.push(item);
    else if (item.remoteNewer) (editedSince.has(item.problemId) ? conflicts : fastForward).push(item);
    else if (item.needsUpload) recover.push(item);
  }
  return { conflicts, fastForward, recover };
}
