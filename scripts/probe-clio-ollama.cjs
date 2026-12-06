'use strict';
// Run after starting the managed runtime and downloading the model in ClassTime.
// No automatic installation, download, model switching or external-server requests.
const { probeModel } = require('../core/ai/model-probe.cjs');
const { complete, checkModel } = require('../core/ai/providers.cjs');

async function main() {
  const [model, port = '11535', samples = '1', ...extra] = process.argv.slice(2);
  const count = Number(samples);
  if (!model || !['11535', '11536', '11434'].includes(port) || !/^[1-5]$/.test(samples) || extra.length) {
    throw new Error('Usage: node scripts/probe-clio-ollama.cjs <installed-model> [11535|11536|11434] [samples:1-5]');
  }
  checkModel(model, 'ollama');
  const base = 'http://127.0.0.1:' + port;
  const get = async endpoint => {
    const response = await fetch(base + endpoint, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('Ollama HTTP ' + response.status);
    return response.json();
  };
  const catalog = await get('/api/tags');
  if (!catalog.models?.some(item => item.name === model || item.model === model)) throw new Error('Model not installed; download it explicitly in ClassTime first.');
  const runs = [];
  const service = { run: (target, request) => complete({ ...request, ...target, baseURL: base + '/v1' }) };
  for (let i = 0; i < count; i++) {
    const start = Date.now();
    const result = await probeModel(service, { provider: 'ollama', model }, { nativeTools: true, roundTrip: true });
    runs.push({ ...result, elapsedMs: Date.now() - start });
    if (!result.checksPassed) break; // Do not repeatedly request a broken model.
  }
  const times = runs.map(run => run.elapsedMs).sort((a, b) => a - b);
  const median = times.length % 2 ? times[Math.floor(times.length / 2)] : (times[times.length / 2 - 1] + times[times.length / 2]) / 2;
  const report = { ...runs[0], checksPassed: runs.length === count && runs.every(run => run.checksPassed),
    samplesRequested: count, samplesCompleted: runs.length,
    elapsedMs: { first: runs[0].elapsedMs, min: times[0], median, max: times.at(-1) },
    runs };
  // Ollama reports loaded model memory, not total process memory or peak usage.
  try {
    const loaded = (await get('/api/ps')).models?.find(item => item.name === model || item.model === model);
    report.loadedModelBytes = loaded?.size ?? null;
    report.loadedVramBytes = loaded?.size_vram ?? null;
  } catch { report.loadedModelBytes = null; report.loadedVramBytes = null; }
  console.log(JSON.stringify(report, null, 2));
  if (!report.checksPassed) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
