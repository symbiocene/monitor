/* Sundial: reads data/summary.json and draws every chart on the page.
   No libraries. All text that comes from the data goes in with textContent. */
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

  const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const int = new Intl.NumberFormat('en-US');
  const pct = (share, places = 1) => `${(share * 100).toFixed(places)}%`;
  const signed = (v, places = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(places)}`;
  const hh = (hr) => `${String(((hr % 24) + 24) % 24).padStart(2, '0')}:00`;
  const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const longDayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const stampFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });

  const OFFSET = Math.round(-new Date().getTimezoneOffset() / 60);
  const state = { data: null, model: 0, metric: 'acc', clock: 'utc' };

  // ---- small maths ----------------------------------------------------

  function wilson(k, n) {
    if (!n) return null;
    const z = 1.959964;
    const p = k / n;
    const d = 1 + (z * z) / n;
    const c = (p + (z * z) / (2 * n)) / d;
    const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
    return { p, lo: Math.max(0, c - half), hi: Math.min(1, c + half) };
  }

  // A cell is [answers, right, timed, speedSum, speedSq, apiMsSum, outTokSum, failed].
  const sumCells = (cells) =>
    cells.reduce(
      (a, c) => {
        for (let i = 0; i < 8; i++) a[i] += c[i];
        return a;
      },
      [0, 0, 0, 0, 0, 0, 0, 0],
    );

  function shiftWeek(arr, hours) {
    const out = new Array(168);
    for (let u = 0; u < 168; u++) out[(((u + hours) % 168) + 168) % 168] = arr[u];
    return out;
  }

  const METRIC = {
    acc: {
      name: 'Right answers',
      n: (c) => c[0],
      value: (c) => (c[0] ? c[1] / c[0] : null),
      gap: (v, base) => (v - base) * 100,
      se: (c, base) => Math.sqrt((base * (1 - base)) / c[0]) * 100,
      domain: 10,
      gapUnit: ' pts',
      show: (v) => pct(v),
    },
    speed: {
      name: 'Speed',
      n: (c) => c[2],
      value: (c) => (c[2] ? c[3] / c[2] : null),
      gap: (v, base) => (v / base - 1) * 100,
      se: (c, base, spread) => (Math.sqrt(spread / c[2]) / base) * 100,
      domain: 20,
      gapUnit: '%',
      show: (v) => `${v.toFixed(1)} tok/s`,
    },
  };

  // Compare each cell with the model's own average. "shown" is the gap after
  // discounting chance: if the spread between cells is no wider than sampling
  // noise predicts, every cell is shown as average.
  function analyse(cells, total, key, sureAt) {
    const M = METRIC[key];
    const base = M.value(total);
    const spread = key === 'speed' && total[2] > 1 ? Math.max(0, total[4] / total[2] - base * base) : 0;
    const rows = cells.map((c) => {
      const n = M.n(c);
      if (!n || base === null) return { n: 0, value: null, gap: null, se: null, z: 0, shown: 0, sure: false };
      const value = M.value(c);
      const gap = M.gap(value, base);
      const se = M.se(c, base, spread);
      return { n, value, gap, se, z: se > 0 ? gap / se : 0, shown: 0, sure: false };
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

  // Verdigris below average, even bronze at average, gold above.
  const STOPS = [
    [-1, [159, 227, 214]],
    [-0.66, [85, 184, 169]],
    [-0.33, [47, 111, 103]],
    [0, [104, 82, 56]],
    [0.33, [143, 100, 38]],
    [0.66, [224, 154, 50]],
    [1, [255, 215, 145]],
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
    return 'rgb(255,215,145)';
  }

  function niceTicks(lo, hi, want = 4) {
    const span = hi - lo || 1;
    const raw = span / want;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((st) => span / st <= want + 1) || mag * 10;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(6)));
    return out;
  }

  // ---- the current view -----------------------------------------------

  function view() {
    const d = state.data;
    const m = d.models[state.model];
    const shift = state.clock === 'local' ? OFFSET : 0;
    const p = d.peak;
    const peakUtc = Array.from({ length: 168 }, (_, i) => {
      const hr = i % 24;
      const inHours = p.startHourUtc <= p.endHourUtc ? hr >= p.startHourUtc && hr < p.endHourUtc : hr >= p.startHourUtc || hr < p.endHourUtc;
      return inHours && p.days.includes(Math.floor(i / 24) + 1);
    });
    const week = shiftWeek(m.how, shift);
    const hours = Array.from({ length: 24 }, (_, hr) => sumCells(Array.from({ length: 7 }, (_, dd) => week[dd * 24 + hr])));
    const clockName = shift === 0 ? 'UTC' : `UTC${OFFSET > 0 ? '+' : '−'}${Math.abs(OFFSET)}`;
    return { d, m, shift, week, hours, peak: shiftWeek(peakUtc, shift), total: sumCells(m.how), clockName };
  }

  function nowHour(shift) {
    const now = new Date();
    return (now.getUTCHours() + now.getUTCMinutes() / 60 + shift + 24) % 24;
  }

  // ---- tooltip ----------------------------------------------------------

  const tip = $('#tip');
  function showTip(nodes, x, y) {
    tip.textContent = '';
    tip.append(...nodes);
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let left = x + 16;
    let top = y + 16;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 16;
    if (left < 8) left = 8;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 16;
    if (top < 8) top = 8;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
  const hideTip = () => {
    tip.hidden = true;
  };
  const tipHead = (text) => h('div', { class: 'tip-head' }, text);
  const tipRow = (label, value) => h('div', { class: 'tip-row' }, h('span', {}, label), h('b', {}, value));
  const tipFoot = (text) => h('div', { class: 'tip-foot' }, text);

  // ---- controls ---------------------------------------------------------

  function segmented(host, options, current, onPick) {
    host.setAttribute('role', 'group');
    host.textContent = '';
    for (const o of options) {
      const b = h('button', { type: 'button', 'aria-pressed': String(o.value === current), title: o.title }, o.label);
      b.addEventListener('click', () => onPick(o.value));
      host.append(b);
    }
  }

  function renderControls() {
    const d = state.data;
    segmented(
      $('#ctl-model'),
      d.models.map((m, i) => ({ value: i, label: m.label.replace(/^Claude /, ''), title: m.id })),
      state.model,
      (v) => set({ model: v }),
    );
    segmented(
      $('#ctl-metric'),
      [
        { value: 'acc', label: 'Right answers', title: 'Share of questions answered correctly' },
        { value: 'speed', label: 'Speed', title: 'Output tokens per second over the whole reply' },
      ],
      state.metric,
      (v) => set({ metric: v }),
    );
    const sign = OFFSET >= 0 ? '+' : '−';
    segmented(
      $('#ctl-clock'),
      [
        { value: 'utc', label: 'UTC', title: 'Coordinated Universal Time' },
        { value: 'local', label: `My time (UTC${sign}${Math.abs(OFFSET)})`, title: 'Your clock, rounded to the hour' },
      ],
      state.clock,
      (v) => set({ clock: v }),
    );
  }

  function set(patch) {
    Object.assign(state, patch);
    try {
      localStorage.setItem('sundial', JSON.stringify({ metric: state.metric, clock: state.clock, model: state.data.models[state.model].id }));
    } catch {
      /* storage is optional */
    }
    hideTip();
    renderAll();
  }

  // ---- words ------------------------------------------------------------

  function renderWords(v) {
    const { d, m } = v;
    $('#sample-banner').hidden = !d.simulated;
    $('#eyebrow').textContent = `${int.format(m.readings)} readings · ${int.format(m.answers)} answers · since ${dayFmt.format(new Date(m.first))}`;

    const verdict = $('#verdict');
    verdict.textContent = '';
    if (d.simulated) verdict.append(h('span', { class: 'tag' }, 'Simulated'));
    const say = (strong, rest) => verdict.append(h('strong', {}, strong), ` ${rest}`);
    const p = m.peakTest;
    const sp = m.speedTest;
    if (!p) {
      say('Still collecting.', `${int.format(m.answers)} answers so far. The first comparison of peak and quiet hours needs three full weekdays.`);
    } else {
      const half = (p.hi - p.lo) / 2;
      const range = `${signed(p.lo)} to ${signed(p.hi)}`;
      if (p.lo > 0 || p.hi < 0) {
        say(
          p.diffPts < 0 ? 'A little worse at peak.' : 'A little better at peak.',
          `Over ${p.days} weekdays, ${m.label} scored ${Math.abs(p.diffPts).toFixed(1)} points ${p.diffPts < 0 ? 'lower' : 'higher'} in peak hours than in the quiet hours of the same days. That is outside the noise (${range}).`,
        );
      } else if (half > 6) {
        say('Too early to say.', `Peak and quiet hours differ by ${signed(p.diffPts)} points so far, and the noise is still ±${half.toFixed(1)} points.`);
      } else {
        say(
          'Not in its answers.',
          `Over ${p.days} weekdays, ${m.label} scored ${signed(p.diffPts)} points in peak hours against the quiet hours of the same days. That is inside the noise (${range}).`,
        );
      }
      if (sp) {
        const change = (sp.ratio - 1) * 100;
        if (sp.hi < 1) verdict.append(` It does answer more slowly at peak: ${Math.abs(change).toFixed(0)}% fewer tokens per second (${sp.peakSpeed} against ${sp.offSpeed}).`);
        else if (sp.lo > 1) verdict.append(` It answers faster at peak: ${change.toFixed(0)}% more tokens per second (${sp.peakSpeed} against ${sp.offSpeed}).`);
        else verdict.append(` Its speed holds steady too: ${signed(change, 0)}% at peak, inside the noise.`);
      }
    }
    $('#verdict-note').textContent = `Peak hours here are weekdays ${hh(d.peak.startHourUtc)} to ${hh(d.peak.endHourUtc)} UTC, the North American working day.`;

    $('#m-count').textContent = String(d.suite.questions);
    if (d.repoUrl && /^https:\/\//.test(d.repoUrl)) {
      $('#m-repo').hidden = false;
      $('#m-repo-link').setAttribute('href', d.repoUrl);
    }
    $('#foot-meta').textContent = `${d.simulated ? 'Simulated sample generated' : 'Updated'} ${stampFmt.format(new Date(d.generatedAt))} UTC · question set ${d.suite.version} · effort ${d.suite.effort ?? 'default'}`;
  }

  // ---- tiles ------------------------------------------------------------

  const ICONS = {
    good: 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19zm-1.4 13.3-3.7-3.7 1.5-1.5 2.2 2.2 5-5 1.5 1.5z',
    warn: 'M12 2.6 1.6 20.5h20.8zm-1.1 6.9h2.2v5.6h-2.2zm0 7.2h2.2v2.1h-2.2z',
    critical: 'M8 2.5h8l5.5 5.5v8L16 21.5H8L2.5 16V8zm3 4.8v6.2h2V7.3zm0 7.8v2h2v-2z',
    none: 'M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19zM7 11h10v2H7z',
  };
  function statusIcon(kind) {
    const svg = s('svg', { viewBox: '0 0 24 24', class: `status-icon status-${kind}`, 'aria-hidden': 'true' });
    svg.append(s('path', { d: ICONS[kind === 'serious' ? 'warn' : kind] || ICONS.none, fill: 'currentColor' }));
    return svg;
  }

  function renderTiles(v) {
    const { d, m } = v;
    const day = m.last24;
    const span = `${m.days.length}-day average`;
    const withUnit = (node, value, unit) => {
      node.textContent = value;
      if (unit) node.append(h('small', {}, unit));
    };

    if (day.answers) {
      const share = day.right / day.answers;
      const base = m.right / m.answers;
      const gap = (share - base) * 100;
      const se = Math.sqrt((base * (1 - base)) / day.answers) * 100;
      withUnit($('#t-acc'), pct(share));
      $('#t-acc-note').textContent = `${signed(gap)} pts against the ${span}${Math.abs(gap) < 2 * se ? ', within chance' : ''}`;
    } else {
      withUnit($('#t-acc'), '–');
      $('#t-acc-note').textContent = 'No answers in the last 24 hours';
    }

    if (day.speed && m.speed) {
      withUnit($('#t-speed'), day.speed.toFixed(1), 'tokens/sec');
      $('#t-speed-note').textContent = `${signed((day.speed / m.speed - 1) * 100, 0)}% against the ${span}`;
    } else {
      withUnit($('#t-speed'), '–');
      $('#t-speed-note').textContent = '';
    }

    const calls = day.answers + day.failed;
    withUnit($('#t-up'), calls ? pct(day.answers / calls, day.failed ? 1 : 0) : '–');
    $('#t-up-note').textContent = calls ? `${int.format(day.failed)} of ${int.format(calls)} calls failed` : '';

    const st = $('#t-status');
    const note = $('#t-status-note');
    st.textContent = '';
    note.textContent = '';
    if (d.simulated || !d.status) {
      st.append(statusIcon('none'), h('span', {}, d.simulated ? 'Sample only' : 'Not connected'));
      note.textContent = d.simulated ? 'The live page shows the official status here.' : 'The status feed has not been read yet.';
    } else {
      const kind = { none: 'good', minor: 'warn', major: 'serious', critical: 'critical', maintenance: 'warn' }[d.status.indicator] || 'none';
      st.append(statusIcon(kind), h('span', {}, d.status.description || 'Unknown'));
      note.append(`Read ${stampFmt.format(new Date(d.status.fetchedAt))} UTC`);
      if (d.status.url && /^https:\/\//.test(d.status.url)) note.append(' · ', h('a', { href: d.status.url, rel: 'noopener' }, 'status page'));
    }
  }

  // ---- the dial ---------------------------------------------------------

  const C = 250;
  const R0 = 122;
  const R1 = 198;
  const polar = (r, deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  };
  function sector(r0, r1, d0, d1) {
    const [x0, y0] = polar(r1, d0);
    const [x1, y1] = polar(r1, d1);
    const [x2, y2] = polar(r0, d1);
    const [x3, y3] = polar(r0, d0);
    const big = d1 - d0 > 180 ? 1 : 0;
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r1} ${r1} 0 ${big} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}L${x2.toFixed(2)} ${y2.toFixed(2)}A${r0} ${r0} 0 ${big} 0 ${x3.toFixed(2)} ${y3.toFixed(2)}Z`;
  }
  function arc(r, d0, d1) {
    const [x0, y0] = polar(r, d0);
    const [x1, y1] = polar(r, d1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }

  let dialPick = null;

  function renderDial(v) {
    const M = METRIC[state.metric];
    const A = analyse(v.hours, v.total, state.metric, 3);
    const svg = $('#dial-svg');
    svg.textContent = '';

    const defs = s('defs');
    const face = s('radialGradient', { id: 'face-g', cx: '50%', cy: '42%', r: '62%' });
    face.append(s('stop', { offset: '0', 'stop-color': '#2c1a0c' }), s('stop', { offset: '1', 'stop-color': '#0c0704' }));
    defs.append(face);
    svg.append(defs);

    svg.append(s('circle', { cx: C, cy: C, r: 207.5, fill: 'url(#face-g)' }));
    svg.append(s('circle', { cx: C, cy: C, r: 249.4, class: 'rim-lit' }), s('circle', { cx: C, cy: C, r: 207.6, class: 'rim-dark' }), s('circle', { cx: C, cy: C, r: 205.6, class: 'face-rim' }));

    // Engraved hours on the brass.
    for (let hr = 0; hr < 24; hr++) {
      const deg = hr * 15;
      if (hr % 3 === 0) {
        const [x, y] = polar(228.5, deg);
        const label = String(hr).padStart(2, '0');
        svg.append(s('text', { x: x.toFixed(1), y: (y + 0.9).toFixed(1), class: 'num-lit' }, label), s('text', { x: x.toFixed(1), y: y.toFixed(1), class: 'num' }, label));
      } else {
        const [x0, y0] = polar(223, deg);
        const [x1, y1] = polar(234, deg);
        svg.append(s('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), class: 'tick' }));
      }
    }

    // Bar length runs from zero at the inner edge to the scale top at the outer edge.
    const top = state.metric === 'acc' ? 1 : Math.max(10, Math.ceil((Math.max(...A.rows.map((r) => r.value || 0)) * 1.12) / 10) * 10);
    const rOf = (value) => R0 + (R1 - R0) * Math.max(0, Math.min(1, value / top));
    const GAP = 0.75;

    for (let hr = 0; hr < 24; hr++) svg.append(s('path', { d: sector(R0, R1, hr * 15 + GAP, hr * 15 + 15 - GAP), class: 'slot' }));
    A.rows.forEach((r, hr) => {
      if (!r.n) return;
      const bar = s('path', { d: sector(R0, rOf(r.value), hr * 15 + GAP, hr * 15 + 15 - GAP), class: 'bar-seg', fill: colour(r.shown / M.domain), style: `--i:${hr}` });
      svg.append(bar);
    });

    svg.append(s('circle', { cx: C, cy: C, r: rOf(top / 2), class: 'scale-ring' }), s('circle', { cx: C, cy: C, r: R1, class: 'scale-ring' }));
    if (A.base !== null) svg.append(s('circle', { cx: C, cy: C, r: rOf(A.base), class: 'avg-ring' }));

    // Peak hours of the working week, as an arc inside the bezel.
    const peakHours = Array.from({ length: 24 }, (_, hr) => DAY.some((_, dd) => v.peak[dd * 24 + hr]));
    for (let hr = 0; hr < 24; hr++) {
      if (!peakHours[hr] || peakHours[(hr + 23) % 24]) continue;
      let len = 1;
      while (len < 24 && peakHours[(hr + len) % 24]) len++;
      svg.append(s('path', { d: arc(202.4, hr * 15 + 1.4, (hr + len) * 15 - 1.4), class: 'peak-arc' }));
    }

    const hl = Array.from({ length: 24 }, (_, hr) => s('path', { d: sector(R0, R1, hr * 15 + GAP, hr * 15 + 15 - GAP), class: 'bar-hl' }));
    svg.append(...hl);

    const hand = s('g', { id: 'hand', transform: `rotate(${(nowHour(v.shift) * 15).toFixed(2)} ${C} ${C})` });
    hand.append(s('line', { x1: C, y1: C - 118, x2: C, y2: C - 200, class: 'hand' }), s('path', { d: `M${C} ${C - 208}l-4.5 9h9z`, class: 'hand-tip' }));
    svg.append(hand);

    const rest = () => {
      $('#ro-label').textContent = `${M.name}, all hours`;
      const value = $('#ro-value');
      if (A.base === null) value.textContent = '–';
      else if (state.metric === 'acc') value.textContent = pct(A.base);
      else {
        value.textContent = A.base.toFixed(1);
        value.append(h('small', {}, 'tok/s'));
      }
      $('#ro-sub').textContent = `${int.format(M.n(v.total))} answers over ${v.m.days.length} days`;
      hl.forEach((p) => p.classList.remove('on'));
    };
    const pick = (hr) => {
      dialPick = hr;
      if (hr === null) return rest();
      const r = A.rows[hr];
      hl.forEach((p, i) => p.classList.toggle('on', i === hr));
      $('#ro-label').textContent = `${hh(hr)}–${hh(hr + 1)} ${v.clockName}`;
      const value = $('#ro-value');
      if (!r.n) {
        value.textContent = '–';
        $('#ro-sub').textContent = 'No readings in this hour yet';
        return;
      }
      if (state.metric === 'acc') value.textContent = pct(r.value);
      else {
        value.textContent = r.value.toFixed(1);
        value.append(h('small', {}, 'tok/s'));
      }
      $('#ro-sub').textContent = `${signed(r.gap)}${M.gapUnit} against average, ${r.sure ? 'more than chance' : 'within chance'} · ${int.format(r.n)} answers`;
    };

    for (let hr = 0; hr < 24; hr++) {
      const hit = s('path', { d: sector(R0 - 4, 206, hr * 15, hr * 15 + 15), class: 'hit' });
      hit.addEventListener('pointerenter', () => pick(hr));
      hit.addEventListener('pointerdown', () => pick(hr));
      svg.append(hit);
    }
    svg.onpointerleave = () => pick(null);

    const dial = $('#dial');
    dial.onkeydown = (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') pick(((dialPick ?? Math.floor(nowHour(v.shift)) - 1) + 1) % 24);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') pick(((dialPick ?? Math.floor(nowHour(v.shift)) + 1) + 23) % 24);
      else if (e.key === 'Escape') pick(null);
      else return;
      e.preventDefault();
    };
    dial.onblur = () => pick(null);
    dial.setAttribute(
      'aria-label',
      `Twenty-four hour dial of ${M.name.toLowerCase()} for ${v.m.label} in ${v.clockName}. Average ${A.base === null ? 'not available' : M.show(A.base)}. Use the arrow keys to read each hour, or open the table below.`,
    );
    pick(null);

    const key = $('#dial-key');
    key.textContent = '';
    const item = (cls, text) => h('span', { class: 'key-item' }, h('span', { class: `sw ${cls}` }), text);
    key.append(
      h('span', { class: 'key-item' }, state.metric === 'acc' ? 'Bar length: 0 to 100% right' : `Bar length: 0 to ${top} tokens/sec`),
      item('sw-avg', 'average'),
      item('sw-line', 'peak hours'),
      item('sw-hand', 'now'),
    );
  }

  // ---- the week grid ------------------------------------------------------

  function ramp(M) {
    return h(
      'span',
      { class: 'key-scale' },
      `${signed(-M.domain, 0)}${M.gapUnit}`,
      h('span', { class: 'key-ramp', role: 'img', 'aria-label': 'Colour scale from below average to above average' }),
      `${signed(M.domain, 0)}${M.gapUnit}`,
    );
  }

  function renderWeek(v) {
    const M = METRIC[state.metric];
    const A = analyse(v.week, v.total, state.metric, 3.3);
    const other = state.metric === 'acc' ? 'speed' : 'acc';
    const B = analyse(v.week, v.total, other, 3.3);
    const host = $('#heat');
    host.textContent = '';
    $('#week-sub').textContent = `Each square is one hour of the week in ${v.clockName}. Colour shows how far that hour sits from this model's own average, after discounting chance. An even grid means the hour makes no difference.`;

    host.append(h('span'));
    for (let hr = 0; hr < 24; hr++) host.append(h('span', { class: 'heat-hour' }, hr % 3 === 0 ? String(hr).padStart(2, '0') : ''));
    const cells = [];
    for (let dd = 0; dd < 7; dd++) {
      host.append(h('span', { class: 'heat-day' }, DAY[dd]));
      for (let hr = 0; hr < 24; hr++) {
        const i = dd * 24 + hr;
        const r = A.rows[i];
        const cell = h('div', { class: 'cell' });
        if (!r.n) cell.classList.add('empty');
        else {
          cell.style.backgroundColor = colour(r.shown / M.domain);
          // Outline a square only when it is beyond chance and its colour alone would not show it.
          if (r.sure && Math.abs(r.shown / M.domain) < 0.33) cell.classList.add('sure');
        }
        if (v.peak[i]) {
          const edge = h('span', { class: 'peak-edge' });
          const sides = [dd === 0 || !v.peak[i - 24], hr === 23 || !v.peak[i + 1], dd === 6 || !v.peak[i + 24], hr === 0 || !v.peak[i - 1]];
          edge.style.borderWidth = sides.map((on) => (on ? '2px' : '0')).join(' ');
          cell.append(edge);
        }
        cells.push(cell);
        host.append(cell);
      }
    }

    const describe = (i) => {
      const dd = Math.floor(i / 24);
      const hr = i % 24;
      const r = A.rows[i];
      const o = B.rows[i];
      const c = v.week[i];
      const nodes = [tipHead(`${DAY_LONG[dd]} ${hh(hr)}–${hh(hr + 1)} ${v.clockName}${v.peak[i] ? ' · peak' : ''}`)];
      if (!c[0]) {
        nodes.push(tipFoot(c[7] ? `No answers. ${c[7]} calls failed.` : 'No readings in this hour yet.'));
        return nodes;
      }
      const acc = state.metric === 'acc' ? r : o;
      const spd = state.metric === 'acc' ? o : r;
      nodes.push(tipRow('Right answers', `${pct(acc.value)} (${c[1]} of ${c[0]})`));
      if (spd.n) nodes.push(tipRow('Speed', `${spd.value.toFixed(1)} tok/s`));
      nodes.push(tipRow('Against average', `${signed(r.gap)}${M.gapUnit}`));
      if (c[7]) nodes.push(tipRow('Failed calls', String(c[7])));
      nodes.push(tipFoot(r.sure ? 'More than chance would explain.' : 'Within what chance would explain.'));
      return nodes;
    };

    let active = null;
    const activate = (i, x, y) => {
      if (active !== null) cells[active].classList.remove('on');
      active = i;
      if (i === null) return hideTip();
      cells[i].classList.add('on');
      const box = cells[i].getBoundingClientRect();
      showTip(describe(i), x ?? box.right, y ?? box.bottom);
    };
    host.onpointermove = (e) => {
      const i = cells.indexOf(e.target.closest('.cell'));
      if (i < 0) return activate(null);
      activate(i, e.clientX, e.clientY);
    };
    host.onpointerleave = () => activate(null);
    host.onblur = () => activate(null);
    host.onkeydown = (e) => {
      const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 24, ArrowUp: -24 }[e.key];
      if (e.key === 'Escape') return activate(null);
      if (!move) return;
      e.preventDefault();
      activate(Math.max(0, Math.min(167, (active ?? -move) + move)));
    };
    host.setAttribute('aria-label', `Grid of ${M.name.toLowerCase()} for each hour of the week in ${v.clockName}. Use the arrow keys to read a square, or open the table below.`);

    const key = $('#heat-key');
    key.textContent = '';
    key.append(
      h('span', { class: 'key-item' }, 'Below average'),
      ramp(M),
      h('span', { class: 'key-item' }, 'above'),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-sure' }), 'white outline: a faint gap that is still more than chance'),
      h('span', { class: 'key-item' }, h('span', { class: 'sw sw-peak' }), 'amber outline: peak hours'),
    );

    // The same hours as a table, for readers who prefer numbers.
    const table = $('#hours-table');
    table.textContent = '';
    const head = h('tr');
    for (const t of [`Hour (${v.clockName})`, 'Answers', 'Right', '95% interval', 'Speed, tok/s']) head.append(h('th', { scope: 'col' }, t));
    table.append(h('thead', {}, head));
    const body = h('tbody');
    v.hours.forEach((c, hr) => {
      const w = wilson(c[1], c[0]);
      const row = h('tr');
      for (const t of [`${hh(hr)}–${hh(hr + 1)}`, int.format(c[0]), w ? pct(w.p) : '–', w ? `${pct(w.lo)} to ${pct(w.hi)}` : '–', c[2] ? (c[3] / c[2]).toFixed(1) : '–']) row.append(h('td', {}, t));
      body.append(row);
    });
    table.append(body);
  }

  // ---- peak against quiet -------------------------------------------------

  function intervalPlot(mid, lo, hi, domain, unit) {
    const W = 420;
    const H = 46;
    const padX = 18;
    const x = (val) => padX + ((Math.max(-domain, Math.min(domain, val)) + domain) / (2 * domain)) * (W - 2 * padX);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Estimate ${signed(mid)}${unit}, 95% interval ${signed(lo)} to ${signed(hi)}${unit}` });
    svg.append(s('line', { x1: padX, y1: 18, x2: W - padX, y2: 18, class: 'axis-line' }));
    for (const t of [-domain, -domain / 2, 0, domain / 2, domain]) {
      svg.append(s('line', { x1: x(t), y1: 14, x2: x(t), y2: 22, class: t === 0 ? 'zero-line' : 'axis-line' }));
      svg.append(s('text', { x: x(t), y: 40, 'text-anchor': 'middle', class: 'axis-text' }, t === 0 ? 'no difference' : `${signed(t, 0)}${unit}`));
    }
    svg.append(s('line', { x1: x(0), y1: 4, x2: x(0), y2: 30, class: 'zero-line' }));
    svg.append(s('line', { x1: x(lo), y1: 18, x2: x(hi), y2: 18, class: 'whisker' }));
    svg.append(s('circle', { cx: x(mid), cy: 18, r: 6, class: 'estimate' }));
    return svg;
  }

  function renderPeak(v) {
    const { d, m } = v;
    const body = $('#peak-body');
    body.textContent = '';
    $('#peak-sub').textContent = `Each weekday's peak hours (${hh(d.peak.startHourUtc)} to ${hh(d.peak.endHourUtc)} UTC) are set against the quiet hours of the same day, so a model update or one bad day cannot tilt the result.`;
    const p = m.peakTest;
    const sp = m.speedTest;
    if (!p) {
      body.append(h('p', { class: 'empty-note' }, 'This comparison appears after three weekdays with readings in both peak and quiet hours.'));
      return;
    }
    const row = (label, figure, interval, said, plot) =>
      h('div', { class: 'peak-row' }, h('p', { class: 'label' }, label), h('p', { class: 'peak-figure' }, figure, h('small', {}, interval)), h('div', { class: 'chart' }, plot), h('p', { class: 'peak-said' }, said));

    const accDomain = Math.max(10, Math.ceil(Math.max(Math.abs(p.lo), Math.abs(p.hi)) / 5) * 5);
    body.append(
      row(
        'Right answers at peak',
        `${signed(p.diffPts)} pts`,
        `95% interval ${signed(p.lo)} to ${signed(p.hi)}`,
        p.lo > 0 || p.hi < 0 ? 'The interval clears zero: a real difference.' : 'The interval includes zero: no measurable difference.',
        intervalPlot(p.diffPts, p.lo, p.hi, accDomain, ' pts'),
      ),
    );
    if (sp) {
      const mid = (sp.ratio - 1) * 100;
      const lo = (sp.lo - 1) * 100;
      const hi = (sp.hi - 1) * 100;
      const spDomain = Math.max(30, Math.ceil(Math.max(Math.abs(lo), Math.abs(hi)) / 10) * 10);
      body.append(
        row(
          'Speed at peak',
          `${signed(mid)}%`,
          `95% interval ${signed(lo)}% to ${signed(hi)}%`,
          `${sp.peakSpeed} tokens/sec at peak against ${sp.offSpeed} in quiet hours.`,
          intervalPlot(mid, lo, hi, spDomain, '%'),
        ),
      );
    }
    body.append(h('p', { class: 'peak-foot' }, `${p.days} weekdays compared: ${int.format(p.peak.answers)} answers at peak, ${int.format(p.off.answers)} in quiet hours.`));
  }

  // ---- the ladder ---------------------------------------------------------

  function renderLadder(v) {
    const host = $('#ladder');
    host.textContent = '';
    const families = new Map();
    for (const l of v.m.ladder) {
      if (!families.has(l.family)) families.set(l.family, { title: l.title, rungs: [] });
      families.get(l.family).rungs.push(l);
    }
    for (const f of families.values()) {
      const box = h('div', { class: 'ladder-family' }, h('h3', {}, f.title));
      for (const r of f.rungs) {
        const share = r.answers ? r.right / r.answers : 0;
        const fill = h('span', { class: 'rung-fill' });
        fill.style.width = `${(share * 100).toFixed(1)}%`;
        box.append(
          h(
            'div',
            { class: 'rung', title: `${int.format(r.right)} of ${int.format(r.answers)} right` },
            h('span', { class: 'rung-label' }, r.label),
            h('span', { class: 'rung-track' }, fill),
            h('span', { class: 'rung-value' }, r.answers ? pct(share, 0) : '–'),
          ),
        );
      }
      host.append(box);
    }
    let key = $('#ladder-key');
    if (!key) {
      key = h('div', { class: 'key', id: 'ladder-key' });
      host.after(key);
    }
    key.textContent = '';
    key.append(h('span', { class: 'key-item' }, h('span', { class: 'sw sw-band' }), '30 to 70%: where a change shows most'));
  }

  // ---- day by day ---------------------------------------------------------

  function renderDays(v) {
    const { d, m } = v;
    const host = $('#days-chart');
    host.textContent = '';
    const isAcc = state.metric === 'acc';
    const days = m.days.filter((x) => (isAcc ? x.answers > 0 : x.speed));
    if (days.length < 2) {
      host.append(h('p', { class: 'empty-note' }, 'The daily chart starts after two days of readings.'));
      return;
    }
    const W = Math.max(300, Math.round(host.clientWidth));
    const narrow = W < 520;
    const padL = 46;
    const padR = narrow ? 52 : 66;
    const top = 30;
    const ph = narrow ? 170 : 220;
    const H = top + ph + 30;
    const n = days.length;
    const step = (W - padL - padR) / (n - 1);
    const x = (i) => padL + i * step;

    const pts = days.map((day) => {
      if (!isAcc) return { v: day.speed, lo: day.speed, hi: day.speed };
      const w = wilson(day.right, day.answers);
      return { v: w.p, lo: w.lo, hi: w.hi };
    });
    const base = isAcc ? m.right / m.answers : m.speed;
    let lo = Math.min(base, ...pts.map((p) => p.lo));
    let hi = Math.max(base, ...pts.map((p) => p.hi));
    const pad = (hi - lo) * 0.12 || 0.05;
    lo -= pad;
    hi += pad;
    if (isAcc) {
      lo = Math.max(0, Math.floor(lo * 20) / 20);
      hi = Math.min(1, Math.ceil(hi * 20) / 20);
    } else {
      lo = Math.max(0, Math.floor(lo / 5) * 5);
      hi = Math.ceil(hi / 5) * 5;
    }
    const y = (val) => top + ph - ((val - lo) / (hi - lo)) * ph;
    const show = (val) => (isAcc ? pct(val) : val.toFixed(1));

    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, tabindex: '0', role: 'img', 'aria-label': `${isAcc ? 'Share of right answers' : 'Tokens per second'} for each of ${n} days. Use the arrow keys to read a day.` });
    svg.append(s('text', { x: padL, y: 14, class: 'panel-title' }, isAcc ? 'Share of answers right, with 95% interval' : 'Output tokens per second'));

    for (const t of niceTicks(lo, hi, 4)) {
      svg.append(s('line', { x1: padL, y1: y(t), x2: W - padR, y2: y(t), class: 'grid-line' }));
      svg.append(s('text', { x: padL - 8, y: y(t) + 4, 'text-anchor': 'end', class: 'axis-text' }, isAcc ? `${Math.round(t * 100)}%` : String(t)));
    }

    // Columns for official incidents.
    const hits = days.map(() => []);
    for (const inc of d.incidents || []) {
      const from = String(inc.start).slice(0, 10);
      const to = String(inc.end || d.generatedAt).slice(0, 10);
      let first = -1;
      let last = -1;
      days.forEach((day, i) => {
        if (day.d >= from && day.d <= to) {
          if (first < 0) first = i;
          last = i;
          hits[i].push(inc.name);
        }
      });
      if (first >= 0) {
        const x0 = Math.max(padL, x(first) - step / 2);
        const x1 = Math.min(W - padR, x(last) + step / 2);
        svg.append(s('rect', { x: x0, y: top, width: Math.max(2, x1 - x0), height: ph, class: 'incident' }));
      }
    }

    svg.append(s('line', { x1: padL, y1: y(base), x2: W - padR, y2: y(base), class: 'avg-line' }));
    if (isAcc) {
      const upper = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.hi).toFixed(1)}`);
      const lower = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.lo).toFixed(1)}`).reverse();
      svg.append(s('polygon', { points: [...upper, ...lower].join(' '), class: 'band' }));
    }
    svg.append(s('polyline', { points: pts.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' '), class: 'line' }));
    const end = pts[n - 1];
    svg.append(s('circle', { cx: x(n - 1), cy: y(end.v), r: 5, class: 'dot' }));
    svg.append(s('text', { x: x(n - 1) + 11, y: y(end.v) + 4, class: 'end-label' }, show(end.v)));

    const every = Math.max(1, Math.ceil(n / (narrow ? 4 : 8) / 7) * 7);
    for (let i = n - 1; i >= 0; i -= every) {
      svg.append(s('text', { x: x(i), y: H - 8, 'text-anchor': i === n - 1 ? 'end' : 'middle', class: 'axis-text' }, dayFmt.format(new Date(`${days[i].d}T00:00:00Z`))));
    }

    const cross = s('line', { x1: 0, y1: top, x2: 0, y2: top + ph, class: 'cross' });
    const mark = s('circle', { r: 5, class: 'dot', visibility: 'hidden' });
    svg.append(cross, mark);

    let at = null;
    const focusDay = (i, cx, cy) => {
      at = i;
      if (i === null) {
        cross.classList.remove('on');
        mark.setAttribute('visibility', 'hidden');
        return hideTip();
      }
      const day = days[i];
      cross.setAttribute('x1', x(i));
      cross.setAttribute('x2', x(i));
      cross.classList.add('on');
      mark.setAttribute('cx', x(i));
      mark.setAttribute('cy', y(pts[i].v));
      mark.setAttribute('visibility', 'visible');
      const nodes = [tipHead(`${longDayFmt.format(new Date(`${day.d}T00:00:00Z`))} (UTC)`)];
      if (day.answers) {
        const w = wilson(day.right, day.answers);
        nodes.push(tipRow('Right answers', pct(w.p)), tipRow('95% interval', `${pct(w.lo)} to ${pct(w.hi)}`));
      }
      if (day.speed) nodes.push(tipRow('Speed', `${day.speed.toFixed(1)} tok/s`));
      nodes.push(tipRow('Answers', int.format(day.answers)));
      if (day.failed) nodes.push(tipRow('Failed calls', int.format(day.failed)));
      for (const name of hits[i]) nodes.push(tipFoot(name));
      const box = svg.getBoundingClientRect();
      const scale = box.width / W;
      showTip(nodes, cx ?? box.left + x(i) * scale, cy ?? box.top + y(pts[i].v) * scale);
    };
    svg.addEventListener('pointermove', (e) => {
      const box = svg.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * W;
      focusDay(Math.max(0, Math.min(n - 1, Math.round((px - padL) / step))), e.clientX, e.clientY);
    });
    svg.addEventListener('pointerleave', () => focusDay(null));
    svg.addEventListener('blur', () => focusDay(null));
    svg.addEventListener('keydown', (e) => {
      const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (e.key === 'Escape') return focusDay(null);
      if (!move) return;
      e.preventDefault();
      focusDay(Math.max(0, Math.min(n - 1, (at ?? (move > 0 ? -1 : n)) + move)));
    });
    host.append(svg);

    const anyIncident = hits.some((list) => list.length);
    $('#days-sub').textContent = `Each point is one day in UTC${isAcc ? '. The band is the 95% interval' : ''}. The hairline is the average of all days.${anyIncident ? ` Red columns mark ${d.simulated ? 'a simulated incident' : "incidents from Anthropic's status page"}.` : ''}`;
  }

  // ---- start --------------------------------------------------------------

  function renderAll() {
    const v = view();
    renderControls();
    renderWords(v);
    renderTiles(v);
    renderDial(v);
    renderWeek(v);
    renderPeak(v);
    renderLadder(v);
    renderDays(v);
  }

  function fail(message) {
    $('#eyebrow').textContent = 'No readings to show';
    const verdict = $('#verdict');
    verdict.textContent = '';
    verdict.append(h('strong', {}, 'The page has no data yet.'), ` ${message}`);
  }

  async function load() {
    if (window.SUNDIAL_DATA) return window.SUNDIAL_DATA;
    const res = await fetch('data/summary.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`data/summary.json answered ${res.status}`);
    return res.json();
  }

  async function start() {
    let data;
    try {
      data = await load();
    } catch (err) {
      fail(`Could not read data/summary.json (${err.message}). Run "npm run simulate" for a sample, or wait for the first probe.`);
      return;
    }
    if (!data || !Array.isArray(data.models) || !data.models.length) {
      fail('The first hourly probe has not finished. Come back after 17 minutes past the hour.');
      return;
    }
    state.data = data;
    try {
      const saved = JSON.parse(localStorage.getItem('sundial') || '{}');
      if (saved.metric === 'acc' || saved.metric === 'speed') state.metric = saved.metric;
      if (saved.clock === 'utc' || saved.clock === 'local') state.clock = saved.clock;
      const i = data.models.findIndex((m) => m.id === saved.model);
      if (i >= 0) state.model = i;
    } catch {
      /* storage is optional */
    }
    renderAll();

    let width = $('#days-chart').clientWidth;
    new ResizeObserver(() => {
      const now = $('#days-chart').clientWidth;
      if (Math.abs(now - width) < 8) return;
      width = now;
      renderDays(view());
    }).observe($('#days-chart'));

    setInterval(() => {
      const hand = $('#hand');
      if (hand) hand.setAttribute('transform', `rotate(${(nowHour(state.clock === 'local' ? OFFSET : 0) * 15).toFixed(2)} ${C} ${C})`);
    }, 60000);
  }

  start();
})();
