'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const ROOT = path.resolve(__dirname, '..');
const key = crypto.createHash('sha256').update(process.platform === 'win32' ? ROOT.toLowerCase() : ROOT).digest('hex').slice(0, 24);
const roles = { student: { main: 9229, renderer: 9222, control: 9239 }, teacher: { main: 9230, renderer: 9223, control: 9240 } };
function ports(role) { if (!Object.hasOwn(roles, role)) throw new Error('학생 또는 교사 모드를 지정하세요 (student/teacher).'); return roles[role]; }
function stateFile(role) { ports(role); return path.join(os.tmpdir(), `classtime-vscode-${key}-${role}.json`); }
module.exports = { ROOT, ports, stateFile, BUILD_LOCK_PORT: 9241 };
