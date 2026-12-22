/**
 * The owner's order search (approved design "הזמנה אחת, שני יעדים", the owner 4.12 via the CTO, screen S02 · S22): one row per part of an order —
 * its state, where it is, which report says so, and when. A truck's GPS is a separate line marked "לא הוכחת מסירה": it is where the truck is,
 * never proof that the goods arrived. Pure: the facts come from order-trace.server.ts (movements' pallets, pallet_loads, delivery_events,
 * deliveries.pod_*); the words are t() keys with their values, so the screen translates.
 */
import { podKind, type PodKind } from "./pallet-state";
import { readinessText, type Readiness } from "./plan-vs-scan";
import { claimWhen } from "./ship-claim";
import { ymdShort } from "./dates";

export type Report = { center: string; by: string; at: string };
export type LoadScan = { count: number; by: string; at: string };
export type Gps = { truck: string; at: string; lat: number; lng: number };

export type TraceNote = {
  kind: "note";
  docNo: string;
  status: "draft" | "issued" | "shipped";
  method: "delivery" | "pickup";
  truck: string;
  day: string;
  pallets: number;
  load: LoadScan | null;
  issuedBy: string;
  issuedAt: string;
  createdAt: string;
  podMethod: string;
  podName: string;
  signedAt: string;
  gps: Gps | null;
};
export type TracePlan = { kind: "plan"; part: number; truck: string; day: string; /** the part's method (0335): pickup waits at the plant */ method?: "delivery" | "pickup"; ready: Readiness; load: LoadScan | null; planned: number; report: Report | null; gps: Gps | null };
/** what of the job is in no note and no planned part: pallets waiting, or nothing yet (still in production) */
export type TraceRest = { kind: "rest"; waiting: number; report: Report | null };
export type TracePart = TraceNote | TracePlan | TraceRest;

export type Words = { key: string; vars: Record<string, string | number> };
export type TraceTone = "done" | "gold" | "risk" | "idle";
export type TraceRow = {
  /** "חלק א׳" style label: note number, part number, or the rest */
  title: Words;
  state: Words;
  tone: TraceTone;
  where: Words;
  /** the report that says so ("חתימה בטלפון המחסן", "דיווח תחנת הדבקה", "סריקת העמסה"), and who */
  source: Words | null;
  who: string;
  /** the report's time, as the screen shows it ("09:20" today, "03.12 09:20" another day) */
  at: string;
  /** the truck's last GPS point, never proof of delivery */
  gps: Words | null;
};

const SIGN_KEY: Record<PodKind, string> = {
  signature: "ot.src.signature",
  warehouse: "ot.src.warehouse",
  paper: "ot.src.paper",
  manager: "ot.src.manager",
  accounting: "ot.src.accounting",
  "": "ot.src.delivered",
};

const gpsWords = (g: Gps | null, now: Date): Words | null => (g ? { key: "ot.gps", vars: { truck: g.truck, at: claimWhen(g.at, now) } } : null);
const whereTruck = (truck: string, day: string): Words => (truck ? { key: "ot.where.truck", vars: { truck, day: day ? `${ymdShort(day)}` : "" } } : { key: "ot.where.noTruck", vars: {} });
const reportWords = (r: Report | null): Words | null => (r ? { key: "ot.src.report", vars: { center: r.center } } : null);

export function traceRow(p: TracePart, now = new Date()): TraceRow {
  if (p.kind === "note") {
    const title = { key: "ot.note", vars: { doc: p.docNo } };
    if (p.status === "shipped") {
      const kind = podKind(p.podMethod);
      return {
        title,
        state: { key: "ot.st.delivered", vars: {} },
        tone: "done",
        where: p.method === "pickup" ? { key: "ot.where.pickedUp", vars: {} } : whereTruck(p.truck, p.day),
        source: { key: SIGN_KEY[kind], vars: {} },
        who: p.podName,
        at: claimWhen(p.signedAt, now),
        gps: null,
      };
    }
    if (p.status === "issued" && p.load && p.load.count > 0) {
      return {
        title,
        state: { key: "ot.st.onTruck", vars: {} },
        tone: "gold",
        where: { key: "ot.where.loaded", vars: { truck: p.truck, n: p.load.count, m: p.pallets } },
        source: { key: "ot.src.load", vars: {} },
        who: p.load.by,
        at: claimWhen(p.load.at, now),
        gps: gpsWords(p.gps, now),
      };
    }
    const issued = p.status === "issued";
    return {
      title,
      state: { key: issued ? "ot.st.issued" : "ot.st.draft", vars: {} },
      tone: issued ? "gold" : "idle",
      where: p.method === "pickup" ? { key: "ot.where.pickup", vars: {} } : whereTruck(p.truck, p.day),
      source: { key: issued ? "ot.src.issue" : "ot.src.draft", vars: {} },
      who: p.issuedBy,
      at: claimWhen(issued ? p.issuedAt : p.createdAt, now),
      gps: issued ? gpsWords(p.gps, now) : null,
    };
  }
  if (p.kind === "plan") {
    const title = { key: "ot.part", vars: { n: p.part } };
    if (p.load && p.load.count > 0) {
      return {
        title,
        state: { key: "ot.st.onTruck", vars: {} },
        tone: "gold",
        where: { key: "ot.where.loaded", vars: { truck: p.truck, n: p.load.count, m: p.planned } },
        source: { key: "ot.src.load", vars: {} },
        who: p.load.by,
        at: claimWhen(p.load.at, now),
        gps: gpsWords(p.gps, now),
      };
    }
    const r = readinessText(p.ready);
    return {
      title,
      state: { key: r.key, vars: r.vars },
      tone: r.key === "rd.ready" ? "done" : "risk",
      where: p.method === "pickup" ? { key: "ot.where.pickup", vars: {} } : whereTruck(p.truck, p.day),
      source: reportWords(p.report),
      who: p.report?.by ?? "",
      at: claimWhen(p.report?.at ?? "", now),
      gps: null,
    };
  }
  return {
    title: { key: "ot.rest", vars: {} },
    state: p.waiting > 0 ? { key: "rd.ready", vars: { ready: p.waiting, left: 0 } } : { key: "rd.none", vars: { ready: 0, left: 0 } },
    tone: p.waiting > 0 ? "done" : "risk",
    where: p.waiting > 0 ? { key: "ot.where.shelf", vars: { n: p.waiting } } : { key: "ot.where.production", vars: {} },
    source: reportWords(p.report),
    who: p.report?.by ?? "",
    at: claimWhen(p.report?.at ?? "", now),
    gps: null,
  };
}

/** the row's one line, as the design writes it: "נמסר · חתימה בטלפון המחסן · 09:20" (translated words in, joined with " · ") */
export const traceLine = (row: TraceRow, t: (key: string, vars?: Record<string, string | number>) => string): string =>
  [t(row.state.key, row.state.vars), row.source ? t(row.source.key, row.source.vars) : "", row.at].filter(Boolean).join(" · ");
