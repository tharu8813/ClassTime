'use strict';
// Only for disposable CI. Does not fetch settings or write to the checkout.
const fs = require('node:fs');
const path = require('node:path');
const { ONLINE_PROFILE, validateBuildCloudProfile } = require('../electron/cloud/config.cjs');
const fixture = validateBuildCloudProfile({ profile: ONLINE_PROFILE, endpoints: {
  apiBaseUrl: 'https://api.classtime.invalid',
  supabaseUrl: 'https://auth.classtime.invalid',
  webAccountUrl: 'https://account.classtime.invalid',
  publishableKey: 'sb_publishable_classtime_fixture_only'
}});
if (require.main === module) {
  const temp = process.env.RUNNER_TEMP;
  if (!temp || !path.isAbsolute(temp) || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw new Error('Disposable installer runner required');
  }
  fs.writeFileSync(path.join(temp, 'online-fixture.json'), JSON.stringify(fixture), {flag: 'wx'});
}
module.exports = { fixture };
