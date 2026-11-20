'use strict';
const path = require('node:path');
function determineRole({ packaged = false, args = process.argv, executable = process.execPath } = {}) {
  if (packaged) {
    const filename = path.basename(executable).toLowerCase();
    if (filename.includes('teacher') || filename.includes('editor')) return 'teacher';
    return 'student';
  }
  return args.includes('--teacher') ? 'teacher' : 'student';
}
module.exports = { determineRole };
