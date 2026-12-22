/**
 * קדם דפוס — סידור סכינים (GOLD-NEST, 19.10.2026): קובץ סכין / ממידות / מתמונה (גם מהטלפון) → סידור על הגיליון →
 * שליחה להצעת מחיר קיימת (טיוטה). לקדם דפוס ולבעלים (rules/roles.ts).
 */
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Note, Shell, useProfile } from "@/components/mes-ui";
import { moduleActive } from "@/lib/platform/module-registry";
import { DieLayoutTool } from "@/components/die-layout-tool";
import { applyLayoutToQuote } from "@/lib/mes/die-layout-api";
import { listQuotes, type QuoteCard } from "@/lib/mes/quote-api";

export const Route = createFileRoute("/_app/die-layout")({
  component: DieLayoutPage,
});

function DieLayoutPage() {
  // מודול הצעות המחיר כבוי (הבעלים 13.12.2026): סידור בלבד, בלי שליחה להצעה
  const quotesOn = moduleActive(useProfile(), "quotes");
  const [quotes, setQuotes] = useState<QuoteCard[]>([]);
  const [quoteId, setQuoteId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!quotesOn) return;
    void listQuotes().then((res) => {
      if (!res.ok) return setError(res.error);
      // רק טיוטות — הצעה שנשלחה נפתחת במסך ההצעות ונשמרת כגרסה חדשה
      setQuotes(res.data.filter((q) => q.status === "draft" && !q.orderCode));
    });
  }, [quotesOn]);
  const chosen = quotes.find((q) => q.id === quoteId);

  return (
    <Shell title="קדם דפוס — סידור סכינים" backTo="/floor" hint="קובץ סכין (PDF / CF2), יחידה ממידות או תמונות של קופסה פרוסה → סידור על הגיליון → שליחה להצעת מחיר.">
      {/* כל הרוחב, כמו שאר המסכים: קופסה ממורכזת צרה מעט מהכרטיס נראתה כמו שוליים לא נכונים (בעלים 25.10, סקירה) */}
      <div className="grid w-full gap-3 p-3">
        <Note text={error} />
        {note ? (
          <p className="rounded-md bg-run px-3 py-2 text-sm font-semibold text-run-ink" role="status">
            {note}
          </p>
        ) : null}
        {quotesOn ? (
        <label className="grid gap-1 text-sm">
          <span className="font-semibold text-title">להצעת מחיר (טיוטה)</span>
          <select className="h-11 w-full rounded-md border border-line bg-card px-2" value={quoteId} onChange={(e) => setQuoteId(e.target.value)} aria-label="הצעת מחיר">
            <option value="">— בלי הצעה (סידור בלבד) —</option>
            {quotes.map((q) => (
              <option key={q.id} value={q.id}>
                {q.quoteNo} · {q.customer} · {q.description || q.itemCode}
              </option>
            ))}
          </select>
        </label>
        ) : null}
        <DieLayoutTool
          sheetW={chosen ? Math.round(chosen.input.sheetW * 10) : 700}
          sheetH={chosen ? Math.round(chosen.input.sheetL * 10) : 1000}
          applyLabel={chosen ? `שליחה להצעה ${chosen.quoteNo}` : "בוחרים הצעה למעלה כדי לשלוח"}
          onApply={!quotesOn ? undefined : async (layout) => {
            setError("");
            setNote("");
            if (!chosen) return setError("בוחרים הצעת מחיר (טיוטה) למעלה");
            const res = await applyLayoutToQuote({ data: { quoteId: chosen.id, layout } });
            if (!res.ok) return setError(res.error);
            setNote(`הסידור נשלח להצעה ${res.data.quoteNo}: ${res.data.ups} יחידות במבלט. מורכבות השטאנץ ועלות המבלט מתעדכנות בהצעה.`);
          }}
        />
      </div>
    </Shell>
  );
}
