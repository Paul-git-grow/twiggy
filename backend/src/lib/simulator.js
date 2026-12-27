// Order status simulator. State is derived from elapsed time since placement, so it needs no
// background timers: it survives restarts and sleeping hosts, and works when read from any
// instance. SIM_SECONDS_PER_MINUTE controls how fast simulated minutes pass (default 3s).
export const STATUS_FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export const CANCELLABLE = ['PLACED', 'ACCEPTED', 'PREPARING'];

/** Seconds after placement at which each status begins. */
export function buildSchedule(prepMinutes, travelMinutes, secPerMin = 3) {
  const accepted = 5 * secPerMin / 3; // ~5s at the default speed
  const preparing = accepted + 5 * secPerMin / 3;
  const out = preparing + prepMinutes * secPerMin;
  const delivered = out + travelMinutes * secPerMin;
  return { PLACED: 0, ACCEPTED: accepted, PREPARING: preparing, OUT_FOR_DELIVERY: out, DELIVERED: delivered };
}

export function statusAt(schedule, elapsedSeconds) {
  let current = 'PLACED';
  for (const s of STATUS_FLOW) if (elapsedSeconds >= schedule[s]) current = s;
  return current;
}

/** Statuses newly reached between `from` (exclusive) and `to` (inclusive), with their due time. */
export function transitions(from, to, schedule, placedAt) {
  const a = STATUS_FLOW.indexOf(from);
  const b = STATUS_FLOW.indexOf(to);
  const out = [];
  for (let i = a + 1; i <= b; i++) out.push({ status: STATUS_FLOW[i], at: new Date(placedAt.getTime() + schedule[STATUS_FLOW[i]] * 1000) });
  return out;
}
