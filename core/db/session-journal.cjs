'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../atomic-file.cjs');

const NAME = /^ct_grade_[a-f0-9]{32}$/;
const PROOF = /^[a-f0-9]{64}$/;
const MARKER = /^ct_owner_[a-f0-9]{32}$/;
function validProof(value) { return !!value && MARKER.test(value.marker) && PROOF.test(value.digest) && PROOF.test(value.endpoint); }
const STATES = new Set(['planned', 'creating', 'owned', 'review']);
function valid(record) {
  return record && NAME.test(record.name) && ['mysql', 'mssql'].includes(record.engine)
    && Number.isSafeInteger(record.pid) && record.pid > 0 && STATES.has(record.state)
    && Number.isFinite(Date.parse(record.updatedAt));
}
function processState(pid) {
  try { process.kill(pid, 0); return 'running'; }
  catch (error) { return error.code === 'ESRCH' ? 'stopped' : 'unknown'; }
}
function createSessionJournal(directory, { pid = process.pid, now = () => new Date(), probe = processState } = {}) {
  function filename(name) {
    if (!NAME.test(name)) throw new Error('임시 DB 기록 이름 오류');
    return path.join(directory, name + '.json');
  }
  async function read(name) {
    const target = filename(name);
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.size > 4096) return null;
      const data = JSON.parse(await fs.readFile(target, 'utf8'));
      return valid(data) && data.name === name ? data : null;
    } catch { return null; }
  }
  function publicRecord(data) {
    return { name:data.name, engine:data.engine, state:data.state, updatedAt:data.updatedAt, owner:probe(data.pid), verifiable:validProof(data.proof) };
  }
  return {
    async read(name) { const data = await read(name); return data ? { ...data, owner:probe(data.pid) } : null; },
    async record({ name, engine, state, proof }) {
      const data = { name, engine, state, pid, updatedAt: now().toISOString(), ...(validProof(proof) ? { proof: { marker:proof.marker, digest:proof.digest, endpoint:proof.endpoint } } : {}) };
      if (!valid(data)) throw new Error('임시 DB 기록 형식 오류');
      await writeAtomic(filename(name), JSON.stringify(data));
    },
    async forget(name) { await fs.rm(filename(name), { force: true }); },
    async list() {
      let files;
      try { files = await fs.readdir(directory, { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const records = [];
      for (const file of files.filter(f => f.isFile() && NAME.test(f.name.replace(/\.json$/, '')) && f.name.endsWith('.json')).slice(0, 1000)) {
        try {
          const target = path.join(directory, file.name);
          if ((await fs.stat(target)).size > 4096) continue;
          const data = JSON.parse(await fs.readFile(target, 'utf8'));
          if (!valid(data) || file.name !== data.name + '.json') continue;
          records.push(publicRecord(data));
        } catch { /* damaged records are never treated as proof of ownership */ }
      }
      return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
  };
}
module.exports = { createSessionJournal, validProof };
