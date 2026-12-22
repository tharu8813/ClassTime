'use strict';
// The CI runner maps the build folder to the Internet zone. .NET Framework then refuses
// Assembly.LoadFrom for the student's program (0x80131515), so the WinForms form never opened.
// An internet-origin mark on the built exe reproduces that zone on any Windows PC.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const { CSHARP_HARNESS, encodeScenario, parseHarnessOutput } = require('../core/external-ide/gui-harness.cjs');

test('WinForms harness opens a student program whose file is in the Internet zone', { skip: process.platform !== 'win32', timeout: 120000 }, async t => {
  const { runInSandbox } = require('../core/windows-sandbox.cjs');
  const helper = require('../scripts/build-sandbox.cjs').buildSandbox();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-gui-zone-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const compile = args => { const r = spawnSync(csc, ['/nologo', ...args], { cwd: work, windowsHide: true, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); };
  fs.writeFileSync(path.join(work, 'ClassTimeGui.cs'), CSHARP_HARNESS, 'utf8');
  compile(['/target:exe', '/platform:anycpu', '/codepage:65001', '/out:ClassTimeGui.exe', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', 'ClassTimeGui.cs']);
  fs.writeFileSync(path.join(work, 'Form1.cs'), 'using System.Windows.Forms; namespace Sample { public class Form1 : Form { public Form1() { Controls.Add(new Label { Name = "label", Text = "ok" }); } [System.STAThread] static void Main() { Application.Run(new Form1()); } } }');
  compile(['/target:winexe', '/out:Sample.exe', '/r:System.Windows.Forms.dll', 'Form1.cs']);
  const exe = path.join(work, 'Sample.exe');
  fs.writeFileSync(exe + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
  assert.match(fs.readFileSync(exe + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
  const scenario = path.join(work, 'scenario.txt');
  fs.writeFileSync(scenario, encodeScenario({ form: 'Sample.Form1', steps: [{ action: 'read', target: 'label' }] }), 'utf8');
  const run = await runInSandbox({ binary: path.join(work, 'ClassTimeGui.exe'), args: [scenario, exe], cwd: work, input: '', limit: 30000,
    language: 'native', isolation: 'lowintegrity', desktop: true, helper, memoryMb: 768 });
  const parsed = parseHarnessOutput(run.stdout);
  assert.equal(parsed.steps.get(0)?.ok, true, JSON.stringify({ step: parsed.steps.get(0), run }));
  assert.equal(parsed.values.get(1), 'ok');
  assert.equal(parsed.done, true);
});
