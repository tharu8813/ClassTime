'use strict';
// Explicit inherited OS essentials, rather than a growing denylist of API tokens.
// The helper and DB clients do not need access to the user's home directory or provider settings.
const OS_KEYS = new Set(['path', 'pathext', 'systemroot', 'windir', 'systemdrive', 'comspec',
  'temp', 'tmp', 'tmpdir', 'lang', 'lc_all', 'lc_ctype', 'number_of_processors',
  'processor_architecture', 'processor_architew6432', 'os', 'programfiles', 'programfiles(x86)', 'programw6432', 'programdata']);
const LOGIN_KEYS = new Set(['home', 'userprofile', 'homedrive', 'homepath', 'appdata', 'localappdata',
  'xdg_config_home', 'xdg_data_home', 'xdg_cache_home', 'xdg_state_home', 'username', 'user', 'logname',
  'ssh_auth_sock', 'term', 'colorterm']);
function inheritedEnvironment(source = process.env, { login = false } = {}) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    const lower = key.toLowerCase();
    if (typeof value === 'string' && (OS_KEYS.has(lower) || (login && LOGIN_KEYS.has(lower)))) env[key] = value;
  }
  return env;
}
module.exports = { inheritedEnvironment };
