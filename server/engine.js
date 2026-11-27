// Mix 1-10 -> Qu bus mapping, gains store, echo filter, desk-change adoption.
import { EventEmitter } from 'node:events';
import { DB, UNITY, idxToDb, dbToIdx } from './levels.js';
import { makeLaw, encodePair, decodePair, PAN_CENTRE } from './panlaw.js';
import * as P from './protocol.js';

export const busOf = (mix) =>
  mix <= 4 ? { bus: mix - 1, side: null } : { bus: 4 + ((mix - 5) >> 1), side: (mix - 5) & 1 };

const DEFAULTS = { host: '', port: P.PORT, ceilingDb: 6, centreLossDb: 3.0103 };
const ECHO_MS = 2500;
const round1 = (x) => (x === -Infinity ? null : Math.round(x * 10) / 10);

export class Engine extends EventEmitter {
  constructor({ store, client, overrides = {} }) {
    super();
    this.store = store; this.client = client;
    this.cfg = { ...DEFAULTS, ...store.read('config.json', {}), ...overrides };
    this.gains = store.read('gains.json', {});
    this.layouts = store.read('layouts.json', {});
    this.desk = new Map();   // "bus:ch" -> {level, pan}
    this.sent = new Map();   // "id:ch:vx" -> {va, t}
    this.names = {}; this.box = null; this.midiCh = 0;
    this.syncing = false; this.synced = false;
    this._rebuild();
    client.on('connect', () => this._onConnect());
    client.on('close', () => { this.synced = false; this.syncing = false; this.emit('status'); });
    client.on('event', (ev) => this._onEvent(ev));
  }

  _rebuild() {
    this.law = makeLaw(this.cfg.centreLossDb);
    this.ceilIdx = dbToIdx(this.cfg.ceilingDb);
  }

  // ---- status / catalogue ------------------------------------------------
  status() {
    return { connected: this.client.connected, synced: this.synced, box: this.box ? (P.BOX[this.box.boxId] || 'Qu') : null,
      version: this.box ? `${this.box.major}.${this.box.minor}` : null };
  }
  catalogue() {
    const inputs = { 1: 16, 2: 24, 3: 32 }[this.box?.boxId] || 24;
    const list = [];
    for (let i = 1; i <= inputs; i++) list.push({ ch: 0x1f + i, tag: `Ch ${i}`, kind: 'input' });
    for (let i = 1; i <= 3; i++) list.push({ ch: 0x3f + i, tag: `ST${i}`, kind: 'st' });
    for (let i = 1; i <= 4; i++) list.push({ ch: 0x07 + i, tag: `FX${i}`, kind: 'fx' });
    return list.map((c) => ({ ...c, name: this.names[c.ch] || c.tag }));
  }
  mixNames() {
    const o = {};
    for (let m = 1; m <= 10; m++) o[m] = this.layouts[m]?.name || '';
    return o;
  }

  // ---- connection / sync -------------------------------------------------
  _onConnect() {
    this.syncing = true; this.synced = false; this.desk.clear(); this.sent.clear();
    this.client.sendNow(P.getState());
    clearTimeout(this.syncT);
    this.syncT = setTimeout(() => this.syncing && this._syncEnd(), 4000);
    this.emit('status');
  }
  _syncEnd() {
    clearTimeout(this.syncT);
    this.syncing = false; this.synced = true;
    this._reconcile();
    this.emit('status');
    this._requestNames();
    this.emit('synced');
  }
  whenSynced() {
    return this.synced ? Promise.resolve() : new Promise((r) => this.once('synced', r));
  }
  _requestNames() {
    const chs = this.catalogue().map((c) => c.ch);
    const next = () => {
      const ch = chs.shift();
      if (ch == null || !this.client.connected) return;
      this.client.sendNow(P.nameRequest(this.midiCh, ch));
      this.nameT = setTimeout(next, 8);
    };
    clearTimeout(this.nameT); next();
  }
  _onEvent(ev) {
    if (ev.type === 'nrpn') return this._onNrpn(ev);
    if (ev.type !== 'sysex') return;
    const m = P.parseSysex(ev.data);
    if (!m) return;
    if (m.type === 'hello') { this.box = m; this.midiCh = m.n & 15; this.emit('status'); }
    else if (m.type === 'syncEnd') this._syncEnd();
    else if (m.type === 'name') {
      this.names[m.ch] = m.name;
      clearTimeout(this.catT);
      this.catT = setTimeout(() => this.emit('catalogue'), 100);
    }
  }

  // ---- gains -------------------------------------------------------------
  _g(mix, ch) { return ((this.gains[mix] ||= {})[ch] ||= { db: null, mute: false }); }
  wanted(mix, ch) {
    const g = this.gains[mix]?.[ch];
    return !g || g.mute || g.db == null ? -Infinity : g.db;
  }
  gainsFor(mix) {
    const o = {};
    for (const [ch, g] of Object.entries(this.gains[mix] || {})) o[ch] = this._view(g);
    return o;
  }
  _view(g) { return { idx: g.db == null ? 0 : dbToIdx(g.db), mute: !!g.mute }; }

  setGain(mix, chs, { idx, mute }) {
    for (const ch of chs) {
      const g = this._g(mix, ch);
      if (idx != null) {
        const i = Math.max(0, Math.min(this.ceilIdx, Math.round(idx)));
        g.db = i === 0 ? null : DB[i];
      }
      if (mute != null) g.mute = !!mute;
      this._push(mix, ch);
      this.emit('gain', { mix, ch, ...this._view(g) });
    }
    this._scheduleSave();
  }

  _out(id, ch, bus, va) {
    this.sent.set(`${id}:${ch}:${bus}`, { va, t: Date.now() });
    const n = this.midiCh;
    const buf = id === P.ID.SEND_LEVEL ? P.sendLevel(n, ch, bus, va) : P.sendPan(n, ch, bus, va);
    this.client.send(`${id}:${ch}:${bus}`, buf);
    const d = this._d(bus, ch);
    if (id === P.ID.SEND_LEVEL) d.level = va; else d.pan = va;
  }
  _d(bus, ch) {
    const k = `${bus}:${ch}`;
    if (!this.desk.has(k)) this.desk.set(k, {});
    return this.desk.get(k);
  }
  _push(mix, ch) {
    const { bus, side } = busOf(mix);
    if (side === null) {
      this._out(P.ID.SEND_LEVEL, ch, bus, Math.min(this.ceilIdx, dbToIdx(this.wanted(mix, ch))));
      return;
    }
    const a = side === 0 ? mix : mix - 1;
    const e = encodePair(this.wanted(a, ch), this.wanted(a + 1, ch), this.law, this.ceilIdx);
    this._out(P.ID.SEND_LEVEL, ch, bus, e.level);
    this._out(P.ID.SEND_PAN, ch, bus, e.pan);
  }

  // ---- desk -> app -------------------------------------------------------
  _onNrpn({ n, ch, id, va, vx }) {
    this.midiCh = n;
    const level = id === P.ID.SEND_LEVEL && vx <= 6, pan = id === P.ID.SEND_PAN && vx >= 4 && vx <= 6;
    if (!level && !pan) return;
    const e = this.sent.get(`${id}:${ch}:${vx}`);
    if (e && e.va === va && Date.now() - e.t < ECHO_MS) return;
    const d = this._d(vx, ch);
    if (level) d.level = va; else d.pan = va;
    if (!this.syncing) { this._adopt(vx, ch); this._scheduleSave(); }
  }
  _deskDb(bus, ch) {
    const d = this.desk.get(`${bus}:${ch}`);
    if (!d || d.level == null) return null;
    if (bus <= 3) return [idxToDb(d.level)];
    const { a, b } = decodePair(d.level, d.pan ?? PAN_CENTRE, this.law);
    return [a, b];
  }
  _adopt(bus, ch) {
    const v = this._deskDb(bus, ch);
    if (!v) return;
    const first = bus <= 3 ? bus + 1 : 5 + (bus - 4) * 2;
    v.forEach((db, i) => {
      const g = this._g(first + i, ch);
      if (!(g.mute && db === -Infinity)) g.db = round1(db);
      this.emit('gain', { mix: first + i, ch, ...this._view(g) });
    });
  }
  _reconcile() {
    for (const k of [...this.desk.keys()]) {
      const [bus, ch] = k.split(':').map(Number);
      const v = this._deskDb(bus, ch);
      if (!v) continue;
      const first = bus <= 3 ? bus + 1 : 5 + (bus - 4) * 2;
      const keep = v.every((db, i) => {
        const g = this.gains[first + i]?.[ch];
        if (!g) return false;
        const w = this.wanted(first + i, ch);
        return w === db || (w !== -Infinity && db !== -Infinity && Math.abs(w - db) < 1);
      });
      if (!keep) this._adopt(bus, ch);
    }
    this._scheduleSave();
  }

  // ---- admin -------------------------------------------------------------
  initBuses() {
    if (!this.client.connected) return false;
    for (let bus = 0; bus < 7; bus++) this.client.send(`m${bus}`, P.masterLevel(this.midiCh, bus, UNITY));
    return true;
  }
  publicConfig() { return { ...this.cfg }; }
  updateConfig(p) {
    const c = this.cfg, old = { ...c };
    if (typeof p.host === 'string') c.host = p.host.trim();
    if (Number.isInteger(p.port) && p.port > 0 && p.port < 65536) c.port = p.port;
    if (Number.isFinite(p.ceilingDb)) c.ceilingDb = Math.max(-10, Math.min(10, p.ceilingDb));
    if (Number.isFinite(p.centreLossDb)) c.centreLossDb = Math.max(0, Math.min(6, p.centreLossDb));
    this.store.write('config.json', c);
    this._rebuild();
    if (c.host !== old.host || c.port !== old.port) this.client.configure(c.host, c.port);
    else if (c.centreLossDb !== old.centreLossDb && this.synced) {
      for (const a of [5, 7, 9]) {
        const set = new Set([...Object.keys(this.gains[a] || {}), ...Object.keys(this.gains[a + 1] || {})]);
        for (const ch of set) this._push(a, Number(ch));
      }
    }
    this.emit('config');
  }

  // ---- layouts -----------------------------------------------------------
  defaultLayout() {
    return { name: '', me: null, items: this.catalogue().map((c) =>
      ({ id: `c${c.ch}`, label: '', hidden: c.kind === 'fx', members: [c.ch] })) };
  }
  getLayout(mix) { return this.layouts[mix] || this.defaultLayout(); }
  saveLayout(mix, l) {
    const items = (Array.isArray(l?.items) ? l.items : []).slice(0, 200).map((i) => ({
      id: String(i.id).slice(0, 24), label: String(i.label || '').slice(0, 24), hidden: !!i.hidden,
      members: (Array.isArray(i.members) ? i.members : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 128).slice(0, 8),
    })).filter((i) => i.id && i.members.length);
    const me = items.some((i) => i.id === l?.me) ? l.me : null;
    this.layouts[mix] = { name: String(l?.name || '').slice(0, 24), me, items };
    this.store.write('layouts.json', this.layouts);
    this.emit('layout', mix);
    this.emit('mixNames');
    return this.layouts[mix];
  }

  // ---- persistence -------------------------------------------------------
  _scheduleSave() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => this.flush(), 300);
  }
  flush() {
    clearTimeout(this.saveT);
    this.store.write('gains.json', this.gains);
  }
  close() {
    this.flush();
    clearTimeout(this.syncT); clearTimeout(this.nameT); clearTimeout(this.catT);
    this.client.stop();
  }
}
