/**
 * מסלול הפקע — תרשים זרימה בכרטיס הפקע בשאילתא (בעלים 16.11.2026, סקיצה 3).
 * קו אחד מלמעלה למטה: הזמנה (או כמה הזמנות שמתכנסות לאיחוד) ← פקע ← תחנות (כמות על כל חץ) ← הענפים: משטח / תת־פקע,
 * כל ענף עד התעודה והחתימה. ענפים שעומדים באותו מקום מקובצים (rules/job-flow groupBranches); איחוד משטחים — "⊕ אוחד מ".
 * במחשב הענפים בטורים, בטלפון כרטיס מתחת לכרטיס — אותו רכיב, בלי גלילה הצידה.
 * לחיצה על פקע אחרת פותחת את הכרטיס שלה; 🖨 מדפיס את שלט המשטח (אותו חלון כמו "הדפס שוב" בכרטיס).
 */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Printer } from "lucide-react";
import { jobFlow } from "@/lib/mes/api";
import { centerName, heNum } from "@/lib/mes/catalog";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { flowStamp, groupBranches, noteSigned, type BranchGroup, type FlowStation, type JobFlow } from "@/lib/mes/rules/job-flow";
import { useT } from "@/lib/i18n";

type Tone = "done" | "now" | "todo" | "signed" | "other";

const NODE: Record<Tone, string> = {
  done: "border-[#f1e3bd] bg-action-tint",
  now: "border-action border-[2.5px] bg-card",
  todo: "border-dashed border-[#c5cbd5] bg-card text-muted",
  signed: "border-run-ink/60 bg-run",
  other: "border-line bg-card",
};

const dt = flowStamp;
const day = (iso: string) => dt(iso).split(" ")[0] ?? "";
const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");

function Node({ tone, title, lines = [], tag, children, wide = false }: { tone: Tone; title: ReactNode; lines?: string[]; tag?: string; children?: ReactNode; wide?: boolean }) {
  return (
    <div className={`relative mx-auto w-full rounded-xl border px-3 py-2 text-center ${wide ? "max-w-xl" : "max-w-md"} ${NODE[tone]}`} data-flow-node>
      {tag ? <span className="absolute -top-2.5 end-3 rounded-full bg-action px-2 py-0.5 text-[11px] font-extrabold text-title">{tag}</span> : null}
      <div className={`text-[15px] font-bold ${tone === "signed" ? "text-run-ink" : tone === "todo" ? "text-muted" : "text-title"}`}>{title}</div>
      {lines.filter(Boolean).map((l, i) => (
        <div key={i} className={`text-[13px] ${i === 0 ? "text-ink" : "text-muted"}`}>
          <bdi>{l}</bdi>
        </div>
      ))}
      {children}
    </div>
  );
}

/** חץ למטה, עם הכמות שעברה */
function Arrow({ label, faint = false }: { label?: string; faint?: boolean }) {
  return (
    <div className="flex flex-col items-center" aria-hidden>
      <span className={`h-3 w-[3px] rounded ${faint ? "bg-[#c5cbd5]" : "bg-action-deep"}`} />
      {label ? <span className={`text-xs font-bold ${faint ? "text-muted" : "text-action-ink"}`}>{label}</span> : null}
      <span className={`h-2 w-[3px] rounded ${faint ? "bg-[#c5cbd5]" : "bg-action-deep"}`} />
      <svg viewBox="0 0 10 6" className={`h-2 w-3 ${faint ? "fill-[#c5cbd5]" : "fill-action-deep"}`}>
        <path d="M0 0 L10 0 L5 6 z" />
      </svg>
    </div>
  );
}

function stationTone(s: FlowStation): Tone {
  return s.status === "done" ? "done" : s.status === "active" ? "now" : "todo";
}

/**
 * התרשים המלא. נפתח בחלון מכרטיס הפקע בשאילתא (כפתור "מסלול הפקע"), כך שהכרטיס עצמו נשאר בגובה המסך (בעלים 2.11:
 * "מסך השאילתא כרגע חתוך"). כשחיפשו בן החלון נפתח לבד, והבן מסומן ונגלל לתצוגה.
 */
export function JobFlowView({ woId, onOpen, onSign, onClose }: { woId: string; onOpen: (id: string) => void; onSign: (woId: string, palletId: string) => void; onClose?: () => void }) {
  const { server, dir } = useT();
  const [flow, setFlow] = useState<JobFlow | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let live = true;
    setFlow(null);
    void jobFlow({ data: woId }).then((res) => {
      if (!live) return;
      if (res.ok) setFlow(res.data);
      else setError(server(res.error));
    });
    return () => {
      live = false;
    };
  }, [woId, server]);

  // הבן שחיפשו: הקבוצה שלו פתוחה ונגללת לתצוגה
  useEffect(() => {
    if (!flow?.focus) return;
    const g = groupBranches(flow.branches, flow.focus).find((x) => x.focus);
    if (g) setOpen((cur) => ({ ...cur, [g.key]: true }));
    requestAnimationFrame(() => document.querySelector("[data-flow-focus]")?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }, [flow]);

  const head = (summary: ReactNode) => (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
      <h3 className="shrink-0 text-lg font-extrabold text-title">מסלול הפקע</h3>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs font-bold" aria-label="המסלול בקצרה">
        {summary}
      </div>
      {onClose ? (
        <button type="button" onClick={onClose} className="inline-flex h-9 shrink-0 items-center rounded-lg border border-line px-3 text-sm font-semibold text-action-ink hover:bg-action-tint">
          סגור
        </button>
      ) : null}
    </div>
  );
  if (error)
    return (
      <section className="rounded-xl border border-line bg-card" aria-label="מסלול הפקע">
        {head(null)}
        <p className="px-4 py-3 text-sm text-hold-ink">{error}</p>
      </section>
    );
  if (!flow)
    return (
      <section className="rounded-xl border border-line bg-card" aria-label="מסלול הפקע" aria-busy>
        {head(null)}
        <div className="m-4 h-40 animate-pulse rounded-xl bg-wait" />
      </section>
    );

  const { main, combo, orders, stations, totals } = flow;
  const groups = groupBranches(flow.branches, flow.focus);
  const shared = stations.filter((s) => s.shared);
  // אחרי שלב הפיצול הענפים ממשיכים במסלול שלהם: הפקע הראשית מוצגת עד שם (מה שנשאר בה — בשורה מעל הענפים)
  const ownAll = stations.filter((s) => !s.shared);
  const cut = flow.branches.length && main.splitAt ? ownAll.findIndex((s) => s.centerId === main.splitAt) : -1;
  const own = cut >= 0 ? ownAll.slice(0, cut + 1) : ownAll;
  const unitWord = (u: FlowStation["unit"]) => (u === "sheets" ? "גיל׳" : "יח׳");
  const siblings = combo && !main.isCombo ? combo.parts.filter((p) => !p.mine) : [];
  const Chevron = dir === "rtl" ? ChevronLeft : ChevronRight;

  /** תחנה, עם חץ שעליו מה שיצא מהתחנה שלפניה */
  const stationNode = (s: FlowStation, i: number, list: FlowStation[]) => {
    const prev = i > 0 ? list[i - 1] : null;
    return (
      <div key={`${s.centerId}-${i}-${s.shared}`} className="contents">
        <Arrow label={prev && prev.good ? `${heNum(prev.good)} ${unitWord(prev.unit)}` : undefined} faint={s.status === "pending"} />
        <Node
          tone={stationTone(s)}
          tag={s.status === "active" ? "עכשיו" : undefined}
          title={join(centerName(s.centerId), s.machine, s.shared && "משותף")}
          lines={[
            s.good || s.scrap
              ? join(`${heNum(s.good)} ${unitWord(s.unit)}`, s.scrap > 0 && `פחת ${heNum(s.scrap)}`, s.status === "done" && `✓ ${day(s.doneAt)}`)
              : s.status === "pending"
                ? "עוד לא"
                : "",
            "",
          ]}
        />
      </div>
    );
  };

  // השורה הקצרה בראש החלון: הזמנה ← פקע ← איפה עכשיו ← המשטחים
  const step = (text: string, tone: "done" | "now" | "signed") => (
    <span className={`shrink-0 rounded-md px-1.5 py-0.5 ${tone === "now" ? "bg-card text-title ring-2 ring-action" : tone === "signed" ? "bg-run text-run-ink" : "bg-action-tint text-action-ink"}`}>
      <bdi>{text}</bdi>
    </span>
  );
  const arrow = <span className="shrink-0 text-action-deep">{dir === "rtl" ? "←" : "→"}</span>;
  const signedCount = flow.branches.filter((b) => noteSigned(b.note)).length;
  const nowAt = main.station || own.find((s) => s.status === "active")?.centerId || "";
  const summary = (
    <>
      {step(orders.length > 1 ? `${orders.length} הזמנות` : `הזמנה ${orders[0]?.orderCode || orders[0]?.orderNo || ""}`, "done")}
      {combo ? (
        <>
          {arrow}
          {step(`איחוד ${combo.combCode || combo.woNo}`, "done")}
        </>
      ) : null}
      {arrow}
      {step(`פקע ${main.woNo}`, "done")}
      {nowAt ? (
        <>
          {arrow}
          {step(`${centerName(nowAt)} · עכשיו`, "now")}
        </>
      ) : null}
      {flow.branches.length ? (
        <>
          {arrow}
          {step(`${flow.branches.length} משטחים`, "done")}
          {signedCount ? step(`${signedCount} נחתמו`, "signed") : null}
        </>
      ) : null}
    </>
  );

  return (
    <section className="@container rounded-xl border border-line bg-card" aria-label="מסלול הפקע">
      {head(summary)}
      <>
        <div className="flex flex-wrap items-center gap-2 px-4 py-2">
          <div className="flex flex-wrap gap-1.5 text-xs font-bold" aria-label="סיכום">
            <span className="rounded-full bg-wait px-2 py-1">הוזמן {heNum(totals.ordered)}</span>
            {totals.produced ? <span className="rounded-full bg-wait px-2 py-1">יוצר {heNum(totals.produced)}</span> : null}
            {totals.inPallets ? <span className="rounded-full bg-action-tint px-2 py-1 text-action-ink">במשטחים {heNum(totals.inPallets)}</span> : null}
            {totals.inNotes ? <span className="rounded-full bg-wait px-2 py-1">בתעודות {heNum(totals.inNotes)}</span> : null}
            {totals.signed ? <span className="rounded-full bg-run px-2 py-1 text-run-ink">נחתם {heNum(totals.signed)}</span> : null}
            <span className="rounded-full bg-wait px-2 py-1">נשאר לספק {heNum(totals.left)}</span>
          </div>
        </div>

        <div className="grid gap-0 px-3 py-4" data-flow>
          {/* ההזמנות: אחת, או כמה שמתכנסות לאיחוד */}
          <div className={`grid gap-2 ${orders.length > 1 ? "grid-cols-1 @md:grid-cols-2 @3xl:grid-cols-3" : ""}`}>
            {orders.map((o) => (
              <Node
                key={o.id}
                tone={o.mine || orders.length === 1 ? "done" : "other"}
                title={`📄 הזמנה ${o.orderCode || o.orderNo}`}
                lines={[
                  join(o.customer, o.orderNo && o.orderCode ? (/^PO/i.test(o.orderNo) ? o.orderNo : `PO ${o.orderNo}`) : "", `${heNum(o.qty)} יח׳`, o.ups ? `×${o.ups} בגיליון` : ""),
                  join(o.at && `נפתחה ${dt(o.at)}`, o.by),
                ]}
              />
            ))}
          </div>

          {combo ? (
            <>
              <Arrow label={orders.length > 1 ? "מתאחדים" : undefined} />
              <Node
                tone={main.isCombo ? (main.status === "released" ? "now" : "done") : "done"}
                wide
                title={`⧉ איחוד ${combo.combCode || combo.woNo} · גיליון של ${combo.parts.reduce((n, p) => n + p.ups, 0)}`}
                lines={[join(combo.combCode && combo.woNo, `${heNum(combo.sheets)} גיל׳`), join(combo.at && `אוחד ${dt(combo.at)}`, combo.by, combo.releasedAt && `שוחרר ${dt(combo.releasedAt)}`)]}
              >
                <div className="mt-1.5 flex flex-wrap justify-center gap-1.5">
                  {combo.parts.map((p) =>
                    p.mine ? (
                      <span key={p.id || p.woNo} className="rounded-full border border-action bg-action-tint px-2 py-0.5 text-xs font-bold text-action-ink">
                        {p.woNo} ×{p.ups} · שלך
                      </span>
                    ) : (
                      <button
                        key={p.id || p.woNo}
                        type="button"
                        disabled={!p.id}
                        onClick={() => onOpen(p.id)}
                        className="rounded-full border border-line bg-card px-2 py-0.5 text-xs font-bold text-title hover:border-action"
                      >
                        {p.woNo || p.orderCode} ×{p.ups}
                      </button>
                    ),
                  )}
                </div>
              </Node>
              {shared.map((s, i) => stationNode(s, i, shared))}
            </>
          ) : null}

          {!main.isCombo ? (
            <>
              {combo ? (
                <>
                  <Arrow label="נפרדים · ממשיכה לבד" />
                  {siblings.length ? (
                    <div className="mx-auto mb-2 flex max-w-xl flex-wrap justify-center gap-1.5" aria-label="אחיות באיחוד">
                      {siblings.map((p) => (
                        <button
                          key={p.id || p.woNo}
                          type="button"
                          disabled={!p.id}
                          onClick={() => onOpen(p.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-line bg-card px-2 py-1 text-xs text-ink hover:border-action"
                        >
                          <Chevron className="size-3.5 text-muted" aria-hidden />
                          <span className="font-bold text-title">{p.woNo}</span> · {p.station ? centerName(p.station) : p.status === "done" ? "נסגרה" : "ממתינה"}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : (
                <Arrow />
              )}
              <Node tone="done" title={`🧾 פקע ${main.woNo}`} lines={[join(main.at && `נפתחה ${dt(main.at)}`, main.by), join(main.releasedAt && `שוחררה ${dt(main.releasedAt)}`, main.releasedBy)]} />
            </>
          ) : null}

          {own.map((s, i) => stationNode(s, i, own))}

          {/* האיחוד עצמו: הבנים יוצאים לבד אחרי השטאנץ */}
          {main.isCombo && combo ? (
            <>
              <Arrow label="נפרדים לבנים" />
              <div className="grid gap-2 @md:grid-cols-2 @3xl:grid-cols-3">
                {combo.parts.map((p) => (
                  <button key={p.id || p.woNo} type="button" disabled={!p.id} onClick={() => onOpen(p.id)} className={`rounded-xl border px-3 py-2 text-center hover:border-action ${NODE.other}`}>
                    <div className="text-[15px] font-bold text-title">{p.woNo || p.orderCode}</div>
                    <div className="text-[13px] text-muted">{join(`${heNum(p.qty)} יח׳`, p.station ? centerName(p.station) : p.status === "done" ? "נסגרה" : "ממתינה לפיצול")}</div>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {/* הענפים */}
          {groups.length ? (
            <>
              <Arrow label={`התפצל ל־${groups.reduce((n, g) => n + g.branches.length, 0)} משטחים`} />
              {main.qty > 0 && main.station ? (
                <p className="mx-auto mb-2 rounded-full border border-dashed border-[#c5cbd5] px-3 py-1 text-xs text-muted">
                  נשארו {heNum(main.qty)} ב{centerName(main.station)} · עוד לא יצאו במשטחים
                </p>
              ) : null}
              <div className="grid items-start gap-2 @md:grid-cols-2 @4xl:grid-cols-3" aria-label="ענפים">
                {groups.map((g) => (
                  <BranchCard
                    key={g.key}
                    group={g}
                    focus={flow.focus}
                    open={Boolean(open[g.key])}
                    onToggle={() => setOpen((cur) => ({ ...cur, [g.key]: !cur[g.key] }))}
                    onOpen={onOpen}
                    onSign={onSign}
                  />
                ))}
              </div>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line bg-paper px-4 py-2 text-xs text-muted" aria-hidden>
          <span>
            <i className={`me-1 inline-block h-3 w-5 rounded border align-middle ${NODE.done}`} />
            בוצע
          </span>
          <span>
            <i className={`me-1 inline-block h-3 w-5 rounded border align-middle ${NODE.now}`} />
            עכשיו
          </span>
          <span>
            <i className={`me-1 inline-block h-3 w-5 rounded border align-middle ${NODE.todo}`} />
            עוד לא
          </span>
          <span>
            <i className={`me-1 inline-block h-3 w-5 rounded border align-middle ${NODE.signed}`} />
            נחתם
          </span>
          <span>⧉ איחוד פקעות · ⊕ איחוד משטחים · 🖨 שלט משטח</span>
        </div>
      </>
    </section>
  );
}

/** ענף (או קבוצת ענפים באותו מקום): המסלול שלו בשורה — תחנה ← מחסן ← תעודה ← חתימה */
function BranchCard({
  group,
  focus,
  open,
  onToggle,
  onOpen,
  onSign,
}: {
  group: BranchGroup;
  focus: string;
  open: boolean;
  onToggle: () => void;
  onOpen: (id: string) => void;
  onSign: (woId: string, palletId: string) => void;
}) {
  const { dir } = useT();
  const first = group.branches[0]!;
  const many = group.branches.length > 1;
  const place = group.place;
  const note = first.note;
  const signed = noteSigned(note);
  const atShip = place.center === "ship";
  const steps: { text: string; tone: Tone }[] = [
    { text: place.kind === "station" && !atShip ? centerName(place.center) : "ייצור", tone: place.kind === "station" && !atShip ? "now" : "done" },
    { text: "מחסן", tone: atShip ? "now" : place.kind === "station" ? "todo" : "done" },
    { text: note ? docLabel(note.docNo) : "תעודה", tone: !note ? "todo" : note.status === "draft" ? "now" : "done" },
    { text: signed ? `✓ ${day(note!.signedAt)}` : "חתימה", tone: signed ? "signed" : note && note.status !== "draft" ? "now" : "todo" },
  ];
  const chip: Record<string, string> = {
    done: "bg-action-tint text-action-ink",
    now: "bg-card text-title ring-2 ring-action",
    todo: "border border-dashed border-[#c5cbd5] text-muted",
    signed: "bg-run text-run-ink",
    other: "",
  };
  const Toggle = open ? ChevronDown : dir === "rtl" ? ChevronLeft : ChevronRight;
  const title =
    place.kind === "signed"
      ? "נחתמה"
      : place.kind === "note"
        ? "בתעודה"
        : place.kind === "draft"
          ? "בטיוטה"
          : place.kind === "done"
            ? "נסגרה"
            : atShip
              ? "ממתין למשלוח"
              : `ב${centerName(place.center)}`;
  return (
    <article
      className={`rounded-xl border bg-card ${group.focus ? "border-action border-2" : signed ? "border-run-ink/50" : "border-line"}`}
      aria-label={group.label}
      {...(group.focus ? { "data-flow-focus": "" } : {})}
    >
      <div className="flex items-center gap-2 px-3 pt-2">
        {many ? (
          <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 items-center gap-1 text-start">
            <Toggle className="size-4 shrink-0 text-muted" aria-hidden />
            <span className="truncate font-extrabold text-action-ink">{group.label}</span>
          </button>
        ) : (
          <button type="button" onClick={() => onOpen(first.id)} className="truncate font-extrabold text-action-ink hover:underline">
            {first.mergedFrom.length ? "⊕ " : "▤ "}
            {first.woNo}
          </button>
        )}
        <span className="text-sm text-ink tabular-nums">
          {many ? `${group.branches.length} × ` : ""}
          {many ? heNum(Math.round(group.qty / group.branches.length)) : heNum(first.qty)}
        </span>
        <span className={`ms-auto rounded-full px-2 py-0.5 text-xs font-bold ${signed ? "bg-run text-run-ink" : "bg-action-tint text-action-ink"}`}>{title}</span>
        {!many && first.palletId ? (
          <button
            type="button"
            aria-label={`הדפסת שלט ${first.woNo}`}
            title="הדפסת שלט משטח"
            onClick={() => onSign(first.sourceId, first.palletId)}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-paper hover:text-title"
          >
            <Printer className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {group.focus && many ? <p className="px-3 text-xs font-bold text-action-ink">כולל {focus} שחיפשת</p> : null}
      {first.mergedFrom.length ? <p className="px-3 text-xs text-muted">אוחד מ: {first.mergedFrom.map((m) => `${m.woNo} (${heNum(m.qty)})`).join(", ")}</p> : null}
      <ol className="flex flex-wrap items-center gap-1 px-3 py-2 text-[11.5px] font-bold" aria-label="המסלול של הענף">
        {steps.map((s, i) => (
          <li key={i} className="flex items-center gap-1">
            {i > 0 ? (
              <span className="text-action-deep" aria-hidden>
                {dir === "rtl" ? "←" : "→"}
              </span>
            ) : null}
            <span className={`rounded-md px-1.5 py-0.5 ${chip[s.tone]}`}>
              <bdi>{s.text}</bdi>
            </span>
          </li>
        ))}
      </ol>
      {note && !many ? (
        <p className="px-3 pb-2 text-xs text-muted">
          {join(note.issuedAt && `הופקה ${dt(note.issuedAt)}`, note.issuedBy, signed && note.signer && `נחתמה ע״י ${note.signer}`, signed && note.signedAt && dt(note.signedAt))}
        </p>
      ) : null}
      {many && open ? (
        <div className="flex flex-wrap gap-1.5 border-t border-line px-3 py-2">
          {group.branches.map((b) => (
            <span key={b.id} className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-0.5 text-xs ${b.woNo === focus ? "border-action bg-action text-title" : "border-line"}`}>
              <button type="button" onClick={() => onOpen(b.id)} className="font-bold hover:underline">
                {b.woNo.slice(b.woNo.lastIndexOf("/"))}
                {b.woNo === focus ? " · חיפשת" : ""}
              </button>
              <span className="text-muted tabular-nums">{heNum(b.qty)}</span>
              {b.palletId ? (
                <button type="button" aria-label={`הדפסת שלט ${b.woNo}`} title="הדפסת שלט משטח" onClick={() => onSign(b.sourceId, b.palletId)} className="text-muted hover:text-title">
                  <Printer className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </article>
  );
}
