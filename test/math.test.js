import test from 'node:test';
import assert from 'node:assert/strict';
import { idxToDb, dbToIdx, DB, UNITY } from '../server/levels.js';
import { makeLaw, encodePair, decodePair } from '../server/panlaw.js';

test('level taper anchors', () => {
  assert.equal(idxToDb(0x7f), 10);
  assert.equal(idxToDb(UNITY), 0);
  assert.equal(idxToDb(0x3f), -10);
  assert.equal(idxToDb(0x0c), -45);
  assert.equal(idxToDb(0), -Infinity);
  assert.equal(idxToDb(0x0b), -49);
});

test('dbToIdx round-trips every index', () => {
  for (let i = 1; i < 128; i++) assert.equal(dbToIdx(DB[i]), i);
  assert.equal(dbToIdx(-Infinity), 0);
  assert.equal(dbToIdx(null), 0);
});

test('encodePair: worst error within 18 dB of each other', () => {
  const law = makeLaw();
  let worst = 0;
  for (let a = -40; a <= 6; a += 2) for (let b = -40; b <= 6; b += 2) {
    if (Math.abs(a - b) > 18) continue;
    const e = encodePair(a, b, law, 127), d = decodePair(e.level, e.pan, law);
    worst = Math.max(worst, Math.abs(d.a - a), Math.abs(d.b - b));
  }
  assert.ok(worst < 0.6, `worst error ${worst.toFixed(2)} dB`);
});

test('encodePair: a silent side is exactly silent (hard pan)', () => {
  const law = makeLaw();
  let e = encodePair(-Infinity, -6, law), d = decodePair(e.level, e.pan, law);
  assert.equal(d.a, -Infinity); assert.ok(Math.abs(d.b + 6) < 0.6); assert.equal(e.pan, 74);
  e = encodePair(-3, -Infinity, law); d = decodePair(e.level, e.pan, law);
  assert.equal(d.b, -Infinity); assert.ok(Math.abs(d.a + 3) < 0.6); assert.equal(e.pan, 0);
  e = encodePair(-Infinity, -Infinity, law);
  assert.equal(e.level, 0);
});

test('ceiling is respected', () => {
  const e = encodePair(10, 10, makeLaw(), 100);
  assert.ok(e.level <= 100);
});
