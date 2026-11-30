// Rolling schedule. Each hour has a job list: every question once, at an
// effort level dealt out for that hour. Jobs are spread across the hour in
// slots, so fresh answers arrive every few minutes, and a late or skipped
// run catches up on what it missed.

import { rng } from './tasks.mjs';

export const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];
export const jobKey = (taskId, effort) => `${taskId}|${effort ?? ''}`;

// Which question is asked at which effort level in a given hour.
//   rotate: each question once; effort levels are dealt evenly in a fresh
//           random order every hour, so no question is tied to one level
//           or to one hour of the day. Usage stays at one set an hour.
//   every:  each question at every effort level, every hour.
export function jobsForHour({ tasks, efforts = [null], mode = 'rotate', hourIndex }) {
  const levels = efforts.length ? efforts : [null];
  const r = rng(`hour/${hourIndex}`);
  const shuffle = (arr) => {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  if (mode === 'every') return shuffle(tasks.flatMap((task) => levels.map((effort) => ({ task, effort }))));
  const order = shuffle(tasks);
  const start = Math.floor(r() * levels.length);
  return order.map((task, p) => ({ task, effort: levels[(p + start) % levels.length] }));
}

export function planSlot({ jobs, asked, now = new Date(), slotMinutes = 5, maxPerRun = Infinity }) {
  if (!jobs.length) return [];
  const slotsPerHour = Math.max(1, Math.floor(60 / slotMinutes));
  const slot = Math.min(slotsPerHour - 1, Math.floor(now.getUTCMinutes() / slotMinutes));
  const due = Math.min(jobs.length, Math.ceil(((slot + 1) / slotsPerHour) * jobs.length));
  const todo = jobs.filter((j) => !asked.has(jobKey(j.task.id, j.effort)));
  const done = jobs.length - todo.length;
  return todo.slice(0, Math.max(0, Math.min(due - done, maxPerRun)));
}

// The jobs a model has already been given in the current UTC hour.
export function askedThisHour(rows, model, now = new Date()) {
  const hour = now.toISOString().slice(0, 13);
  const asked = new Set();
  for (const r of rows) if (r && r.model === model && typeof r.ts === 'string' && r.ts.slice(0, 13) === hour && r.task) asked.add(jobKey(r.task, r.effort));
  return asked;
}

export function effortsOf(config) {
  if (Array.isArray(config.efforts) && config.efforts.length) return config.efforts;
  return [config.effort ?? null];
}
