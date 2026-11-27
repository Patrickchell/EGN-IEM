// Qu simulator for development and tests: speaks enough of the protocol to exercise the app.
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { Parser, parseSysex, nrpn, sysex, ID, PORT } from './protocol.js';
import { idxToDb, DB } from './levels.js';
import { makeLaw } from './panlaw.js';

export function createSim({ port = 0, echo = true, centreLossDb = 3.0103, boxId = 2, initial = [], names = {} } = {}) {
  const law = makeLaw(centreLossDb);
  const state = new Map(); // "id:ch:vx" -> va
  for (const { bus, ch, level, pan } of initial) {
    state.set(`${ID.SEND_LEVEL}:${ch}:${bus}`, level);
    if (pan != null) state.set(`${ID.SEND_PAN}:${ch}:${bus}`, pan);
  }
  const socks = new Set();
  const writeAll = (b) => socks.forEach((s) => s.write(b));

  const server = net.createServer((sock) => {
    socks.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => socks.delete(sock));
    const parser = new Parser((ev) => {
      if (ev.type === 'nrpn') {
        state.set(`${ev.id}:${ev.ch}:${ev.vx}`, ev.va);
        if (echo) sock.write(nrpn(ev.n, ev.ch, ev.id, ev.va, ev.vx));
      } else if (ev.type === 'sysex') {
        const m = parseSysex(ev.data);
        if (m?.type === 'getState') {
          sock.write(sysex(0, 0x11, boxId, 1, 9));
          for (const [k, va] of state) {
            const [id, ch, vx] = k.split(':').map(Number);
            sock.write(nrpn(0, ch, id, va, vx));
          }
          sock.write(sysex(0, 0x14));
        } else if (m?.type === 'nameRequest') {
          const nm = names[m.ch];
          if (nm) sock.write(sysex(0, 0x02, m.ch, ...Buffer.from(nm, 'latin1')));
        }
      }
    });
    sock.on('data', (b) => parser.feed(b));
  });
  const sense = setInterval(() => writeAll(Buffer.from([0xfe])), 300);
  sense.unref();

  const get = (id, ch, bus) => state.get(`${id}:${ch}:${bus}`);
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    port: server.address().port,
    state,
    // Simulate a hand on the desk.
    deskSet(bus, ch, { level, pan }) {
      if (level != null) { state.set(`${ID.SEND_LEVEL}:${ch}:${bus}`, level); writeAll(nrpn(0, ch, ID.SEND_LEVEL, level, bus)); }
      if (pan != null) { state.set(`${ID.SEND_PAN}:${ch}:${bus}`, pan); writeAll(nrpn(0, ch, ID.SEND_PAN, pan, bus)); }
    },
    // dB the listener on app mix 1..10 actually hears for a channel, using the sim's own pan law.
    outputDb(mix, ch) {
      const bus = mix <= 4 ? mix - 1 : 4 + ((mix - 5) >> 1);
      const lv = get(ID.SEND_LEVEL, ch, bus) ?? 0;
      if (!lv) return -Infinity;
      if (mix <= 4) return idxToDb(lv);
      const p = get(ID.SEND_PAN, ch, bus) ?? 37;
      return DB[lv] + ((mix - 5) & 1 ? law.R[p] : law.L[p]);
    },
    close: () => new Promise((r) => { clearInterval(sense); socks.forEach((s) => s.destroy()); server.close(() => r()); }),
  })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sim = await createSim({ port: Number(process.env.PORT) || PORT,
    names: { 0x20: 'Kick', 0x21: 'Snare', 0x25: 'OH L', 0x26: 'OH R', 0x27: 'Bass', 0x28: 'Gtr 1', 0x2f: 'Vox 1' } });
  console.log(`Qu simulator listening on 127.0.0.1:${sim.port}`);
}
