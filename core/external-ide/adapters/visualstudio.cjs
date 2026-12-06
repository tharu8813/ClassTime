'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { runBinary, toolFor } = require('../../multi-runner.cjs');
const { EXTERNAL_IDE_DEFAULTS } = require('../../workspace.cjs');
const { JAVA_HARNESS, CSHARP_HARNESS } = require('../gui-harness.cjs');
const CSC = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unxml = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const BOM = '\uFEFF';

// ---------------------------------------------------------------- C# project rebuilt for grading
const ITEM_TYPES = ['Compile', 'EmbeddedResource', 'None', 'Content', 'EntityDeploy', 'Reference'];
const ITEM_METADATA = new Set(['DependentUpon', 'SubType', 'AutoGen', 'DesignTime', 'DesignTimeSharedInput', 'Generator', 'LastGenOutput', 'CopyToOutputDirectory', 'CustomToolNamespace', 'HintPath', 'Private', 'SpecificVersion', 'EmbedInteropTypes']);
const SAFE_ITEM = /^(?![\\/])(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))(?!.*[*?$%@;:<>|"])[^\x00-\x1f]{1,240}$/;
const REFERENCE = /^[\w.]+(?:\s*,\s*(?:Version|Culture|PublicKeyToken|processorArchitecture)=[\w.]+)*$/;
const PACKAGE_HINT = /^\.\.[\\/]packages[\\/]([\w.-]+?)\.(\d+(?:\.\d+){1,3}(?:-[\w.]+)?)[\\/]([\w.\\/+-]+\.dll)$/i;
const LOCAL_LIBRARY_HINT = /^lib[\\/][^\\/:*?"<>|;\x00-\x1f]+\.dll$/i;

function property(text, name) { return unxml(new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1] || '').trim(); }

/**
 * @param text the student's .csproj (old-style .NET Framework project)
 * @returns {{ csproj, assemblyName, outputType, packages: {hint, id, version, file}[], warnings }}
 */
function sanitizeCsproj(text, { name, framework }) {
  const warnings = [], items = [], packages = [];
  const assemblyName = /^[\p{L}\p{N}_.-]{1,100}$/u.test(property(text, 'AssemblyName')) ? property(text, 'AssemblyName') : name;
  const rootNamespace = /^[\p{L}_][\p{L}\p{N}_.]{0,200}$/u.test(property(text, 'RootNamespace')) ? property(text, 'RootNamespace') : name;
  const outputType = ['Exe', 'WinExe'].includes(property(text, 'OutputType')) ? property(text, 'OutputType') : 'WinExe';
  const targetFramework = /^v4\.[5-8](?:\.\d)?$/.test(property(text, 'TargetFrameworkVersion')) ? property(text, 'TargetFrameworkVersion') : framework;
  const startup = /^[\p{L}_][\p{L}\p{N}_.]{0,200}$/u.test(property(text, 'StartupObject')) ? property(text, 'StartupObject') : '';
  const pattern = new RegExp(`<(${ITEM_TYPES.join('|')})\\s+Include="([^"]*)"\\s*(?:/>|>([\\s\\S]*?)</\\1\\s*>)`, 'g');
  for (const match of text.matchAll(pattern)) {
    const [, type, rawInclude, body = ''] = match, include = unxml(rawInclude).trim();
    const metadata = [];
    for (const [, key, value] of body.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) if (ITEM_METADATA.has(key) && key !== 'HintPath') metadata.push([key, unxml(value).trim()]);
    if (type === 'Reference') {
      if (!REFERENCE.test(include)) { warnings.push(`참조 "${include}"는 채점 빌드에서 뺐습니다.`); continue; }
      const hint = unxml(/<HintPath>([^<]*)<\/HintPath>/.exec(body)?.[1] || '').trim();
      if (hint) {
        const pkg = PACKAGE_HINT.exec(hint);
        if (pkg) packages.push({ hint, id: pkg[1], version: pkg[2], file: pkg[3] });
        else if (!LOCAL_LIBRARY_HINT.test(hint)) {
          warnings.push(`참조 "${include}"의 DLL 위치(${hint})는 채점 빌드에서 쓰지 않습니다.`);
          continue;
        }
        metadata.unshift(['HintPath', hint]);
      }
      items.push({ type, include, metadata }); continue;
    }
    if (!SAFE_ITEM.test(include)) { warnings.push(`항목 "${include}"는 채점 빌드에서 뺐습니다.`); continue; }
    items.push({ type, include, metadata: metadata.filter(([key, value]) => key !== 'CopyToOutputDirectory' || ['Always', 'PreserveNewest'].includes(value)) });
  }
  if (!items.some(item => item.type === 'Compile')) warnings.push('프로젝트 파일에 컴파일할 소스(Compile 항목)가 없습니다.');
  const render = item => item.metadata.length
    ? `    <${item.type} Include="${xml(item.include)}">\n${item.metadata.map(([k, v]) => `      <${k}>${xml(v)}</${k}>`).join('\n')}\n    </${item.type}>`
    : `    <${item.type} Include="${xml(item.include)}" />`;
  const groups = ITEM_TYPES.map(type => items.filter(item => item.type === type)).filter(group => group.length)
    .map(group => `  <ItemGroup>\n${group.map(render).join('\n')}\n  </ItemGroup>`).join('\n');
  const csproj = `<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" Condition="Exists('$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props')" />
  <PropertyGroup>
    <Configuration Condition=" '$(Configuration)' == '' ">Debug</Configuration>
    <Platform Condition=" '$(Platform)' == '' ">AnyCPU</Platform>
    <OutputType>${outputType}</OutputType>
    <RootNamespace>${xml(rootNamespace)}</RootNamespace>
    <AssemblyName>${xml(assemblyName)}</AssemblyName>
    <TargetFrameworkVersion>${targetFramework}</TargetFrameworkVersion>${startup ? `\n    <StartupObject>${xml(startup)}</StartupObject>` : ''}
    <PlatformTarget>AnyCPU</PlatformTarget>
    <OutputPath>bin\Debug\</OutputPath>
    <DebugSymbols>true</DebugSymbols>
    <DebugType>full</DebugType>
    <Optimize>false</Optimize>
    <DefineConstants>DEBUG;TRACE</DefineConstants>
    <WarningLevel>4</WarningLevel>
    <AutoGenerateBindingRedirects>true</AutoGenerateBindingRedirects>
  </PropertyGroup>
${groups}
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
</Project>
`;
  return { csproj, assemblyName, outputType, packages, warnings };
}

/** NuGet DLLs referenced as ..\packages\<id>.<version>\lib\…: the project's own packages folder first, then the user cache. */
function findPackage(pkg, { packageRoots = [], env = process.env } = {}) {
  const relative = pkg.file.split(/[\\/]+/);
  const candidates = packageRoots.map(root => path.join(root, `${pkg.id}.${pkg.version}`, ...relative));
  const home = env.USERPROFILE || env.HOME;
  if (env.NUGET_PACKAGES) candidates.push(path.join(env.NUGET_PACKAGES, pkg.id.toLowerCase(), pkg.version.toLowerCase(), ...relative));
  if (home) candidates.push(path.join(home, '.nuget', 'packages', pkg.id.toLowerCase(), pkg.version.toLowerCase(), ...relative));
  return candidates.find(file => { try { return fsSync.statSync(file).isFile(); } catch { return false; } }) || null;
}

async function buildProject({ workspace, problem, files, settings, toolchains, tools, environment, dir, out, warnings, needsMain, needsGui, interactiveLaunch, signal, name, BUILD_LIMIT }) {
  let compilation = null, launch = null, guiError = null;
  let msbuild = tools.msbuild;
  if (!msbuild) { const vs = await require('../ide-detect.cjs').detectVisualStudio({ framework: problem.externalIde?.csharp?.framework }); msbuild = vs.msbuild; environment.visualStudio = vs.version || null; }
  if (!msbuild) throw new Error('Visual Studio의 MSBuild를 찾지 못했습니다. ".NET 데스크톱 개발" 워크로드가 설치된 Visual Studio가 필요합니다.');
  const projects = files.filter(file => file.path.toLowerCase().endsWith('.csproj'));
  const project = projects.find(file => file.path.toLowerCase() === `${name}/${name}.csproj`.toLowerCase()) || projects[0];
  if (!project) compilation = { exitCode: 1, stdout: '', stderr: '프로젝트 파일(.csproj)이 없습니다.' };
  else {
    const framework = problem.externalIde?.csharp?.framework ?? EXTERNAL_IDE_DEFAULTS.csharp.framework;
    const clean = sanitizeCsproj(project.content, { name, framework });
    if (interactiveLaunch && clean.outputType !== 'Exe') throw new Error('콘솔 실행 파일(Exe) 프로젝트만 실시간 표준 입력을 지원합니다.');
    warnings.push(...clean.warnings);
    const projectDir = path.join(dir, ...path.posix.dirname(project.path).split('/').filter(part => part !== '.'));
    const csproj = path.join(dir, ...project.path.split('/'));
    await fs.writeFile(csproj, BOM + clean.csproj.replace(/\n/g, '\r\n'), 'utf8');
    for (const pkg of clean.packages) {
      const found = findPackage(pkg, { packageRoots: tools.packageRoots || [] });
      if (!found) { warnings.push(`NuGet 패키지 ${pkg.id} ${pkg.version}을(를) 이 PC에서 찾지 못했습니다. Visual Studio에서 한 번 빌드(패키지 복원)한 뒤 다시 채점하세요.`); continue; }
      const target = path.resolve(projectDir, ...pkg.hint.split(/[\\/]+/));
      if (!target.startsWith(path.resolve(dir) + path.sep)) continue;
      await fs.mkdir(path.dirname(target), { recursive: true }); await fs.copyFile(found, target);
    }
    const built = await runBinary(msbuild, [csproj, '-nologo', '-v:minimal', '-nr:false', '-p:Configuration=Debug', '-p:Platform=AnyCPU',
      `-p:OutDir=${out}${path.sep}`, '-p:UseSharedCompilation=false', '-p:GenerateDocumentationFile=false'], dir, '', BUILD_LIMIT, signal);
    const exe = path.join(out, `${clean.assemblyName}.exe`);
    if (built.exitCode !== 0 || built.error || built.timedOut || built.canceled || !fsSync.existsSync(exe)) {
      compilation = { ...built, exitCode: built.exitCode || 1, stdout: '', stderr: [built.stdout, built.stderr].filter(Boolean).join('\n').trim() || '빌드한 실행 파일이 없습니다.' };
    } else {
      // .NET Framework reads redirected stdin in the console code page (CP949 here): give it a UTF-8 console.
      launch = { binary: exe, roots: [], language: 'native', args: [], exe, consoleCodePage: 65001 };
      if (needsGui) {
        // C6: ClassTimeGui.exe loads the student's assembly; it reads the student's App.config (EF, connection strings).
        const harness = path.join(dir, 'classtime-gui', 'ClassTimeGui.cs'), harnessExe = path.join(out, 'ClassTimeGui.exe');
        await fs.mkdir(path.dirname(harness), { recursive: true }); await fs.writeFile(harness, CSHARP_HARNESS, 'utf8');
        const made = await runBinary(tools.csc || CSC, ['/nologo', '/target:exe', '/platform:anycpu', '/codepage:65001', `/out:${harnessExe}`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', harness], dir, '', BUILD_LIMIT, signal);
        if (made.exitCode !== 0 || made.error || !fsSync.existsSync(harnessExe)) guiError = `화면 채점 도구를 준비하지 못했습니다: ${(made.error || made.stdout || made.stderr || '').trim().slice(0, 2000)}`;
        else {
          if (fsSync.existsSync(`${exe}.config`)) await fs.copyFile(`${exe}.config`, `${harnessExe}.config`);
          launch.harness = harnessExe;
        }
      }
    }
  }
  return { compilation, launch, guiError };
}
module.exports = { buildProject, sanitizeCsproj, findPackage };
