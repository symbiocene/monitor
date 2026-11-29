/* Sundial console: reads data/summary.json, draws every panel, and keeps the
   page live. No libraries. Text from the data always goes in as textContent. */
(() => {
  'use strict';

  const SVGNS = 'http://www.w3.org/2000/svg';
  const $ = (sel, root = document) => root.querySelector(sel);

  function h(tag, attrs = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, v);
    for (const kid of kids) if (kid !== null && kid !== undefined) node.append(kid);
    return node;
  }
  function s(tag, attrs = {}, text) {
    const node = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---- cells: [answers, right, failed, speed n/sum/sq, ms n/sum/sq, tokens n/sum/sq]
  const A = 0, R = 1, F = 2, SN = 3, SS = 4, SQ = 5, MN = 6, MS = 7, MQ = 8, TN = 9, TS = 10, TQ = 11;
  const zero = () => new Array(12).fill(0);
  const addInto = (a, c) => {
    for (let i = 0; i < 12; i++) a[i] += c[i];
    return a;
  };
  const sum = (cells) => cells.reduce(addInto, zero());

  function shareStat(k, n) {
    if (!n) return null;
    const v = k / n;
    return { n, v, se: Math.sqrt((v * (1 - v)) / n), k, share: true };
  }
  function meanStat(n, total, sq, scale = 1) {
    if (!n) return null;
    const mean = total / n;
    const variance = n > 1 ? Math.max(0, (sq / n - mean * mean) * (n / (n - 1))) : 0;
    return { n, v: mean * scale, se: Math.sqrt(variance / n) * scale, sd: Math.sqrt(variance) * scale };
  }
  function wilson(k, n) {
    if (!n) return null;
    const z = 1.959964;
    const p = k / n;
    const d = 1 + (z * z) / n;
    const c = (p + (z * z) / (2 * n)) / d;
    const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
    return [Math.max(0, c - half), Math.min(1, c + half)];
  }
  // The 95% range of a reading.
  function range95(st) {
    if (!st) return null;
    return st.share ? wilson(st.k, st.n) : [st.v - 1.96 * st.se, st.v + 1.96 * st.se];
  }

  const int = new Intl.NumberFormat('en-US');
  const signed = (v, places = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(places)}`;
  const hh = (hr) => `${String(((hr % 24) + 24) % 24).padStart(2, '0')}:00`;

  const METRICS = {
    acc: { name: 'Accuracy', long: 'Share of answers right', unit: '%', better: 1, stat: (c) => shareStat(c[R], c[A]), fmt: (v) => (v * 100).toFixed(1), tick: (v) => `${Math.round(v * 100)}%`, gapUnit: ' pts', domain: 10, bad: 'worse', good: 'better' },
    speed: { name: 'Speed', long: 'Output tokens per second', unit: 'tok/s', better: 1, stat: (c) => meanStat(c[SN], c[SS], c[SQ]), fmt: (v) => v.toFixed(1), tick: (v) => String(Number(v.toFixed(1))), gapUnit: '%', domain: 20, bad: 'slower', good: 'faster' },
    ms: { name: 'Latency', long: 'Seconds per answer', unit: 's', better: -1, stat: (c) => meanStat(c[MN], c[MS], c[MQ], 0.001), fmt: (v) => v.toFixed(1), tick: (v) => `${Number(v.toFixed(1))}s`, gapUnit: '%', domain: 25, bad: 'slower', good: 'faster' },
    tok: { name: 'Tokens', long: 'Output tokens per answer', unit: 'tok', better: 1, stat: (c) => meanStat(c[TN], c[TS], c[TQ]), fmt: (v) => int.format(Math.round(v)), tick: (v) => int.format(Math.round(v)), gapUnit: '%', domain: 20, bad: 'fewer', good: 'more' },
    err: { name: 'Errors', long: 'Share of calls that failed', unit: '%', better: -1, stat: (c) => shareStat(c[F], c[A] + c[F]), fmt: (v) => (v * 100).toFixed(1), tick: (v) => `${Number((v * 100).toFixed(1))}%`, gapUnit: ' pts', domain: 5, bad: 'more errors', good: 'fewer' },
  };
  const METRIC_KEYS = ['acc', 'speed', 'ms', 'tok', 'err'];

  // How far a reading sits from the base, in display units, with its noise.
  function gapOf(st, base) {
    if (!st || !base) return null;
    if (st.share) return { gap: (st.v - base.v) * 100, se: Math.sqrt((base.v * (1 - base.v)) / st.n) * 100 };
    if (!base.v) return null;
    return { gap: (st.v / base.v - 1) * 100, se: (base.sd / Math.sqrt(st.n) / base.v) * 100 };
  }

  // Compare each cell with the model's own average. "shown" is the gap after
  // discounting chance: if the spread between cells is no wider than sampling
  // noise predicts, every cell is shown as average.
  function analyse(cells, total, key, sureAt) {
    const M = METRICS[key];
    const base = M.stat(total);
    const rows = cells.map((c) => {
      const st = M.stat(c);
      const g = gapOf(st, base);
      if (!g) return { st, n: 0, gap: 0, se: 0, z: 0, shown: 0, sure: false };
      return { st, n: st.n, gap: g.gap, se: g.se, z: g.se > 0 ? g.gap / g.se : 0, shown: 0, sure: false };
    });
    let num = 0;
    let den = 0;
    for (const r of rows) {
      if (!r.n) continue;
      num += r.n * (r.gap * r.gap - r.se * r.se);
      den += r.n;
    }
    const real = den ? Math.max(0, num / den) : 0;
    for (const r of rows) {
      if (!r.n) continue;
      r.shown = real > 0 ? (r.gap * real) / (real + r.se * r.se) : 0;
      r.sure = Math.abs(r.z) >= sureAt;
    }
    return { base, rows };
  }

  // Worse than average runs to red-orange, better to blue, average is grey.
  const STOPS = [
    [-1, [255, 106, 77]],
    [-0.5, [150, 66, 58]],
    [0, [43, 48, 55]],
    [0.5, [48, 96, 154]],
    [1, [77, 163, 255]],
  ];
  function colour(t) {
    const x = Math.max(-1, Math.min(1, t));
    for (let i = 1; i < STOPS.length; i++) {
      if (x <= STOPS[i][0]) {
        const [t0, c0] = STOPS[i - 1];
        const [t1, c1] = STOPS[i];
        const k = (x - t0) / (t1 - t0);
        return `rgb(${c0.map((v, j) => Math.round(v + (c1[j] - v) * k)).join(',')})`;
      }
    }
    return 'rgb(77,163,255)';
  }

  function niceTicks(lo, hi, want = 4) {
    const span = hi - lo || 1;
    const raw = span / want;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => span / st <= want + 1) || mag * 10;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(8)));
    return out;
  }

  // ---- state ------------------------------------------------------------

  const OFFSET = Math.round(-new Date().getTimezoneOffset() / 60);
  const state = { data: null, model: 0, metric: 'acc', range: '7d', clock: 'utc', epoch: 0, hoverSeries: false, feedSeen: null, touched: null, fetchFailed: false, nextSample: 0 };
  const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  const model = () => state.data.models[state.model];
  const shift = () => (state.clock === 'local' ? OFFSET : 0);
  const clockName = () => (shift() === 0 ? 'UTC' : `UTC${OFFSET > 0 ? '+' : '−'}${Math.abs(OFFSET)}`);
  const zone = () => (state.clock === 'local' ? undefined : 'UTC');
  const dateFmt = (opts) => new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: zone() });

  function isPeakUtc(date) {
    const p = state.data.peak;
    const hr = date.getUTCHours();
    const inHours = p.startHourUtc <= p.endHourUtc ? hr >= p.startHourUtc && hr < p.endHourUtc : hr >= p.startHourUtc || hr < p.endHourUtc;
    return inHours && p.days.includes(((date.getUTCDay() + 6) % 7) + 1);
  }
  const hourOfWeekUtc = (date) => ((date.getUTCDay() + 6) % 7) * 24 + date.getUTCHours();
  function shiftWeek(arr) {
    const out = new Array(168);
    const by = shift();
    for (let u = 0; u < 168; u++) out[(((u + by) % 168) + 168) % 168] = arr[u];
    return out;
  }

  // ---- flashing ---------------------------------------------------------

  function flash(el, cls) {
    el.classList.remove('flash-up', 'flash-down', 'flash-new');
    void el.offsetWidth;
    el.classList.add(cls);
  }
  // Write a number; if it changed since the last write in this view, flash it
  // green when it moved the good way and red when it moved the bad way.
  function setNum(el, text, value, better = 1, unit = null) {
    const same = el.__epoch === state.epoch;
    const before = el.__v;
    el.textContent = text;
    if (unit) el.append(h('small', {}, unit));
    if (same && before !== undefined && before !== null && value !== null && Math.abs(value - before) > 1e-9) {
      flash(el, (value - before) * better > 0 ? 'flash-up' : 'flash-down');
    }
    el.__v = value;
    el.__epoch = state.epoch;
  }

  // ---- tooltip ----------------------------------------------------------

  const tip = $('#tip');
  function showTip(nodes, x, y) {
    tip.textContent = '';
    tip.append(...nodes);
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let left = x + 14;
    let top = y + 14;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
    if (left < 8) left = 8;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 14;
    if (top < 8) top = 8;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
  const hideTip = () => {
    tip.hidden = true;
  };
  const tipHead = (text) => h('div', { class: 'tip-head' }, text);
  const tipRow = (label, value, on) => h('div', { class: `tip-row${on ? ' on' : ''}` }, h('span', {}, label), h('b', {}, value));
  const tipFoot = (text) => h('div', { class: 'tip-foot' }, text);
  // Every reading for one cell, with the chosen one marked.
  function metricRows(c) {
    const rows = [];
    for (const key of METRIC_KEYS) {
      const M = METRICS[key];
      const st = M.stat(c);
      if (!st) continue;
      rows.push(tipRow(M.name, `${M.fmt(st.v)} ${M.unit}`, key === state.metric));
    }
    rows.push(tipRow('Answers', `${int.format(c[A])}${c[F] ? ` + ${c[F]} failed` : ''}`));
    return rows;
  }

  // ---- controls ---------------------------------------------------------

  function segmented(host, options, current, onPick) {
    host.textContent = '';
    for (const o of options) {
      const b = h('button', { type: 'button', 'aria-pressed': String(o.value === current), title: o.title }, o.label);
      b.addEventListener('click', () => onPick(o.value));
      host.append(b);
    }
  }
  function renderControls() {
    const d = state.data;
    segmented($('#ctl-model'), d.models.map((m, i) => ({ value: i, label: m.label.replace(/^Claude /, ''), title: m.id })), state.model, (v) => pick({ model: v }));
    segmented(
      $('#ctl-range'),
      [
        { value: '24h', label: '24H', title: 'Last 24 hours, one point an hour' },
        { value: '7d', label: '7D', title: 'Last 7 days, one point every 3 hours' },
        { value: '30d', label: '30D', title: 'Last 30 days, one point a day' },
      ],
      state.range,
      (v) => pick({ range: v }),
    );
    const sign = OFFSET >= 0 ? '+' : '−';
    segmented(
      $('#ctl-clock'),
      [
        { value: 'utc', label: 'UTC', title: 'Coordinated Universal Time' },
        { value: 'local', label: `Local (UTC${sign}${Math.abs(OFFSET)})`, title: 'Your clock, rounded to the hour' },
      ],
      state.clock,
      (v) => pick({ clock: v }),
    );
  }
  function pick(patch) {
    Object.assign(state, patch);
    state.epoch += 1;
    state.feedSeen = null;
    try {
      localStorage.setItem('sundial2', JSON.stringify({ metric: state.metric, range: state.range, clock: state.clock, model: model().id }));
    } catch {
      /* storage is optional */
    }
    hideTip();
    renderAll();
  }

  // ---- finding ----------------------------------------------------------

  function miniInterval(mid, lo, hi, domain) {
    const W = 160;
    const x = (v) => 4 + ((Math.max(-domain, Math.min(domain, v)) + domain) / (2 * domain)) * (W - 8);
    const svg = s('svg', { viewBox: `0 0 ${W} 22`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    svg.append(s('line', { x1: 4, y1: 11, x2: W - 4, y2: 11, class: 'axis-line' }), s('line', { x1: x(0), y1: 3, x2: x(0), y2: 19, class: 'zero-line' }));
    svg.append(s('line', { x1: x(lo), y1: 11, x2: x(hi), y2: 11, class: 'whisker' }), s('circle', { cx: x(mid), cy: 11, r: 4, class: 'estimate' }));
    return svg;
  }

  function tests(m) {
    const t = m.tests || {};
    const out = [];
    if (t.acc) out.push({ key: 'acc', name: 'Accuracy', mid: t.acc.diff, lo: t.acc.lo, hi: t.acc.hi, unit: ' pts', domain: 10, days: t.acc.days });
    for (const [key, name] of [['speed', 'Speed'], ['tok', 'Tokens']]) {
      if (t[key]) out.push({ key, name, mid: (t[key].ratio - 1) * 100, lo: (t[key].lo - 1) * 100, hi: (t[key].hi - 1) * 100, unit: '%', domain: 30, days: t[key].days, peak: t[key].peak, quiet: t[key].quiet });
    }
    for (const x of out) {
      x.real = x.lo > 0 || x.hi < 0;
      x.domain = Math.max(x.domain, Math.ceil(Math.max(Math.abs(x.lo), Math.abs(x.hi)) / 5) * 5);
    }
    return out;
  }

  function renderFinding() {
    const d = state.data;
    const m = model();
    const all = tests(m);
    const by = Object.fromEntries(all.map((x) => [x.key, x]));
    const line = $('#finding-line');
    const peakHours = `weekdays ${hh(d.peak.startHourUtc)} to ${hh(d.peak.endHourUtc)} UTC`;
    if (!by.acc) {
      line.textContent = `Still collecting. ${int.format(m.total[A])} answers so far; the first peak comparison needs three full weekdays.`;
    } else {
      const acc = by.acc;
      const half = (acc.hi - acc.lo) / 2;
      let text = acc.real
        ? `Accuracy is ${Math.abs(acc.mid).toFixed(1)} points ${acc.mid < 0 ? 'lower' : 'higher'} at peak hours.`
        : half > 6
          ? `Too early to call accuracy: the noise is still ±${half.toFixed(1)} points.`
          : 'No measurable change in accuracy at peak hours.';
      if (by.speed) {
        text += by.speed.real ? ` Speed ${by.speed.mid < 0 ? 'drops' : 'rises'} ${Math.abs(by.speed.mid).toFixed(0)}%.` : ' Speed holds steady.';
      }
      if (by.tok && by.tok.real) text += ` Answers run ${Math.abs(by.tok.mid).toFixed(0)}% ${by.tok.mid < 0 ? 'shorter' : 'longer'}.`;
      line.textContent = text;
    }
    $('#finding-note').textContent = `${m.label}${by.acc ? `, ${by.acc.days} weekdays` : ''}. Peak hours are ${peakHours}, the North American working day. Each day's peak hours are compared with its own quiet hours.`;

    const host = $('#deltas');
    host.textContent = '';
    for (const x of all) {
      host.append(
        h(
          'div',
          { class: 'delta' },
          h('span', { class: 'delta-name' }, x.name),
          h('span', { class: 'delta-value' }, `${signed(x.mid)}${x.unit}`),
          h('span', { class: 'delta-plot' }, miniInterval(x.mid, x.lo, x.hi, x.domain)),
          h('span', { class: `tag${x.real ? ' real' : ''}`, title: x.real ? 'The 95% interval excludes zero' : 'The 95% interval includes zero' }, x.real ? 'Beyond noise' : 'Within noise'),
          h('span', { class: 'delta-ci' }, `95% interval ${signed(x.lo)} to ${signed(x.hi)}${x.unit}`),
        ),
      );
    }
  }

  // ---- the five readings ------------------------------------------------

  function lastHours(m, count) {
    const byKey = new Map(m.hourly.map((x) => [x.t, x.c]));
    const end = Math.floor(new Date(m.last).getTime() / 3600000);
    const out = [];
    for (let hr = end - count + 1; hr <= end; hr++) out.push({ hour: hr, c: byKey.get(new Date(hr * 3600000).toISOString().slice(0, 13)) || zero() });
    return out;
  }

  function buildKpis() {
    const host = $('#kpis');
    host.textContent = '';
    for (const key of METRIC_KEYS) {
      const b = h(
        'button',
        { type: 'button', class: 'kpi', 'data-key': key, 'aria-pressed': 'false' },
        h('span', { class: 'kpi-name' }, `${METRICS[key].name} · 24h`),
        h('span', { class: 'kpi-value' }, '–'),
        s('svg', { class: 'kpi-spark', viewBox: '0 0 84 28', 'aria-hidden': 'true' }),
        h('span', { class: 'kpi-delta' }),
      );
      b.addEventListener('click', () => pick({ metric: key }));
      host.append(b);
    }
  }

  function paintKpis() {
    const m = model();
    const hours = lastHours(m, 48);
    const day = sum(hours.slice(-24).map((x) => x.c));
    for (const key of METRIC_KEYS) {
      const M = METRICS[key];
      const tile = $(`.kpi[data-key="${key}"]`);
      tile.setAttribute('aria-pressed', String(key === state.metric));
      const st = M.stat(day);
      const base = M.stat(m.total);
      const value = $('.kpi-value', tile);
      if (st) setNum(value, M.fmt(st.v), st.v, M.better, M.unit);
      else setNum(value, '–', null);
      const delta = $('.kpi-delta', tile);
      const g = gapOf(st, base);
      delta.className = 'kpi-delta';
      if (g) {
        const beyond = g.se > 0 && Math.abs(g.gap) > 2 * g.se;
        if (beyond) delta.classList.add(g.gap * M.better > 0 ? 'good' : 'bad');
        delta.textContent = `${signed(g.gap)}${M.gapUnit} vs ${m.days.length}d avg${beyond ? '' : ' · noise'}`;
      } else delta.textContent = 'no data';

      const svg = $('.kpi-spark', tile);
      svg.textContent = '';
      const pts = hours.map((x, i) => ({ i, st: M.stat(x.c) })).filter((p) => p.st);
      if (pts.length > 1) {
        const lo = Math.min(...pts.map((p) => p.st.v));
        const hi = Math.max(...pts.map((p) => p.st.v));
        const x = (i) => 2 + (i / 47) * 80;
        const y = (v) => (hi === lo ? 14 : 25 - ((v - lo) / (hi - lo)) * 22);
        svg.append(s('polyline', { points: pts.map((p) => `${x(p.i).toFixed(1)},${y(p.st.v).toFixed(1)}`).join(' '), class: 'spark-line' }));
        const end = pts[pts.length - 1];
        svg.append(s('circle', { cx: x(end.i), cy: y(end.st.v), r: 2.4, class: 'spark-dot' }));
      }
    }
  }

  // ---- over time --------------------------------------------------------

  function buckets(m) {
    if (state.range === '30d') return m.days.slice(-30).map((d) => ({ start: new Date(`${d.d}T00:00:00Z`), hours: 24, c: d.c }));
    const size = state.range === '24h' ? 1 : 3;
    const count = state.range === '24h' ? 24 : 56;
    const byKey = new Map(m.hourly.map((x) => [x.t, x.c]));
    const end = Math.floor(Math.floor(new Date(m.last).getTime() / 3600000) / size) * size;
    const out = [];
    for (let b = end - (count - 1) * size; b <= end; b += size) {
      const c = zero();
      let peak = 0;
      for (let k = 0; k < size; k++) {
        const at = new Date((b + k) * 3600000);
        const cell = byKey.get(at.toISOString().slice(0, 13));
        if (cell) addInto(c, cell);
        if (isPeakUtc(at)) peak++;
      }
      out.push({ start: new Date(b * 3600000), hours: size, c, peak: peak * 2 > size });
    }
    return out;
  }

  function renderSeries() {
    if (state.hoverSeries) return;
    const d = state.data;
    const m = model();
    const M = METRICS[state.metric];
    const host = $('#series');
    host.textContent = '';
    const all = buckets(m);
    const pts = all.map((b) => {
      const st = M.stat(b.c);
      return st ? { st, r: range95(st) } : null;
    });
    const have = pts.filter(Boolean);
    $('#series-h').textContent = `${M.long} over time`;
    $('#series-meta').textContent = `${{ '24h': 'hourly', '7d': '3-hour', '30d': 'daily' }[state.range]} points · ${clockName()}`;
    if (have.length < 2) {
      host.append(h('p', { class: 'empty-note' }, 'This chart starts after two points of data.'));
      $('#series-key').textContent = '';
      return;
    }
    const W = Math.max(300, Math.round(host.clientWidth));
    const narrow = W < 560;
    const padL = 46;
    const padR = 58;
    const top = 10;
    const ph = narrow ? 190 : 250;
    const H = top + ph + 24;
    const n = all.length;
    const step = (W - padL - padR) / (n - 1);
    const x = (i) => padL + i * step;

    const base = M.stat(m.total);
    let lo = Math.min(base.v, ...have.map((p) => p.r[0]));
    let hi = Math.max(base.v, ...have.map((p) => p.r[1]));
    const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.1 || 0.01;
    lo = Math.max(0, lo - pad);
    hi = hi + pad;
    if (base.share) hi = Math.min(1, hi);
    const y = (v) => top + ph - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * ph;

    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, tabindex: '0', role: 'img', 'aria-label': `${M.long}, ${n} points. Use the arrow keys to read a point.` });
    for (const t of niceTicks(lo, hi, 4)) {
      svg.append(s('line', { x1: padL, y1: y(t), x2: W - padR, y2: y(t), class: 'grid-line' }));
      svg.append(s('text', { x: padL - 8, y: y(t) + 3.5, 'text-anchor': 'end', class: 'axis-text' }, M.tick(t)));
    }

    // Peak hours and incidents sit behind the line as columns.
    const colX = (i) => Math.max(padL, x(i) - step / 2);
    const colW = (i) => Math.min(W - padR, x(i) + step / 2) - colX(i);
    let anyPeak = false;
    all.forEach((b, i) => {
      if (!b.peak) return;
      anyPeak = true;
      svg.append(s('rect', { x: colX(i), y: top, width: colW(i), height: ph, class: 'peak-col' }));
    });
    const hits = all.map(() => []);
    for (const inc of d.incidents || []) {
      const from = new Date(inc.start).getTime();
      const to = new Date(inc.end || d.generatedAt).getTime();
      all.forEach((b, i) => {
        const b0 = b.start.getTime();
        if (b0 + b.hours * 3600000 > from && b0 < to) {
          hits[i].push(inc.name);
          svg.append(s('rect', { x: colX(i), y: top, width: colW(i), height: ph, class: 'incident' }));
        }
      });
    }

    svg.append(s('line', { x1: padL, y1: y(base.v), x2: W - padR, y2: y(base.v), class: 'avg-line' }));
    svg.append(s('text', { x: padL + 6, y: y(base.v) - 5, class: 'axis-text' }, `avg ${M.fmt(base.v)}`));

    // Break the band and the line where a point is missing.
    const runs = [];
    let run = [];
    pts.forEach((p, i) => {
      if (p) run.push(i);
      else if (run.length) {
        runs.push(run);
        run = [];
      }
    });
    if (run.length) runs.push(run);
    for (const r of runs) {
      if (r.length > 1) {
        const up = r.map((i) => `${x(i).toFixed(1)},${y(pts[i].r[1]).toFixed(1)}`);
        const down = r.map((i) => `${x(i).toFixed(1)},${y(pts[i].r[0]).toFixed(1)}`).reverse();
        svg.append(s('polygon', { points: [...up, ...down].join(' '), class: 'band' }));
      }
      svg.append(s('polyline', { points: r.map((i) => `${x(i).toFixed(1)},${y(pts[i].st.v).toFixed(1)}`).join(' '), class: 'line' }));
    }
    let lastI = n - 1;
    while (lastI > 0 && !pts[lastI]) lastI--;
    const lx = x(lastI);
    const ly = y(pts[lastI].st.v);
    svg.append(s('circle', { cx: lx, cy: ly, r: 4, class: 'last-ring' }), s('circle', { cx: lx, cy: ly, r: 4, class: 'last-dot' }));
    svg.append(s('text', { x: lx + 9, y: ly + 4, class: 'end-label' }, M.fmt(pts[lastI].st.v)));

    // Time axis.
    const hourFmt = dateFmt({ hour: '2-digit', minute: '2-digit', hour12: false });
    const dayFmt = dateFmt({ weekday: 'short', day: 'numeric' });
    const dateOnly = dateFmt({ day: 'numeric', month: 'short' });
    const every = state.range === '24h' ? (narrow ? 6 : 3) : state.range === '7d' ? (narrow ? 16 : 8) : narrow ? 10 : 5;
    for (let i = n - 1; i >= 0; i -= every) {
      const label = state.range === '24h' ? hourFmt.format(all[i].start) : state.range === '7d' ? dayFmt.format(all[i].start) : dateOnly.format(all[i].start);
      svg.append(s('text', { x: x(i), y: H - 6, 'text-anchor': i === n - 1 ? 'end' : 'middle', class: 'axis-text' }, label));
    }

    const cross = s('line', { y1: top, y2: top + ph, class: 'cross' });
    const mark = s('circle', { r: 4, class: 'cross-dot' });
    svg.append(cross, mark);

    const stamp = dateFmt({ weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    let at = null;
    const focus = (i, cx, cy) => {
      at = i;
      state.hoverSeries = i !== null;
      if (i === null) {
        cross.style.visibility = 'hidden';
        mark.style.visibility = 'hidden';
        return hideTip();
      }
      cross.setAttribute('x1', x(i));
      cross.setAttribute('x2', x(i));
      cross.style.visibility = 'visible';
      if (pts[i]) {
        mark.setAttribute('cx', x(i));
        mark.setAttribute('cy', y(pts[i].st.v));
        mark.style.visibility = 'visible';
      } else mark.style.visibility = 'hidden';
      const b = all[i];
      const span = b.hours === 24 ? dateFmt({ weekday: 'short', day: 'numeric', month: 'short' }).format(b.start) : `${stamp.format(b.start)}, ${b.hours}h`;
      const nodes = [tipHead(`${span} · ${state.range === '30d' ? 'UTC day' : clockName()}${b.peak ? ' · peak' : ''}`), ...metricRows(b.c)];
      if (pts[i]) nodes.push(tipFoot(`95% range ${M.fmt(pts[i].r[0])} to ${M.fmt(pts[i].r[1])} ${M.unit}`));
      for (const name of hits[i]) nodes.push(tipFoot(name));
      const box = svg.getBoundingClientRect();
      const scale = box.width / W;
      showTip(nodes, cx ?? box.left + x(i) * scale, cy ?? box.top + (pts[i] ? y(pts[i].st.v) : top) * scale);
    };
    svg.addEventListener('pointermove', (e) => {
      const box = svg.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * W;
      focus(Math.max(0, Math.min(n - 1, Math.round((px - padL) / step))), e.clientX, e.clientY);
    });
    svg.addEventListener('pointerleave', () => focus(null));
    svg.addEventListener('blur', () => focus(null));
    svg.addEventListener('keydown', (e) => {
      const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (e.key === 'Escape') return focus(null);
      if (!move) return;
      e.preventDefault();
      focus(Math.max(0, Math.min(n - 1, (at ?? (move > 0 ? -1 : n)) + move)));
    });
    host.append(svg);

    const key = $('#series-key');
    key.textContent = '';
    const item = (cls, text) => h('span', { class: 'key-item' }, h('span', { class: `sw ${cls}` }), text);
    key.append(item('sw-band', '95% range'), item('sw-avg', `${m.days.length}-day average`));
    if (anyPeak) key.append(item('sw-peak', 'peak hours'));
    if (hits.some((x) => x.length)) key.append(item('sw-incident', d.simulated ? 'simulated incident' : 'incident on the status page'));
  }

  // ---- answer feed ------------------------------------------------------

  function age(ms) {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`;
    return `${Math.floor(sec / 86400)}d`;
  }

  function paintFeed() {
    const m = model();
    const table = $('#feed');
    const names = new Map(m.tasks.map((t) => [t.id, t]));
    const timeFmt = dateFmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    table.textContent = '';
    const head = h('tr');
    for (const t of ['Time', 'Question', 'Result', 'Sec', 'Tok', 'Tok/s']) head.append(h('th', { scope: 'col' }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    const seen = state.feedSeen;
    for (const row of m.feed.slice(0, 40)) {
      const task = names.get(row.q);
      const q = h('td', { class: 'q' }, task ? task.title : row.q || 'question');
      if (task) q.append(h('span', {}, task.label));
      const res = row.s !== 'answered' ? h('span', { class: 'res err', title: row.s }, 'ERR') : h('span', { class: `res ${row.ok ? 'pass' : 'fail'}` }, row.ok ? 'PASS' : 'FAIL');
      const tr = h(
        'tr',
        {},
        h('td', {}, timeFmt.format(new Date(row.t))),
        q,
        h('td', {}, res),
        h('td', {}, row.ms ? (row.ms / 1000).toFixed(1) : '–'),
        h('td', {}, row.tok ? int.format(row.tok) : '–'),
        h('td', {}, row.ms && row.tok ? (row.tok / (row.ms / 1000)).toFixed(1) : '–'),
      );
      if (seen && row.t > seen) tr.classList.add('flash-new');
      body.append(tr);
    }
    table.append(body);
    state.feedSeen = m.feed.length ? m.feed[0].t : null;
    $('#feed-meta').textContent = `newest first · ${clockName()}`;
  }

  // ---- hour of day and day of week --------------------------------------

  let weekCells = [];
  let weekInfo = null;

  function buildWeek() {
    const heat = $('#heat');
    heat.textContent = '';
    weekCells = [];
    const peak = shiftWeek(Array.from({ length: 168 }, (_, i) => isPeakUtc(new Date(Date.UTC(2024, 0, 1 + Math.floor(i / 24), i % 24)))));
    for (let dd = 0; dd < 7; dd++) {
      heat.append(h('span', { class: 'heat-day' }, DAY[dd]));
      for (let hr = 0; hr < 24; hr++) {
        const i = dd * 24 + hr;
        const cell = h('div', { class: 'cell' });
        if (peak[i]) {
          const edge = h('span', { class: 'peak-edge' });
          const sides = [dd === 0 || !peak[i - 24], hr === 23 || !peak[i + 1], dd === 6 || !peak[i + 24], hr === 0 || !peak[i - 1]];
          edge.style.borderWidth = sides.map((on) => (on ? '1px' : '0')).join(' ');
          cell.append(edge);
        }
        weekCells.push(cell);
        heat.append(cell);
      }
    }
    heat.append(h('span'));
    for (let hr = 0; hr < 24; hr++) heat.append(h('span', { class: 'heat-hour' }, hr % 3 === 0 ? String(hr).padStart(2, '0') : ''));

    let active = null;
    const activate = (i, x, y) => {
      if (active !== null) weekCells[active].classList.remove('on');
      active = i;
      if (i === null) return hideTip();
      weekCells[i].classList.add('on');
      const box = weekCells[i].getBoundingClientRect();
      showTip(describeCell(i), x ?? box.right, y ?? box.bottom);
    };
    heat.onpointermove = (e) => {
      const i = weekCells.indexOf(e.target.closest('.cell'));
      activate(i < 0 ? null : i, e.clientX, e.clientY);
    };
    heat.onpointerleave = () => activate(null);
    heat.onblur = () => activate(null);
    heat.onkeydown = (e) => {
      const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 24, ArrowUp: -24 }[e.key];
      if (e.key === 'Escape') return activate(null);
      if (!move) return;
      e.preventDefault();
      activate(Math.max(0, Math.min(167, (active ?? -move) + move)));
    };

    const profile = $('#profile');
    profile.onpointermove = (e) => {
      const col = e.target.closest('.p-col');
      if (!col || !weekInfo) return hideTip();
      const hr = Number(col.dataset.h);
      const c = weekInfo.hours[hr];
      const r = weekInfo.byHour.rows[hr];
      const M = METRICS[state.metric];
      const nodes = [tipHead(`${hh(hr)}–${hh(hr + 1)} ${clockName()} · all days`), ...metricRows(c)];
      const sp = weekInfo.spread && weekInfo.spread[hr];
      if (sp) nodes.push(tipRow('Middle 80%', `${M.fmt(sp[0])} to ${M.fmt(sp[1])} ${M.unit}`));
      if (r.n) nodes.push(tipFoot(`${signed(r.gap)}${M.gapUnit} against average, ${r.sure ? 'beyond' : 'within'} noise`));
      showTip(nodes, e.clientX, e.clientY);
    };
    profile.onpointerleave = hideTip;
  }

  function describeCell(i) {
    const M = METRICS[state.metric];
    const dd = Math.floor(i / 24);
    const hr = i % 24;
    const c = weekInfo.week[i];
    const r = weekInfo.byCell.rows[i];
    const nodes = [tipHead(`${DAY_LONG[dd]} ${hh(hr)}–${hh(hr + 1)} ${clockName()}${weekInfo.peak[i] ? ' · peak' : ''}`)];
    if (!c[A] && !c[F]) {
      nodes.push(tipFoot('No readings in this hour yet.'));
      return nodes;
    }
    nodes.push(...metricRows(c));
    if (r.n) nodes.push(tipFoot(`${signed(r.gap)}${M.gapUnit} against average, ${r.sure ? 'beyond' : 'within'} noise`));
    return nodes;
  }

  function paintWeek() {
    const m = model();
    const M = METRICS[state.metric];
    const week = shiftWeek(m.how);
    const peak = shiftWeek(Array.from({ length: 168 }, (_, i) => isPeakUtc(new Date(Date.UTC(2024, 0, 1 + Math.floor(i / 24), i % 24)))));
    const hours = Array.from({ length: 24 }, (_, hr) => sum(Array.from({ length: 7 }, (_, dd) => week[dd * 24 + hr])));
    const byCell = analyse(week, m.total, state.metric, 3.3);
    const byHour = analyse(hours, m.total, state.metric, 3);
    weekInfo = { week, peak, hours, byCell, byHour };

    const now = new Date();
    const nowCell = (((hourOfWeekUtc(now) + shift()) % 168) + 168) % 168;
    weekCells.forEach((cell, i) => {
      const r = byCell.rows[i];
      cell.classList.toggle('empty', !r.n);
      cell.classList.toggle('now', i === nowCell);
      cell.classList.toggle('sure', Boolean(r.n && r.sure && Math.abs(r.shown / M.domain) < 0.33));
      cell.style.backgroundColor = r.n ? colour((M.better * r.shown) / M.domain) : '';
    });
    if (state.touched && state.touched.cell !== undefined) {
      const local = (((state.touched.cell + shift()) % 168) + 168) % 168;
      flash(weekCells[local], 'flash-new');
    }

    // The profile above the grid: each hour of the day across all days.
    const profile = $('#profile');
    profile.textContent = '';
    const have = byHour.rows.filter((r) => r.st);
    const ranges = have.map((r) => range95(r.st));
    const base = byHour.base;
    // For speed, time and tokens: where the middle 80% of single answers fall.
    const spreadKey = { speed: 'speed', ms: 'ms', tok: 'tok' }[state.metric];
    const spreadScale = state.metric === 'ms' ? 0.001 : 1;
    const spread = Array.from({ length: 24 }, (_, hr) => {
      const q = spreadKey && m.hod && m.hod[(((hr - shift()) % 24) + 24) % 24];
      const v = q && q[spreadKey];
      return v && v[0] !== null ? [v[0] * spreadScale, v[2] * spreadScale] : null;
    });
    weekInfo.spread = spread;
    const spans = spread.filter(Boolean);
    let lo = Math.min(base ? base.v : Infinity, ...ranges.map((r) => r[0]), ...spans.map((r) => r[0]));
    let hi = Math.max(base ? base.v : -Infinity, ...ranges.map((r) => r[1]), ...spans.map((r) => r[1]));
    if (!have.length || !(hi > lo)) {
      lo = 0;
      hi = 1;
    }
    const pad = (hi - lo) * 0.1;
    lo = Math.max(0, lo - pad);
    hi += pad;
    const pos = (v) => `${(100 - ((v - lo) / (hi - lo)) * 100).toFixed(2)}%`;
    const axis = h('div', { class: 'p-axis' });
    if (have.length) {
      for (const v of [hi - pad, base.v, lo + pad]) {
        const label = h('span', {}, M.tick(v));
        label.style.top = pos(v);
        axis.append(label);
      }
    }
    profile.append(axis);
    const nowHour = (((now.getUTCHours() + shift()) % 24) + 24) % 24;
    const peakHours = Array.from({ length: 24 }, (_, hr) => DAY.some((_, dd) => peak[dd * 24 + hr]));
    byHour.rows.forEach((r, hr) => {
      const col = h('div', { class: `p-col${peakHours[hr] ? ' peak' : ''}${hr === nowHour ? ' now' : ''}`, 'data-h': hr });
      if (r.st) {
        const rg = range95(r.st);
        if (spread[hr]) {
          const bar = h('span', { class: 'p-spread' });
          bar.style.top = pos(spread[hr][1]);
          bar.style.bottom = `${(((spread[hr][0] - lo) / (hi - lo)) * 100).toFixed(2)}%`;
          col.append(bar);
        }
        const whisker = h('span', { class: 'p-whisker' });
        whisker.style.top = pos(rg[1]);
        whisker.style.bottom = `${(((rg[0] - lo) / (hi - lo)) * 100).toFixed(2)}%`;
        const dot = h('span', { class: 'p-dot' });
        dot.style.top = pos(r.st.v);
        col.append(whisker, dot);
      }
      profile.append(col);
    });
    if (have.length) {
      const line = h('span', { class: 'p-base' });
      line.style.top = pos(base.v);
      profile.append(line);
    }
    profile.setAttribute('aria-label', `${M.long} for each hour of the day in ${clockName()}, with 95% ranges. The table below lists the values.`);
    $('#heat').setAttribute('aria-label', `${M.long} for each hour of the week in ${clockName()}. Use the arrow keys to read a square, or open the table below.`);
    $('#week-meta').textContent = `${clockName()} · ${int.format(M.stat(m.total)?.n ?? 0)} ${state.metric === 'err' ? 'calls' : 'answers'}`;
    $('#week-h').textContent = `${M.long} by hour of day and day of week`;

    const key = $('#week-key');
    key.textContent = '';
    key.append(
      h('span', { class: 'key-item' }, spans.length ? 'Top: mean of each hour, over the middle 80% of single answers' : 'Top: mean and 95% range for each hour'),
      h('span', { class: 'key-item' }, `${M.bad} ${signed(-M.domain, 0)}${M.gapUnit}`, h('span', { class: 'key-ramp', role: 'img', 'aria-label': 'Colour scale around the average' }), `${signed(M.domain, 0)}${M.gapUnit} ${M.good}`),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-peak' }), 'peak hours'),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-now' }), 'this hour'),
      h('span', { class: 'key-item' }, 'Colour appears only where the gap exceeds chance'),
    );

    const table = $('#hours-table');
    table.textContent = '';
    const head = h('tr');
    for (const t of [`Hour (${clockName()})`, 'Answers', 'Right', '95% range', 'Tok/s', 'Sec', 'Tokens', 'Failed']) head.append(h('th', { scope: 'col' }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    hours.forEach((c, hr) => {
      const acc = METRICS.acc.stat(c);
      const w = acc ? range95(acc) : null;
      const cellsText = [
        `${hh(hr)}–${hh(hr + 1)}`,
        int.format(c[A]),
        acc ? `${METRICS.acc.fmt(acc.v)}%` : '–',
        w ? `${(w[0] * 100).toFixed(1)} to ${(w[1] * 100).toFixed(1)}%` : '–',
        c[SN] ? METRICS.speed.fmt(c[SS] / c[SN]) : '–',
        c[MN] ? (c[MS] / c[MN] / 1000).toFixed(1) : '–',
        c[TN] ? int.format(Math.round(c[TS] / c[TN])) : '–',
        int.format(c[F]),
      ];
      const row = h('tr');
      for (const t of cellsText) row.append(h('td', {}, t));
      body.append(row);
    });
    table.append(body);
  }

  // ---- peak against quiet ------------------------------------------------

  function intervalPlot(x0) {
    const W = 360;
    const padX = 16;
    const x = (v) => padX + ((Math.max(-x0.domain, Math.min(x0.domain, v)) + x0.domain) / (2 * x0.domain)) * (W - 2 * padX);
    const svg = s('svg', { viewBox: `0 0 ${W} 40`, role: 'img', 'aria-label': `Estimate ${signed(x0.mid)}${x0.unit}, 95% interval ${signed(x0.lo)} to ${signed(x0.hi)}${x0.unit}` });
    svg.append(s('line', { x1: padX, y1: 14, x2: W - padX, y2: 14, class: 'axis-line' }));
    for (const t of [-x0.domain, -x0.domain / 2, 0, x0.domain / 2, x0.domain]) {
      svg.append(s('line', { x1: x(t), y1: t === 0 ? 4 : 10, x2: x(t), y2: t === 0 ? 24 : 18, class: t === 0 ? 'zero-line' : 'axis-line' }));
      svg.append(s('text', { x: x(t), y: 36, 'text-anchor': 'middle', class: 'axis-text' }, t === 0 ? '0' : `${signed(t, 0)}${x0.unit.trim() === 'pts' ? '' : x0.unit}`));
    }
    svg.append(s('line', { x1: x(x0.lo), y1: 14, x2: x(x0.hi), y2: 14, class: 'whisker' }), s('circle', { cx: x(x0.mid), cy: 14, r: 5, class: 'estimate' }));
    return svg;
  }

  function renderPeak() {
    const m = model();
    const all = tests(m);
    const body = $('#peak-body');
    body.textContent = '';
    if (!all.length) {
      body.append(h('p', { class: 'empty-note' }, 'This comparison appears after three weekdays with readings in both peak and quiet hours.'));
      $('#peak-meta').textContent = '';
    }
    for (const x of all) {
      const said =
        x.key === 'acc'
          ? `${int.format(m.tests.acc.peak.answers)} answers at peak, ${int.format(m.tests.acc.quiet.answers)} in quiet hours.`
          : x.key === 'speed'
            ? `${x.peak} tokens/sec at peak, ${x.quiet} in quiet hours.`
            : `${int.format(Math.round(x.peak))} tokens an answer at peak, ${int.format(Math.round(x.quiet))} in quiet hours.`;
      body.append(
        h(
          'div',
          { class: 'interval' },
          h('p', { class: 'interval-figure' }, `${x.name} ${signed(x.mid)}${x.unit}`, h('small', {}, `${signed(x.lo)} to ${signed(x.hi)}`)),
          h('span', { class: `tag${x.real ? ' real' : ''}` }, x.real ? 'Beyond noise' : 'Within noise'),
          h('div', { class: 'chart' }, intervalPlot(x)),
          h('p', { class: 'interval-said' }, said),
        ),
      );
    }
    if (all.length) {
      const acc = all.find((x) => x.key === 'acc');
      $('#peak-meta').textContent = acc ? `${acc.days} weekdays · sees ±${((acc.hi - acc.lo) / 2).toFixed(1)} pts` : '';
    }

    // Two distributions on one axis: speed at peak against speed in quiet hours.
    const host = $('#dist');
    const key = $('#dist-key');
    host.textContent = '';
    key.textContent = '';
    const dist = m.dist && m.dist.speed;
    if (!dist) return;
    const W = 360;
    const H = 150;
    const padL = 8;
    const padR = 8;
    const top = 26;
    const ph = 96;
    const bins = dist.peak.length;
    const max = Math.max(...dist.peak, ...dist.quiet) * 1.08 || 1;
    const x = (i) => padL + (i / bins) * (W - padL - padR);
    const xv = (v) => padL + ((v - dist.lo) / (dist.hi - dist.lo)) * (W - padL - padR);
    const y = (v) => top + ph - (v / max) * ph;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Distribution of speed. Median ${dist.peakMedian} tokens per second at peak, ${dist.quietMedian} in quiet hours.` });
    svg.append(s('text', { x: padL, y: 11, class: 'axis-text' }, 'SPEED DISTRIBUTION, TOKENS/SEC'));
    const steps = (values) => {
      let dpath = `M${x(0).toFixed(1)} ${y(0).toFixed(1)}`;
      values.forEach((v, i) => {
        dpath += `L${x(i).toFixed(1)} ${y(v).toFixed(1)}L${x(i + 1).toFixed(1)} ${y(v).toFixed(1)}`;
      });
      return `${dpath}L${x(bins).toFixed(1)} ${y(0).toFixed(1)}`;
    };
    svg.append(s('path', { d: `${steps(dist.quiet)}Z`, class: 'fill-b' }), s('path', { d: `${steps(dist.peak)}Z`, class: 'fill-a' }));
    svg.append(s('path', { d: steps(dist.quiet), class: 'step-b' }), s('path', { d: steps(dist.peak), class: 'step-a' }));
    svg.append(s('line', { x1: padL, y1: top + ph, x2: W - padR, y2: top + ph, class: 'axis-line' }));
    svg.append(s('line', { x1: xv(dist.peakMedian), y1: top - 2, x2: xv(dist.peakMedian), y2: top + ph, class: 'median-a' }), s('line', { x1: xv(dist.quietMedian), y1: top - 2, x2: xv(dist.quietMedian), y2: top + ph, class: 'median-b' }));
    for (const t of niceTicks(dist.lo, dist.hi, 4)) svg.append(s('text', { x: xv(t), y: H - 8, 'text-anchor': 'middle', class: 'axis-text' }, String(t)));
    host.append(svg);
    key.append(
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-a' }), `peak, median ${dist.peakMedian}`),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-b' }), `quiet, median ${dist.quietMedian}`),
    );
  }

  // ---- question set ------------------------------------------------------

  function paintTasks() {
    const m = model();
    const table = $('#tasks');
    table.textContent = '';
    const head = h('tr');
    for (const [t, cls] of [['Question', ''], ['Level', 'level'], ['Right', ''], ['Answers', ''], ['Sec', ''], ['Tokens', ''], ['Tok/s', ''], [`${m.tasks[0] ? m.tasks[0].spark.length : 14}d trend`, '']]) head.append(h('th', { scope: 'col', class: cls || null }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    for (const t of m.tasks) {
      const st = shareStat(t.c[R], t.c[A]);
      const fill = h('b');
      fill.style.width = `${st ? (st.v * 100).toFixed(1) : 0}%`;
      const pctText = h('span', {}, st ? `${(st.v * 100).toFixed(0)}%` : '–');
      const spark = s('svg', { viewBox: '0 0 92 22', 'aria-hidden': 'true' });
      const pts = t.spark.map(([n, k], i) => (n ? { i, v: k / n } : null)).filter(Boolean);
      if (pts.length > 1) {
        const x = (i) => 2 + (i / Math.max(1, t.spark.length - 1)) * 88;
        const y = (v) => 20 - v * 18;
        spark.append(s('line', { x1: 2, y1: y(0.5), x2: 90, y2: y(0.5), class: 'grid-line' }));
        spark.append(s('polyline', { points: pts.map((p) => `${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' '), class: 'spark-line' }));
        const end = pts[pts.length - 1];
        spark.append(s('circle', { cx: x(end.i), cy: y(end.v), r: 2.2, class: 'spark-dot' }));
      }
      const tr = h(
        'tr',
        {},
        h('td', {}, t.title),
        h('td', { class: 'level' }, t.label),
        h('td', {}, h('span', { class: 'passbar' }, h('i', {}, fill), pctText)),
        h('td', {}, int.format(t.c[A])),
        h('td', {}, t.c[MN] ? (t.c[MS] / t.c[MN] / 1000).toFixed(1) : '–'),
        h('td', {}, t.c[TN] ? int.format(Math.round(t.c[TS] / t.c[TN])) : '–'),
        h('td', {}, t.c[SN] ? (t.c[SS] / t.c[SN]).toFixed(1) : '–'),
        h('td', {}, spark),
      );
      if (state.touched && state.touched.task === t.id) pctText.classList.add(state.touched.ok ? 'flash-up' : 'flash-down');
      body.append(tr);
    }
    table.append(body);
    $('#tasks-meta').textContent = `${m.tasks.length} questions · set ${state.data.suite.version} · effort ${state.data.suite.effort ?? 'default'} · a question near 50% shows a change most clearly`;
  }

  // ---- status ------------------------------------------------------------

  function renderStatus() {
    const d = state.data;
    const m = model();
    const nowEl = $('#status-now');
    const meta = $('#status-meta');
    const comps = $('#components');
    comps.textContent = '';
    if (d.simulated || !d.status) {
      nowEl.textContent = d.simulated ? 'Shown on the live site' : 'Not connected yet';
      nowEl.dataset.kind = 'none';
      meta.textContent = d.simulated ? 'sample' : '';
    } else {
      const kind = { none: 'good', minor: 'warn', maintenance: 'warn', major: 'bad', critical: 'bad' }[d.status.indicator] || 'none';
      const before = nowEl.dataset.kind;
      nowEl.textContent = d.status.description || 'Unknown';
      nowEl.dataset.kind = kind;
      if (before && before !== kind) flash(nowEl, kind === 'good' ? 'flash-up' : 'flash-down');
      meta.textContent = `read ${age(Date.now() - new Date(d.status.fetchedAt).getTime())} ago`;
      for (const c of d.status.components || []) comps.append(h('li', {}, h('span', {}, c.name), h('b', {}, String(c.status).replace(/_/g, ' '))));
    }

    const strip = $('#uptime');
    strip.textContent = '';
    const hours = lastHours(m, 48);
    const stampFmt = dateFmt({ weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    let failed = 0;
    let calls = 0;
    hours.forEach((x, i) => {
      const n = x.c[A] + x.c[F];
      failed += x.c[F];
      calls += n;
      const kind = !n ? 'none' : !x.c[F] ? 'ok' : x.c[F] / n < 0.2 ? 'some' : 'many';
      const tick = h('span', { class: `tick ${kind}${i === hours.length - 1 ? ' now' : ''}`, title: `${stampFmt.format(new Date(x.hour * 3600000))} ${clockName()}: ${n ? `${x.c[F]} of ${n} calls failed` : 'no calls'}` });
      strip.append(tick);
    });
    strip.setAttribute('aria-label', `${failed} of ${calls} calls failed in the last 48 hours.`);
    const key = $('#uptime-key');
    key.textContent = '';
    const item = (cls, text) => h('span', { class: 'key-item' }, h('span', { class: `sw ${cls}` }), text);
    key.append(item('sw-ok', 'all answered'), item('sw-some', 'some failed'), item('sw-many', '20% or more failed'), h('span', { class: 'key-item' }, `${int.format(failed)} of ${int.format(calls)} failed`));

    const list = $('#incidents');
    list.textContent = '';
    const incidents = [...(d.incidents || [])].sort((a, b) => (a.start < b.start ? 1 : -1)).slice(0, 4);
    const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    if (!incidents.length) list.append(h('li', {}, h('time', {}, '–'), h('span', {}, 'None in the last 120 days.')));
    for (const inc of incidents) {
      const name = inc.url && /^https:\/\//.test(inc.url) ? h('a', { href: inc.url, rel: 'noopener' }, inc.name) : h('span', {}, inc.name);
      list.append(h('li', {}, h('time', { datetime: inc.start }, dayFmt.format(new Date(inc.start))), name));
    }
  }

  // ---- header clocks and live state --------------------------------------

  function tick() {
    const d = state.data;
    const now = new Date();
    $('#c-utc').textContent = now.toISOString().slice(11, 19);
    if (!d) return;
    const m = model();
    const last = now.getTime() - new Date(m.last).getTime();
    $('#c-last').textContent = `${age(last)} ago`;
    if (d.simulated) {
      $('#c-next-name').textContent = 'Next sample';
      $('#c-next').textContent = `${Math.max(0, Math.ceil((state.nextSample - now.getTime()) / 1000))}s`;
    } else {
      $('#c-next-name').textContent = 'Next probe';
      const slot = (d.suite.slotMinutes || 5) * 60;
      const left = slot - (Math.floor(now.getTime() / 1000) % slot);
      $('#c-next').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    }
    const live = $('#live');
    const [stateName, word, title] = d.simulated
      ? ['sample', 'SAMPLE STREAM', 'Simulated answers, sped up']
      : state.fetchFailed
        ? ['offline', 'OFFLINE', 'The data file could not be read']
        : last < ((d.suite.slotMinutes || 5) * 4 + 5) * 60000
          ? ['live', 'LIVE', 'Fresh answers are arriving']
          : ['stale', 'STALE', `No new answer for ${age(last)}`];
    live.dataset.state = stateName;
    live.title = title;
    $('#live-word').textContent = word;
  }

  // ---- sample stream: stands in for live data until real probes run ------

  function gauss() {
    return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  }
  function simulateAnswer(m) {
    const now = new Date();
    m._next = ((m._next ?? Math.floor(Math.random() * m.tasks.length)) + 1) % m.tasks.length;
    const task = m.tasks[m._next];
    const calls = m.total[A] + m.total[F];
    if (Math.random() < (calls ? m.total[F] / calls : 0)) return { t: now.toISOString(), q: task.id, s: 'overloaded', ok: null, ms: null, tok: null };
    const p = task.c[A] ? task.c[R] / task.c[A] : 0.5;
    const tok = Math.max(60, Math.round((task.c[TN] ? task.c[TS] / task.c[TN] : 1500) * Math.exp(gauss() * 0.25)));
    const mid = (m.hod[now.getUTCHours()] && m.hod[now.getUTCHours()].speed[1]) || (m.total[SN] ? m.total[SS] / m.total[SN] : 60);
    const speed = mid * Math.exp(gauss() * 0.16);
    return { t: now.toISOString(), q: task.id, s: 'answered', ok: Math.random() < p ? 1 : 0, ms: Math.round((tok / speed) * 1000 + 800), tok };
  }
  function applyAnswer(m, row) {
    const c = zero();
    if (row.s !== 'answered') c[F] = 1;
    else {
      c[A] = 1;
      c[R] = row.ok;
      if (row.ms) {
        c[MN] = 1;
        c[MS] = row.ms;
        c[MQ] = row.ms * row.ms;
      }
      if (row.tok) {
        c[TN] = 1;
        c[TS] = row.tok;
        c[TQ] = row.tok * row.tok;
      }
      if (row.ms && row.tok) {
        const sp = row.tok / (row.ms / 1000);
        c[SN] = 1;
        c[SS] = sp;
        c[SQ] = sp * sp;
      }
    }
    const at = new Date(row.t);
    addInto(m.total, c);
    addInto(m.how[hourOfWeekUtc(at)], c);
    const dayKey = row.t.slice(0, 10);
    let day = m.days[m.days.length - 1];
    if (!day || day.d !== dayKey) {
      day = { d: dayKey, c: zero() };
      m.days.push(day);
    }
    addInto(day.c, c);
    const hourKey = row.t.slice(0, 13);
    let hour = m.hourly[m.hourly.length - 1];
    if (!hour || hour.t !== hourKey) {
      hour = { t: hourKey, c: zero() };
      m.hourly.push(hour);
      if (m.hourly.length > 192) m.hourly.shift();
    }
    addInto(hour.c, c);
    const task = m.tasks.find((t) => t.id === row.q);
    if (task) {
      addInto(task.c, c);
      const sp = task.spark[task.spark.length - 1];
      if (sp && row.s === 'answered') {
        sp[0] += 1;
        sp[1] += row.ok;
      }
    }
    m.feed.unshift(row);
    if (m.feed.length > 60) m.feed.length = 60;
    m.last = row.t;
    return { cell: hourOfWeekUtc(at), task: row.q, ok: row.ok };
  }
  function sampleLoop() {
    const wait = 2200 + Math.random() * 3200;
    state.nextSample = Date.now() + wait;
    setTimeout(() => {
      if (!document.hidden) {
        const m = model();
        state.touched = applyAnswer(m, simulateAnswer(m));
        paintLive();
        state.touched = null;
      }
      sampleLoop();
    }, wait);
  }

  // ---- rendering ---------------------------------------------------------

  // The parts that change with every new answer.
  function paintLive() {
    paintKpis();
    paintFeed();
    paintWeek();
    renderSeries();
    paintTasks();
    renderStatus();
    tick();
  }

  function renderAll() {
    const d = state.data;
    $('#sample-banner').hidden = !d.simulated;
    renderControls();
    renderFinding();
    buildWeek();
    renderPeak();
    paintLive();
    $('#m-count').textContent = String(d.suite.questions);
    $('#method-meta').textContent = `every ${d.suite.slotMinutes || 5} min · ${d.suite.questions} questions an hour`;
    const stamp = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
    const foot = $('#foot-meta');
    foot.textContent = `${d.simulated ? 'Simulated sample generated' : 'Data updated'} ${stamp.format(new Date(d.generatedAt))} UTC · question set ${d.suite.version} · effort ${d.suite.effort ?? 'default'}`;
    if (d.repoUrl && /^https:\/\//.test(d.repoUrl)) foot.append(' · ', h('a', { href: d.repoUrl, rel: 'noopener' }, 'code and raw answers'));
  }

  function fail(message) {
    $('#finding-line').textContent = 'No readings to show yet.';
    $('#finding-note').textContent = message;
    $('#live-word').textContent = 'NO DATA';
  }

  async function load() {
    if (window.SUNDIAL_DATA) return window.SUNDIAL_DATA;
    const res = await fetch('data/summary.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`data/summary.json answered ${res.status}`);
    return res.json();
  }

  // On the live site: look for new answers once a minute.
  async function poll() {
    try {
      const fresh = await load();
      state.fetchFailed = false;
      if (fresh && Array.isArray(fresh.models) && fresh.models.length && fresh.generatedAt !== state.data.generatedAt) {
        const id = model().id;
        state.data = fresh;
        state.model = Math.max(0, fresh.models.findIndex((m) => m.id === id));
        state.hoverSeries = false;
        hideTip();
        renderAll();
      }
    } catch {
      state.fetchFailed = true;
    }
  }

  // On the live site: read Anthropic's status page directly, if the browser may.
  async function pollStatus() {
    for (const host of ['https://status.claude.com', 'https://status.anthropic.com']) {
      try {
        const res = await fetch(`${host}/api/v2/summary.json`, { cache: 'no-store' });
        if (!res.ok) continue;
        const body = await res.json();
        state.data.status = {
          indicator: body.status && body.status.indicator,
          description: body.status && body.status.description,
          fetchedAt: new Date().toISOString(),
          url: (body.page && body.page.url) || host,
          components: (body.components || []).filter((c) => !c.group).slice(0, 12).map((c) => ({ name: String(c.name || '').slice(0, 60), status: c.status || 'unknown' })),
        };
        renderStatus();
        return;
      } catch {
        /* blocked or offline: keep the copy the probe saved */
      }
    }
  }

  async function start() {
    setInterval(tick, 1000);
    tick();
    let data;
    try {
      data = await load();
    } catch (err) {
      fail(`Could not read data/summary.json (${err.message}). Run "npm run simulate" for a sample, or wait for the first probe.`);
      return;
    }
    if (!data || !Array.isArray(data.models) || !data.models.length) {
      fail('The first probe has not finished. New answers arrive every five minutes.');
      return;
    }
    state.data = data;
    try {
      const saved = JSON.parse(localStorage.getItem('sundial2') || '{}');
      if (METRIC_KEYS.includes(saved.metric)) state.metric = saved.metric;
      if (['24h', '7d', '30d'].includes(saved.range)) state.range = saved.range;
      if (saved.clock === 'utc' || saved.clock === 'local') state.clock = saved.clock;
      const i = data.models.findIndex((m) => m.id === saved.model);
      if (i >= 0) state.model = i;
    } catch {
      /* storage is optional */
    }
    buildKpis();
    renderAll();

    let width = $('#series').clientWidth;
    new ResizeObserver(() => {
      const now = $('#series').clientWidth;
      if (Math.abs(now - width) < 8) return;
      width = now;
      state.hoverSeries = false;
      renderSeries();
    }).observe($('#series'));

    if (data.simulated) sampleLoop();
    else {
      setInterval(poll, 60000);
      pollStatus();
      setInterval(pollStatus, 120000);
    }
  }

  start();
})();
