'use strict';
const fsSync = require('node:fs');
const path = require('node:path');
const { inspect, subdirs } = require('../toolchain/layout.cjs');

// Same set the .NET SDK adds for console apps with ImplicitUsings, so lessons written for
// `dotnet new console` compile unchanged.
const IMPLICIT_USINGS = ['System', 'System.Collections.Generic', 'System.IO', 'System.Linq', 'System.Net.Http', 'System.Threading', 'System.Threading.Tasks'];

/** The newest complete SDK in a dotnet root, with its compiler and reference assemblies. */
function csharpToolchain(root) {
  const sdk = inspect('csharp', root).find(item => item.complete);
  if (!sdk) throw new Error('.NET SDK 구성이 완전하지 않습니다. 앱 설정 › 실행 환경에서 검사하세요.');
  const refBase = path.join(root, 'packs', 'Microsoft.NETCore.App.Ref', sdk.features.refPack, 'ref');
  const tfm = subdirs(refBase).filter(name => /^net\d+\.\d+$/.test(name)).sort().at(-1);
  if (!tfm) throw new Error('.NET 참조 어셈블리를 찾지 못했습니다.');
  const refDir = path.join(refBase, tfm);
  const references = fsSync.readdirSync(refDir).filter(name => name.endsWith('.dll'));
  return { dotnet: path.join(root, 'dotnet.exe'), csc: path.join(root, 'sdk', sdk.version, 'Roslyn', 'bincore', 'csc.dll'), refDir, references, tfm, runtimeVersion: sdk.features.runtimeVersion, sdkVersion: sdk.version };
}

function csharpBootstrap() {
  return `namespace ClassTime.Runtime {
  internal static class Utf8Console {
    [System.Runtime.CompilerServices.ModuleInitializer]
    internal static void Setup() {
      var utf8 = new System.Text.UTF8Encoding(false);
      System.Console.InputEncoding = utf8;
      System.Console.OutputEncoding = utf8;
    }
  }
}`;
}

// Compiler messages mention the sandbox's temporary drive letter; students should see "Program.cs(3,5)".
const cleanPaths = text => String(text || '').replace(/\b[D-Z]:\\(?:[^\\\r\n:]+\\)*(?=[^\\\r\n]+\.(?:cs|py)\b)/g, '');

module.exports = { csharpToolchain, csharpBootstrap, cleanPaths, IMPLICIT_USINGS };
