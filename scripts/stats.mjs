// Small, dependency-free statistics. Everything the site states as a finding
// goes through one of these.

const Z95 = 1.959964;

// Wilson score interval for a proportion.
export function wilson(k, n, z = Z95) {
  if (!n) return { p: null, lo: null, hi: null };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

// Two-sided 95% critical value of Student's t.
const T95 = [
  NaN, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12,
  2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];
export function tCrit(df) {
  if (df < 1) return NaN;
  if (df <= 30) return T95[Math.floor(df)];
  return Z95 + 2.4 / df;
}

export function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

// Mean of per-day values with a 95% interval. Each day is one observation,
// so a bad afternoon counts once however many answers it holds.
export function dayInterval(values) {
  const n = values.length;
  if (n < 3) return null;
  const m = mean(values);
  const variance = values.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1);
  const half = tCrit(n - 1) * Math.sqrt(variance / n);
  return { n, mean: m, lo: m - half, hi: m + half };
}

// Difference between the means of two groups of per-day values, with a 95%
// interval that does not assume the groups vary equally (Welch).
export function welch(a, b) {
  if (a.length < 3 || b.length < 3) return null;
  const ma = mean(a);
  const mb = mean(b);
  const va = a.reduce((s, v) => s + (v - ma) ** 2, 0) / (a.length - 1);
  const vb = b.reduce((s, v) => s + (v - mb) ** 2, 0) / (b.length - 1);
  const se = Math.sqrt(va / a.length + vb / b.length);
  if (!(se > 0)) return { diff: ma - mb, lo: ma - mb, hi: ma - mb, t: 0, se: 0 };
  const df = (va / a.length + vb / b.length) ** 2 / ((va / a.length) ** 2 / (a.length - 1) + (vb / b.length) ** 2 / (b.length - 1));
  const half = tCrit(Math.max(1, Math.floor(df))) * se;
  return { diff: ma - mb, lo: ma - mb - half, hi: ma - mb + half, t: (ma - mb) / se, se };
}
