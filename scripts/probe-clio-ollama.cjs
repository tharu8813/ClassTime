'use strict';
// Run after starting the managed runtime and downloading the model in ClassTime.
// No automatic installation, download, model switching or external-server requests.
const { probeModel } = require('../core/ai/model-probe.cjs');
const { complete, checkModel } = require('../core/ai/providers.cjs');

async function main() {
  const [model, port = '11535'] = process.argv.slice(2);
  if (!model || !['11535', '11536', '11434'].includes(port)) {
    throw new Error('Usage: node scripts/probe-clio-ollama.cjs <installed-model> [11535|11536|11434]');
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
  const report = await probeModel({ run: (target, request) => complete({ ...request, ...target, baseURL: base + '/v1' }) },
    { provider: 'ollama', model }, { nativeTools: true, roundTrip: true });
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
