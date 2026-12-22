// A shifted JavaScript clock for the date-sensitive DB tests (CI guard for clock time bombs, 1.12.2026).
// Preload with `node --import ./_test/db/fake-clock.mjs`, with GF_FAKE_NOW set to an instant (ISO 8601 with an offset,
// e.g. 2026-12-01T00:30:00+02:00). Date.now() and `new Date()` start there and run on from it. Timers, the OS and the
// database's own now() are not moved. With TZ=UTC around 00:30 Israel time the UTC date lags a day behind the Israel date,
// which is the case this guard exists for. No GF_FAKE_NOW: nothing changes.
const spec = process.env.GF_FAKE_NOW;
if (spec) {
  const start = Date.parse(spec);
  if (Number.isNaN(start)) throw new Error(`GF_FAKE_NOW is not a date: ${spec}`);
  const RealDate = Date;
  const offset = start - RealDate.now();
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...args);
    }
    static now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = FakeDate;
}
