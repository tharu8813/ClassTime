// `docker` for the disposable stack in CI. For a restored backup served from the isolated VM
// (scripts/offline-restore/serve-run.cjs) the same calls go through the token-bound psql bridge shim.
const shim = process.env['CLASSTIME_DB_SHIM'];

export const dockerBin = shim ? process.execPath : 'docker';
export const dockerArgs = (args: string[]): string[] => (shim ? [shim, ...args] : args);
