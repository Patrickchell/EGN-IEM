// Qu send/fader level taper: data value (0..127) <-> dB.
const PTS = [
  [0x7f, 10], [0x72, 5], [0x62, 0], [0x4f, -5], [0x3f, -10], [0x36, -15],
  [0x2f, -20], [0x27, -25], [0x1f, -30], [0x17, -35], [0x10, -40], [0x0c, -45],
];
export const UNITY = 0x62;

export function idxToDb(i) {
  i = Math.round(i);
  if (i <= 0) return -Infinity;
  if (i >= 0x7f) return 10;
  if (i < 0x0c) return -45 - 4 * (0x0c - i);
  for (let k = 0; k < PTS.length - 1; k++) {
    const [hi, hiDb] = PTS[k], [lo, loDb] = PTS[k + 1];
    if (i <= hi && i >= lo) return loDb + ((i - lo) / (hi - lo)) * (hiDb - loDb);
  }
  return -Infinity;
}

export const DB = Array.from({ length: 128 }, (_, i) => idxToDb(i));

export function dbToIdx(db) {
  if (db == null || db === -Infinity || db < -90) return 0;
  let best = 1, bestErr = Infinity;
  for (let i = 1; i < 128; i++) {
    const e = Math.abs(DB[i] - db);
    if (e < bestErr) { bestErr = e; best = i; }
  }
  return best;
}
