// Rolling schedule. Every question is asked once an hour per model, spread
// across the hour in slots instead of in one burst, so fresh answers arrive
// every few minutes. A late or skipped run catches up on what it missed.

export function planSlot({ tasks, asked, now = new Date(), slotMinutes = 5, maxPerRun = Infinity }) {
  if (!tasks.length) return [];
  const slotsPerHour = Math.max(1, Math.floor(60 / slotMinutes));
  const slot = Math.min(slotsPerHour - 1, Math.floor(now.getUTCMinutes() / slotMinutes));
  const due = Math.min(tasks.length, Math.ceil(((slot + 1) / slotsPerHour) * tasks.length));
  // Rotate the order by the hour so no question is tied to one minute of the hour.
  const hourIndex = Math.floor(now.getTime() / 3600000);
  const order = tasks.map((_, i) => tasks[(i + hourIndex) % tasks.length]);
  const todo = order.filter((t) => !asked.has(t.id));
  const done = tasks.length - todo.length;
  return todo.slice(0, Math.max(0, Math.min(due - done, maxPerRun)));
}

// The questions a model has already been asked in the current UTC hour.
export function askedThisHour(rows, model, now = new Date()) {
  const hour = now.toISOString().slice(0, 13);
  const asked = new Set();
  for (const r of rows) if (r && r.model === model && typeof r.ts === 'string' && r.ts.slice(0, 13) === hour && r.task) asked.add(r.task);
  return asked;
}
