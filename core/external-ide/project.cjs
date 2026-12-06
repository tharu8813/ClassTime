'use strict';
// Builds the real IDE project for a problem solved in an external IDE (docs/COMPETITION_DESIGN.md §2–3).
//   Java → Eclipse project:   .project, .classpath, .settings/*, src/**, lib/*.jar
//   C#   → Visual Studio:     <Name>.sln + <Name>/<Name>.csproj (.NET Framework WinForms) + sources
// Pure: returns the file list; writing to disk is done by materializeProject().
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { resolveSettings, validSourcePath, EXTERNAL_IDE_DEFAULTS } = require('../workspace.cjs');

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BOM = '﻿';
// Stable GUIDs: re-generating a project for the same problem gives the same solution/project ids.
function guid(seed) {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}
function projectName(problem, language) {
  const name = problem.externalIde?.projectName;
  if (name) return name;
  // Fallback: an identifier built from the title (VS namespaces must be valid identifiers).
  const cleaned = problem.title.normalize('NFC').replace(/[^\p{L}\p{N}_]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  const base = cleaned && /^[\p{L}_]/u.test(cleaned) ? cleaned : `${language === 'csharp' ? 'CSharp' : 'Java'}Project`;
  return base;
}
const executionEnvironment = level => level <= 8 ? `JavaSE-1.${level}` : `JavaSE-${level}`;
const javaLevel = level => level <= 8 ? `1.${level}` : String(level);

function eclipseProject({ name, compliance, sources, libraries }) {
  const files = [];
  files.push({ path: '.project', data: `<?xml version="1.0" encoding="UTF-8"?>
<projectDescription>
\t<name>${xml(name)}</name>
\t<comment></comment>
\t<projects>
\t</projects>
\t<buildSpec>
\t\t<buildCommand>
\t\t\t<name>org.eclipse.jdt.core.javabuilder</name>
\t\t\t<arguments>
\t\t\t</arguments>
\t\t</buildCommand>
\t</buildSpec>
\t<natures>
\t\t<nature>org.eclipse.jdt.core.javanature</nature>
\t</natures>
</projectDescription>
` });
  files.push({ path: '.classpath', data: `<?xml version="1.0" encoding="UTF-8"?>
<classpath>
\t<classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER/org.eclipse.jdt.internal.debug.ui.launcher.StandardVMType/${executionEnvironment(compliance)}"/>
\t<classpathentry kind="src" path="src"/>
${libraries.map(lib => `\t<classpathentry kind="lib" path="lib/${xml(lib.name)}"/>\n`).join('')}\t<classpathentry kind="output" path="bin"/>
</classpath>
` });
  const level = javaLevel(compliance);
  files.push({ path: '.settings/org.eclipse.jdt.core.prefs', data: ['eclipse.preferences.version=1', 'org.eclipse.jdt.core.compiler.codegen.inlineJsrBytecode=enabled',
    `org.eclipse.jdt.core.compiler.codegen.targetPlatform=${level}`, `org.eclipse.jdt.core.compiler.compliance=${level}`, `org.eclipse.jdt.core.compiler.source=${level}`,
    'org.eclipse.jdt.core.compiler.problem.assertIdentifier=error', 'org.eclipse.jdt.core.compiler.problem.enumIdentifier=error',
    ...(compliance >= 9 ? ['org.eclipse.jdt.core.compiler.release=enabled'] : []), ''].join('\n') });
  // Korean Windows defaults Eclipse to MS949; ClassTime stores sources as UTF-8.
  files.push({ path: '.settings/org.eclipse.core.resources.prefs', data: 'eclipse.preferences.version=1\nencoding/<project>=UTF-8\n' });
  for (const source of sources) files.push({ path: `src/${source.path}`, data: source.content });
  for (const lib of libraries) files.push({ path: `lib/${lib.name}`, data: Buffer.from(lib.data, 'base64') });
  return { kind: 'eclipse', name, files, open: '.' };
}

function javaDefaults(projectType = 'console') {
  if (projectType === 'console') return { 'Main.java': 'public class Main {\n    public static void main(String[] args) {\n    }\n}\n' };
  if (projectType !== 'swing') throw new Error('Java 프로젝트 유형 오류');
  return {
    'app/Main.java': `package app;

import javax.swing.SwingUtilities;
import ui.MainFrame;

public class Main {
    public static void main(String[] args) {
        SwingUtilities.invokeLater(() -> new MainFrame().setVisible(true));
    }
}
`,
    'ui/MainFrame.java': `package ui;

import javax.swing.JFrame;

public class MainFrame extends JFrame {
    public MainFrame() {
        setTitle("ClassTime");
        setDefaultCloseOperation(JFrame.EXIT_ON_CLOSE);
        setSize(640, 400);
        setLocationRelativeTo(null);
    }
}
`
  };
}
function csharpDefaults(name, framework, projectType = 'windows-forms') {
  if (projectType === 'console') return {
    'Program.cs': `using System;

namespace ${name}
{
    internal static class Program
    {
        static void Main(string[] args)
        {
        }
    }
}
`
  };
  const sku = `.NETFramework,Version=${framework}`;
  return {
    'Program.cs': `using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace ${name}
{
    internal static class Program
    {
        /// <summary>
        /// 해당 애플리케이션의 주 진입점입니다.
        /// </summary>
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new Form1());
        }
    }
}
`,
    'Form1.cs': `using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Data;
using System.Drawing;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace ${name}
{
    public partial class Form1 : Form
    {
        public Form1()
        {
            InitializeComponent();
        }
    }
}
`,
    'Form1.Designer.cs': `namespace ${name}
{
    partial class Form1
    {
        /// <summary>
        /// 필수 디자이너 변수입니다.
        /// </summary>
        private System.ComponentModel.IContainer components = null;

        /// <summary>
        /// 사용 중인 모든 리소스를 정리합니다.
        /// </summary>
        /// <param name="disposing">관리되는 리소스를 삭제해야 하면 true이고, 그렇지 않으면 false입니다.</param>
        protected override void Dispose(bool disposing)
        {
            if (disposing && (components != null))
            {
                components.Dispose();
            }
            base.Dispose(disposing);
        }

        #region Windows Form 디자이너에서 생성한 코드

        /// <summary>
        /// 디자이너 지원에 필요한 메서드입니다.
        /// 이 메서드의 내용을 코드 편집기로 수정하지 마세요.
        /// </summary>
        private void InitializeComponent()
        {
            this.components = new System.ComponentModel.Container();
            this.AutoScaleMode = System.Windows.Forms.AutoScaleMode.Font;
            this.ClientSize = new System.Drawing.Size(800, 450);
            this.Text = "Form1";
        }

        #endregion
    }
}
`,
    'Form1.resx': `<?xml version="1.0" encoding="utf-8"?>
<root>
  <resheader name="resmimetype"><value>text/microsoft-resx</value></resheader>
  <resheader name="version"><value>2.0</value></resheader>
  <resheader name="reader"><value>System.Resources.ResXResourceReader, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value></resheader>
  <resheader name="writer"><value>System.Resources.ResXResourceWriter, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value></resheader>
</root>
`,
    'App.config': `<?xml version="1.0" encoding="utf-8" ?>
<configuration>
    <startup>
        <supportedRuntime version="v4.0" sku="${sku}" />
    </startup>
</configuration>
`,
    'Properties/AssemblyInfo.cs': `using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("${name}")]
[assembly: AssemblyDescription("")]
[assembly: AssemblyConfiguration("")]
[assembly: AssemblyCompany("")]
[assembly: AssemblyProduct("${name}")]
[assembly: AssemblyCopyright("")]
[assembly: AssemblyTrademark("")]
[assembly: AssemblyCulture("")]
[assembly: ComVisible(false)]
[assembly: Guid("${guid(`${name}:assembly`).toLowerCase()}")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
`
  };
}

function visualStudioProject({ name, framework, sources, libraries, nugetPackages = [], seed, projectType = 'windows-forms', explicitType = false, folders = [] }) {
  // Teacher files win; the standard WinForms template fills in whatever is missing.
  const byPath = new Map(Object.entries(explicitType && sources.length ? {} : csharpDefaults(name, framework, projectType)).map(([p, content]) => [p.toLowerCase(), { path: p, content }]));
  for (const source of sources) byPath.set(source.path.toLowerCase(), { path: source.path, content: source.content });
  const items = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  const has = p => byPath.has(p.toLowerCase());
  const win = p => p.split('/').join('\\');
  const compile = [], embedded = [], none = [];
  for (const item of items) {
    const lower = item.path.toLowerCase();
    if (lower.endsWith('.designer.cs')) {
      const owner = item.path.slice(0, -'.Designer.cs'.length);
      const parent = has(`${owner}.cs`) ? `${path.posix.basename(owner)}.cs` : has(`${owner}.resx`) ? `${path.posix.basename(owner)}.resx` : null;
      compile.push(`    <Compile Include="${xml(win(item.path))}">${parent ? `\n      <DependentUpon>${xml(parent)}</DependentUpon>\n    ` : ''}</Compile>`);
    } else if (lower.endsWith('.cs')) {
      const isForm = has(`${item.path.slice(0, -3)}.Designer.cs`);
      compile.push(isForm ? `    <Compile Include="${xml(win(item.path))}">\n      <SubType>Form</SubType>\n    </Compile>` : `    <Compile Include="${xml(win(item.path))}" />`);
    } else if (lower.endsWith('.resx')) {
      const owner = `${item.path.slice(0, -5)}.cs`;
      embedded.push(has(owner) ? `    <EmbeddedResource Include="${xml(win(item.path))}">\n      <DependentUpon>${xml(path.posix.basename(owner))}</DependentUpon>\n    </EmbeddedResource>` : `    <EmbeddedResource Include="${xml(win(item.path))}" />`);
    } else none.push(`    <None Include="${xml(win(item.path))}" />`);
  }
  const projectGuid = guid(`${seed}:project`), solutionGuid = guid(`${seed}:solution`);
  const configuration = (config, debug) => `  <PropertyGroup Condition=" '$(Configuration)|$(Platform)' == '${config}|AnyCPU' ">
    <PlatformTarget>AnyCPU</PlatformTarget>
    <DebugSymbols>${debug ? 'true' : 'false'}</DebugSymbols>
    <DebugType>${debug ? 'full' : 'pdbonly'}</DebugType>
    <Optimize>${debug ? 'false' : 'true'}</Optimize>
    <OutputPath>bin\\${config}\\</OutputPath>
    <DefineConstants>${debug ? 'DEBUG;TRACE' : 'TRACE'}</DefineConstants>
    <ErrorReport>prompt</ErrorReport>
    <WarningLevel>4</WarningLevel>
  </PropertyGroup>`;
  const csproj = `<?xml version="1.0" encoding="utf-8"?>
<Project ToolsVersion="15.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
  <Import Project="$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props" Condition="Exists('$(MSBuildExtensionsPath)\\$(MSBuildToolsVersion)\\Microsoft.Common.props')" />
  <PropertyGroup>
    <Configuration Condition=" '$(Configuration)' == '' ">Debug</Configuration>
    <Platform Condition=" '$(Platform)' == '' ">AnyCPU</Platform>
    <ProjectGuid>{${projectGuid}}</ProjectGuid>
    <OutputType>${projectType === 'console' ? 'Exe' : 'WinExe'}</OutputType>
    <RootNamespace>${xml(name)}</RootNamespace>
    <AssemblyName>${xml(name)}</AssemblyName>
    <TargetFrameworkVersion>${framework}</TargetFrameworkVersion>
    <FileAlignment>512</FileAlignment>
    <AutoGenerateBindingRedirects>true</AutoGenerateBindingRedirects>
    <Deterministic>true</Deterministic>${nugetPackages.length ? `\n    <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>${sources.some(file => file.path === 'packages.lock.json' && file.readOnly) ? '\n    <RestoreLockedMode>true</RestoreLockedMode>' : ''}` : ''}
  </PropertyGroup>
${configuration('Debug', true)}
${configuration('Release', false)}
  <ItemGroup>
${['System', 'System.Core', 'System.Xml.Linq', 'System.Data.DataSetExtensions', 'Microsoft.CSharp', 'System.Data', 'System.Deployment', 'System.Drawing', 'System.Net.Http', ...(projectType === 'console' ? [] : ['System.Windows.Forms']), 'System.Xml'].map(r => `    <Reference Include="${r}" />`).join('\n')}
${libraries.map(lib => `    <Reference Include="${xml(path.posix.basename(lib.name, path.posix.extname(lib.name)))}">\n      <HintPath>lib\\${xml(lib.name)}</HintPath>\n      <Private>True</Private>\n    </Reference>`).join('\n')}
  </ItemGroup>
${nugetPackages.length ? `  <ItemGroup>\n${nugetPackages.map(pkg => `    <PackageReference Include="${xml(pkg.id)}" Version="${xml(pkg.version)}" />`).join('\n')}\n  </ItemGroup>\n` : ''}  <ItemGroup>
${compile.join('\n')}
  </ItemGroup>${folders.length ? `\n  <ItemGroup>\n${folders.map(folder => `    <Folder Include="${xml(win(folder))}\\" />`).join('\n')}\n  </ItemGroup>` : ''}${embedded.length ? `\n  <ItemGroup>\n${embedded.join('\n')}\n  </ItemGroup>` : ''}${none.length ? `\n  <ItemGroup>\n${none.join('\n')}\n  </ItemGroup>` : ''}
  <Import Project="$(MSBuildToolsPath)\\Microsoft.CSharp.targets" />
</Project>
`;
  const sln = `${BOM}
Microsoft Visual Studio Solution File, Format Version 12.00
# Visual Studio Version 17
VisualStudioVersion = 17.0.31903.59
MinimumVisualStudioVersion = 10.0.40219.1
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "${name}", "${name}\\${name}.csproj", "{${projectGuid}}"
EndProject
Global
\tGlobalSection(SolutionConfigurationPlatforms) = preSolution
\t\tDebug|Any CPU = Debug|Any CPU
\t\tRelease|Any CPU = Release|Any CPU
\tEndGlobalSection
\tGlobalSection(ProjectConfigurationPlatforms) = postSolution
\t\t{${projectGuid}}.Debug|Any CPU.ActiveCfg = Debug|Any CPU
\t\t{${projectGuid}}.Debug|Any CPU.Build.0 = Debug|Any CPU
\t\t{${projectGuid}}.Release|Any CPU.ActiveCfg = Release|Any CPU
\t\t{${projectGuid}}.Release|Any CPU.Build.0 = Release|Any CPU
\tEndGlobalSection
\tGlobalSection(SolutionProperties) = preSolution
\t\tHideSolutionNode = FALSE
\tEndGlobalSection
\tGlobalSection(ExtensibilityGlobals) = postSolution
\t\tSolutionGuid = {${solutionGuid}}
\tEndGlobalSection
EndGlobal
`.replace(/\n/g, '\r\n');
  // Visual Studio writes C# sources and project files with a UTF-8 BOM and CRLF line endings.
  const crlf = text => text.replace(/\r?\n/g, '\r\n');
  const files = [{ path: `${name}.sln`, data: sln }, { path: `${name}/${name}.csproj`, data: crlf(csproj) }];
  for (const item of items) files.push({ path: `${name}/${item.path}`, data: /\.(cs|resx|config|settings)$/i.test(item.path) ? BOM + crlf(item.content.replace(/^﻿/, '')) : item.content });
  for (const lib of libraries) files.push({ path: `${name}/lib/${lib.name}`, data: Buffer.from(lib.data, 'base64') });
  return { kind: 'visualstudio', name, files, open: `${name}.sln` };
}

/**
 * @param workspace  normalized workspace (for settings inheritance and JAR data)
 * @param sources    [{ path, content }] — the student's current files (or the teacher's starter files)
 */
function buildProject({ workspace, lesson, problem, sources }) {
  const options = problem.externalIde;
  if (!options?.enabled) throw new Error('외부 IDE 풀이가 켜진 문제가 아닙니다.');
  const language = resolveSettings(workspace, lesson, problem).language;
  for (const source of sources) if (!validSourcePath(source.path)) throw new Error(`잘못된 파일 경로: ${source.path}`);
  const name = projectName(problem, language);
  if (language === 'java') {
    const libraries = (problem.libraryIds || []).map(id => workspace.libraries.find(lib => lib.id === id)).filter(Boolean);
    return { ...eclipseProject({ name, compliance: options.java?.compliance ?? EXTERNAL_IDE_DEFAULTS.java.compliance, sources, libraries }), directories: (problem.projectFolders || []).map(folder => `src/${folder}`) };
  }
  if (language === 'csharp') {
    const libraries = (problem.libraryIds || []).map(id => workspace.libraries.find(lib => lib.id === id)).filter(lib => lib && /\.dll$/i.test(lib.name));
    return { ...visualStudioProject({ name, framework: options.csharp?.framework ?? EXTERNAL_IDE_DEFAULTS.csharp.framework,
      projectType: options.csharp?.projectType || 'windows-forms', explicitType: !!options.csharp?.projectType, folders: problem.projectFolders || [], sources, libraries, nugetPackages: problem.nugetPackages || [], seed: `${workspace.id}:${problem.id}` }), directories: (problem.projectFolders || []).map(folder => `${name}/${folder}`) };
  }
  throw new Error('외부 IDE 풀이는 Java와 C# 문제만 지원합니다.');
}

/**
 * Write a project to disk. Existing files are never overwritten: once the student starts
 * working in the IDE, the folder belongs to them (later syncing is C5). Returns what was written.
 */
async function materializeProject(project, directory) {
  const root = path.resolve(directory);
  const written = [], kept = [];
  for (const folder of project.directories || []) {
    if (!validSourcePath(folder)) throw new Error('프로젝트 폴더 경로 오류');
    const target = path.resolve(root, ...folder.split('/'));
    if (!target.startsWith(root + path.sep)) throw new Error('프로젝트 폴더 경로 오류');
    await fs.mkdir(target, { recursive: true });
  }
  for (const file of project.files) {
    const target = path.resolve(root, ...file.path.split('/'));
    if (!target.startsWith(root + path.sep)) throw new Error('프로젝트 경로 오류');
    if (fsSync.existsSync(target)) { kept.push(file.path); continue; }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.data, { flag: 'wx' });
    written.push(file.path);
  }
  return { root, open: path.resolve(root, project.open), written, kept };
}

module.exports = { buildProject, materializeProject, projectName, guid, csharpDefaults, javaDefaults };
