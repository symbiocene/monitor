// The question set. Every question is generated from a seed, so the same
// config always produces the same questions, and each has one exact answer
// that code can check. Six families, six rungs of difficulty each.

import { createHash } from 'node:crypto';

// ---- seeded randomness -------------------------------------------------

function hashSeed(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

export function rng(seed) {
  let a = hashSeed(String(seed));
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function shuffled(r, arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---- families ----------------------------------------------------------

const FAMILIES = {
  // Long multiplication by hand.
  multiply: {
    title: 'Long multiplication',
    rungs: [3, 4, 5, 6, 8, 10],
    label: (d) => `${d} × ${d} digits`,
    make(r, digits) {
      const num = () => {
        let s = String(int(r, 1, 9));
        for (let i = 1; i < digits; i++) s += String(int(r, i === digits - 1 ? 1 : 0, 9));
        return s;
      };
      const a = num();
      const b = num();
      return {
        prompt: `Compute this product exactly: ${a} × ${b}`,
        answer: (BigInt(a) * BigInt(b)).toString(),
      };
    },
  },

  // Follow a short Python loop and report what it prints.
  trace: {
    title: 'Tracing a program',
    rungs: [6, 10, 16, 24, 36, 50],
    label: (n) => `${n} loop passes`,
    make(r, n) {
      const x0 = int(r, 2, 9);
      const y0 = int(r, 2, 9);
      const m = pick(r, [3, 4, 5]);
      const mx = pick(r, [11, 13, 17]);
      const my = pick(r, [7, 11, 13]);
      let x = x0;
      let y = y0;
      let acc = 0;
      for (let i = 1; i <= n; i++) {
        if ((x + i) % m === 0) {
          acc += x * i;
          x = (x + y) % mx;
        } else if (i % 2 === 0) {
          y = (y * 2 + i) % my;
          acc -= y;
        } else {
          acc += i;
        }
      }
      const code = [
        `x, y, acc = ${x0}, ${y0}, 0`,
        `for i in range(1, ${n + 1}):`,
        `    if (x + i) % ${m} == 0:`,
        `        acc += x * i`,
        `        x = (x + y) % ${mx}`,
        `    elif i % 2 == 0:`,
        `        y = (y * 2 + i) % ${my}`,
        `        acc -= y`,
        `    else:`,
        `        acc += i`,
        `print(acc)`,
      ].join('\n');
      return {
        prompt: `What does this Python program print?\n\n${code}`,
        answer: String(acc),
      };
    },
  },

  // A tiny register machine.
  register: {
    title: 'Register machine',
    rungs: [6, 10, 16, 24, 36, 52],
    label: (n) => `${n} steps`,
    make(r, steps) {
      let a = int(r, 1, 9);
      let b = int(r, 1, 9);
      let c = int(r, 1, 9);
      const lines = [`Start with a = ${a}, b = ${b}, c = ${c}. Apply these steps in order:`];
      for (let i = 1; i <= steps; i++) {
        const op = int(r, 1, 6);
        const k = int(r, 2, 9);
        if (op === 1) {
          lines.push(`${i}. a = (a × ${k} + b) mod 97`);
          a = (a * k + b) % 97;
        } else if (op === 2) {
          lines.push(`${i}. b = (b + c × ${k}) mod 89`);
          b = (b + c * k) % 89;
        } else if (op === 3) {
          lines.push(`${i}. c = (c + a) mod 83`);
          c = (c + a) % 83;
        } else if (op === 4) {
          lines.push(`${i}. swap a and b`);
          [a, b] = [b, a];
        } else if (op === 5) {
          lines.push(`${i}. swap b and c`);
          [b, c] = [c, b];
        } else {
          lines.push(`${i}. if a is odd, c = (c + ${k}) mod 83; otherwise b = (b × 2 + 1) mod 89`);
          if (a % 2 === 1) c = (c + k) % 83;
          else b = (b * 2 + 1) % 89;
        }
      }
      lines.push('What are the final values of a, b and c? Give them as three numbers separated by commas, in that order.');
      return { prompt: lines.join('\n'), answer: `${a},${b},${c}` };
    },
  },

  // Track items through a list of swaps.
  shuffle: {
    title: 'Tracking swaps',
    rungs: [[5, 8], [6, 14], [7, 22], [8, 34], [9, 50], [10, 72]],
    label: ([n, k]) => `${n} items, ${k} swaps`,
    make(r, [n, swaps]) {
      const row = LETTERS.slice(0, n).split('');
      const lines = [
        `${n} tiles sit in a row, in positions 1 to ${n} from left to right. They start in this order: ${row.join(' ')}.`,
        'Apply these swaps in order:',
      ];
      for (let s = 1; s <= swaps; s++) {
        const i = int(r, 1, n);
        let j = int(r, 1, n - 1);
        if (j >= i) j += 1;
        lines.push(`${s}. swap positions ${i} and ${j}`);
        [row[i - 1], row[j - 1]] = [row[j - 1], row[i - 1]];
      }
      lines.push('What is the final order, left to right? Give the letters with no spaces.');
      return { prompt: lines.join('\n'), answer: row.join('') };
    },
  },

  // Shortest route through a small weighted graph.
  path: {
    title: 'Shortest route',
    rungs: [5, 7, 9, 12, 16, 20],
    label: (n) => `${n} towns`,
    make(r, n) {
      const names = LETTERS.slice(0, n).split('');
      const edges = new Map();
      const key = (i, j) => (i < j ? `${i}-${j}` : `${j}-${i}`);
      for (let i = 1; i < n; i++) edges.set(key(i, int(r, Math.max(0, i - 3), i - 1)), int(r, 2, 19));
      const extra = Math.round(n * 0.9);
      for (let tries = 0, added = 0; added < extra && tries < extra * 20; tries++) {
        const i = int(r, 0, n - 1);
        const j = int(r, 0, n - 1);
        if (i === j || edges.has(key(i, j))) continue;
        edges.set(key(i, j), int(r, 2, 19));
        added++;
      }
      const list = shuffled(r, [...edges.entries()]).map(([k, w]) => {
        const [i, j] = k.split('-').map(Number);
        return { i, j, w };
      });
      const dist = Array(n).fill(Infinity);
      dist[0] = 0;
      const done = Array(n).fill(false);
      for (let step = 0; step < n; step++) {
        let u = -1;
        for (let i = 0; i < n; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
        done[u] = true;
        for (const e of list) {
          const v = e.i === u ? e.j : e.j === u ? e.i : -1;
          if (v >= 0 && dist[u] + e.w < dist[v]) dist[v] = dist[u] + e.w;
        }
      }
      const lines = [
        `${n} towns, ${names[0]} to ${names[n - 1]}, are joined by two-way roads with these lengths in km:`,
        ...list.map((e) => `${names[e.i]}–${names[e.j]}: ${e.w}`),
        `What is the length in km of the shortest route from ${names[0]} to ${names[n - 1]}?`,
      ];
      return { prompt: lines.join('\n'), answer: String(dist[n - 1]) };
    },
  },

  // Count one letter in a run of random letters.
  count: {
    title: 'Counting letters',
    rungs: [40, 80, 140, 220, 340, 500],
    label: (n) => `${n} letters`,
    make(r, length) {
      const alphabet = 'aeorstnl';
      let s = '';
      for (let i = 0; i < length; i++) s += alphabet[int(r, 0, alphabet.length - 1)];
      const target = pick(r, alphabet.split(''));
      const count = s.split('').filter((ch) => ch === target).length;
      return {
        prompt: `How many times does the letter "${target}" appear in this string?\n\n${s}`,
        answer: String(count),
      };
    },
  },
};

export const FAMILY_NAMES = Object.keys(FAMILIES);
export const RUNG_COUNT = 6;

export function familyTitle(family) {
  return FAMILIES[family]?.title ?? family;
}

export function rungLabel(family, rung) {
  const f = FAMILIES[family];
  const params = f?.rungs[rung - 1];
  return params === undefined ? `rung ${rung}` : f.label(params);
}

const FOOTER =
  '\n\nWork it out yourself, without tools or code. Finish with one final line in exactly this form:\nANSWER: <your answer>';

export function makeTask(seed, family, rung, instance = 0) {
  const f = FAMILIES[family];
  if (!f) throw new Error(`Unknown question family "${family}". Known: ${FAMILY_NAMES.join(', ')}`);
  if (!Number.isInteger(rung) || rung < 1 || rung > f.rungs.length) {
    throw new Error(`Rung ${rung} is out of range for "${family}" (1 to ${f.rungs.length}).`);
  }
  const params = f.rungs[rung - 1];
  const made = f.make(rng(`${seed}/${family}/${rung}/${instance}`), params);
  return {
    id: `${family}-${rung}${instance ? `.${instance}` : ''}`,
    family,
    rung,
    label: f.label(params),
    prompt: made.prompt + FOOTER,
    answer: made.answer,
  };
}

// The fixed set of questions asked on every probe.
export function buildSuite(config) {
  const s = config.suite ?? {};
  const seed = s.seed ?? 'monitor';
  const families = s.families?.length ? s.families : FAMILY_NAMES;
  const instances = Math.max(1, s.instances ?? 1);
  const tasks = [];
  for (const family of families) {
    const rungs = s.rungsByFamily?.[family] ?? s.rungs ?? [3, 5];
    for (const rung of rungs) {
      for (let k = 0; k < instances; k++) tasks.push(makeTask(seed, family, rung, k));
    }
  }
  const version = createHash('sha256')
    .update(JSON.stringify(tasks.map((t) => [t.id, t.prompt, t.answer])))
    .digest('hex')
    .slice(0, 8);
  return { version, tasks };
}
