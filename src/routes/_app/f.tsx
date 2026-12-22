import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import {
  AppWindow,
  Boxes,
  Combine,
  Droplets,
  Factory,
  FileImage,
  FileStack,
  Flag,
  Layers,
  Magnet,
  Package,
  PackageOpen,
  Printer,
  Scissors,
  Slice,
  Sparkles,
  Sun,
  Truck,
  type LucideIcon,
} from "lucide-react";
import { Note, Shell } from "@/components/mes-ui";
import { jobFlow } from "@/lib/mes/api/flow";
import { heNum } from "@/lib/mes/catalog";
import { fmtDate, fmtTime } from "@/lib/mes/rules/dates";
import { spanText, type FlowHop, type FlowRun, type FlowStep, type FlowView } from "@/lib/mes/rules/flow";

/**
 * /f — מסלול הפקע (בעלים 29.10.2026): מה שה־QR בשלט המשטח (c=) ובתווית המיכל (b=) פותח, בדרך כלל במצלמה של טלפון.
 * למעלה הכרטיס (פקע, לקוח, מק״ט, כמות) ופס התחנות; מתחת — הדרך תחנה אחר תחנה: מכונה, עובדים, זמני כיוון ועבודה,
 * כמויות; בין תחנות — המשטח שיצא (מי, מתי, לאן). ההמשך שעוד לא נעשה — מקווקו. השרת: api/flow.ts.
 */
export const Route = createFileRoute("/_app/f")({
  validateSearch: (s: Record<string, unknown>): { c?: string; b?: string } => ({
    ...(typeof s.c === "string" || typeof s.c === "number" ? { c: String(s.c) } : {}),
    ...(typeof s.b === "string" ? { b: s.b } : {}),
  }),
  component: FlowPage,
});

const ICONS: Record<string, LucideIcon> = {
  prepress: FileImage,
  paper: FileStack,
  print: Printer,
  foil: Sparkles,
  uv: Sun,
  lam: Layers,
  windows: AppWindow,
  die: Scissors,
  cut: Slice,
  mount: Magnet,
  glue: Droplets,
  pack: Package,
  recv: PackageOpen,
  ship: Truck,
};

const iconOf = (centerId: string) => ICONS[centerId] ?? Factory;

/** "29.10 · 06:05–09:55" (ובתאריך אחר — גם התאריך של הסוף); השעות משמאל לימין */
const day = (iso: string) => fmtDate(iso).replace(/\.\d{4}$/, "");
function When({ from, to }: { from: string; to: string }) {
  if (!from) return null;
  const end = !to ? "" : day(to) === day(from) ? fmtTime(to) : `${fmtTime(to)} (${day(to)})`;
  return (
    <>
      {day(from)} · <bdi dir="ltr">{end ? `${fmtTime(from)}–${end}` : fmtTime(from)}</bdi>
    </>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : (parts[0] ?? "?").slice(0, 2);
}

function FlowPage() {
  const { c, b } = Route.useSearch();
  const [view, setView] = useState<FlowView | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setView(null);
    setError("");
    void jobFlow({ data: { code: c ?? "", box: b ?? "" } }).then((res) => (res.ok ? setView(res.data) : setError(res.error)));
  }, [c, b]);

  return (
    <Shell title="מסלול" backTo="/lookup">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 p-3 pb-10">
        <Note text={error} />
        {!view && !error ? <p className="p-6 text-center text-sm text-muted">טוען את המסלול…</p> : null}
        {view ? <FlowBody view={view} /> : null}
      </div>
    </Shell>
  );
}

function FlowBody({ view }: { view: FlowView }) {
  const steps = view.nodes.filter((n) => n.type === "step").map((n) => n.step);
  const runs = steps.flatMap((s) => s.runs);
  const people = [...new Set(runs.map((r) => r.operator).filter(Boolean))];
  const first = runs.map((r) => r.startedAt).filter(Boolean).sort()[0] ?? "";
  const last = runs.map((r) => r.finishedAt).filter(Boolean).sort().at(-1) ?? "";
  const myPallet = [...view.nodes].reverse().find((n) => n.type === "hop" && n.hop.kind === "pallet" && n.hop.toWoNo === view.woNo);
  const qty = view.kind === "pallet" && myPallet?.type === "hop" ? myPallet.hop.qty : view.qty;
  // הדגל "המשטח הזה" — אחרי התחנה האחרונה שכבר עבר (או שהוא בה); מה שאחריו — ההמשך, מקווקו
  const endAt = view.nodes.reduce((at, n, i) => (n.type === "hop" || n.step.status !== "pending" ? i : at), -1);
  const tag = view.kind === "box" ? `מיכל ${view.boxNo} מתוך ${view.boxCount}` : view.kind === "pallet" ? `משטח ${view.palletNo}` : "פקע";

  return (
    <>
      {/* הכרטיס: כחול כהה עם פס זהב — מה זה ושל מי */}
      <section className="overflow-hidden rounded-2xl bg-header text-card shadow-sm">
        <div className="h-1.5 bg-[linear-gradient(90deg,#c39540,#f2d47f,#c99b45)]" />
        <div className="grid gap-2 p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold tracking-wide text-[#f2d47f]">{tag}</span>
            <span className="text-xs text-white/60">{view.closedAt ? `נסגר ${fmtDate(view.closedAt)} ${fmtTime(view.closedAt)}` : ""}</span>
          </div>
          <p className="text-3xl font-black tracking-tight" dir="ltr" style={{ textAlign: "right" }}>
            {view.woNo}
          </p>
          <p className="text-lg font-bold leading-snug">{view.customer}</p>
          <p className="text-sm text-white/75">{[view.itemCode, view.description].filter(Boolean).join(" · ")}</p>
          {view.lot ? <p className="text-sm text-white/75">LOT · {view.lot}</p> : null}
        </div>
        <dl className="grid grid-cols-4 border-t border-white/10 text-center">
          <Stat k="כמות" v={heNum(qty)} />
          <Stat k="תחנות" v={String(steps.filter((s) => s.status !== "pending").length)} />
          <Stat k="עובדים" v={String(people.length)} />
          <Stat k="משך" v={spanText(first, last) || "—"} />
        </dl>
      </section>

      {/* פס התחנות: הדרך במבט אחד */}
      <nav aria-label="התחנות" className="-mx-3 overflow-x-auto px-3">
        <ol className="flex min-w-max items-center gap-1 py-1">
          {steps.map((s, i) => {
            const Icon = iconOf(s.centerId);
            return (
              <li key={`${s.woNo}-${i}`} className="flex items-center gap-1">
                {i > 0 ? <span className={`h-0.5 w-5 rounded ${s.status === "pending" ? "bg-line" : "bg-action"}`} /> : null}
                <span className="grid justify-items-center gap-1">
                  <span
                    className={`grid h-10 w-10 place-items-center rounded-full border-2 ${
                      s.status === "done" ? "border-action bg-action-tint text-action-ink" : s.status === "active" ? "border-run-ink bg-run text-run-ink" : "border-dashed border-line bg-card text-muted"
                    }`}
                  >
                    <Icon size={18} strokeWidth={1.8} aria-hidden />
                  </span>
                  <span className={`text-[11px] font-semibold ${s.status === "pending" ? "text-muted" : "text-title"}`}>{s.center}</span>
                </span>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* הדרך, תחנה אחר תחנה */}
      <ol className="relative grid gap-3">
        <span aria-hidden className="absolute bottom-6 top-6 w-0.5 bg-[linear-gradient(#d9ad4b,#e9ecf1)] [inset-inline-start:23px]" />
        {view.nodes.map((n, i) => (
          <Fragment key={i}>
            {n.type === "step" ? <StepNode step={n.step} /> : <HopNode hop={n.hop} />}
            {i === endAt ? <EndNode view={view} /> : null}
          </Fragment>
        ))}
        {endAt < 0 ? <EndNode view={view} /> : null}
      </ol>

      <Link to="/lookup" search={{ q: view.woNo }} className="text-center text-sm font-semibold text-action-ink">
        כל הפרטים בשאילתא
      </Link>
    </>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="grid gap-0.5 px-2 py-3 [&+&]:border-s [&+&]:border-white/10">
      <dt className="text-[11px] text-white/60">{k}</dt>
      <dd className="text-base font-bold">{v}</dd>
    </div>
  );
}

function Dot({ children, tone }: { children: React.ReactNode; tone: "done" | "active" | "pending" | "hop" | "end" }) {
  const cls = {
    done: "border-action bg-card text-action-ink",
    active: "border-run-ink bg-run text-run-ink",
    pending: "border-dashed border-line bg-paper text-muted",
    hop: "border-header bg-header text-[#f2d47f]",
    end: "border-action bg-action text-title",
  }[tone];
  return <span className={`relative z-10 grid h-12 w-12 shrink-0 place-items-center rounded-full border-2 ${cls}`}>{children}</span>;
}

function StepNode({ step }: { step: FlowStep }) {
  const Icon = iconOf(step.centerId);
  const machines = [...new Set(step.runs.map((r) => r.machine).filter(Boolean))];
  const good = step.runs.reduce((n, r) => n + r.good, 0);
  const scrap = step.runs.reduce((n, r) => n + r.scrap, 0);
  const pending = step.status === "pending";
  return (
    <li className="flex items-start gap-3">
      <Dot tone={step.status}>
        <Icon size={20} strokeWidth={1.8} aria-hidden />
      </Dot>
      <div className={`min-w-0 flex-1 rounded-xl border p-3 ${pending ? "border-dashed border-line bg-transparent" : "border-line bg-card"}`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={`text-base font-bold ${pending ? "text-muted" : "text-title"}`}>{step.center}</h3>
          {machines.map((m) => (
            <span key={m} className="rounded-full bg-wait px-2 py-0.5 text-xs font-semibold text-ink">
              {m}
            </span>
          ))}
          <span className="ms-auto text-xs font-semibold">
            {step.status === "active" ? <span className="text-run-ink">כאן עכשיו</span> : pending ? <span className="text-muted">בהמשך</span> : null}
          </span>
        </div>
        {step.runs.length ? (
          <ul className="mt-2 grid gap-2">
            {step.runs.map((r, i) => (
              <RunRow key={i} run={r} />
            ))}
          </ul>
        ) : step.status === "active" ? (
          <p className="mt-1 text-xs text-muted">ממתין להתחלה</p>
        ) : !pending ? (
          <p className="mt-1 text-xs text-muted">עברה בלי דיווח מכונה</p>
        ) : null}
        {good || scrap ? (
          <p className="mt-2 text-sm text-ink">
            <span className="font-bold text-title">{heNum(good)}</span> טובים{scrap ? <span className="text-late-ink"> · {heNum(scrap)} פסולים</span> : null}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function RunRow({ run }: { run: FlowRun }) {
  const setup = spanText(run.startedAt, run.setupDoneAt);
  const work = spanText(run.setupDoneAt || run.startedAt, run.finishedAt);
  const live = run.phase === "setup" || run.phase === "run";
  return (
    <li className="flex items-center gap-2.5 rounded-lg bg-paper px-2.5 py-2">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-header text-xs font-bold text-card" aria-hidden>
        {initials(run.operator || "?")}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-title">{run.operator || "עובד לא ידוע"}</p>
        <p className="text-xs text-muted">
          <When from={run.startedAt} to={run.finishedAt} />
        </p>
      </div>
      <div className="grid shrink-0 justify-items-end gap-0.5 text-xs">
        {setup ? <span className="rounded bg-setup px-1.5 py-0.5 font-semibold text-risk-ink">כיוון {setup}</span> : null}
        {live && !run.finishedAt ? (
          <span className="rounded bg-run px-1.5 py-0.5 font-semibold text-run-ink">{run.phase === "setup" ? "בכיוון עכשיו" : "בעבודה עכשיו"}</span>
        ) : work ? (
          <span className="rounded bg-run px-1.5 py-0.5 font-semibold text-run-ink">עבודה {work}</span>
        ) : null}
      </div>
    </li>
  );
}

function HopNode({ hop }: { hop: FlowHop }) {
  if (hop.kind === "combo") {
    return (
      <li className="flex items-center gap-3">
        <Dot tone="hop">
          <Combine size={20} strokeWidth={1.8} aria-hidden />
        </Dot>
        <p className="text-sm text-ink">
          נפרדה מהגיליון המשותף <bdi className="font-bold text-title">{hop.fromWoNo}</bdi>
        </p>
      </li>
    );
  }
  return (
    <li className="flex items-start gap-3">
      <Dot tone="hop">
        <Boxes size={20} strokeWidth={1.8} aria-hidden />
      </Dot>
      <div className="min-w-0 flex-1 rounded-xl border border-header/15 bg-[#eef1f6] p-3">
        <p className="text-sm font-bold text-title">
          משטח {hop.palletNo} · {heNum(hop.qty)} יח׳ <span className="font-normal text-muted">→ <bdi>{hop.toWoNo}</bdi></span>
        </p>
        <p className="mt-0.5 text-xs text-ink">
          {hop.from}
          {hop.machine ? ` (${hop.machine})` : ""} ← יצא אל {hop.to || "—"}
        </p>
        <p className="mt-0.5 text-xs text-muted">{[hop.by, hop.at ? `${fmtDate(hop.at)} ${fmtTime(hop.at)}` : ""].filter(Boolean).join(" · ")}</p>
      </div>
    </li>
  );
}

function EndNode({ view }: { view: FlowView }) {
  const text = view.kind === "box" ? "כאן נסגר המיכל הזה" : view.kind === "pallet" ? "המשטח הזה" : "הפקע הזו";
  return (
    <li className="flex items-center gap-3">
      <Dot tone="end">
        <Flag size={20} strokeWidth={2} aria-hidden />
      </Dot>
      <p className="text-sm font-bold text-title">{text}</p>
    </li>
  );
}
