// Allen & Heath Qu MIDI protocol (V1.9): NRPN builders, sysex helpers, incremental parser.
export const PORT = 51325;
export const HDR = [0x00, 0x00, 0x1a, 0x50, 0x11, 0x01, 0x00]; // sysex body after F0
export const ID = { SEND_LEVEL: 0x20, SEND_PAN: 0x16, MASTER: 0x17 };
export const BOX = { 1: 'Qu-16', 2: 'Qu-24', 3: 'Qu-32', 4: 'Qu-Pac', 5: 'Qu-SB' };

export const nrpn = (n, ch, id, va, vx) => {
  const s = 0xb0 | (n & 15);
  return Buffer.from([s, 0x63, ch, s, 0x62, id, s, 0x06, va, s, 0x26, vx]);
};
export const sendLevel = (n, ch, bus, va) => nrpn(n, ch, ID.SEND_LEVEL, va, bus);
export const sendPan = (n, ch, bus, va) => nrpn(n, ch, ID.SEND_PAN, va, bus);
export const masterLevel = (n, bus, va) => nrpn(n, 0x60 + bus, ID.MASTER, va, 0x07);
export const mute = (n, ch, on) =>
  Buffer.from([0x90 | (n & 15), ch, on ? 0x7f : 0x3f, 0x90 | (n & 15), ch, 0x00]);

export const ACTIVE_SENSE = Buffer.from([0xfe]);
export const getState = () => Buffer.from([0xf0, ...HDR, 0x7f, 0x10, 0x01, 0xf7]);
export const nameRequest = (n, ch) => Buffer.from([0xf0, ...HDR, n & 15, 0x01, ch, 0xf7]);
export const sysex = (n, cmd, ...body) => Buffer.from([0xf0, ...HDR, n & 15, cmd, ...body, 0xf7]);

// Decode a sysex payload (bytes between F0 and F7).
export function parseSysex(d) {
  if (d.length < 9) return null;
  for (let i = 0; i < HDR.length; i++) if (d[i] !== HDR[i]) return null;
  const n = d[7], cmd = d[8], body = [...d.slice(9)];
  if (cmd === 0x11) return { type: 'hello', n, boxId: body[0], major: body[1], minor: body[2] };
  if (cmd === 0x14) return { type: 'syncEnd', n };
  if (cmd === 0x02) return { type: 'name', n, ch: body[0], name: decodeName(body.slice(1)) };
  if (cmd === 0x10) return { type: 'getState', n };
  if (cmd === 0x01) return { type: 'nameRequest', n, ch: body[0] };
  return { type: 'other', n, cmd, body };
}

// Names are <=5 chars; the spec says "hex ascii", so also accept hex-pair text when longer than 5.
export function decodeName(bytes) {
  const s = Buffer.from(bytes).toString('latin1').replace(/\0+$/, '');
  if (s.length > 5 && s.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(s)) {
    return Buffer.from(s, 'hex').toString('latin1').trim();
  }
  return s.trim();
}

// Incremental byte parser: running status, realtime bytes anywhere, sysex.
export class Parser {
  constructor(onEvent) {
    this.on = onEvent;
    this.status = 0; this.args = []; this.need = 0; this.sx = null; this.ch = [];
  }
  feed(buf) {
    for (const b of buf) this.byte(b);
  }
  byte(b) {
    if (b >= 0xf8) { if (b === 0xfe) this.on({ type: 'sense' }); return; }
    if (b === 0xf0) { this.sx = []; this.status = 0; return; }
    if (b === 0xf7) {
      if (this.sx) { this.on({ type: 'sysex', data: Buffer.from(this.sx) }); this.sx = null; }
      return;
    }
    if (b >= 0x80) {
      this.sx = null; this.status = b; this.args = [];
      const t = b & 0xf0;
      this.need = t === 0xc0 || t === 0xd0 ? 1 : 2;
      return;
    }
    if (this.sx) { this.sx.push(b); return; }
    if (!this.status) return;
    this.args.push(b);
    if (this.args.length === this.need) { this.msg(this.status, this.args); this.args = []; }
  }
  msg(status, [a, b]) {
    const n = status & 15, t = status & 0xf0;
    if (t === 0x90 || t === 0x80) {
      this.on({ type: 'note', n, note: a, vel: b, on: t === 0x90 && b > 0 });
    } else if (t === 0xb0) {
      const st = (this.ch[n] ||= {});
      if (a === 0x63) st.ch = b;
      else if (a === 0x62) st.id = b;
      else if (a === 0x06) st.va = b;
      else if (a === 0x26 && st.ch != null && st.id != null && st.va != null) {
        this.on({ type: 'nrpn', n, ch: st.ch, id: st.id, va: st.va, vx: b });
      }
    }
  }
}
