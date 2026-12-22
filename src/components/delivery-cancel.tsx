/**
 * דיאלוג ביטול תעודות משלוח (אחת או כמה).
 *
 * קודם שואל את השרת מה יקרה (previewCancel): לכל תעודה מה יחזור למחסן ולאיזו פקע, או בדיוק למה אי אפשר.
 * אם אחת חסומה, אין כפתור אישור: הביטול הוא הכל או כלום. סיבה היא שדה חובה, גם בשרת.
 * Esc סוגר. הפוקוס עובר לשדה הסיבה.
 */
import { AlertTriangle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { cancelDeliveries, previewCancel, type CancelPreview } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { STATUS_LABEL } from "@/lib/mes/rules/delivery-status";

const REASONS = ["הלקוח ביטל", "טעות בכמות", "טעות בלקוח או בכתובת", "הסחורה לא יצאה", "הופקה תעודה כפולה"];

export function CancelDialog({
  ids,
  onClose,
  onDone,
}: {
  ids: string[];
  onClose: () => void;
  onDone: (summary: string) => void;
}) {
  const [preview, setPreview] = useState<CancelPreview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);

  const idsKey = ids.join(",");
  useEffect(() => {
    void previewCancel({ data: { ids: idsKey.split(",") } }).then((res) => {
      if (!res.ok) setLoadError(res.error);
      else setPreview(res.data);
    });
  }, [idsKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  useEffect(() => {
    if (preview && preview.blocked.length === 0 && preview.docs.some((d) => d.status !== "draft")) reasonRef.current?.focus();
  }, [preview]);

  const blocked = preview?.blocked ?? [];
  const docs = preview?.docs ?? [];
  const totalQty = docs.reduce((sum, d) => sum + d.returnQty, 0);
  const totalLines = docs.reduce((sum, d) => sum + d.lines, 0);
  const anyHash = docs.some((d) => d.hasHash);
  const auxNames = [...new Set(docs.flatMap((d: { aux: string[] }) => d.aux))];
  const many = ids.length > 1;
  // חיוב חומר עזר בלי תעודה: מסמך לחשבשבת בלבד. לא יצאה סחורה, ואין מה שיחזור למחסן
  const charge = !many && docs[0]?.kind === "charge";
  // טיוטה לא הוציאה כלום מהמחסן ולא נרשמה — ביטול בלי סיבה. סיבה רק כשיש תעודה שהונפקה
  const onlyDrafts = docs.length > 0 && docs.every((d) => d.status === "draft");
  const canConfirm = Boolean(preview) && blocked.length === 0 && (onlyDrafts || reason.trim().length >= 3) && !busy;

  async function confirm() {
    if (!canConfirm) return;
    setBusy(true);
    setError("");
    const res = await cancelDeliveries({ data: { ids, reason: reason.trim() } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onDone(
      charge
        ? "החיוב בוטל, והשורה חזרה להמתנה."
        : res.data.docs > 1
        ? `בוטלו ${res.data.docs} תעודות. ${heNum(res.data.returned)} יח׳ חזרו למחסן.`
        : `התעודה בוטלה. ${heNum(res.data.returned)} יח׳ חזרו למחסן.`,
    );
  }

  return (
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-title"
        className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg"
      >
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="cancel-title" className="text-lg font-bold">
            {charge ? `ביטול חיוב חומר עזר ⁦${docs[0]!.docNo}⁩` : many ? `ביטול ${ids.length} תעודות משלוח` : `ביטול תעודת משלוח${docs[0] ? ` ⁦${docs[0].docNo}⁩` : ""}`}
          </h2>
          <button type="button" aria-label="סגירה" className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose} disabled={busy}>
            <X className="size-5" />
          </button>
        </header>

        <div className="grid gap-3 overflow-y-auto px-4 py-3 text-sm">
          {loadError ? <p className="rounded-lg bg-hold px-3 py-2">{loadError}</p> : null}
          {!preview && !loadError ? <p className="text-muted">בודק מה יחזור למחסן…</p> : null}

          {blocked.length > 0 ? (
            <div className="rounded-lg border border-[#b42318]/30 bg-hold px-3 py-2" role="alert">
              <p className="font-semibold">
                {many ? "אי אפשר לבטל את כל התעודות שנבחרו, ולכן לא תבוטל אף אחת:" : "אי אפשר לבטל את התעודה:"}
              </p>
              <ul className="mt-1 grid list-disc gap-1 ps-5">
                {blocked.map((b) => (
                  <li key={b.id}>{b.reason}</li>
                ))}
              </ul>
              {many ? <p className="mt-2 text-muted">הסירו מהבחירה את התעודות החסומות ונסו שוב.</p> : null}
            </div>
          ) : null}

          {docs.length > 0 ? (
            <div className="rounded-lg border border-line">
              <p className="border-b border-line bg-paper px-3 py-2 font-semibold">
                {charge
                  ? `${docs[0]!.customer} · ${auxNames.join(", ")}`
                  : many
                  ? `${docs.length} תעודות · ${totalLines} שורות · יחזרו למחסן ${heNum(totalQty)} יח׳`
                  : `${docs[0]!.customer} · ${docs[0]!.lines} שורות · ${STATUS_LABEL[docs[0]!.status]}${onlyDrafts ? "" : ` · יחזרו למחסן ${heNum(totalQty)} יח׳`}`}
              </p>
              <ul className="max-h-48 divide-y divide-line overflow-y-auto">
                {docs.map((d) => (
                  <li key={d.id} className="px-3 py-2">
                    {many ? (
                      <p className="font-semibold">
                        <bdi dir="ltr">{d.docNo}</bdi> · {d.customer}
                      </p>
                    ) : null}
                    <ul className="text-muted">
                      {d.returns.map((r) => (
                        <li key={`${r.jobNo}-${r.itemCode}`}>
                          פקע <bdi dir="ltr">{r.jobNo}</bdi> · <bdi dir="ltr">{r.itemCode}</bdi> ·{" "}
                          <span className="font-semibold text-ink">{heNum(r.qty)}</span> יח׳ חוזרות לאותה פקע
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {preview && blocked.length === 0 && onlyDrafts ? (
            <p className="rounded-lg bg-paper px-3 py-2">טיוטה: לא יצאה כמות מהמחסן ולא נרשמה פעולה, אז אין מה להחזיר ולא צריך סיבה.</p>
          ) : null}
          {preview && blocked.length === 0 && !onlyDrafts ? (
            <>
              <label className="grid gap-1 font-semibold" htmlFor="cancel-reason">
                סיבת ביטול <span className="font-normal text-muted">(חובה, נשמרת בלוג ומודפסת על התעודה)</span>
              </label>
              <textarea
                id="cancel-reason"
                ref={reasonRef}
                rows={2}
                maxLength={300}
                className="w-full rounded-lg border border-line bg-card px-3 py-2 text-base outline-none focus:border-action"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void confirm();
                }}
              />
              <div className="flex flex-wrap gap-1">
                {REASONS.map((r) => (
                  <button key={r} type="button" className="rounded-full border border-line px-3 py-1 text-xs hover:bg-paper" onClick={() => setReason(r)}>
                    {r}
                  </button>
                ))}
              </div>
              <div className="flex gap-2 rounded-lg bg-setup/60 px-3 py-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <div className="grid gap-1">
                  {charge ? (
                    <p>
                      <span className="font-semibold">הפעולה בלתי הפיכה.</span> השורה תחזור לרשימת חומרי העזר שממתינים לחיוב.
                    </p>
                  ) : (
                    <p>
                      <span className="font-semibold">הפעולה בלתי הפיכה.</span> התעודה תישאר לקריאה ותסומן "מבוטלת", והכמות תחזור למחסן מיד.
                      כדי לשלוח שוב מפיקים תעודה חדשה.
                    </p>
                  )}
                  {anyHash ? <p>קובץ חשבשבת כבר הופק. אם הוא נקלט בחשבשבת, צריך להפיק שם גם מסמך ביטול.</p> : null}
                  {!charge && auxNames.length ? <p>על התעודה חויב גם חומר עזר ({auxNames.join(", ")}). הוא יחזור להמתנה, והתעודה הבאה תחייב אותו שוב, ולכן מסמך הביטול בחשבשבת חשוב כאן במיוחד.</p> : null}
                </div>
              </div>
            </>
          ) : null}
          {error ? (
            <p className="rounded-lg bg-hold px-3 py-2" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <footer className="flex flex-wrap gap-2 border-t border-line px-4 py-3">
          {blocked.length === 0 ? (
            <button
              type="button"
              disabled={!canConfirm}
              onClick={() => void confirm()}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[#b42318] px-4 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? "מבטל…" : charge ? "ביטול החיוב" : many ? `ביטול ${docs.length} תעודות` : "ביטול התעודה"}
            </button>
          ) : null}
          <BarButton tone="ghost" onClick={onClose} disabled={busy}>
            {blocked.length ? "סגירה" : "חזרה בלי לבטל"}
          </BarButton>
        </footer>
      </section>
    </div>
  );
}
