/* Monitor console: reads data/summary.json, draws every panel, and keeps the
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
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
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

  // Worse than average runs to blue, better to amber, average is grey.
  const STOPS = [
    [-1, [77, 141, 255]],
    [-0.5, [52, 84, 150]],
    [0, [38, 40, 46]],
    [0.5, [150, 104, 30]],
    [1, [255, 178, 36]],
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
    return 'rgb(255,178,36)';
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

  // A smooth line through points that never overshoots them.
  function curve(pts, start = true) {
    const n = pts.length;
    if (!n) return '';
    const f = (v) => v.toFixed(1);
    let d = `${start ? 'M' : 'L'}${f(pts[0][0])} ${f(pts[0][1])}`;
    if (n < 3) {
      for (let i = 1; i < n; i++) d += `L${f(pts[i][0])} ${f(pts[i][1])}`;
      return d;
    }
    const dx = [];
    const slope = [];
    for (let i = 0; i < n - 1; i++) {
      dx.push(pts[i + 1][0] - pts[i][0] || 1e-9);
      slope.push((pts[i + 1][1] - pts[i][1]) / dx[i]);
    }
    const t = [slope[0]];
    for (let i = 1; i < n - 1; i++) {
      t.push(slope[i - 1] * slope[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / slope[i - 1] + (dx[i] + 2 * dx[i - 1]) / slope[i]));
    }
    t.push(slope[n - 2]);
    for (let i = 0; i < n - 1; i++) {
      d += `C${f(pts[i][0] + dx[i] / 3)} ${f(pts[i][1] + (t[i] * dx[i]) / 3)} ${f(pts[i + 1][0] - dx[i] / 3)} ${f(pts[i + 1][1] - (t[i + 1] * dx[i]) / 3)} ${f(pts[i + 1][0])} ${f(pts[i + 1][1])}`;
    }
    return d;
  }

  // ---- state ------------------------------------------------------------

  const OFFSET = Math.round(-new Date().getTimezoneOffset() / 60);
  const state = { data: null, model: 0, effort: 'all', metric: 'acc', range: '7d', clock: 'utc', epoch: 0, hoverSeries: false, hoverDial: null, feedSeen: null, touched: null, fetchFailed: false, nextSample: 0 };
  const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  // A model entry holds one series for all effort levels and one per level.
  const entry = () => state.data.models[state.model];
  const model = () => entry().series[state.effort] || entry().series.all;
  const EFFORT_SHORT = { low: 'LOW', medium: 'MED', high: 'HIGH', xhigh: 'XHIGH', max: 'MAX' };
  const EFFORT_LABEL = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' };
  const effortLabel = (k) => EFFORT_LABEL[k] || (k ? k[0].toUpperCase() + k.slice(1) : 'Default');
  const effortName = () => (state.effort === 'all' || !entry().series[state.effort] ? 'all effort levels' : `${state.effort} effort`);

  // An hour counts as different only if it stands out after scanning all 24.
  const T_SURE = 3.7;
  const T_PART = 3.0; // four parts of the day
  const T_WEEKEND = 2.8;
  const sureTest = (x, at = T_SURE) => Boolean(x && Math.abs(x.t) >= at);
  // A gap, faded towards zero while it is still within noise.
  const soft = (x) => (x ? x.d * Math.min(1, (Math.abs(x.t) / T_SURE) ** 2) : 0);
  // Turn a list of 24 UTC hours into the chosen clock.
  function byClock(arr) {
    const out = new Array(24);
    for (let u = 0; u < 24; u++) out[(((u + shift()) % 24) + 24) % 24] = arr[u];
    return out;
  }
  const shift = () => (state.clock === 'local' ? OFFSET : 0);
  const OFFSET_MIN = -new Date().getTimezoneOffset();
  const clockName = () => {
    if (shift() === 0) return 'UTC';
    if (OFFSET_MIN % 60 !== 0) return 'local time, nearest hour';
    return `UTC${OFFSET > 0 ? '+' : '\u2212'}${Math.abs(OFFSET)}`;
  };
  const zone = () => (state.clock === 'local' ? undefined : 'UTC');
  const dateFmt = (opts) => new Intl.DateTimeFormat('en-GB', { ...opts, timeZone: zone() });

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
    const e = entry();
    $('#ctl-effort-wrap').hidden = e.efforts.length < 2;
    segmented(
      $('#ctl-effort'),
      [{ value: 'all', label: 'All', title: 'Every effort level together' }, ...e.efforts.map((x) => ({ value: x, label: effortLabel(x), title: `Only answers given at ${x} effort` }))],
      e.series[state.effort] ? state.effort : 'all',
      (v) => pick({ effort: v }),
    );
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
    if (!entry().series[state.effort]) state.effort = 'all';
    state.epoch += 1;
    state.hoverDial = null;
    state.hoverSeries = false;
    state.feedSeen = null;
    try {
      localStorage.setItem('monitor1', JSON.stringify({ metric: state.metric, range: state.range, clock: state.clock, effort: state.effort, model: entry().id }));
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
  const roomFor = (base, ...values) => Math.max(base, Math.ceil(Math.max(...values.map(Math.abs)) / 5) * 5);

  // The longest run of hours that all stand out on the same side.
  function windowOf(list) {
    const sign = list.map((x) => (sureTest(x) ? Math.sign(x.d) : 0));
    let best = null;
    for (let from = 0; from < 24; from++) {
      if (!sign[from] || sign[(from + 23) % 24] === sign[from]) continue;
      let len = 1;
      while (len < 24 && sign[(from + len) % 24] === sign[from]) len++;
      if (!best || len > best.len) best = { from, len };
    }
    if (!best) return null;
    let total = 0;
    for (let k = 0; k < best.len; k++) total += list[(best.from + k) % 24].d;
    return { ...best, d: total / best.len };
  }
  // The single hour that stands out most.
  function widest(list) {
    let best = null;
    list.forEach((x, hour) => {
      if (x && (!best || Math.abs(x.t) > Math.abs(best.t))) best = { ...x, hour };
    });
    return best;
  }
  const span = (w) => `${hh(w.from + shift())} to ${hh(w.from + w.len + shift())} ${clockName()}`;

  function renderFinding() {
    const m = model();
    const hours = m.tests.hours;
    const line = $('#finding-line');
    if (!hours.acc.some(Boolean)) {
      line.textContent = `Still collecting. ${int.format(m.total[A])} answers so far; comparing the hours needs three full days.`;
    } else {
      const acc = windowOf(hours.acc);
      const speed = windowOf(hours.speed);
      let text = acc ? `Accuracy runs ${Math.abs(acc.d).toFixed(1)} points ${acc.d < 0 ? 'lower' : 'higher'} from ${span(acc)}.` : 'Accuracy is level around the clock.';
      text += speed ? ` Speed ${speed.d < 0 ? 'drops' : 'rises'} ${Math.abs(speed.d).toFixed(0)}% from ${span(speed)}.` : acc ? ' Speed is level.' : ' So is speed.';
      const we = m.tests.weekend.speed;
      if (sureTest(we, T_WEEKEND)) text += ` Weekends run ${Math.abs(we.d).toFixed(0)}% ${we.d > 0 ? 'faster' : 'slower'}.`;
      line.textContent = text;
    }
    $('#finding-note').textContent = `${entry().label}, ${effortName()}, ${plural(m.days.length, 'day')}, probed every hour of every day. Each hour is compared with the rest of the same day.`;

    const host = $('#deltas');
    host.textContent = '';
    for (const key of ['acc', 'speed', 'tok']) {
      const M = METRICS[key];
      const x = widest(hours[key]);
      if (!x) continue;
      const real = sureTest(x);
      host.append(
        h(
          'div',
          { class: 'delta' },
          h('span', { class: 'delta-name' }, M.name),
          h('span', { class: 'delta-value' }, `${signed(x.d)}${M.gapUnit}`),
          h('span', { class: 'delta-when' }, `at ${hh(x.hour + shift())}`),
          h('span', { class: 'delta-plot' }, miniInterval(x.d, x.lo, x.hi, roomFor(M.domain, x.lo, x.hi))),
          h('span', { class: `tag${real ? ' real' : ''}`, title: real ? 'Stands out even after scanning all 24 hours' : 'No more than chance produces across 24 hours' }, real ? 'Beyond noise' : 'Within noise'),
          h('span', { class: 'delta-ci' }, `widest hourly gap · 95% interval ${signed(x.lo)} to ${signed(x.hi)}${M.gapUnit}`),
        ),
      );
    }
  }

  // ---- best hours for you: recommendations behind an email sign-up ------

  const TZ_LOCAL = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();
  state.tz = TZ_LOCAL;
  state.unlocked = false;

  // Minutes a time zone is ahead of UTC right now.
  function tzOffsetMin(tz) {
    try {
      const at = new Date();
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
      const get = (type) => Number(parts.find((p) => p.type === type).value);
      return Math.round((Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at.getTime()) / 60000);
    } catch {
      return 0;
    }
  }
  function tzShort(tz) {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName').value;
    } catch {
      return tz;
    }
  }
  const tzPlace = (tz) => tz.split('/').pop().replace(/_/g, ' ');
  const pad2 = (n) => String(n).padStart(2, '0');
  // The local clock time at which a UTC hour starts.
  function clockAt(utcHour, off) {
    const m = (((utcHour * 60 + off) % 1440) + 1440) % 1440;
    return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
  }
  const stretch = (from, len, off) => `${clockAt(from, off)} to ${clockAt(from + len, off)}`;

  // Every run of hours that stand out on the same side, longest first.
  function runsOf(list) {
    const sign = list.map((x) => (sureTest(x) ? Math.sign(x.d) : 0));
    const out = [];
    for (let from = 0; from < 24; from++) {
      if (!sign[from] || sign[(from + 23) % 24] === sign[from]) continue;
      let len = 1;
      while (len < 24 && sign[(from + len) % 24] === sign[from]) len++;
      let total = 0;
      for (let k = 0; k < len; k++) total += list[(from + k) % 24].d;
      out.push({ from, len, sign: sign[from], d: total / len });
    }
    return out.sort((a, b) => b.len - a.len);
  }

  // Plain-language advice, built only from differences that clear the noise.
  function recommend() {
    const e = entry();
    const m = model();
    const off = tzOffsetMin(state.tz);
    const zone = tzShort(state.tz);
    const hours = m.tests.hours;
    if (!hours.acc.some(Boolean)) {
      return { off, zone, headline: 'Not enough readings yet', cards: [{ title: 'Still collecting', text: `${int.format(m.total[A])} answers so far. Advice by hour needs three full days of readings.` }] };
    }
    const cards = [];
    let headline = `No hour beats another in ${tzPlace(state.tz)}`;

    const speedRuns = runsOf(hours.speed);
    const slow = speedRuns.find((r) => r.sign < 0);
    const fast = speedRuns.find((r) => r.sign > 0);
    let speed;
    if (slow) {
      speed = `Replies are about ${Math.abs(slow.d).toFixed(0)}% slower from ${stretch(slow.from, slow.len, off)} ${zone}.`;
      speed += fast ? ` The quickest stretch is ${stretch(fast.from, fast.len, off)}.` : ' Every other hour runs at full speed.';
      headline = `Fastest in ${tzPlace(state.tz)}: ${stretch(slow.from + slow.len, 24 - slow.len, off)}`;
    } else if (fast) {
      speed = `Replies are about ${fast.d.toFixed(0)}% quicker from ${stretch(fast.from, fast.len, off)} ${zone}.`;
      headline = `Fastest in ${tzPlace(state.tz)}: ${stretch(fast.from, fast.len, off)}`;
    } else speed = 'No hour of the day is measurably faster or slower.';
    const we = m.tests.weekend.speed;
    if (sureTest(we, T_WEEKEND)) speed += ` Weekends run ${Math.abs(we.d).toFixed(0)}% ${we.d > 0 ? 'faster' : 'slower'} than weekdays.`;
    cards.push({ title: 'Speed', text: speed });

    const accRuns = runsOf(hours.acc);
    const worse = accRuns.find((r) => r.sign < 0);
    const better = accRuns.find((r) => r.sign > 0);
    const halves = hours.acc.filter(Boolean).map((x) => (x.hi - x.lo) / 2).sort((a, b) => a - b);
    const typical = halves[Math.floor(halves.length / 2)];
    let quality;
    if (worse) {
      quality = `Answers are ${Math.abs(worse.d).toFixed(1)} points less accurate from ${stretch(worse.from, worse.len, off)} ${zone}. Keep hard problems for other hours.`;
      headline = `Best answers in ${tzPlace(state.tz)}: ${stretch(worse.from + worse.len, 24 - worse.len, off)}`;
    } else if (better) {
      quality = `Answers are ${better.d.toFixed(1)} points more accurate from ${stretch(better.from, better.len, off)} ${zone}.`;
      headline = `Best answers in ${tzPlace(state.tz)}: ${stretch(better.from, better.len, off)}`;
    } else quality = `No hour gives better answers. Over ${plural(m.days.length, 'day')}, every hour stayed within about ${typical.toFixed(0)} points of the rest of its day.`;
    cards.unshift({ title: 'Answer quality', text: quality });

    const flaky = runsOf(hours.err).find((r) => r.sign > 0);
    const errAll = METRICS.err.stat(m.total);
    cards.push({
      title: 'Reliability',
      text: flaky ? `Calls fail more often from ${stretch(flaky.from, flaky.len, off)} ${zone}: ${flaky.d.toFixed(1)} points above the rest of the day.` : `No hour is less reliable. ${errAll ? (errAll.v * 100).toFixed(1) : '0.0'}% of calls fail, spread evenly through the day.`,
    });

    const levels = e.efforts.filter((k) => e.series[k] && e.series[k].total[A] >= 30);
    if (levels.length > 1) {
      const lo = e.series[levels[0]].total;
      const hi = e.series[levels[levels.length - 1]].total;
      const p1 = lo[R] / lo[A];
      const p2 = hi[R] / hi[A];
      const diff = (p2 - p1) * 100;
      const half = 1.96 * Math.sqrt((p1 * (1 - p1)) / lo[A] + (p2 * (1 - p2)) / hi[A]) * 100;
      const cost = lo[TN] && hi[TN] ? hi[TS] / hi[TN] / (lo[TS] / lo[TN]) : null;
      cards.push({
        title: 'Effort level',
        text:
          Math.abs(diff) > half
            ? `Effort matters more than the clock. ${effortLabel(levels[levels.length - 1])} effort scored ${Math.abs(diff).toFixed(0)} points ${diff > 0 ? 'higher' : 'lower'} than ${levels[0]}${cost ? `, for ${cost.toFixed(1)} times the tokens` : ''}.`
            : `So far ${levels[0]} and ${levels[levels.length - 1]} effort score about the same on these questions.`,
      });
    }
    return { off, zone, headline, cards };
  }

  const gateMode = () => (state.data.simulated ? 'sample' : state.data.signup && state.data.signup.endpoint ? 'live' : 'open');

  function fillZones() {
    const select = $('#tz');
    if (select.options.length) return;
    let zones = [];
    try {
      zones = Intl.supportedValuesOf('timeZone');
    } catch {
      zones = ['UTC', 'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York', 'America/Sao_Paulo', 'Europe/London', 'Europe/Berlin', 'Europe/Athens', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland'];
    }
    if (!zones.includes(TZ_LOCAL)) zones = [TZ_LOCAL, ...zones];
    if (!zones.includes('UTC')) zones = ['UTC', ...zones];
    for (const z of zones) {
      const off = tzOffsetMin(z);
      const sign = off < 0 ? '−' : '+';
      const o = h('option', { value: z }, `${z.replace(/_/g, ' ')} (UTC${sign}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)})`);
      if (z === state.tz) o.selected = true;
      select.append(o);
    }
    select.addEventListener('change', () => {
      state.tz = select.value;
      renderReco();
    });
  }

  function renderReco() {
    const d = state.data;
    fillZones();
    const mode = gateMode();
    const open = mode === 'open' || state.unlocked;
    const rec = recommend();
    $('#gate').hidden = open;
    $('#reco-body').hidden = !open;
    $('#reco-line').textContent = open ? rec.headline : `When is Claude at its best in ${tzPlace(state.tz)}?`;
    $('#gate-pitch').textContent = `${plural(model().days.length, 'day')} of readings, turned into the best and worst hours for speed, answer quality and reliability in your time zone, for ${entry().label} at ${effortName()}.`;
    const note = $('#gate-note');
    note.textContent = (d.signup && d.signup.consent) || 'We keep your email and time zone to send you an update when the best hours change. Unsubscribe any time.';
    if (d.signup && d.signup.privacyUrl) note.append(' ', h('a', { href: d.signup.privacyUrl, rel: 'noopener' }, 'Privacy'));
    if (mode === 'sample') note.append(' In this preview nothing is sent or stored.');
    if (!open) return;

    const cards = $('#reco-cards');
    cards.textContent = '';
    for (const c of rec.cards) cards.append(h('div', { class: 'reco-card' }, h('h3', {}, c.title), h('p', {}, c.text)));

    // The day in the chosen time zone, hour by hour: speed against the rest of the day.
    const strip = $('#strip');
    strip.textContent = '';
    const tests = model().tests.hours.speed;
    const accTests = model().tests.hours.acc;
    const order = Array.from({ length: 24 }, (_, hr) => hr).sort((a, b) => ((((a * 60 + rec.off) % 1440) + 1440) % 1440) - ((((b * 60 + rec.off) % 1440) + 1440) % 1440));
    const nowUtc = new Date().getUTCHours();
    order.forEach((hr, i) => {
      const x = tests[hr];
      const cell = h('div', { class: `strip-cell${hr === nowUtc ? ' now' : ''}`, tabindex: '0' });
      cell.style.backgroundColor = colour(soft(x) / METRICS.speed.domain);
      const tell = () => {
        const nodes = [tipHead(`${stretch(hr, 1, rec.off)} ${rec.zone}`)];
        if (x) nodes.push(tipRow('Speed vs rest of day', `${signed(x.d)}%`, true));
        if (accTests[hr]) nodes.push(tipRow('Accuracy vs rest of day', `${signed(accTests[hr].d)} pts`));
        nodes.push(tipFoot(x && sureTest(x) ? 'Speed here stands out beyond noise.' : 'Within noise: treat as average.'));
        const box = cell.getBoundingClientRect();
        showTip(nodes, box.left + box.width / 2, box.bottom);
      };
      cell.addEventListener('pointerenter', tell);
      cell.addEventListener('focus', tell);
      cell.addEventListener('pointerleave', hideTip);
      cell.addEventListener('blur', hideTip);
      strip.append(cell);
      if (i % 3 === 0) cell.append(h('span', { class: 'strip-time' }, clockAt(hr, rec.off)));
    });
    const speedCard = rec.cards.find((c) => c.title === 'Speed') || rec.cards[0];
    strip.setAttribute('aria-label', `Speed for each hour of the day in ${rec.zone}, against the rest of the day. ${speedCard ? speedCard.text : ''}`);
    const key = $('#strip-key');
    key.textContent = '';
    key.append(
      h('span', { class: 'key-item' }, `Your day in ${rec.zone}: slower`, h('span', { class: 'key-ramp', role: 'img', 'aria-label': 'Colour scale' }), 'faster than the rest of the day'),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-now' }), 'this hour'),
      h('span', { class: 'key-item' }, 'Times use the zone’s current UTC offset'),
    );
  }

  function wireGate() {
    try {
      if (localStorage.getItem('monitor-unlocked') === '1') state.unlocked = true;
    } catch {
      /* storage is optional */
    }
    const form = $('#gate');
    const msg = $('#gate-msg');
    const button = $('#gate-go');
    const unlock = (text) => {
      state.unlocked = true;
      msg.textContent = '';
      renderReco();
      if (text) $('#reco-saved').textContent = text;
      $('#reco-line').focus();
    };
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = $('#gate-email');
      const email = input.value.trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        msg.textContent = 'Enter a full email address, such as name@example.com.';
        input.focus();
        return;
      }
      const mode = gateMode();
      // A filled hidden field means a script, not a person: show the page, keep nothing.
      if ($('#gate-site').value) return unlock('');
      if (mode !== 'live') return unlock(mode === 'sample' ? 'Preview only: your address was not sent or stored.' : '');
      button.disabled = true;
      msg.textContent = 'Saving your address.';
      try {
        const res = await fetch(state.data.signup.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email, timezone: state.tz, offsetMinutes: tzOffsetMin(state.tz), model: entry().id, source: `${location.host}${location.pathname}`, consent: state.data.signup.consent }),
        });
        if (!res.ok) {
          const said = await res.json().catch(() => null);
          msg.textContent = (said && typeof said.error === 'string' && said.error) || 'That did not go through. Check your connection and try again.';
          return;
        }
        try {
          localStorage.setItem('monitor-unlocked', '1');
        } catch {
          /* storage is optional */
        }
        input.value = '';
        unlock('Saved. We will email you when these hours change.');
      } catch {
        msg.textContent = 'That did not go through. Check your connection and try again.';
      } finally {
        button.disabled = false;
      }
    });
  }

  // ---- the dial ---------------------------------------------------------

  const DC = 220;
  const DR0 = 92;
  const DR1 = 172;
  const polar = (r, deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [DC + r * Math.cos(a), DC + r * Math.sin(a)];
  };
  function sector(r0, r1, d0, d1) {
    const [x0, y0] = polar(r1, d0);
    const [x1, y1] = polar(r1, d1);
    const [x2, y2] = polar(r0, d1);
    const [x3, y3] = polar(r0, d0);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r1} ${r1} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}L${x2.toFixed(2)} ${y2.toFixed(2)}A${r0} ${r0} 0 0 0 ${x3.toFixed(2)} ${y3.toFixed(2)}Z`;
  }
  // An arc round the dial's rim from midnight to the given hour.
  function rim(hour) {
    const deg = Math.max(0.5, Math.min(359.5, hour * 15));
    const [x0, y0] = polar(196, 0);
    const [x1, y1] = polar(196, deg);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A196 196 0 ${deg > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }
  const nowHour = () => {
    const now = new Date();
    return (now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600 + shift() + 24) % 24;
  };
  function hoursByClock(m) {
    const week = shiftWeek(m.how);
    return Array.from({ length: 24 }, (_, hr) => sum(Array.from({ length: 7 }, (_, dd) => week[dd * 24 + hr])));
  }
  function niceTop(v) {
    if (!(v > 0)) return 1;
    const mag = 10 ** Math.floor(Math.log10(v));
    return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((k) => k * mag).find((t) => t >= v * 1.08) || v * 1.2;
  }

  function renderDial() {
    if (state.hoverDial !== null) return;
    const m = model();
    const M = METRICS[state.metric];
    const cells = hoursByClock(m);
    const stats = cells.map((c) => M.stat(c));
    const tests = byClock(m.tests.hours[state.metric]);
    const base = M.stat(m.total);
    const svg = $('#dial-svg');
    svg.textContent = '';

    const defs = s('defs');
    const glow = s('radialGradient', { id: 'd-amber', gradientUnits: 'userSpaceOnUse', cx: DC, cy: DC, r: DR1 });
    glow.append(s('stop', { offset: DR0 / DR1, 'stop-color': '#ffb224', 'stop-opacity': '0.42' }), s('stop', { offset: '1', 'stop-color': '#ffc85a', 'stop-opacity': '1' }));
    const lens = s('linearGradient', { id: 'd-lens', x1: '0.1', y1: '0', x2: '0.62', y2: '0.9' });
    lens.append(s('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '0.2' }), s('stop', { offset: '0.5', 'stop-color': '#fff', 'stop-opacity': '0' }));
    defs.append(glow, lens);
    svg.append(defs);

    svg.append(s('circle', { cx: DC, cy: DC, r: 196, class: 'd-face' }));
    // A fine tick every quarter of an hour.
    for (let q = 0; q < 96; q++) {
      if (q % 4 === 0) continue;
      const [x0, y0] = polar(182, q * 3.75);
      const [x1, y1] = polar(185, q * 3.75);
      svg.append(s('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), class: 'd-fine' }));
    }
    for (let hr = 0; hr < 24; hr++) {
      const [x0, y0] = polar(180, hr * 15);
      const [x1, y1] = polar(hr % 3 === 0 ? 190 : 185, hr * 15);
      svg.append(s('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), class: `d-tick${hr % 3 === 0 ? ' major' : ''}` }));
      if (hr % 3 === 0) {
        const [x, y] = polar(208, hr * 15);
        svg.append(s('text', { x: x.toFixed(1), y: y.toFixed(1), class: 'd-num' }, String(hr).padStart(2, '0')));
      }
    }

    const top = state.metric === 'acc' ? 1 : niceTop(Math.max(...stats.map((st) => (st ? st.v : 0)), base ? base.v : 0));
    const rOf = (v) => DR0 + (DR1 - DR0) * Math.max(0, Math.min(1, v / top));
    const GAP = 0.9;
    const current = Math.floor(nowHour());
    const bars = s('g', { class: 'd-bars' });
    for (let hr = 0; hr < 24; hr++) {
      const a0 = hr * 15 + GAP;
      const a1 = hr * 15 + 15 - GAP;
      svg.append(s('path', { d: sector(DR0, DR1, a0, a1), class: 'd-slot' }));
      // Inner ring: this hour against the rest of its day, shown once it clears noise.
      svg.append(s('path', { d: sector(76, 87, a0, a1), fill: colour((M.better * soft(tests[hr])) / M.domain) }));
      if (stats[hr]) bars.append(s('path', { d: sector(DR0 + 1.2, Math.max(DR0 + 3, rOf(stats[hr].v)), a0 + 0.5, a1 - 0.5), fill: 'url(#d-amber)', class: `d-bar${hr === current ? ' now' : ''}` }));
    }
    svg.append(bars);
    for (const f of [0.5, 1]) svg.append(s('circle', { cx: DC, cy: DC, r: DR0 + (DR1 - DR0) * f, class: 'd-ring' }));
    if (base) svg.append(s('circle', { cx: DC, cy: DC, r: rOf(base.v), class: 'd-avg' }));

    // The day so far, drawn round the rim, and a sheen across the glass.
    svg.append(s('path', { id: 'd-day', d: rim(nowHour()), class: 'd-day' }));
    svg.append(s('circle', { cx: DC, cy: DC, r: 196, class: 'd-lens' }));

    const hl = Array.from({ length: 24 }, (_, hr) => s('path', { d: sector(DR0, DR1, hr * 15 + GAP, hr * 15 + 15 - GAP), class: 'd-hl' }));
    svg.append(...hl);

    const hand = s('g', { id: 'd-hand', transform: `rotate(${(nowHour() * 15).toFixed(2)} ${DC} ${DC})` });
    hand.append(s('line', { x1: DC, y1: DC - 70, x2: DC, y2: DC - 178, class: 'd-hand' }), s('path', { d: `M${DC} ${DC - 184}l-4 8h8z`, class: 'd-hand-tip' }));
    svg.append(hand);

    const big = (st) => {
      const value = $('#ro-value');
      value.textContent = st ? M.fmt(st.v) : '–';
      if (st) value.append(h('small', {}, M.unit));
    };
    const rest = () => {
      $('#ro-label').textContent = `${M.name} · all hours`;
      big(base);
      $('#ro-sub').textContent = `${int.format(base ? base.n : 0)} ${state.metric === 'err' ? 'calls' : 'answers'} · ${plural(m.days.length, 'day')}`;
      hl.forEach((p) => p.classList.remove('on'));
    };
    const pickHour = (hr) => {
      state.hoverDial = hr;
      if (hr === null) return rest();
      hl.forEach((p, i) => p.classList.toggle('on', i === hr));
      $('#ro-label').textContent = `${hh(hr)}–${hh(hr + 1)} ${clockName()}`;
      big(stats[hr]);
      const x = tests[hr];
      $('#ro-sub').textContent = !stats[hr] ? 'No readings yet' : x ? `${signed(x.d)}${M.gapUnit} vs rest of day · ${sureTest(x) ? 'beyond' : 'within'} noise` : `${int.format(stats[hr].n)} answers`;
    };
    for (let hr = 0; hr < 24; hr++) {
      const hit = s('path', { d: sector(72, 192, hr * 15, hr * 15 + 15), class: 'd-hit' });
      hit.addEventListener('pointerenter', () => pickHour(hr));
      hit.addEventListener('pointerdown', () => pickHour(hr));
      svg.append(hit);
    }
    svg.onpointerleave = () => pickHour(null);
    const dial = $('#dial');
    dial.onkeydown = (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') pickHour(((state.hoverDial ?? current - 1) + 1) % 24);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') pickHour(((state.hoverDial ?? current + 1) + 23) % 24);
      else if (e.key === 'Escape') pickHour(null);
      else return;
      e.preventDefault();
    };
    dial.onblur = () => pickHour(null);
    dial.setAttribute('aria-label', `Twenty-four hour dial of ${M.long.toLowerCase()} for ${entry().label} in ${clockName()}. Use the arrow keys to read each hour, or open the hours table further down.`);
    rest();

    $('#dial-h').textContent = `The 24 hours · ${M.name}`;
    $('#dial-meta').textContent = `${clockName()} · all 7 days`;
    const key = $('#dial-key');
    key.textContent = '';
    const item = (cls, text) => h('span', { class: 'key-item' }, h('span', { class: `sw ${cls}` }), text);
    key.append(
      item('sw-bar', `mean of each hour, 0 to ${state.metric === 'acc' ? '100%' : `${M.tick(top)}${state.metric === 'ms' || state.metric === 'err' ? '' : ` ${M.unit}`}`}`),
      item('sw-avg', 'average'),
      item('sw-hand', 'now'),
      item('sw-day', 'today so far'),
      h('span', { class: 'key-item' }, `inner ring: ${M.bad}`, h('span', { class: 'key-ramp', role: 'img', 'aria-label': 'Colour scale around the average' }), `${M.good} than the rest of the day`),
    );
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
        s('svg', { class: 'kpi-spark', viewBox: '0 0 92 32', 'aria-hidden': 'true' }),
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
      const sizes = pts.map((p) => p.st.n).sort((a, b) => a - b);
      if (pts.length > 2 && pts[pts.length - 1].st.n < (sizes[Math.floor(sizes.length / 2)] || 0) * 0.34) pts.pop();
      if (pts.length > 1) {
        const lo = Math.min(...pts.map((p) => p.st.v));
        const hi = Math.max(...pts.map((p) => p.st.v));
        const x = (i) => 2 + (i / 47) * 87;
        const y = (v) => (hi === lo ? 16 : 27 - ((v - lo) / (hi - lo)) * 23);
        const xy = pts.map((p) => [x(p.i), y(p.st.v)]);
        svg.append(s('path', { d: `${curve(xy)}L${xy[xy.length - 1][0].toFixed(1)} 32L${xy[0][0].toFixed(1)} 32Z`, class: 'spark-area' }));
        svg.append(s('path', { d: curve(xy), class: 'spark-line' }));
        const end = pts[pts.length - 1];
        svg.append(s('circle', { cx: x(end.i), cy: y(end.st.v), r: 2.6, class: 'spark-dot' }));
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
      for (let k = 0; k < size; k++) {
        const cell = byKey.get(new Date((b + k) * 3600000).toISOString().slice(0, 13));
        if (cell) addInto(c, cell);
      }
      out.push({ start: new Date(b * 3600000), hours: size, c });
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
    // The newest point is still filling up. Leave it out until it holds
    // enough answers to mean something.
    const sizes = pts.filter(Boolean).map((p) => p.st.n).sort((a, b) => a - b);
    const usual = sizes[Math.floor(sizes.length / 2)] || 0;
    if (pts[pts.length - 1] && pts[pts.length - 1].st.n < usual * 0.34) pts[pts.length - 1] = null;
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

    // Weekends and incidents sit behind the line as columns.
    const colX = (i) => Math.max(padL, x(i) - step / 2);
    const colW = (i) => Math.min(W - padR, x(i) + step / 2) - colX(i);
    let anyWeekend = false;
    all.forEach((b, i) => {
      const day = b.start.getUTCDay();
      if (day !== 0 && day !== 6) return;
      anyWeekend = true;
      svg.append(s('rect', { x: colX(i), y: top, width: colW(i), height: ph, class: 'wk-col' }));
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
        const up = r.map((i) => [x(i), y(pts[i].r[1])]);
        const down = r.map((i) => [x(i), y(pts[i].r[0])]).reverse();
        svg.append(s('path', { d: `${curve(up)}${curve(down, false)}Z`, class: 'band' }));
      }
      svg.append(s('path', { d: curve(r.map((i) => [x(i), y(pts[i].st.v)])), class: 'line' }));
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
      const nodes = [tipHead(`${span} · ${state.range === '30d' ? 'UTC day' : clockName()}`), ...metricRows(b.c)];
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
    if (anyWeekend) key.append(item('sw-wk', 'weekend (UTC)'));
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
    const withEffort = entry().efforts.length > 1;
    const timeFmt = dateFmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    table.textContent = '';
    const head = h('tr');
    for (const t of ['Time', 'Question', ...(withEffort ? ['Effort'] : []), 'Result', 'Sec', 'Tok', 'Tok/s']) head.append(h('th', { scope: 'col', class: t === 'Effort' ? 'l' : null }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    const seen = state.feedSeen;
    const feed = m.feed || entry().series.all.feed.filter((r) => r.e === state.effort);
    for (const row of feed.slice(0, 40)) {
      const task = names.get(row.q);
      const q = h('td', { class: 'q' }, task ? task.title : row.q || 'question');
      if (task) q.append(h('span', {}, task.label));
      const res = row.s !== 'answered' ? h('span', { class: 'res err', title: row.s }, 'ERR') : h('span', { class: `res ${row.ok ? 'pass' : 'fail'}` }, row.ok ? 'PASS' : 'FAIL');
      const tr = h('tr', {}, h('td', {}, timeFmt.format(new Date(row.t))), q);
      if (withEffort) tr.append(h('td', { class: 'l' }, EFFORT_SHORT[row.e] || (row.e ? String(row.e).toUpperCase() : '–')));
      tr.append(
        h('td', {}, res),
        h('td', {}, row.ms ? (row.ms / 1000).toFixed(1) : '–'),
        h('td', {}, row.tok ? int.format(row.tok) : '–'),
        h('td', {}, row.ms && row.tok ? (row.tok / (row.ms / 1000)).toFixed(1) : '–'),
      );
      if (seen && row.t > seen) tr.classList.add('flash-new');
      body.append(tr);
    }
    table.append(body);
    state.feedSeen = feed.length ? feed[0].t : null;
    $('#feed-meta').textContent = `newest first · ${clockName()}`;
  }

  // ---- every hour of the week -------------------------------------------

  let weekCells = [];
  let weekInfo = null;

  function buildWeek() {
    const heat = $('#heat');
    heat.textContent = '';
    weekCells = [];
    for (let dd = 0; dd < 7; dd++) {
      heat.append(h('span', { class: 'heat-day' }, DAY[dd]));
      for (let hr = 0; hr < 24; hr++) {
        const cell = h('div', { class: 'cell' });
        weekCells.push(cell);
        heat.append(cell);
      }
      heat.append(h('div', { class: 'marg', 'data-d': dd }));
    }
    heat.append(h('span'));
    for (let hr = 0; hr < 24; hr++) heat.append(h('span', { class: 'heat-hour' }, hr % 3 === 0 ? String(hr).padStart(2, '0') : ''));
    heat.append(h('span', { class: 'heat-hour marg-label', id: 'marg-label' }));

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
      const marg = e.target.closest('.marg');
      if (marg && weekInfo) {
        activate(null);
        const dd = Number(marg.dataset.d);
        const M = METRICS[state.metric];
        const r = weekInfo.byDay.rows[dd];
        const nodes = [tipHead(DAY_LONG[dd] + ', all 24 hours, ' + clockName()), ...metricRows(weekInfo.days[dd])];
        if (r.n) nodes.push(tipFoot(`${signed(r.gap)}${M.gapUnit} against average, ${r.sure ? 'beyond' : 'within'} noise`));
        return showTip(nodes, e.clientX, e.clientY);
      }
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
      const M = METRICS[state.metric];
      const x = weekInfo.tests[hr];
      const nodes = [tipHead(`${hh(hr)}–${hh(hr + 1)} ${clockName()} · all 7 days`), ...metricRows(weekInfo.hours[hr])];
      if (x) nodes.push(tipFoot(`${signed(x.d)}${M.gapUnit} against the rest of the same day (${signed(x.lo)} to ${signed(x.hi)}), ${sureTest(x) ? 'beyond' : 'within'} noise`));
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
    const nodes = [tipHead(`${DAY_LONG[dd]} ${hh(hr)}–${hh(hr + 1)} ${clockName()}`)];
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
    const hours = hoursByClock(m);
    const byCell = analyse(week, m.total, state.metric, 3.3);
    const tests = byClock(m.tests.hours[state.metric]);
    const days = Array.from({ length: 7 }, (_, dd) => sum(week.slice(dd * 24, dd * 24 + 24)));
    const byDay = analyse(days, m.total, state.metric, 3);
    weekInfo = { week, hours, byCell, tests, days, byDay };

    const now = new Date();
    const nowCell = (((hourOfWeekUtc(now) + shift()) % 168) + 168) % 168;
    weekCells.forEach((cell, i) => {
      const r = byCell.rows[i];
      cell.classList.toggle('empty', !r.n);
      cell.classList.toggle('now', i === nowCell);
      cell.classList.toggle('sure', Boolean(r.n && r.sure && Math.abs(r.shown / M.domain) < 0.33));
      cell.style.backgroundColor = r.n ? colour((M.better * r.shown) / M.domain) : '';
    });
    if (state.touched && state.touched.cell !== undefined) flash(weekCells[(((state.touched.cell + shift()) % 168) + 168) % 168], 'flash-new');

    // Beside the grid: each day of the week, all 24 hours, with its 95% range.
    const dayRanges = byDay.rows.map((r) => (r.st ? range95(r.st) : null));
    const centre = byDay.base ? byDay.base.v : 0;
    const reach = Math.max(1e-9, ...dayRanges.filter(Boolean).map((rg) => Math.max(Math.abs(rg[0] - centre), Math.abs(rg[1] - centre)))) * 1.15;
    const across = (v) => 50 + ((v - centre) / reach) * 50;
    document.querySelectorAll('#heat .marg').forEach((host, dd) => {
      host.textContent = '';
      const r = byDay.rows[dd];
      if (!r.st) return;
      const rg = dayRanges[dd];
      const whisker = h('span', { class: 'm-whisker' });
      whisker.style.left = `${across(rg[0]).toFixed(2)}%`;
      whisker.style.right = `${(100 - across(rg[1])).toFixed(2)}%`;
      const dot = h('span', { class: 'm-dot' });
      dot.style.left = `${across(r.st.v).toFixed(2)}%`;
      host.style.color = r.sure ? colour(M.better * Math.sign(r.gap)) : '';
      host.classList.toggle('sure', r.sure);
      host.append(whisker, dot);
    });
    const margLabel = $('#marg-label');
    if (margLabel) margLabel.textContent = byDay.base ? `day mean, avg ${M.fmt(centre)}` : '';

    // Above the grid: each hour of the day, all seven days, against the rest
    // of the same day, with its 95% interval.
    const profile = $('#profile');
    profile.textContent = '';
    const have = tests.filter(Boolean);
    const room = have.length ? Math.max(M.domain / 2, ...have.map((x) => Math.max(Math.abs(x.lo), Math.abs(x.hi)))) * 1.08 : M.domain;
    const pos = (v) => `${(50 - (Math.max(-room, Math.min(room, v)) / room) * 48).toFixed(2)}%`;
    const axis = h('div', { class: 'p-axis' });
    for (const v of [room / 1.08, 0, -room / 1.08]) {
      const label = h('span', {}, v === 0 ? '0' : `${signed(v, v < 10 && v > -10 ? 1 : 0)}${M.gapUnit.trim() === 'pts' ? '' : M.gapUnit}`);
      label.style.top = pos(v);
      axis.append(label);
    }
    profile.append(axis);
    const nowHr = Math.floor(nowHour());
    tests.forEach((x, hr) => {
      const col = h('div', { class: `p-col${hr === nowHr ? ' now' : ''}`, 'data-h': hr });
      if (x) {
        if (sureTest(x)) {
          col.classList.add('sure');
          col.style.color = colour(M.better * Math.sign(x.d));
        }
        const whisker = h('span', { class: 'p-whisker' });
        whisker.style.top = pos(x.hi);
        whisker.style.bottom = `${(100 - parseFloat(pos(x.lo))).toFixed(2)}%`;
        const dot = h('span', { class: 'p-dot' });
        dot.style.top = pos(x.d);
        col.append(whisker, dot);
      }
      profile.append(col);
    });
    const line = h('span', { class: 'p-base' });
    line.style.top = '50%';
    profile.append(line);
    profile.setAttribute('aria-label', `${M.long}: each hour of the day against the rest of the same day, with 95% intervals, in ${clockName()}. The table below lists the values.`);
    $('#heat').setAttribute('aria-label', `${M.long} for each hour of the week in ${clockName()}. Use the arrow keys to read a square, or open the table below.`);
    $('#week-meta').textContent = `${clockName()} · ${int.format(M.stat(m.total)?.n ?? 0)} ${state.metric === 'err' ? 'calls' : 'answers'} · 168 hours`;
    $('#week-h').textContent = `${M.name}: every hour of the week`;

    const key = $('#week-key');
    key.textContent = '';
    key.append(
      h('span', { class: 'key-item' }, have.length ? 'Top: each hour against the rest of its day, 95% interval' : 'Top: appears after three full days'),
      h('span', { class: 'key-item' }, 'Right: each day of the week, 95% range'),
      h('span', { class: 'key-item' }, `${M.bad} ${signed(-M.domain, 0)}${M.gapUnit}`, h('span', { class: 'key-ramp', role: 'img', 'aria-label': 'Colour scale around the average' }), `${signed(M.domain, 0)}${M.gapUnit} ${M.good}`),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-now' }), 'this hour'),
      h('span', { class: 'key-item' }, 'Colour appears only where a gap exceeds chance'),
    );

    const table = $('#hours-table');
    table.textContent = '';
    const head = h('tr');
    for (const t of [`Hour (${clockName()})`, 'Answers', 'Right', '95% range', 'Tok/s', 'Sec', 'Tokens', 'Failed', `${M.name} vs rest of day`]) head.append(h('th', { scope: 'col' }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    hours.forEach((c, hr) => {
      const acc = METRICS.acc.stat(c);
      const w = acc ? range95(acc) : null;
      const x = tests[hr];
      const cellsText = [
        `${hh(hr)}–${hh(hr + 1)}`,
        int.format(c[A]),
        acc ? `${METRICS.acc.fmt(acc.v)}%` : '–',
        w ? `${(w[0] * 100).toFixed(1)} to ${(w[1] * 100).toFixed(1)}%` : '–',
        c[SN] ? METRICS.speed.fmt(c[SS] / c[SN]) : '–',
        c[MN] ? (c[MS] / c[MN] / 1000).toFixed(1) : '–',
        c[TN] ? int.format(Math.round(c[TS] / c[TN])) : '–',
        int.format(c[F]),
        x ? `${signed(x.d)}${M.gapUnit} (${signed(x.lo)} to ${signed(x.hi)})` : '–',
      ];
      const row = h('tr');
      for (const t of cellsText) row.append(h('td', {}, t));
      body.append(row);
    });
    table.append(body);
  }

  // ---- part of day against the rest of that day --------------------------

  function intervalPlot(x0) {
    const W = 360;
    const padX = 16;
    const x = (v) => padX + ((Math.max(-x0.domain, Math.min(x0.domain, v)) + x0.domain) / (2 * x0.domain)) * (W - 2 * padX);
    const svg = s('svg', { viewBox: `0 0 ${W} 28`, role: 'img', 'aria-label': `Estimate ${signed(x0.d)}${x0.unit}, 95% interval ${signed(x0.lo)} to ${signed(x0.hi)}${x0.unit}` });
    svg.append(s('line', { x1: padX, y1: 10, x2: W - padX, y2: 10, class: 'axis-line' }));
    for (const t of [-x0.domain, -x0.domain / 2, 0, x0.domain / 2, x0.domain]) {
      svg.append(s('line', { x1: x(t), y1: t === 0 ? 2 : 6, x2: x(t), y2: t === 0 ? 18 : 14, class: t === 0 ? 'zero-line' : 'axis-line' }));
      if (x0.ticks) svg.append(s('text', { x: x(t), y: 27, 'text-anchor': 'middle', class: 'axis-text' }, t === 0 ? '0' : `${signed(t, 0)}${x0.unit.trim() === 'pts' ? '' : x0.unit}`));
    }
    svg.append(s('line', { x1: x(x0.lo), y1: 10, x2: x(x0.hi), y2: 10, class: 'whisker' }), s('circle', { cx: x(x0.d), cy: 10, r: 5, class: 'estimate' }));
    return svg;
  }

  function renderClock() {
    const d = state.data;
    const m = model();
    const M = METRICS[state.metric];
    const body = $('#clock-body');
    body.textContent = '';
    const parts = m.tests.parts[state.metric] || [];
    const weekend = m.tests.weekend[state.metric];
    const have = [...parts.filter(Boolean), ...(weekend ? [weekend] : [])];
    $('#clock-h').textContent = `${M.name}: part of day against the rest of that day`;
    $('#clock-meta').textContent = have.length ? `${plural(m.days.length, 'day')}` : '';
    if (!have.length) body.append(h('p', { class: 'empty-note' }, 'These comparisons appear after three full days of readings.'));
    const domain = have.length ? roomFor(M.domain, ...have.flatMap((x) => [x.lo, x.hi])) : M.domain;
    const row = (name, x, at, last) =>
      h(
        'div',
        { class: 'interval' },
        h('p', { class: 'interval-name' }, name),
        h('p', { class: 'interval-figure' }, `${signed(x.d)}${M.gapUnit}`, h('small', {}, `${signed(x.lo)} to ${signed(x.hi)}`)),
        h('span', { class: `tag${sureTest(x, at) ? ' real' : ''}` }, sureTest(x, at) ? 'Beyond noise' : 'Within noise'),
        h('div', { class: 'chart' }, intervalPlot({ ...x, domain, unit: M.gapUnit, ticks: last })),
      );
    const starts = d.dayParts || [0, 6, 12, 18];
    parts.forEach((x, p) => {
      if (x) body.append(row(`${hh(starts[p] + shift())}–${hh(starts[p] + 6 + shift())} ${clockName()}`, x, T_PART, false));
    });
    if (weekend) body.append(row('Weekend against weekdays', weekend, T_WEEKEND, true));

    // Speed in the slowest quarter of the day laid over speed in the fastest.
    const host = $('#dist');
    const key = $('#dist-key');
    host.textContent = '';
    key.textContent = '';
    const dist = m.dist && m.dist.speed;
    if (!dist) return;
    const order = dist.medians.map((v, i) => [v, i]).filter(([v]) => v !== null).sort((a, b) => a[0] - b[0]);
    if (order.length < 2) return;
    const slow = order[0][1];
    const fast = order[order.length - 1][1];
    const W = 360;
    const H = 150;
    const padL = 8;
    const padR = 8;
    const top = 26;
    const ph = 96;
    const bins = dist.parts[0].length;
    const max = Math.max(...dist.parts[slow], ...dist.parts[fast]) * 1.08 || 1;
    const x = (i) => padL + (i / bins) * (W - padL - padR);
    const xv = (v) => padL + ((v - dist.lo) / (dist.hi - dist.lo)) * (W - padL - padR);
    const y = (v) => top + ph - (v / max) * ph;
    const label = (p) => `${hh(starts[p] + shift())}–${hh(starts[p] + 6 + shift())}`;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Distribution of speed. Median ${dist.medians[slow]} tokens per second from ${label(slow)}, ${dist.medians[fast]} from ${label(fast)}.` });
    svg.append(s('text', { x: padL, y: 11, class: 'axis-text' }, 'SPEED OF SINGLE ANSWERS, TOKENS/SEC'));
    const steps = (values) => {
      let dpath = `M${x(0).toFixed(1)} ${y(0).toFixed(1)}`;
      values.forEach((v, i) => {
        dpath += `L${x(i).toFixed(1)} ${y(v).toFixed(1)}L${x(i + 1).toFixed(1)} ${y(v).toFixed(1)}`;
      });
      return `${dpath}L${x(bins).toFixed(1)} ${y(0).toFixed(1)}`;
    };
    svg.append(s('path', { d: `${steps(dist.parts[fast])}Z`, class: 'fill-b' }), s('path', { d: `${steps(dist.parts[slow])}Z`, class: 'fill-a' }));
    svg.append(s('path', { d: steps(dist.parts[fast]), class: 'step-b' }), s('path', { d: steps(dist.parts[slow]), class: 'step-a' }));
    svg.append(s('line', { x1: padL, y1: top + ph, x2: W - padR, y2: top + ph, class: 'axis-line' }));
    svg.append(s('line', { x1: xv(dist.medians[slow]), y1: top - 2, x2: xv(dist.medians[slow]), y2: top + ph, class: 'median-a' }), s('line', { x1: xv(dist.medians[fast]), y1: top - 2, x2: xv(dist.medians[fast]), y2: top + ph, class: 'median-b' }));
    for (const t of niceTicks(dist.lo, dist.hi, 4)) svg.append(s('text', { x: xv(t), y: H - 8, 'text-anchor': 'middle', class: 'axis-text' }, String(t)));
    host.append(svg);
    key.append(
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-a' }), `slowest: ${label(slow)}, median ${dist.medians[slow]}`),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-b' }), `fastest: ${label(fast)}, median ${dist.medians[fast]}`),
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
        spark.append(s('path', { d: curve(pts.map((p) => [x(p.i), y(p.v)])), class: 'spark-line' }));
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
    $('#tasks-meta').textContent = `${m.tasks.length} questions · set ${state.data.suite.version} · ${effortName()} · a question near 50% shows a change most clearly`;
  }

  // ---- by effort level ---------------------------------------------------

  function renderEfforts() {
    const d = state.data;
    const e = entry();
    const table = $('#efforts');
    table.textContent = '';
    const head = h('tr');
    for (const [t, cls] of [['Effort', ''], ['Answers', ''], ['Right', ''], ['Tok/s', ''], ['Sec', ''], ['Tokens', ''], ['Widest hourly gap: accuracy', ''], ['Widest hourly gap: speed', '']]) head.append(h('th', { scope: 'col', class: cls || null }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    const gap = (list, key) => {
      const x = widest(list);
      if (!x) return h('span', {}, '–');
      const M = METRICS[key];
      return h(
        'span',
        { class: 'gapcell', title: `At ${hh(x.hour + shift())} ${clockName()}, 95% interval ${signed(x.lo)} to ${signed(x.hi)}${M.gapUnit}` },
        h('b', {}, `${signed(x.d)}${M.gapUnit}`),
        h('span', { class: 'mini' }, miniInterval(x.d, x.lo, x.hi, roomFor(M.domain, x.lo, x.hi))),
        h('span', { class: `tag${sureTest(x) ? ' real' : ''}` }, sureTest(x) ? 'Beyond' : 'Within'),
      );
    };
    const keys = e.efforts.length > 1 ? ['all', ...e.efforts.filter((k) => e.series[k])] : ['all'];
    for (const k of keys) {
      const sr = e.series[k];
      const c = sr.total;
      const st = shareStat(c[R], c[A]);
      const fill = h('b');
      fill.style.width = `${st ? (st.v * 100).toFixed(1) : 0}%`;
      const active = (state.effort === k && e.series[state.effort]) || (k === 'all' && !e.series[state.effort]);
      const tr = h(
        'tr',
        { class: active ? 'on' : null, tabindex: '0', 'aria-label': `Show ${k === 'all' ? 'all effort levels' : `${k} effort`}` },
        h('td', {}, k === 'all' ? (e.efforts.length > 1 ? 'All levels' : effortLabel(e.efforts[0])) : effortLabel(k)),
        h('td', {}, int.format(c[A])),
        h('td', {}, h('span', { class: 'passbar' }, h('i', {}, fill), h('span', {}, st ? `${(st.v * 100).toFixed(1)}%` : '–'))),
        h('td', {}, c[SN] ? (c[SS] / c[SN]).toFixed(1) : '–'),
        h('td', {}, c[MN] ? (c[MS] / c[MN] / 1000).toFixed(1) : '–'),
        h('td', {}, c[TN] ? int.format(Math.round(c[TS] / c[TN])) : '–'),
        h('td', {}, gap(sr.tests.hours.acc, 'acc')),
        h('td', {}, gap(sr.tests.hours.speed, 'speed')),
      );
      const choose = () => pick({ effort: k });
      tr.addEventListener('click', choose);
      tr.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          choose();
        }
      });
      body.append(tr);
    }
    table.append(body);
    $('#effort-meta').textContent = `${e.label} · choose a row to filter every chart`;
    const levels = e.efforts.length;
    const perHour = d.suite.effortMode === 'every' ? d.suite.questions : Math.round((d.suite.questions / Math.max(1, levels)) * 10) / 10;
    $('#effort-note').textContent =
      levels > 1
        ? d.suite.effortMode === 'every'
          ? `Every question is asked at every level each hour: ${perHour} answers a level an hour.`
          : `Each hour the ${d.suite.questions} questions are dealt across the ${levels} levels in a fresh random order, about ${perHour} answers a level an hour, so every level is sampled around the clock at no extra usage. "Widest hourly gap" is the hour that differs most from the rest of its day.`
        : 'This model is probed at one effort level. List more under "efforts" in monitor.config.json to compare them.';
    $('#m-effort').textContent =
      levels > 1
        ? `Each hour the questions are dealt across ${e.efforts.join(', ')} effort in a fresh random order, so every level is sampled around the clock without extra usage.`
        : 'Effort is pinned to one level, so the hour is the only thing that changes between readings.';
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

  // Write text whose digits each keep a fixed cell.
  function setDigits(el, text) {
    if (el.__text === text) return;
    el.__text = text;
    el.textContent = '';
    for (const ch of text) el.append(/\d/.test(ch) ? h('span', { class: 'dg' }, ch) : ch);
  }

  function tick() {
    const d = state.data;
    const now = new Date();
    setDigits($('#c-utc'), now.toISOString().slice(11, 19));
    if (!d) return;
    const m = model();
    const last = now.getTime() - new Date(m.last).getTime();
    setDigits($('#c-last'), `${age(last)} ago`);
    const hand = $('#d-hand');
    if (hand) hand.setAttribute('transform', `rotate(${(nowHour() * 15).toFixed(2)} ${DC} ${DC})`);
    const dayArc = $('#d-day');
    if (dayArc) dayArc.setAttribute('d', rim(nowHour()));
    if (d.simulated) {
      $('#c-next-name').textContent = 'Next sample';
      setDigits($('#c-next'), `${Math.max(0, Math.ceil((state.nextSample - now.getTime()) / 1000))}s`);
    } else {
      $('#c-next-name').textContent = 'Next probe';
      const slot = (d.suite.slotMinutes || 5) * 60;
      const left = slot - (Math.floor(now.getTime() / 1000) % slot);
      setDigits($('#c-next'), `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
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
  function simulateAnswer(m, effort) {
    const now = new Date();
    m._next = ((m._next ?? Math.floor(Math.random() * m.tasks.length)) + 1) % m.tasks.length;
    const task = m.tasks[m._next];
    const calls = m.total[A] + m.total[F];
    if (Math.random() < (calls ? m.total[F] / calls : 0)) return { t: now.toISOString(), q: task.id, e: effort, s: 'overloaded', ok: null, ms: null, tok: null };
    const p = task.c[A] ? task.c[R] / task.c[A] : 0.5;
    const tok = Math.max(60, Math.round((task.c[TN] ? task.c[TS] / task.c[TN] : 1500) * Math.exp(gauss() * 0.25)));
    const mid = (m.hod[now.getUTCHours()] && m.hod[now.getUTCHours()].speed[1]) || (m.total[SN] ? m.total[SS] / m.total[SN] : 60);
    const speed = mid * Math.exp(gauss() * 0.16);
    return { t: now.toISOString(), q: task.id, e: effort, s: 'answered', ok: Math.random() < p ? 1 : 0, ms: Math.round((tok / speed) * 1000 + 800), tok };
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
    if (m.feed) {
      m.feed.unshift(row);
      if (m.feed.length > 120) m.feed.length = 120;
    }
    m.last = row.t;
    return { cell: hourOfWeekUtc(at), task: row.q, ok: row.ok };
  }
  function sampleLoop(first = false) {
    const wait = first ? 700 : 2200 + Math.random() * 3200;
    state.nextSample = Date.now() + wait;
    setTimeout(() => {
      if (!document.hidden) {
        const e = entry();
        const levels = e.efforts.filter((k) => e.series[k]);
        const effort = levels.length ? levels[Math.floor(Math.random() * levels.length)] : e.efforts[0] || null;
        const row = simulateAnswer(e.series[effort] || e.series.all, effort);
        const touched = applyAnswer(e.series.all, row);
        if (e.series[effort]) applyAnswer(e.series[effort], { ...row });
        // Flash only if the answer belongs to the series on screen.
        state.touched = model() === e.series.all || model() === e.series[effort] ? touched : null;
        paintLive();
        state.touched = null;
      }
      sampleLoop();
    }, wait);
  }

  // ---- rendering ---------------------------------------------------------

  // Draw one panel. If it fails, log it and keep drawing the rest.
  function safely(fn) {
    try {
      fn();
    } catch (err) {
      console.error(`Monitor: ${fn.name} failed`, err);
    }
  }

  // The parts that change with every new answer.
  function paintLive() {
    [paintKpis, paintFeed, paintWeek, renderDial, renderSeries, paintTasks, renderEfforts, renderStatus, tick].forEach(safely);
  }

  function renderAll() {
    const d = state.data;
    $('#sample-banner').hidden = !d.simulated;
    [renderControls, renderFinding, renderReco, buildWeek, renderClock].forEach(safely);
    paintLive();
    $('#m-count').textContent = String(d.suite.questions);
    $('#method-meta').textContent = `every ${d.suite.slotMinutes || 5} min · 24 hours a day · 7 days a week`;
    const stamp = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
    const foot = $('#foot-meta');
    foot.textContent = `${d.simulated ? 'Simulated sample generated' : 'Data updated'} ${stamp.format(new Date(d.generatedAt))} UTC · question set ${d.suite.version} · effort ${d.suite.efforts.join(', ') || 'default'}`;
    if (d.repoUrl && /^https:\/\//.test(d.repoUrl)) foot.append(' · ', h('a', { href: d.repoUrl, rel: 'noopener' }, 'code and raw answers'));
  }

  function fail(message) {
    $('#finding-line').textContent = 'No readings to show yet.';
    $('#finding-note').textContent = message;
    $('#live-word').textContent = 'NO DATA';
  }

  // Live data comes straight from the repository's data branch, so the site
  // never needs redeploying for new answers. The copy shipped with the site
  // is the fallback (the sample, until the first real reading).
  const REMOTE = (() => {
    const v = (document.querySelector('meta[name="monitor:data"]') || {}).content || '';
    return /^https:\/\//.test(v) ? v.replace(/\/?$/, '/') : '';
  })();
  const remoteJson = (name) =>
    fetch(`${REMOTE}${name}?t=${Math.floor(Date.now() / 60000)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  async function load() {
    if (window.MONITOR_DATA) return window.MONITOR_DATA;
    if (REMOTE) {
      const live = await remoteJson('summary.json');
      if (live && Array.isArray(live.models) && live.models.length) return live;
    }
    const res = await fetch('data/summary.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`data/summary.json answered ${res.status}`);
    return res.json();
  }

  // On the live site: look for new answers once a minute.
  async function poll() {
    try {
      const latest = REMOTE
        ? await remoteJson('latest.json')
        : await fetch('data/latest.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (latest && latest.generatedAt === state.data.generatedAt) {
        state.fetchFailed = false;
        return;
      }
      const fresh = await load();
      state.fetchFailed = false;
      if (fresh && Array.isArray(fresh.models) && fresh.models.length && fresh.generatedAt !== state.data.generatedAt) {
        const id = entry().id;
        state.data = fresh;
        state.model = Math.max(0, fresh.models.findIndex((m) => m.id === id));
        if (!entry().series[state.effort]) state.effort = 'all';
        state.hoverSeries = false;
        state.hoverDial = null;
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
    if (!data || !Array.isArray(data.models) || !data.models.length || !data.models[0].series) {
      fail('The first probe has not finished. New answers arrive every five minutes, around the clock.');
      return;
    }
    state.data = data;
    try {
      const saved = JSON.parse(localStorage.getItem('monitor1') || '{}');
      if (METRIC_KEYS.includes(saved.metric)) state.metric = saved.metric;
      if (['24h', '7d', '30d'].includes(saved.range)) state.range = saved.range;
      if (saved.clock === 'utc' || saved.clock === 'local') state.clock = saved.clock;
      const i = data.models.findIndex((m) => m.id === saved.model);
      if (i >= 0) state.model = i;
      if (typeof saved.effort === 'string' && entry().series[saved.effort]) state.effort = saved.effort;
    } catch {
      /* storage is optional */
    }
    buildKpis();
    wireGate();
    renderAll();

    let width = $('#series').clientWidth;
    new ResizeObserver(() => {
      const now = $('#series').clientWidth;
      if (Math.abs(now - width) < 8) return;
      width = now;
      state.hoverSeries = false;
      renderSeries();
    }).observe($('#series'));

    if (data.simulated) {
      sampleLoop(true);
      // When the first real reading lands, switch over to it.
      if (REMOTE && !window.MONITOR_DATA) {
        setInterval(async () => {
          const latest = await remoteJson('latest.json');
          if (latest && latest.simulated === false) location.reload();
        }, 120000);
      }
    } else {
      setInterval(poll, 60000);
      pollStatus();
      setInterval(pollStatus, 120000);
    }
  }

  start();
})();
