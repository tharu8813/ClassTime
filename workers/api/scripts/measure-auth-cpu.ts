// Measures the CPU cost of the authentication path (docs/roadmaps prompt Phase 1: target p95 < 5 ms).
// Runs the production verification code (`verifyWithKeySet`: ES256 signature + claim checks) and the
// Bearer parsing on Node's WebCrypto. workerd uses the same BoringSSL-class primitives; Workers do not
// expose a precise CPU clock, so this local figure is the reference until `wrangler tail` CPU data exists.
//
//   npm run measure:auth -- [iterations]
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { issuerFor, parseBearer, verifyWithKeySet } from '../src/auth/jwt.ts';

const iterations = Number(process.argv[2] ?? 2000);
const supabaseUrl = 'http://supabase.test';
const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
const keySet = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k', alg: 'ES256', use: 'sig' }] });
const now = Math.floor(Date.now() / 1000);
const token = await new SignJWT({ role: 'authenticated', session_id: crypto.randomUUID() })
  .setProtectedHeader({ alg: 'ES256', kid: 'k', typ: 'JWT' })
  .setIssuer(issuerFor(supabaseUrl))
  .setAudience('authenticated')
  .setSubject(crypto.randomUUID())
  .setIssuedAt(now)
  .setExpirationTime(now + 3600)
  .sign(privateKey);
const header = `Bearer ${token}`;

const run = async () => {
  const parsed = parseBearer(header);
  if (!parsed) throw new Error('parse failed');
  await verifyWithKeySet(parsed, keySet, issuerFor(supabaseUrl));
};

for (let i = 0; i < 200; i += 1) await run(); // warm-up (JIT, key import cache)

// Per-iteration wall time is an upper bound for CPU here (no I/O in the path). process.cpuUsage() is too
// coarse per call on Windows (~15.6 ms ticks), so total CPU is only reported as a mean over all iterations.
const samples: number[] = [];
const cpuStart = process.cpuUsage();
for (let i = 0; i < iterations; i += 1) {
  const start = performance.now();
  await run();
  samples.push(performance.now() - start);
}
const cpu = process.cpuUsage(cpuStart);
samples.sort((a, b) => a - b);
const pick = (q: number) => samples[Math.min(samples.length - 1, Math.floor(q * samples.length))] ?? 0;
const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
const round = (n: number) => Math.round(n * 1000) / 1000;
console.log(JSON.stringify({
  iterations,
  node: process.version,
  wallMsPerVerify: { mean: round(mean), p50: round(pick(0.5)), p95: round(pick(0.95)), p99: round(pick(0.99)) },
  processCpuMsPerVerifyMean: round((cpu.user + cpu.system) / 1000 / iterations),
  targetP95Ms: 5,
}, null, 2));
