'use strict';
const path = require('node:path');

/** Keep Electron navigation and VS Code target selection aligned with Vite's HTML output tree. */
function assertRole(role) {
  if (role !== 'student' && role !== 'teacher') throw new Error('Invalid ClassTime role');
}
function appPageUrl(role) {
  assertRole(role);
  return `classtime://app/src/${role}.html`;
}
function appPageFile(distRoot, role) {
  assertRole(role);
  return path.join(distRoot, 'src', `${role}.html`);
}
// Teacher app needs the student page for preview; student app never needs the teacher entry.
function canServeAppResource(role,distRoot,resource){
  assertRole(role);
  const relative=path.relative(distRoot,resource).replace(/\\/g,'/').toLowerCase();
  return role==='teacher'||relative!=='src/teacher.html';
}
module.exports = { appPageUrl, appPageFile, canServeAppResource };
