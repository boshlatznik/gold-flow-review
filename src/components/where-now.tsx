/**
 * "איפה הכל עכשיו" בראש כרטיס הפקע בשאילתא (הבעלים 7.12, 1003353): רשימה קצרה של החלקים החיים במשפחה — מקום, כמות ויחידה, מאז מתי, מי אחרון —
 * שורה אחת למה שהסתיים, ושורת סיכום. אותו בלוק מכל פקע במשפחה. הנתונים: api/where-now.ts, הכללים: rules/where-now.ts.
 */
import { MapPin } from "lucide-react";
import { heNum } from "@/lib/mes/catalog";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import type { WhereNow, WherePiece } from "@/lib/mes/rules/where-now";
import { useT, type T } from "@/lib/i18n";

/** "2 שע׳" — כמה זמן עבר (כמו "שם 2 שע׳" בכרטיס) */
export function sinceText(raw: string, tr: T): string {
  if (!raw) return "";
  const at = new Date(raw.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")).getTime();
  if (Number.isNaN(at)) return "";
  const mins = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (mins < 60) return tr.t("jc.min", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 48) return mins % 60 ? tr.t("jc.hoursMin", { h: hours, m: mins % 60 }) : tr.t("jc.hours", { n: hours });
  return tr.t("common.days", { n: Math.floor(hours / 24) });
}

/** איפה החלק: התחנה, ממתין למשלוח, אצל ספק, בתעודה, או במסך השחרור */
export function placeText(p: WherePiece, tr: T): string {
  const { t, center } = tr;
  return p.place === "station" ? center(p.center) : p.place === "ship" ? t("wn.waiting") : p.place === "supplier" ? t("wn.supplier", { name: p.partner }) : p.place === "note" ? t("wn.inNote", { no: docLabel(p.docNo) }) : t("jc.onRelease");
}

/** שורת המצב בראש הכרטיס, החלק של המשפחה: איפה החלק החי כשהוא אחד ואחר, כמה פתוחים כשהם כמה, או שהכל הסתיים */
export function familyText(where: WhereNow, current: string, tr: T): string {
  const { t } = tr;
  if (!where.live.length) return t("wn.allDone");
  if (where.live.length > 1) return t("wn.openNow", { n: where.live.length });
  const only = where.live[0]!;
  return only.id === current ? "" : t("wn.nowAt", { no: only.woNo, place: placeText(only, tr) });
}

export function WhereNowBlock({ where, current, onOpen }: { where: WhereNow; current: string; onOpen: (id: string) => void }) {
  const tr = useT();
  const { t } = tr;
  const unitWord = (u: WherePiece["unit"]) => t(u === "sheets" ? "queue.sheetsShort" : "queue.unitsShort");
  const placeOf = (p: WherePiece) => placeText(p, tr);
  const tot = where.totals;
  const stations = [tot.atStations.sheets ? `${heNum(tot.atStations.sheets)} ${unitWord("sheets")}` : "", tot.atStations.units || !tot.atStations.sheets ? `${heNum(tot.atStations.units)} ${unitWord("units")}` : ""].filter(Boolean).join(" + ");
  const totals = [
    t("wn.ordered", { n: heNum(tot.ordered) }),
    t("wn.produced", { n: heNum(tot.produced) }),
    t("wn.atStations", { n: stations }),
    t("wn.waitingN", { n: heNum(tot.waiting) }),
    tot.atSupplier ? t("wn.supplierN", { n: heNum(tot.atSupplier) }) : "",
    tot.inNotes ? t("wn.notesN", { n: heNum(tot.inNotes) }) : "",
    t("wn.shipped", { n: heNum(tot.shipped) }),
  ].filter(Boolean);
  const done = where.done.map((d) => (d.how === "signed" ? `${d.woNo} (${t("wn.signed")}${d.docNo ? ` ${docLabel(d.docNo)}` : ""})` : d.woNo));
  return (
    <section data-where-now aria-label={t("wn.title")} className="min-w-0 rounded-xl border border-action/40 bg-action-tint p-3">
      <h3 className="flex items-center gap-1.5 text-base font-bold text-title">
        <MapPin className="size-4" aria-hidden />
        {t("wn.title")}
      </h3>
      {where.live.length ? (
        <ul className="mt-1.5 grid gap-1">
          {where.live.map((p) => (
            <li key={p.id} data-piece={p.woNo} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-lg bg-card px-2.5 py-1.5 text-[15px] [overflow-wrap:anywhere]">
              {p.id === current ? (
                <bdi dir="ltr" className="font-bold text-title">
                  {p.woNo}
                </bdi>
              ) : (
                <button type="button" className="min-h-6 font-bold text-action-ink hover:underline max-md:min-h-11" onClick={() => onOpen(p.id)}>
                  <bdi dir="ltr">{p.woNo}</bdi>
                </button>
              )}
              <span className="font-semibold text-title">{placeOf(p)}</span>
              <span className="tabular-nums font-semibold text-title">
                {heNum(p.qty)} {unitWord(p.unit)}
              </span>
              {sinceText(p.since, tr) ? <span className="text-[13px] text-ink">{t("jc.thereFor", { t: sinceText(p.since, tr) })}</span> : null}
              {p.by ? <span className="text-[13px] text-ink">{t("jc.lastOperator", { name: p.by })}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-ink">{t("wn.none")}</p>
      )}
      {done.length ? (
        <p data-where-done className="mt-1.5 text-[13px] text-ink [overflow-wrap:anywhere]">
          {t("wn.done", { list: done.join(" · ") })}
        </p>
      ) : null}
      <p data-where-totals className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 border-t border-action/30 pt-1.5 text-[13px] font-semibold text-title tabular-nums">
        {totals.map((x) => (
          <span key={x}>{x}</span>
        ))}
      </p>
    </section>
  );
}
