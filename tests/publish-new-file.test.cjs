'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { publishNewFile } = require('../core/publish-new-file.cjs');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const noLinks = () => fail('ENOTSUP');
test('하드 링크를 지원하지 않는 저장장치에서도 전체 바이트를 검증하고 기존 파일을 덮어쓰지 않는다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-publish-copy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'staged'), target = path.join(dir, 'new.classworkspace');
  const data = require('node:crypto').randomBytes(2 * 1024 * 1024 + 19);
  fs.writeFileSync(source, data);
  assert.equal(publishNewFile(source, target, { link: noLinks }), 'copy');
  assert.deepEqual(fs.readFileSync(target), data);
  assert.throws(() => publishNewFile(source, target, { link: noLinks }), { code: 'EEXIST' });
  assert.deepEqual(fs.readFileSync(target), data);
  assert.deepEqual(fs.readFileSync(source), data);
});
test('USB 복사 중 쓰기 오류·재읽기 불일치·일반 I/O 실패 시 기존 백업을 보존한다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-publish-failure-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'staged'), target = path.join(dir, 'new'), existing = path.join(dir, 'old');
  fs.writeFileSync(source, 'verified bytes'); fs.writeFileSync(existing, 'existing backup');
  assert.throws(() => publishNewFile(source, target, { link: noLinks, write(fd, buffer, start, length, position) {
    fs.writeSync(fd, buffer, start, Math.min(length, 2), position); fail('ENOSPC');
  } }), { code: 'ENOSPC' });
  assert.equal(fs.existsSync(target), false);
  assert.throws(() => publishNewFile(source, target, { link: noLinks, write(fd, buffer, start, length, position) {
    return fs.writeSync(fd, Buffer.alloc(length, 0), 0, length, position);
  } }), /무결성/);
  assert.equal(fs.existsSync(target), false);
  assert.throws(() => publishNewFile(source, target, { link: () => fail('EIO') }), { code: 'EIO' });
  assert.equal(fs.existsSync(target), false);
  assert.throws(() => publishNewFile(source, existing, { link: noLinks }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(existing, 'utf8'), 'existing backup');
  assert.equal(fs.readFileSync(source, 'utf8'), 'verified bytes');
});
