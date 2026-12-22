import { israelInstant, israelYmd } from "@/lib/mes/rules/dates";

/**
 * A fixed clock for the day-plan tests. Computing a plan refuses when less than an hour of the working day is left
 * (dayLeftProblem reads Date.now()), and these tests open the working day 00:00-23:59 for "today": so from 22:59 Israel time on, a
 * test that computes a plan for today failed (main went red on 1.12.2026 about 22:40 Israel time, no assertion was wrong). Other tests
 * here were skipped late in the day for the same reason.
 * The JavaScript clock (Date.now() and `new Date()`) is set to 10:00 Israel time of today and runs on from there. The database's own now() does not move.
 */
export function pinPlanClock(minute = 600): void {
  const RealDate = Date;
  const offset = israelInstant(israelYmd(), minute).getTime() - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [number]));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
}
