'use strict';
// Defense in depth for externally authored project inputs. Low Integrity restricts
// writes but does not provide a complete MSBuild security sandbox.
const path = require('node:path');
const fs = require('node:fs');
const { validSourcePath } = require('../workspace.cjs');
const { inheritedEnvironment } = require('../process-environment.cjs');

const MSBUILD_SECURITY_ARGS = Object.freeze([
  '-noAutoResponse', '-m:1',
  '-p:BuildProjectReferences=false', '-p:RunAnalyzers=false', '-p:RunAnalyzersDuringBuild=false',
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
  if (!Array.isArray(files) || files.length > 2000) throw new Error('외부 프로젝트 파일 목록 오류');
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
// Resource generation happens during build, before the student executable runs.
// Do not let ResXFileRef read an arbitrary host file or arbitrary type converters
// and binary serializers instantiate untrusted resource objects.
const SAFE_RESOURCE_TYPES = new Set([
  'System.String','System.Boolean','System.Byte','System.SByte','System.Char',
  'System.Int16','System.UInt16','System.Int32','System.UInt32','System.Int64','System.UInt64',
  'System.Single','System.Double','System.Decimal','System.DateTime','System.TimeSpan','System.Byte[]',
  'System.Drawing.Color','System.Drawing.Point','System.Drawing.PointF','System.Drawing.Size','System.Drawing.SizeF',
  'System.Drawing.Rectangle','System.Drawing.RectangleF','System.Drawing.Font',
  'System.Drawing.Bitmap','System.Drawing.Icon'
]);
function validateBuildXml(files) {
  const xmlExtension = /\.(?:resx|config|settings|edmx|csproj|xml|xsd|xsl|xslt|resources)$/i;
  for (const file of files) {
    if (!xmlExtension.test(file.path)) continue;
    if (/\.resources$/i.test(file.path)) throw new Error('컴파일된 리소스 파일은 보호된 빌드에서 허용하지 않습니다: ' + file.path);
    if (Buffer.isBuffer(file.data)) throw new Error('빌드 XML 파일은 텍스트 형식이어야 합니다: ' + file.path);
    const text=file.content;
    if (/<\s*!\s*(?:DOCTYPE|ENTITY)\b/i.test(text) || /<\?xml-stylesheet\b/i.test(text))
      throw new Error('외부 XML 엔티티 또는 스타일시트는 허용하지 않습니다: ' + file.path);
    if (!/\.resx$/i.test(file.path)) continue;
    // Tokenize complete XML tags, including '>' inside quoted attribute values.
    // This is a restrictive validation pass, not a general XML parser. The
    // compiler still parses the document; unsupported markup fails closed.
    const stack=[];
    const tokens=/<(?:!--[\s\S]*?-->|!\[CDATA\[[\s\S]*?\]\]>|\?xml\s[^?]*\?>|\/?[A-Za-z_][\w.:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>)/gy;
    let cursor=0;
    const fail=()=>{throw new Error('지원하지 않는 리소스 XML 형식입니다: '+file.path);};
    while(cursor<text.length){
      const next=text.indexOf('<',cursor);
      if(next<0)break;
      tokens.lastIndex=next;
      const token=tokens.exec(text)?.[0];
      if(!token)fail();
      cursor=tokens.lastIndex;
      if(token.startsWith('<!--')||token.startsWith('<![CDATA[')||token.startsWith('<?xml '))continue;
      const name=/^<\/?([A-Za-z_][\w.:-]*)/.exec(token)?.[1];
      if(!name)fail();
      if(token.startsWith('</')){
        if(!/^<\/[A-Za-z_][\w.:-]*\s*>$/.test(token)||stack.pop()!==name)fail();
        continue;
      }
      const local=name.split(':').at(-1).toLowerCase();
      if(local==='assembly')throw new Error('리소스 어셈블리 별칭은 허용하지 않습니다: '+file.path);
      const selfClosing=/\/>$/.test(token);
      const attributes=token.slice(1+name.length,selfClosing?-2:-1);
      const attr=/\s+([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
      const seen=new Set(),values=new Map();
      let offset=0;
      while(offset<attributes.length){
        if(!attributes.slice(offset).trim())break;
        attr.lastIndex=offset;
        const match=attr.exec(attributes);
        if(!match||seen.has(match[1]))fail();
        offset=attr.lastIndex;seen.add(match[1]);
        values.set(match[1],match[2]??match[3]);
      }
      if(!selfClosing)stack.push(name);
      if(!['data','metadata'].includes(local))continue;
      if(name!==local)fail();
      for(const [key,value] of values){
        const field=key.split(':').at(-1).toLowerCase();
        if(!['type','mimetype'].includes(field))continue;
        if(key!==field||/[&<>]/.test(value))fail();
        if(field==='type'){
          const [type,...assembly]=value.split(',').map(v=>v.trim());
          if(!SAFE_RESOURCE_TYPES.has(type)||(assembly.length&&!['mscorlib','System','System.Drawing'].includes(assembly[0])))
            throw new Error('외부 파일 참조 또는 지원하지 않는 리소스 형식입니다: '+file.path);
        }else if(value!=='application/x-microsoft.net.object.bytearray.base64')
          throw new Error('직렬화된 리소스 객체는 허용하지 않습니다: '+file.path);
      }
    }
    if(stack.length)fail();
  }
}
function externalIsolation({engine,gui,manual=false,visible=false,dedicatedDb=false}={}) {
  if(dedicatedDb)return 'lowintegrity';
  // No network is available in AppContainer; GUI and legacy DB runs remain explicitly weaker.
  if(engine==='mssql')return 'job';
  if(engine||gui||(manual&&visible))return 'lowintegrity';
  return 'appcontainer';
}
function assertProtectedExternal(toolchains, { injectedRun = false, platform = process.platform, exists = fs.existsSync } = {}) {
  if (toolchains.requireIsolation && !injectedRun &&
      (platform !== 'win32' || !toolchains.sandboxHelper || !exists(toolchains.sandboxHelper))) {
    throw new Error('보호된 외부 프로젝트 실행 환경을 준비하지 못했습니다. 빌드 및 실행을 중단합니다.');
  }
}
module.exports = { MSBUILD_SECURITY_ARGS, isBuildCustomization, validateProjectFiles, safeRelative, safePackage, buildEnvironment, validateBuildXml, externalIsolation, assertProtectedExternal };
