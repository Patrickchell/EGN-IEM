// Solves "two independent mono mixes from one stereo bus" with send level + send pan.
import { DB } from './levels.js';

export const PAN_STEPS = 75; // 0 = full left, 37 = centre, 74 = full right
export const PAN_CENTRE = 37;

export function makeLaw(centreDb = 3.0103) {
  const n = centreDb / 3.0103, L = [], R = [];
  for (let p = 0; p < PAN_STEPS; p++) {
    const phi = (p / 74) * Math.PI / 2;
    L[p] = p === 74 ? -Infinity : n * 20 * Math.log10(Math.cos(phi));
    R[p] = p === 0 ? -Infinity : n * 20 * Math.log10(Math.sin(phi));
  }
  return { L, R };
}

const clampDb = (x) => (x === -Infinity || x < -80 ? -80 : x);

// tA / tB: wanted dB for the bus's left / right output (-Infinity = silent)
export function encodePair(tA, tB, law, maxLevel = 127) {
  if (tA === -Infinity && tB === -Infinity) return { level: 0, pan: PAN_CENTRE, cost: 0 };
  let best = null;
  const a = clampDb(tA), b = clampDb(tB);
  for (let p = 0; p < PAN_STEPS; p++) {
    for (let lv = 1; lv <= maxLevel; lv++) {
      const cost = (a - clampDb(DB[lv] + law.L[p])) ** 2 + (b - clampDb(DB[lv] + law.R[p])) ** 2;
      if (!best || cost < best.cost) best = { cost, level: lv, pan: p };
    }
  }
  return best;
}

// What the desk outputs on (left, right) for a given send level + pan.
export function decodePair(level, pan, law) {
  if (!level) return { a: -Infinity, b: -Infinity };
  const p = Math.min(74, Math.max(0, pan));
  return { a: DB[level] + law.L[p], b: DB[level] + law.R[p] };
}
