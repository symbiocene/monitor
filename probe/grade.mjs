// Grading is plain code: pull the final "ANSWER:" line and compare it with
// the known answer. No model is involved in judging a model.

export function extractAnswer(text) {
  if (typeof text !== 'string') return null;
  const all = [...text.matchAll(/ANSWER\s*[:：]\s*([^\n\r]*)/gi)];
  if (!all.length) return null;
  const raw = all[all.length - 1][1].trim();
  return raw.length ? raw : null;
}

export function normalize(family, raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/[`*_$\\]/g, '').replace(/\u2212/g, '-').trim();
  if (family === 'shuffle') {
    return s.toUpperCase().replace(/[^A-Z]/g, '') || null;
  }
  if (family === 'register') {
    const nums = s.match(/-?\d+/g);
    return nums ? nums.map((n) => String(Number(n))).join(',') : null;
  }
  // Whole-number answers: drop thousands separators, then read the first number.
  const compact = s.replace(/(?<=\d)[,_\s   ](?=\d{3}(?!\d))/g, '');
  const m = compact.match(/-?\d+/);
  if (!m) return null;
  try {
    return BigInt(m[0]).toString();
  } catch {
    return null;
  }
}

export function grade(task, text) {
  const raw = extractAnswer(text);
  const given = normalize(task.family, raw);
  const want = normalize(task.family, task.answer);
  return { ok: given !== null && given === want, answer: raw ? raw.slice(0, 80) : null };
}
