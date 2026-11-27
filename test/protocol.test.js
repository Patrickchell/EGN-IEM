import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../server/protocol.js';

const hex = (b) => Buffer.from(b).toString('hex');

test('NRPN builders are byte exact', () => {
  assert.equal(hex(P.sendLevel(0, 0x20, 4, 0x62)), 'b063' + '20' + 'b062' + '20' + 'b006' + '62' + 'b026' + '04');
  assert.equal(hex(P.sendPan(2, 0x3f, 6, 0x25)), 'b263' + '3f' + 'b262' + '16' + 'b206' + '25' + 'b226' + '06');
  assert.equal(hex(P.masterLevel(0, 3, 0x62)), 'b06363b06217b00662b02607');
  assert.equal(hex(P.getState()), 'f00000' + '1a5011010' + '07f' + '1001f7');
  assert.equal(hex(P.nameRequest(0, 0x21)), 'f000001a50110100' + '00' + '0121' + 'f7');
});

test('parser: split chunks, running status, realtime bytes, sysex', () => {
  const ev = [];
  const p = new P.Parser((e) => ev.push(e));
  const msg = P.sendLevel(0, 0x25, 5, 0x40);
  p.feed(msg.subarray(0, 5));
  p.feed(Buffer.from([0xfe]));            // realtime in the middle of a message
  p.feed(msg.subarray(5));
  // running status: second NRPN without repeating the status byte
  p.feed(Buffer.from([0xb0, 0x63, 0x26, 0x62, 0x16, 0x06, 0x25, 0x26, 0x05]));
  p.feed(P.sysex(0, 0x02, 0x20, ...Buffer.from('Kick')));
  const nrpns = ev.filter((e) => e.type === 'nrpn');
  assert.deepEqual(nrpns[0], { type: 'nrpn', n: 0, ch: 0x25, id: 0x20, va: 0x40, vx: 5 });
  assert.deepEqual(nrpns[1], { type: 'nrpn', n: 0, ch: 0x26, id: 0x16, va: 0x25, vx: 5 });
  assert.equal(ev.filter((e) => e.type === 'sense').length, 1);
  const sx = P.parseSysex(ev.find((e) => e.type === 'sysex').data);
  assert.deepEqual(sx, { type: 'name', n: 0, ch: 0x20, name: 'Kick' });
});

test('hello and sync-end sysex', () => {
  const ev = [];
  new P.Parser((e) => ev.push(e)).feed(Buffer.concat([P.sysex(0, 0x11, 2, 1, 9), P.sysex(0, 0x14)]));
  assert.deepEqual(P.parseSysex(ev[0].data), { type: 'hello', n: 0, boxId: 2, major: 1, minor: 9 });
  assert.equal(P.parseSysex(ev[1].data).type, 'syncEnd');
});

test('name decoding accepts plain and hex-pair text', () => {
  assert.equal(P.decodeName([...Buffer.from('OH L')]), 'OH L');
  assert.equal(P.decodeName([...Buffer.from(Buffer.from('Snare ').toString('hex'))]), 'Snare');
});
