// The instant (ISO, UTC) of an Israel wall-clock time "HH:MM" on today's Israel date. Same day as the real calendar, so the
// database's own now() stays within a day of the faked JavaScript clock.
const TZ = "Asia/Jerusalem";

export function israelInstantIso(hhmm, at = new Date()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`not a HH:MM time: ${hhmm}`);
  const minute = Number(m[1]) * 60 + Number(m[2]);
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  const naive = Date.parse(`${ymd}T00:00:00Z`) + minute * 60_000;
  const local = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  const first = naive - (local(naive) - naive);
  return new Date(naive - (local(first) - first)).toISOString();
}
