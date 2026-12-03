'use strict';
const fs = require('node:fs');
const path = require('node:path');
// Written by scripts/package-windows.cjs right before each build and kept inside app.asar, which the installed
// app loads read-only with integrity checking. The role therefore belongs to the build, not to the file name:
// copying or renaming "ClassTime Student.exe" must not open the teacher IPC handlers.
const MARKER = path.join(__dirname, 'build-role.json');
function buildRole() {
  try {
    const value = JSON.parse(fs.readFileSync(MARKER, 'utf8'));
    return value?.role === 'teacher' || value?.role === 'student' ? value.role : null;
  } catch { return null; }
}
function determineRole({ packaged = false, args = process.argv, marker } = {}) {
  if (packaged) {
    // Fail closed: without a valid build marker a packaged app is a student app, whatever its file name.
    const fixed = marker === undefined ? buildRole() : marker;
    return fixed === 'teacher' ? 'teacher' : 'student';
  }
  return args.includes('--teacher') ? 'teacher' : 'student';
}
module.exports = { determineRole, buildRole, MARKER };
