'use strict';
const { EventEmitter } = require('node:events');

// LSP wire protocol: Content-Length is the UTF-8 BYTE count, not string length.
class LspJsonRpc extends EventEmitter {
  constructor(input, output) {
    super();
    this.input = input;
    this.output = output;
    this.buffer = Buffer.alloc(0);
    this.expected = null;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    output.on('data', chunk => this.onData(chunk));
    output.on('error', error => this.close(error));
    output.on('end', () => this.close(new Error('언어 서버 스트림이 종료됐습니다.')));
    input.on('error', error => this.close(error));
  }
  onData(chunk) {
    if (this.closed) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > 8 * 1024 * 1024) {
      this.close(new Error('언어 서버 메시지가 허용 크기를 초과했습니다.'));
      return;
    }
    while (!this.closed) {
      if (this.expected === null) {
        const end = this.buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const header = this.buffer.subarray(0, end).toString('ascii');
        const length = header.match(/^Content-Length:\s*(\d+)\s*$/im);
        if (!length || Number(length[1]) > 4 * 1024 * 1024 || Number(length[1]) < 1) {
          this.close(new Error('언어 서버의 메시지 헤더가 올바르지 않습니다.'));
          return;
        }
        this.expected = Number(length[1]);
        this.buffer = this.buffer.subarray(end + 4);
      }
      if (this.buffer.length < this.expected) return;
      const payload = this.buffer.subarray(0, this.expected);
      this.buffer = this.buffer.subarray(this.expected);
      this.expected = null;
      let message;
      try { message = JSON.parse(payload.toString('utf8')); }
      catch (_) { continue; }
      if (Object.hasOwn(message, 'id') && !message.method) {
        const pending = this.pending.get(message.id);
        if (pending) {
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) pending.reject(new Error(message.error.message || '언어 서버 요청 실패'));
          else pending.resolve(message.result);
        }
      } else if (message.method && Object.hasOwn(message, 'id')) {
        this.emit('request', message);
      } else if (message.method) this.emit('notification', message);
    }
  }
  send(message) {
    if (this.closed) throw new Error('언어 서버 연결이 종료됐습니다.');
    const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }), 'utf8');
    const header = Buffer.from(`Content-Length: ${payload.length}\r\n\r\n`, 'ascii');
    this.input.write(Buffer.concat([header, payload]));
  }
  notify(method, params) { this.send({ method, params }); }
  respond(id, result = null) { this.send({ id, result }); }
  request(method, params, timeoutMs = 25000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`언어 서버 응답 시간 초과: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  close(error = new Error('언어 서버 연결이 종료됐습니다.')) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer); pending.reject(error);
    }
    this.pending.clear();
    this.emit('closed', error);
  }
}
module.exports = { LspJsonRpc };
