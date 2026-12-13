'use strict';
// Stand-in for the two `docker` calls the Worker integration tests make against the disposable stack:
//   docker ps --filter name=supabase_db_ --format {{.Names}}
//   docker exec -i <name> psql <args...>
// In restored-backup serve mode the database runs inside the isolated VM (scripts/offline-restore/serve.py),
// so psql is relayed to the guest bridge on 127.0.0.1 with this run's token. Nothing else is accepted.
const net = require('node:net');

const NAME = 'supabase_db_restored_vm';

function frames(onFrame) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5) {
      const size = buffer.readUInt32BE(1);
      if (buffer.length < 5 + size) break;
      onFrame(buffer[0], buffer.subarray(5, 5 + size));
      buffer = buffer.subarray(5 + size);
    }
  };
}

function bridge(args, { port, token, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let code = null;
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write(JSON.stringify({ token, args }) + '\n');
      if (stdin) {
        stdin.on('data', (chunk) => socket.write(chunk));
        stdin.on('end', () => socket.end());
      } else {
        socket.end();
      }
    });
    socket.on('data', frames((kind, data) => {
      if (kind === 1) stdout.write(data);
      else if (kind === 2) stderr.write(data);
      else if (kind === 3) code = Number(data.toString());
    }));
    socket.on('close', () => (code === null ? reject(Error('Bridge closed without exit status')) : resolve(code)));
  });
}

function parse(argv) {
  if (argv[0] === 'ps' && argv.includes('name=supabase_db_')) return { ps: true };
  if (argv[0] === 'exec') {
    const rest = argv.slice(1).filter((a) => a !== '-i');
    if (rest[0] === NAME && rest[1] === 'psql') return { psql: rest.slice(1) };
  }
  throw Error('Unsupported docker stand-in call');
}

async function main() {
  const port = Number(process.env.CLASSTIME_DB_BRIDGE);
  const token = process.env.CLASSTIME_DB_BRIDGE_TOKEN || '';
  if (!(port > 1024) || token.length < 32) throw Error('Restored VM bridge not configured');
  const call = parse(process.argv.slice(2));
  if (call.ps) {
    process.stdout.write(NAME + '\n');
    return 0;
  }
  return bridge(call.psql, { port, token });
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 125; });
}

module.exports = { NAME, bridge, frames, parse };
