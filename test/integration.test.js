import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createSim } from '../server/sim.js';
import { startServer } from '../server/index.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => wait(90);
const KICK = 0x20, SNARE = 0x21;

async function rig(simOpts = {}, dataDir) {
  const sim = await createSim({ names: { [KICK]: 'Kick' }, ...simOpts });
  dataDir ||= fs.mkdtempSync(path.join(os.tmpdir(), 'iem-'));
  const app = await startServer({ port: 0, dataDir, quHost: '127.0.0.1', quPort: sim.port });
  await app.engine.whenSynced();
  return { sim, app, dataDir, e: app.engine,
    stop: async () => { await app.close(); await sim.close(); } };
}
const near = (a, b, tol = 0.7) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('mono mixes 1-4 drive their own bus send level', async () => {
  const r = await rig();
  r.e.setGain(1, [KICK], { idx: 0x62 });
  r.e.setGain(3, [KICK], { idx: 0x3f });
  await settle();
  near(r.sim.outputDb(1, KICK), 0, 0.01);
  near(r.sim.outputDb(3, KICK), -10, 0.01);
  assert.equal(r.sim.outputDb(2, KICK), -Infinity);
  await r.stop();
});

test('mixes 5 and 6 are independent mono mixes on one stereo bus', async () => {
  const r = await rig();
  r.e.setGain(5, [KICK], { idx: 0x62 });   // 0 dB
  r.e.setGain(6, [KICK], { idx: 0x3f });   // -10 dB
  await settle();
  near(r.sim.outputDb(5, KICK), 0); near(r.sim.outputDb(6, KICK), -10);
  r.e.setGain(6, [KICK], { mute: true });
  await settle();
  near(r.sim.outputDb(5, KICK), 0); assert.equal(r.sim.outputDb(6, KICK), -Infinity);
  // echoed writes must not have been adopted over the wanted values
  assert.equal(r.e.gains[5][KICK].db, 0);
  await r.stop();
});

test('all ten mixes hold different values at once', async () => {
  const r = await rig();
  const want = {};
  for (let m = 1; m <= 10; m++) { want[m] = -2 * m; r.e.setGain(m, [KICK, SNARE], { idx: dbIdx(-2 * m) }); }
  await settle();
  for (let m = 1; m <= 10; m++) for (const ch of [KICK, SNARE]) near(r.sim.outputDb(m, ch), want[m], 1.1);
  await r.stop();
});
import { dbToIdx } from '../server/levels.js';
const dbIdx = dbToIdx;

test('desk changes are adopted and broadcast', async () => {
  const r = await rig();
  r.e.setGain(2, [KICK], { idx: 0x62 });
  await settle();
  r.sim.deskSet(1, KICK, { level: 0x3f });          // bus 1 = app mix 2
  await settle();
  near(r.e.gains[2][KICK].db, -10, 0.01);
  r.sim.deskSet(4, SNARE, { level: 0x62, pan: 0 }); // bus 4: full left => only mix 5 hears it
  await settle();
  near(r.e.gains[5][SNARE].db, 0, 0.1);
  assert.equal(r.e.gains[6][SNARE].db, null);
  await r.stop();
});

test('stored gains survive a restart and win when they still match the desk', async () => {
  const r = await rig();
  r.e.setGain(7, [KICK], { idx: 0x4f }); r.e.setGain(8, [KICK], { idx: 0x62 });
  await settle();
  const { sim, dataDir } = r;
  await r.app.close();
  const app2 = await startServer({ port: 0, dataDir, quHost: '127.0.0.1', quPort: sim.port });
  await app2.engine.whenSynced();
  assert.equal(app2.engine.gains[7][KICK].db, -5);
  assert.equal(app2.engine.gains[8][KICK].db, 0);
  await app2.close(); await sim.close();
});

test('names are fetched into the catalogue', async () => {
  const r = await rig();
  await wait(300);
  assert.equal(r.e.catalogue().find((c) => c.ch === KICK).name, 'Kick');
  assert.equal(r.e.status().box, 'Qu-24');
  await r.stop();
});

test('layouts API round-trips and sanitises', async () => {
  const r = await rig();
  const base = `http://127.0.0.1:${r.app.port}`;
  const def = await (await fetch(`${base}/api/layout/3`)).json();
  assert.ok(def.items.length >= 24);
  const put = await fetch(`${base}/api/layout/3`, { method: 'PUT', body: JSON.stringify({ name: 'Bass', me: 'a',
    items: [{ id: 'a', label: 'Kick', members: [KICK] }, { id: 'b', members: [] }] }) });
  const saved = await put.json();
  assert.equal(saved.items.length, 1); assert.equal(saved.me, 'a'); assert.equal(saved.name, 'Bass');
  assert.equal((await (await fetch(`${base}/api/layout/3`)).json()).name, 'Bass');
  assert.equal((await fetch(`${base}/api/layout/11`)).status, 404);
  await r.stop();
});

test('websocket: subscribe, set, receive gain', async () => {
  const r = await rig();
  const ws = new WebSocket(`ws://127.0.0.1:${r.app.port}/ws`);
  const got = [];
  ws.on('message', (d) => got.push(JSON.parse(d)));
  await new Promise((res) => ws.once('open', res));
  ws.send(JSON.stringify({ t: 'sub', mix: 6 }));
  await settle();
  assert.ok(got.some((m) => m.t === 'hello' && m.taper.length === 128));
  assert.ok(got.some((m) => m.t === 'gains' && m.mix === 6));
  ws.send(JSON.stringify({ t: 'set', mix: 6, chs: [KICK], idx: 0x62 }));
  await settle();
  assert.ok(got.some((m) => m.t === 'gain' && m.mix === 6 && m.ch === KICK && m.idx === 0x62));
  near(r.sim.outputDb(6, KICK), 0);
  ws.close();
  await r.stop();
});

test('ceiling clamps faders; admin PIN protects config', async () => {
  const sim = await createSim();
  const app = await startServer({ port: 0, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'iem-')), quHost: '127.0.0.1',
    quPort: sim.port, adminPin: '1234' });
  await app.engine.whenSynced();
  app.engine.setGain(1, [KICK], { idx: 127 });
  assert.ok(app.engine.gains[1][KICK].db <= 6.2);
  const base = `http://127.0.0.1:${app.port}`;
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: '{"ceilingDb":0}' })).status, 403);
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'x-admin-pin': '1234' }, body: '{"ceilingDb":0}' })).status, 200);
  assert.equal((await fetch(`${base}/api/admin/init-buses`, { method: 'POST' })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/init-buses`, { method: 'POST', headers: { 'x-admin-pin': '1234' } })).status, 200);
  await settle();
  assert.equal(sim.state.get(`23:${0x60}:7`), 0x62);
  await app.close(); await sim.close();
});
