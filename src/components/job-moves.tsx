/**
 * תנועות של פקע: רשימה כרונולוגית (החדשה למעלה), שורה לתנועה (בעלים 1.11.2026: "כל תנועה תופסת הרבה מקום — יותר מידע,
 * מצומצם, מסודר ואלגנטי"): מתי, מה קרה, תחנה קודמת → נוכחית, כמות ביחידה שלה (גל׳ עד השטאנץ — rules/move-row.ts), מי.
 * ביטול: רק צעד אחד אחורה (התנועה האחרונה). סמל מעומעם בתנועה חסומה: לחיצה מציגה למה. דיאלוג הביטול מראה מה יבוטל,
 * לאן הפקע חוזרת, מה יקרה לבנים, אזהרות — וסיבה חובה. "הדפס שוב" לתוויות מיכל ולשילוט משטח.
 */
import { AlertTriangle, ArrowLeft, ArrowRight, Printer, RotateCcw, X } from "lucide-react";
import { Fragment, useEffect, useId, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { cancelSplit, previewCancelSplit, previewUndo, previewUnmerge, undoMovement, unmergePallet, type CardMove, type SplitPreview, type UndoPreview, type UndoStep } from "@/lib/mes/api";
import { isMachineStatus } from "@/lib/mes/rules/undo";
import { heNum, WO_STATUS } from "@/lib/mes/catalog";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";

export function plantTime(raw: string): string {
  return fmtDateTime(raw);
}

/** טקסט של תנועה לתצוגה: הנוסח המלא מהספר, ואם אין — כל חלק לבד ("מכונה 1 · הדפסה"). מה שלא בספר (שם מכונה, עובד) נשאר כמו שהוזן */
export function moveText(server: (text: string) => string, text: string): string {
  const whole = server(text);
  return whole !== text ? whole : text.split(" · ").map(server).join(" · ");
}

/** העמודות: מתי · פעולה · תחנה · כמות · מי, ועמודת כפתורים כשיש. רוחב קבוע — השורות מיושרות זו מתחת לזו */
const COLS = "sm:grid-cols-[7rem_minmax(0,1fr)_11rem_5.5rem_5.5rem]";
const COLS_ACTIONS = "sm:grid-cols-[7rem_minmax(0,1fr)_11rem_5.5rem_5.5rem_6rem]";
/** מהישנה מתבטלת רק העברה בין תחנות. שאר התיעוד לא: הכותרת של הקבוצה אומרת את זה פעם אחת, ואין כפתור בכל שורה */
const canEverUndo = (m: CardMove) => !isMachineStatus(m.kind) && (m.kind !== "legacy" || m.what === "העברה");
const whyNot = (m: CardMove, manager: boolean) => (manager && !m.undone && !m.canUndo && canEverUndo(m) ? m.blocked : "");

export function MovementsDialog({
  woNo,
  moves,
  manager,
  onClose,
  onUndone,
  onReprint,
}: {
  woNo: string;
  moves: CardMove[];
  manager: boolean;
  onClose: () => void;
  onUndone: (text: string) => void;
  onReprint: (move: CardMove) => void;
}) {
  const { t, move: moveLabel } = useT();
  const [undoFor, setUndoFor] = useState<CardMove | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !undoFor) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, undoFor]);
  const actions = moves.some((m) => (m.reprint && !m.undone) || (manager && !m.undone && m.canUndo) || whyNot(m, manager));
  const cols = actions ? COLS_ACTIONS : COLS;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-ink/40 p-3 sm:items-center" role="presentation" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("mv.label", { no: woNo })}
        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-2 border-b border-line bg-card px-4 py-1.5 text-title">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {t("mv.label", { no: woNo })}
            <span className="rounded-full bg-wait px-2 text-xs font-semibold text-muted">{moves.length}</span>
          </h2>
          <button type="button" aria-label={t("common.closeIcon")} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-paper hover:text-title" onClick={onClose}>
            <X className="size-5" />
          </button>
        </header>
        <div className="overflow-auto">
          {manager && moves.some(canEverUndo) ? <p className="px-4 pt-2 pb-1 text-xs text-muted">{t("mv.undoHint")}</p> : null}
          {moves.length === 0 ? (
            <p className="p-4 text-sm text-muted">{t("mv.none")}</p>
          ) : (
            <>
              <div aria-hidden className={`sticky top-0 z-10 hidden gap-x-3 border-b border-line bg-card px-4 py-1 text-xs font-semibold text-muted sm:grid ${cols}`}>
                <span>{t("mv.colWhen")}</span>
                <span>{t("mv.colWhat")}</span>
                <span>{t("mv.colStation")}</span>
                <span className="text-end">{t("mv.colQty")}</span>
                <span>{t("mv.colWho")}</span>
              </div>
              <ol className="divide-y divide-line">
                {moves.map((m, i) => (
                  <Fragment key={m.id}>
                    {m.kind === "legacy" && moves[i - 1]?.kind !== "legacy" ? (
                      <li className="bg-paper px-4 py-1 text-xs text-muted">
                        <span className="font-semibold">{moveLabel("legacy", m.label)}</span>
                        {manager ? ` · ${t("mv.legacyNote")}` : null}
                      </li>
                    ) : null}
                    <MoveRow m={m} cols={cols} actions={actions} manager={manager} onUndo={() => setUndoFor(m)} onReprint={() => onReprint(m)} />
                  </Fragment>
                ))}
              </ol>
            </>
          )}
        </div>
      </section>
      {undoFor ? (
        <UndoDialog
          move={undoFor}
          onClose={() => setUndoFor(null)}
          onDone={(text) => {
            setUndoFor(null);
            onUndone(text);
          }}
        />
      ) : null}
    </div>
  );
}

/** שורה: במחשב — עמודות; בטלפון — מה קרה וכמה, ומתחת מתי, מי ובאיזו תחנה */
function MoveRow({ m, cols, actions, manager, onUndo, onReprint }: { m: CardMove; cols: string; actions: boolean; manager: boolean; onUndo: () => void; onReprint: () => void }) {
  const { t, center: centerLabel, move: moveLabel, server, dir } = useT();
  const [showWhy, setShowWhy] = useState(false);
  // what של תנועה מהישנה נשאר בעברית (canEverUndo משווה אליו); מתורגם רק כאן, בתצוגה
  const title = m.kind === "legacy" ? server(m.what) : [moveLabel(m.kind, m.label), m.what].filter(Boolean).join(" ");
  const amount = m.qty ? heNum(m.qty) : m.qtyDelta ? `${m.qtyDelta > 0 ? "+" : "−"}${heNum(Math.abs(m.qtyDelta))}` : "";
  const tone = m.qty || !m.qtyDelta ? "text-title" : m.qtyDelta > 0 ? "text-run-ink" : "text-hold-ink";
  const why = server(whyNot(m, manager));
  const moved = Boolean(m.stationTo && m.stationTo !== m.stationFrom);
  const stations = m.stationFrom || m.stationTo;
  const buttons = (m.reprint && !m.undone) || (manager && !m.undone && m.canUndo) || why;
  return (
    <li className={`grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 px-4 py-1.5 ${cols} ${m.undone ? "text-muted" : m.kind === "undo" ? "bg-hold/40" : ""}`}>
      <div className="col-start-1 row-start-1 min-w-0 text-sm sm:col-start-2">
        <span className={m.undone ? "line-through" : ""}>
          <span className="font-semibold text-title">{title}</span>
          {m.detail ? <span className="ms-1.5">{moveText(server, m.detail)}</span> : null}
        </span>
        {m.fromParent ? <span className="ms-1.5 rounded bg-wait px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap">{t("mv.fromCombo", { no: m.fromParent })}</span> : null}
        {m.undone ? (
          <p className="text-xs">
            {t("mv.undone")}
            {m.undoneBy ? t("mv.undoneBy", { name: m.undoneBy }) : ""} · {plantTime(m.undoneAt)}
          </p>
        ) : null}
      </div>
      <div className={`col-start-2 row-start-1 text-end text-sm font-semibold whitespace-nowrap sm:col-start-4 ${tone}`}>
        {amount ? (
          <>
            <bdi dir="ltr">{amount}</bdi> <span className="text-xs font-normal text-muted">{t(m.unit === "sheets" ? "queue.sheetsShort" : "queue.unitsShort")}</span>
          </>
        ) : null}
      </div>
      {/* בטלפון שורה אחת מתחת; במחשב כל אחד בעמודה שלו */}
      <div className={`col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted sm:contents sm:text-[13px] ${buttons ? "" : "col-span-2"}`}>
        <span className="tabular-nums sm:col-start-1 sm:row-start-1">{plantTime(m.at)}</span>
        {stations ? <span className="sm:hidden">·</span> : null}
        <span className="inline-flex flex-wrap items-center gap-x-1 sm:col-start-3 sm:row-start-1">
          {m.stationFrom ? centerLabel(m.stationFrom) : null}
          {moved && m.stationFrom ? dir === "rtl" ? <ArrowLeft className="size-3 shrink-0" aria-label={t("mv.to")} /> : <ArrowRight className="size-3 shrink-0" aria-label={t("mv.to")} /> : null}
          {moved ? centerLabel(m.stationTo) : null}
        </span>
        {m.actor ? <span className="sm:hidden">·</span> : null}
        <span className="truncate sm:col-start-5 sm:row-start-1" title={m.actor}>
          {m.actor}
        </span>
      </div>
      {actions && buttons ? (
        <div className="col-start-2 row-start-2 flex items-center justify-end gap-1 self-center sm:col-start-6 sm:row-start-1">
          {m.reprint && !m.undone ? (
            <button type="button" onClick={onReprint} aria-label={t("mv.reprint")} title={t("mv.reprint")} className="-my-1 grid size-8 place-items-center rounded-md text-muted hover:bg-paper hover:text-title">
              <Printer className="size-4" />
            </button>
          ) : null}
          {manager && !m.undone && m.canUndo ? (
            <button type="button" onClick={onUndo} aria-label={t("mv.undo")} title={t("mv.undo")} className="-my-1 inline-flex h-8 items-center gap-1 rounded-md border border-hold-ink/40 px-2 text-[13px] font-semibold text-hold-ink hover:bg-hold">
              <RotateCcw className="size-3.5" />
              {t("mv.undoShort")}
            </button>
          ) : why ? (
            <button type="button" onClick={() => setShowWhy((v) => !v)} aria-label={t("mv.whyNoUndo")} aria-expanded={showWhy} title={why} className="-my-1 grid size-8 place-items-center rounded-md text-muted/50 hover:bg-paper hover:text-muted">
              <RotateCcw className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      {showWhy ? <p className="col-span-full pt-0.5 text-xs text-muted">{why}</p> : null}
    </li>
  );
}

/**
 * חלון הביטול. חסום, ויש מה לבטל קודם (בעלים 15.11, 192891: "צריך לתת אפשרויות ביטול של מה שצריך לפקע המדוברת"):
 * רשימת הביטולים לפי הסדר, גם בפקעות אחרות, והראשונה נפתחת כאן בחלון משלה. אחרי כל ביטול החלון בודק שוב.
 */
function UndoDialog({ move, unmergeWo, onClose, onDone }: { move: Pick<CardMove, "id" | "kind" | "label">; unmergeWo?: string; onClose: () => void; onDone: (text: string) => void }) {
  const { t, center, move: moveLabel, server } = useT();
  const station = (id: string) => (id ? center(id) : "—");
  const statusText = (status: string) => (WO_STATUS[status] ? t(`wo.${status}` as "wo.draft") : status);
  const [preview, setPreview] = useState<UndoPreview | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<UndoStep | null>(null);
  const [checked, setChecked] = useState(0);
  const [stepDone, setStepDone] = useState("");
  // חלון בתוך חלון (שרשרת): לכל אחד כותרת משלו
  const titleId = useId();

  useEffect(() => {
    setPreview(null);
    // הוצאת משטח אחד מאיחוד (בעלים 15.11): אותו חלון, בדיקה וביצוע משלה
    void (unmergeWo ? previewUnmerge({ data: { moveId: move.id, woId: unmergeWo } }) : previewUndo({ data: move.id })).then((res) => {
      if (!res.ok) setError(server(res.error));
      else setPreview(res.data);
    });
  }, [move.id, unmergeWo, server, checked]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy && !step) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose, step]);

  async function confirm() {
    setBusy(true);
    setError("");
    const res = unmergeWo
      ? await unmergePallet({ data: { moveId: move.id, woId: unmergeWo, reason: reason.trim() } })
      : await undoMovement({ data: { id: move.id, reason: reason.trim() } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    onDone(t("mv.undoneMsg", { label: moveLabel(move.kind, move.label) }));
  }

  const reprintOnly = move.kind === "reprint";
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/50 p-3" role="presentation" onClick={(e) => e.stopPropagation()}>
      <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 id={titleId} className="text-lg font-bold">
            {unmergeWo ? t("mv.unmergeTitle") : t("mv.undo")}
          </h2>
          <button type="button" aria-label={t("common.closeIcon")} className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>
        <div className="grid gap-3 overflow-y-auto px-4 py-3 text-sm">
          {!preview && !error ? <p className="text-muted">{t("mv.checking")}</p> : null}
          {preview ? (
            <>
              <div className="rounded-lg border border-line px-3 py-2">
                <p className="font-semibold">{t("mv.whatUndone")}</p>
                <p>
                  {moveLabel(preview.kind, preview.label)} · {moveText(server, preview.summary)}
                </p>
                <p className="text-xs text-muted">{plantTime(preview.at)}</p>
              </div>
              {!preview.block && !reprintOnly ? (
                <div className="rounded-lg border border-line px-3 py-2">
                  <p className="font-semibold">{t("mv.whereBack")}</p>
                  <p>
                    {t("mv.colStation")}: {station(preview.fromStation)} → <span className="font-semibold">{preview.toRelease ? t("mv.releaseScreen") : station(preview.toStation)}</span>
                  </p>
                  <p>
                    {t("mv.reportedQty")}: {heNum(preview.fromQty)} → <span className="font-semibold">{heNum(preview.toQty)}</span>
                  </p>
                  {preview.fromStatus !== preview.toStatus ? (
                    <p>
                      {t("mv.status")}: {statusText(preview.fromStatus)} → <span className="font-semibold">{statusText(preview.toStatus)}</span>
                    </p>
                  ) : null}
                </div>
              ) : null}
              {preview.effects.length ? (
                <ul className="grid list-disc gap-1 rounded-lg border border-line px-3 py-2 ps-6">
                  {preview.effects.map((e) => (
                    <li key={e}>{server(e)}</li>
                  ))}
                </ul>
              ) : null}
              {preview.warnings.length ? (
                <div className="flex gap-2 rounded-lg bg-setup/60 px-3 py-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <ul className="grid gap-1">
                    {preview.warnings.map((w) => (
                      <li key={w}>{server(w)}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {preview.block ? (
                <p className="rounded-lg bg-hold px-3 py-2" role="alert">
                  {server(preview.block)}
                </p>
              ) : null}
              {stepDone ? <p className="rounded-lg bg-run/40 px-3 py-2" role="status">{stepDone}</p> : null}
              {preview.block && preview.chain?.length ? (
                <div className="rounded-lg border border-line px-3 py-2" data-testid="undo-chain">
                  <p className="font-semibold">{t("mv.chainTitle")}</p>
                  <ol className="mt-1 grid gap-2">
                    {preview.chain.map((c, i) => (
                      <li key={c.moveId + (c.unmerge?.woId ?? "")} className="flex flex-wrap items-center gap-2">
                        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-wait text-xs font-semibold">{i + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="font-semibold">{c.woNo}</span> · {moveLabel("", c.label)}: {moveText(server, c.summary)}
                          <span className="block text-xs text-muted">{plantTime(c.at)}</span>
                          {c.block ? <span className="block text-xs text-[#b42318]">{server(c.block)}</span> : null}
                        </span>
                        {i === 0 && !c.block ? (
                          <button
                            type="button"
                            onClick={() => {
                              setStepDone("");
                              setStep(c);
                            }}
                            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-[#b42318] px-3 text-sm font-semibold text-[#b42318]"
                          >
                            <RotateCcw className="size-4" />
                            {t("mv.chainUndo")}
                          </button>
                        ) : i > 0 ? (
                          <span className="text-xs text-muted">{t("mv.chainLater")}</span>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                </div>
              ) : null}
              {preview.block ? null : !reprintOnly ? (
                <label className="grid gap-1 font-semibold">
                  {t("mv.undoReason")} <span className="font-normal text-muted">{t("mv.undoReasonHint")}</span>
                  <textarea
                    autoFocus
                    rows={2}
                    maxLength={300}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="rounded-lg border border-line bg-card px-3 py-2 text-base font-normal outline-none focus:border-action"
                  />
                </label>
              ) : null}
            </>
          ) : null}
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {preview && !preview.block ? (
            <button
              type="button"
              disabled={busy || (!reprintOnly && reason.trim().length < 3)}
              onClick={() => void confirm()}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? t("mv.undoing") : t("mv.undoDo")}
            </button>
          ) : null}
          <BarButton tone="ghost" onClick={onClose} disabled={busy}>
            {t("mv.undoBack")}
          </BarButton>
        </footer>
      </section>
      {step ? (
        <UndoDialog
          move={{ id: step.moveId, kind: step.unmerge ? "unmerge" : "", label: `${step.woNo} · ${step.label}` }}
          unmergeWo={step.unmerge?.woId}
          onClose={() => setStep(null)}
          onDone={(text) => {
            setStep(null);
            setStepDone(text);
            setChecked((n) => n + 1);
          }}
        />
      ) : null}
    </div>
  );
}

/** ביטול פיצול מהאב: מה יימחק ולאן האב חוזר, ואזהרה לפני שמאשרים (api/cancel-split) */
export function CancelSplitDialog({ woId, onClose, onDone }: { woId: string; onClose: () => void; onDone: (text: string) => void }) {
  const { t, server, center } = useT();
  const [preview, setPreview] = useState<SplitPreview | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void previewCancelSplit({ data: woId }).then((res) => {
      if (!res.ok) setError(server(res.error));
      else setPreview(res.data);
    });
  }, [woId, server]);

  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setError("");
    const res = await cancelSplit({ data: { woId, reason: reason.trim(), children: preview.children.map((c) => c.woNo) } });
    setBusy(false);
    if (!res.ok) {
      setError(server(res.error));
      return;
    }
    onDone(t("jc.splitCancelled", { no: preview.woNo }));
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-ink/50 p-3" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="cancel-split-title" className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="border-b border-line px-4 py-3">
          <h2 id="cancel-split-title" className="text-lg font-bold">{t("jc.cancelSplit")}</h2>
        </header>
        <div className="grid gap-3 overflow-y-auto px-4 py-3 text-sm">
          {!preview && !error ? <p className="text-muted">{t("mv.checking")}</p> : null}
          {preview && preview.children.length ? (
            <ul className="grid gap-1 rounded-lg border border-line px-3 py-2">
              {preview.children.map((c) => (
                <li key={c.woNo} className="font-semibold tabular-nums">
                  {c.woNo} · {c.qty.toLocaleString("he-IL")}
                  {c.station ? ` · ${center(c.station)}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
          {preview?.effects.length ? (
            <ul className="grid list-disc gap-1 rounded-lg border border-line px-3 py-2 ps-6">
              {preview.effects.map((e) => (
                <li key={e}>{server(e)}</li>
              ))}
            </ul>
          ) : null}
          {preview?.warnings.length ? (
            <div className="flex gap-2 rounded-lg bg-setup/60 px-3 py-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <ul className="grid gap-1">
                {preview.warnings.map((w) => (
                  <li key={w}>{server(w)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {preview?.block ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {server(preview.block)}
            </p>
          ) : preview ? (
            <label className="grid gap-1 font-semibold">
              {t("mv.undoReason")} <span className="font-normal text-muted">{t("mv.undoReasonHint")}</span>
              <textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className="rounded-lg border border-line bg-card px-3 py-2 text-base font-normal outline-none focus:border-action" />
            </label>
          ) : null}
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <footer className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {preview && !preview.block ? (
            <button type="button" disabled={busy || reason.trim().length < 3} onClick={() => void confirm()} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50">
              {busy ? t("mv.undoing") : t("jc.cancelSplitDo", { n: preview.children.length })}
            </button>
          ) : null}
          <BarButton tone="ghost" onClick={onClose} disabled={busy}>
            {t("mv.undoBack")}
          </BarButton>
        </footer>
      </section>
    </div>
  );
}
