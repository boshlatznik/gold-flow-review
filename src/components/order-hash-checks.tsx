/**
 * בדיקות חשבשבת בפתיחת ההזמנה (בעלים 25.11.2026: "כבר בפתיחת ההזמנה כל הדברים האלו צריכים כבר להיות מוגנים"). הכללים: rules/order-hash-checks.ts.
 * • OrderHashDialog — לפני שמירה בפתיחת הזמנה ובשינוי הזמנה: פריט חסר בחשבשבת (לפתוח כרטיס? כן / לא), חסר מק״ט, תיאור מעל 100 עם קיצור
 *   שאפשר לערוך, מחיר שלא נכנס לשורה 24 (מה היה נשלח ומה להקליד), ומחיר אפס לאישור. מ־25.11 (CTO: "הגנה מלאה בפתיחת ההזמנה") חסר מק״ט
 *   ומחיר שלא נכנס הם שגיאות בלי "לשמור בכל זאת" — חוזרים לטופס; תיאור ארוך נשמר רק בנוסח המקוצר שבחלון. השרת חוסם אותו דבר (orderHashRefusal).
 *   20+ שורות עם אותה שאלה (בעלים 16.12: "נדרשת בחירה מרוכזת וי לכולם"): מעל הרשימה "לכולם" לכל סוג — אישור מחיר אפס לכל השורות, ופריט חסר
 *   (לפתוח כרטיס / לסמן חסר) לכל הפריטים. מופיע כשיש 2 שורות או יותר מאותו סוג; כל שורה עדיין ניתנת לשינוי לבד.
 * • HashCardChip — הסימון על השורה בחלון ההזמנה: "פריט חסר בחשבשבת" / "כרטיס ייפתח בחשבשבת".
 * • HashDraftMarks — סימון על טיוטה מהקליטה האוטומטית (מייל / סריקה) במסך האישורים, במקום חלון.
 */
import { useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import { BarButton } from "@/components/mes-ui";
import { blocksSave } from "@/lib/mes/rules/order-hash-block";
import { setAll, type HashCardMark, type OrderLineFinding } from "@/lib/mes/rules/order-hash-checks";

export type HashAskLine = OrderLineFinding & { key: string; n: number; description: string };
export type HashDecision = { hashCard: HashCardMark; description?: string };

const warnTone = "rounded-lg border border-[#e7c9a2] bg-[#fff6ea] px-3 py-2 text-sm text-[#7a4a0c]";
/** מה שחוסם שמירה: אדום, כמו שגיאה */
const errorTone = "rounded-lg border border-[#e8b4ab] bg-[#fdecea] px-3 py-2 text-sm text-[#8a1f11]";

/** busy: the save is running (QA N1, 13.12: a double click on "שמירה" here opened two orders, 26/00265 and 26/00266). The button is off while
 *  it runs, and a second click before the screen redraws is dropped */
export function OrderHashDialog({ lines, onSave, onBack, busy = false }: { lines: HashAskLine[]; onSave: (decisions: Record<string, HashDecision>) => void; onBack: () => void; busy?: boolean }) {
  const { t } = useT();
  const sent = useRef(false);
  const [sending, setSending] = useState(false);
  const [cards, setCards] = useState<Record<string, HashCardMark>>({});
  const [zeroOk, setZeroOk] = useState<Record<string, boolean>>({});
  const [cut, setCut] = useState<Record<string, string>>(() => Object.fromEntries(lines.filter((l) => l.longName).map((l) => [l.key, l.longName!.cut])));
  const zeroKeys = lines.filter((l) => l.zeroPrice).map((l) => l.key);
  const missingKeys = lines.filter((l) => l.item === "missing").map((l) => l.key);
  const allZeroOk = zeroKeys.every((k) => zeroOk[k]);
  const allCards = (mark: HashCardMark) => missingKeys.every((k) => cards[k] === mark);
  // חסר מק״ט / מחיר שלא נכנס: אין מה לענות כאן — מתקנים בטופס (השרת מסרב אותו דבר)
  const blocked = lines.some((l) => l.noCode || l.price);
  const ready = !blocked && lines.every((l) => (l.item !== "missing" || cards[l.key]) && (!l.zeroPrice || zeroOk[l.key]) && (!l.longName || Boolean(cut[l.key]?.trim())));

  function save() {
    if (sent.current || busy) return;
    sent.current = true;
    setSending(true);
    const out: Record<string, HashDecision> = {};
    for (const l of lines) {
      // תיאור ארוך נשמר רק בנוסח המקוצר (עד 100), כמו שהוא בחלון
      const description = l.longName && cut[l.key]?.trim() ? cut[l.key]!.trim().slice(0, 100) : undefined;
      out[l.key] = { hashCard: l.item === "missing" ? (cards[l.key] ?? "") : "", ...(description ? { description } : {}) };
    }
    onSave(out);
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-header/50 p-4" role="dialog" aria-modal="true" aria-label={t("orderHash.title")}>
      <div className="grid max-h-[90vh] w-full max-w-xl gap-3 overflow-y-auto rounded-lg border border-line bg-card p-4">
        <h2 className="text-lg font-semibold">{t("orderHash.title")}</h2>
        {zeroKeys.length > 1 || missingKeys.length > 1 ? (
          <section className={`${warnTone} grid gap-2`} aria-label={t("orderHash.allTitle")} data-hash-all="">
            <strong>{t("orderHash.allTitle")}</strong>
            {missingKeys.length > 1 ? (
              <div className="grid gap-2" data-hash-all="missing">
                <span className="font-semibold">{t("orderHash.allMissing", { n: missingKeys.length })}</span>
                <div className="grid grid-cols-2 gap-2">
                  <BarButton size="sm" tone={allCards("open") ? "deep" : "ghost"} onClick={() => setCards((c) => setAll<HashCardMark>(c, missingKeys, "open"))}>
                    {t("orderHash.allOpenYes")}
                  </BarButton>
                  <BarButton size="sm" tone={allCards("missing") ? "deep" : "ghost"} onClick={() => setCards((c) => setAll<HashCardMark>(c, missingKeys, "missing"))}>
                    {t("orderHash.allOpenNo")}
                  </BarButton>
                </div>
              </div>
            ) : null}
            {zeroKeys.length > 1 ? (
              <label className="flex items-center gap-2 font-semibold" data-hash-all="zero">
                <input type="checkbox" checked={allZeroOk} onChange={(e) => setZeroOk((c) => setAll(c, zeroKeys, e.target.checked))} />
                {t("orderHash.allZero", { n: zeroKeys.length })}
              </label>
            ) : null}
          </section>
        ) : null}
        <ul className="grid gap-3">
          {lines.map((l) => (
            <li key={l.key} className="grid gap-2 rounded-lg border border-line p-3" data-hash-line={l.n}>
              <p className="text-xs text-muted">
                {t("orderHash.line", { n: l.n })} · <bdi dir="ltr">{l.code || "—"}</bdi> {l.description.slice(0, 80)}
              </p>
              {l.item === "missing" ? (
                <div className="grid gap-2">
                  <p className="font-semibold">{t("orderHash.missingAsk", { code: l.code })}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <BarButton size="sm" tone={cards[l.key] === "open" ? "deep" : "ghost"} onClick={() => setCards((c) => ({ ...c, [l.key]: "open" }))}>
                      {t("orderHash.openYes")}
                    </BarButton>
                    <BarButton size="sm" tone={cards[l.key] === "missing" ? "deep" : "ghost"} onClick={() => setCards((c) => ({ ...c, [l.key]: "missing" }))}>
                      {t("orderHash.openNo")}
                    </BarButton>
                  </div>
                  <p className="text-xs text-muted">{t("orderHash.missingHint")}</p>
                </div>
              ) : null}
              {l.noCode ? (
                <div className={errorTone} role="alert" data-hash-block="noCode">
                  <strong>{t("orderHash.noCode")}</strong> · {t("orderHash.noCodeHint")}
                </div>
              ) : null}
              {l.longName ? (
                <div className={`${errorTone} grid gap-1`} data-hash-block="longName">
                  <span>{t("orderHash.longName", { n: l.longName.length })}</span>
                  <textarea rows={2} className="rounded border border-line bg-card px-2 py-1 text-ink" value={cut[l.key] ?? ""} maxLength={100} onChange={(e) => setCut((c) => ({ ...c, [l.key]: e.target.value }))} aria-label={t("orderHash.longUse")} />
                </div>
              ) : null}
              {l.price ? (
                <div className={errorTone} role="alert" data-hash-block="price">
                  {l.price.fix ? t("orderHash.price", { typed: l.price.typed, sent: l.price.sent, fix: l.price.fix }) : t("orderHash.priceTooBig", { typed: l.price.typed, sent: l.price.sent })}
                </div>
              ) : null}
              {l.zeroPrice ? (
                <label className="flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={Boolean(zeroOk[l.key])} onChange={(e) => setZeroOk((c) => ({ ...c, [l.key]: e.target.checked }))} />
                  {t("orderHash.zeroAsk")} {t("orderHash.zeroOk")}
                </label>
              ) : null}
            </li>
          ))}
        </ul>
        {blocked ? <p className="text-xs font-semibold text-[#8a1f11]">{t("orderHash.blocked")}</p> : !ready ? <p className="text-xs text-muted">{t("orderHash.decide")}</p> : null}
        <div className="grid grid-cols-2 gap-2">
          <BarButton disabled={!ready || busy || sending} onClick={save}>
            {t("orderHash.save")}
          </BarButton>
          <BarButton tone="ghost" onClick={onBack}>
            {t("orderHash.back")}
          </BarButton>
        </div>
      </div>
    </div>
  );
}

const chipTone = "rounded bg-[#fdecea] px-1.5 py-0.5 text-xs font-semibold text-[#8a1f11]";
const chipOpenTone = "rounded bg-[#eaf3ff] px-1.5 py-0.5 text-xs font-semibold text-[#1f4b8a]";

export function HashCardChip({ mark, className = "" }: { mark: HashCardMark; className?: string }) {
  const { t } = useT();
  if (mark === "missing")
    return (
      <span className={`${chipTone} ${className}`} title={t("orderHash.chipMissingHint")} data-hash-card="missing">
        {t("orderHash.chipMissing")}
      </span>
    );
  if (mark === "open")
    return (
      <span className={`${chipOpenTone} ${className}`} title={t("orderHash.chipOpenHint")} data-hash-card="open">
        {t("orderHash.chipOpen")}
      </span>
    );
  return null;
}

/** טיוטה מהקליטה: מה יישאל בפתיחת ההזמנה, בלי חלון. unchecked — הפריטים עוד לא נבדקו בחשבשבת (נבדקים עם "בדיקה בחשבשבת") */
export function HashDraftMarks({ lines, unchecked }: { lines: (OrderLineFinding & { index: number })[]; unchecked: boolean }) {
  const { t } = useT();
  if (!lines.length && !unchecked) return null;
  return (
    <section role="note" aria-label={t("orderHash.draftTitle")} className={`${warnTone} grid gap-1 text-xs`} data-hash-draft="">
      <strong>{t("orderHash.draftTitle")}</strong>
      <ul className="grid gap-0.5">
        {lines.map((l) => (
          <li key={l.index} data-hash-draft-block={blocksSave(l) ? "" : undefined}>
            {t("orderHash.line", { n: l.index + 1 })}:{" "}
            {/* מה שחוסם את פתיחת ההזמנה (CTO 25.11): אדום — השרת מסרב לשמור עד שמתקנים בטופס */}
            {blocksSave(l) ? <strong className={`${chipTone} me-1`}>{t("orderHash.draftBlocks")}</strong> : null}
            {[
              l.noCode ? t("orderHash.noCode") : "",
              l.longName ? t("orderHash.draftLong", { n: l.longName.length }) : "",
              l.price ? (l.price.fix ? t("orderHash.price", { typed: l.price.typed, sent: l.price.sent, fix: l.price.fix }) : t("orderHash.priceTooBig", { typed: l.price.typed, sent: l.price.sent })) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            {blocksSave(l) && (l.item === "missing" || l.zeroPrice) ? " · " : ""}
            {[l.item === "missing" ? t("orderHash.draftMissing", { code: l.code }) : "", l.zeroPrice ? t("orderHash.draftZero") : ""].filter(Boolean).join(" · ")}
          </li>
        ))}
      </ul>
      {unchecked ? <p className="text-muted">{t("orderHash.draftUnchecked")}</p> : null}
    </section>
  );
}
