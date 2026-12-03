'use strict';
// Switches an installed app refuses. Debugger switches would let someone edit attempt counts, unlock
// problems or read the open file's data key; --user-data-dir starts from an empty app-data folder and
// quietly bypasses the saved-login lockout and the check ledger. Development is not affected.
const BLOCKED_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address',
  'inspect', 'inspect-brk', 'inspect-port', 'js-flags', 'user-data-dir'];
const BLOCKED_ARGUMENT = /^--(remote-debugging|inspect|js-flags|user-data-dir)/i;
function blockedSwitch({ hasSwitch, argv }) {
  return BLOCKED_SWITCHES.some(name => hasSwitch(name)) || argv.some(value => BLOCKED_ARGUMENT.test(value));
}
module.exports = { BLOCKED_SWITCHES, blockedSwitch };
