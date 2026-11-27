// The single TCP MIDI link to the Qu: reconnect, active sensing, coalesced writes.
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { Parser, ACTIVE_SENSE, PORT } from './protocol.js';

export class QuClient extends EventEmitter {
  constructor({ host = '', port = PORT } = {}) {
    super();
    this.host = host; this.port = port;
    this.connected = false; this.stopped = true;
    this.pending = new Map();
    this.parser = new Parser((ev) => this.emit('event', ev));
  }
  start() { this.stopped = false; this._connect(); }
  configure(host, port) {
    this.host = host; this.port = port;
    if (this.sock) this.sock.destroy(); else if (!this.stopped) this._connect();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.retry); clearTimeout(this.flushT);
    clearInterval(this.tick);
    if (this.sock) this.sock.destroy();
  }
  _connect() {
    clearTimeout(this.retry);
    if (this.stopped || !this.host || this.sock) return;
    const sock = (this.sock = net.connect({ host: this.host, port: this.port }));
    sock.setNoDelay(true);
    sock.on('connect', () => {
      this.connected = true; this.lastRx = Date.now();
      this.parser = new Parser((ev) => this.emit('event', ev));
      clearInterval(this.tick);
      this.tick = setInterval(() => {
        if (Date.now() - this.lastRx > 6000) return sock.destroy();
        sock.write(ACTIVE_SENSE);
      }, 1000);
      this.emit('connect');
    });
    sock.on('data', (buf) => { this.lastRx = Date.now(); this.parser.feed(buf); });
    sock.on('error', () => {});
    sock.on('close', () => {
      clearInterval(this.tick);
      const was = this.connected;
      this.connected = false; this.sock = null; this.pending.clear();
      if (was) this.emit('close');
      if (!this.stopped) this.retry = setTimeout(() => this._connect(), 2000);
    });
  }
  // Latest write per key wins; flushed every 15 ms in one packet.
  send(key, buf) {
    if (!this.connected) return;
    this.pending.set(key, buf);
    if (!this.flushT) this.flushT = setTimeout(() => this.flush(), 15);
  }
  flush() {
    this.flushT = null;
    if (!this.connected || !this.pending.size) return;
    const out = Buffer.concat([...this.pending.values()]);
    this.pending.clear();
    this.sock.write(out);
  }
  sendNow(buf) { if (this.connected) this.sock.write(buf); }
}
