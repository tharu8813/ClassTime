'use strict';
// Defense in depth for externally authored project inputs. This does NOT make
// the host MSBuild process a security sandbox.
const path = require('node:path');
const fs = require('node:fs');
const { validSourcePath } = require('../workspace.cjs');
const { inheritedEnvironment } = require('../process-environment.cjs');

const MSBUILD_SECURITY_ARGS = Object.freeze([
  '-noAutoResponse',
  '-p:ImportDirectoryBuildProps=false', '-p:ImportDirectoryBuildTargets=false',
  '-p:ImportProjectExtensionProps=false', '-p:ImportProjectExtensionTargets=false',
  ...['MicrosoftCommonProps','MicrosoftCommonTargets','MicrosoftCSharpTargets','MicrosoftNetFrameworkProps','MicrosoftNetFrameworkTargets']
    .flatMap(name => ['Before','After'].flatMap(side => [
      '-p:ImportUserLocationsByWildcard' + side + name + '=false',
      '-p:ImportByWildcard' + side + name + '=false'
    ]))
]);
function isBuildCustomization(file) {
  return /(?:^|\/)(?:[^/]+\.(?:props|targets|rsp|user)|msbuild\.exe\.config)$/i.test(file);
}
function validateProjectFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 2000) throw new Error('외부 프로젝트 파일 목록 오류');
  const seen = new Set();
  let total = 0;
  for (const file of files) {
    if (!file || !validSourcePath(file.path)) throw new Error('프로젝트 파일 경로 오류');
    const key = file.path.toLowerCase();
    if (seen.has(key) || /^(?:classtime-(?:out|lib|gui|sources(?:\.txt)?|required-[^/]+|gui-[^/]+)|\.classtime)(?:\/|$)/i.test(key))
      throw new Error('중복 또는 내부 실행 파일 경로 오류: ' + file.path);
    if (!Buffer.isBuffer(file.data) && typeof file.content !== 'string') throw new Error('프로젝트 파일 내용 오류');
    total += Buffer.isBuffer(file.data) ? file.data.length : Buffer.byteLength(file.content);
    if (total > 128 * 1024 * 1024) throw new Error('외부 프로젝트 크기 초과');
    seen.add(key);
  }
  for (const key of seen) {
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0,i).join('/'))) throw new Error('프로젝트 파일과 폴더 경로 충돌');
  }
}
function safeRelative(value) {
  return typeof value === 'string' && validSourcePath(value.replace(/\\/g,'/')) && !/[$%?*;@]/.test(value);
}
function safePackage(pkg) {
  return typeof pkg?.id === 'string' && /^[\w.-]+$/.test(pkg.id) && !['.','..'].includes(pkg.id) &&
    typeof pkg.version === 'string' && /^\d+(?:\.\d+){1,3}(?:-[\w.]+)?$/.test(pkg.version) &&
    safeRelative(pkg.file) && /\.dll$/i.test(pkg.file);
}
function buildEnvironment(work, source = process.env) {
  const env = inheritedEnvironment(source);
  // The build may need these paths but must not inherit the real profile or provider tokens.
  for (const key of ['TEMP','TMP','USERPROFILE','HOME','APPDATA','LOCALAPPDATA']) {
    for (const existing of Object.keys(env)) if (existing.toLowerCase() === key.toLowerCase()) delete env[existing];
    env[key] = work;
  }
  return env;
}
function assertProtectedExternal(toolchains, { injectedRun = false, platform = process.platform, exists = fs.existsSync } = {}) {
  if (toolchains.requireIsolation && !injectedRun &&
      (platform !== 'win32' || !toolchains.sandboxHelper || !exists(toolchains.sandboxHelper))) {
    throw new Error('보호된 외부 프로젝트 실행 환경을 준비하지 못했습니다. 빌드 및 실행을 중단합니다.');
  }
}
module.exports = { MSBUILD_SECURITY_ARGS, isBuildCustomization, validateProjectFiles, safeRelative, safePackage, buildEnvironment, assertProtectedExternal };
