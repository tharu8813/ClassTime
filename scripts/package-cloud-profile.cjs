'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { OFFLINE_PROFILE, validateBuildCloudProfile } = require('../electron/cloud/config.cjs');

// Private settings come from an explicitly chosen file outside the checkout.
// Do not read process.env endpoints; a normal build remains offline.
function parsePackageProfile(args, root) {
  if (!Array.isArray(args)) throw Error('설치본 인수 오류');
  if (!args.length) return OFFLINE_PROFILE;
  if (args.length !== 2 || args[0] !== '--private-config' || !path.isAbsolute(args[1])) {
    throw Error('사용법: --private-config <저장소 밖 절대 경로의 JSON>');
  }
  const inside = (base, file) => {
    const relative = path.relative(base, file);
    return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
  };
  let file, checkout, raw;
  try { file = fs.realpathSync(args[1]); checkout = fs.realpathSync(root); }
  catch { throw Error('비공개 설치본 설정 파일을 찾을 수 없습니다.'); }
  if (inside(checkout, file)) throw Error('비공개 설정 파일은 저장소 밖에 두세요.');
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 16384) throw Error('invalid');
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { throw Error('비공개 설치본 설정 파일 형식이 올바르지 않습니다.'); }
  const profile = validateBuildCloudProfile(raw);
  if (profile.profile !== 'private-classroom') throw Error('비공개 설치본 프로필이 필요합니다.');
  return profile;
}

function verifyPackagedCloudProfile(archive, extract, expected = OFFLINE_PROFILE) {
  let actual;
  try {
    actual = validateBuildCloudProfile(JSON.parse(extract(archive, path.join('electron', 'build-cloud.json')).toString('utf8')));
  } catch { throw Error('설치본 내부 클라우드 프로필 누락 또는 검증 실패'); }
  const cleanExpected = validateBuildCloudProfile(expected);
  if (actual.profile !== cleanExpected.profile || Object.keys(cleanExpected.endpoints).some(key => actual.endpoints[key] !== cleanExpected.endpoints[key])) {
    throw Error('설치본 내부 클라우드 프로필이 요청한 설정과 다릅니다.');
  }
  return actual.profile; // no URL or key in logs
}
module.exports = { parsePackageProfile, verifyPackagedCloudProfile };
