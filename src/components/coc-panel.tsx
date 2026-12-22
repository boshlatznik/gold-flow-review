/**
 * C.O.C משורה בתעודת משלוח — המסך (docs/coc.md): מה עוד חסר בכל סעיף ופעולה ליד כל אחד (מי היצרן, העלאת מסמך,
 * משקל יחידה, שרטוט), אישור מה שנקרא ושמירה, תצוגת הדף, הנפקה (מהדורה) והדפסה, ומהדורות קודמות להדפסה חוזרת.
 * הדף עצמו: components/coc-sheet.tsx. השרת: api/coc.ts.
 */
import { useEffect, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { CocSheet } from "@/components/coc-sheet";
import { DecimalInput } from "@/components/decimal-input";
import { cocDraft, issueCoc, issuedCoc, readCocDocument, saveCocFacts, type CocDraftView } from "@/lib/mes/api/coc";
import { factsFromRead, netKg, type CocAsk, type CocData, type CocFactsPatch, type CocPackFacts, type CocRead } from "@/lib/mes/rules/coc";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";

function fileData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "").replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("לא הצלחתי לקרוא את הקובץ"));
    reader.readAsDataURL(file);
  });
}

/** שורה קצרה של מה שנקרא — לאישור לפני השמירה */
function readSummary(read: CocRead): string[] {
  if (read.kind === "drawing") return ["שרטוט קו הסכין"];
  if (read.kind === "fsc")
    return read.fsc.map((f) => [f.org, f.licence, f.cert, f.validUntil ? `בתוקף עד ${fmtDate(f.validUntil)}` : "", f.status === "other" ? "לא בתוקף!" : ""].filter(Boolean).join(" · "));
  if (read.kind === "spec") return [[read.maker, read.grade, read.revision ? `עדכון ${read.revision}` : ""].filter(Boolean).join(" · "), ...read.props.map((p) => `${p.label}: ${p.value} ${p.unit}`.trim())];
  if (read.kind === "supplierCoc")
    return [[read.maker, read.material, read.code].filter(Boolean).join(" · "), [read.sheetW && read.sheetL ? `גיליון ${read.sheetW}×${read.sheetL}` : "", read.sheetKg ? `${read.sheetKg} ק״ג` : "", read.glue, read.docNo, read.orderNo].filter(Boolean).join(" · ")];
  return ["לא זוהה מסמך חומר (מפרט, תעודת ספק או רשומת FSC)"];
}

function UploadButton({ label, accept, onFile, busy }: { label: string; accept: string; onFile: (file: File) => void; busy: boolean }) {
  return (
    <label className={`inline-flex h-10 cursor-pointer items-center rounded-lg border border-line bg-card px-3 text-sm font-semibold ${busy ? "pointer-events-none opacity-50" : ""}`}>
      {label}
      <input
        type="file"
        accept={accept}
        className="sr-only"
        aria-label={label}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}

function MakerField({ label, value, suppliers, onSave, busy }: { label: string; value: string; suppliers: string[]; onSave: (v: string) => void; busy: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const id = `coc-makers-${label.length}`;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <input className="h-10 w-56 rounded-md border border-line bg-card px-2 text-sm" aria-label={label} list={id} value={text} placeholder="שם היצרן / הספק" onChange={(e) => setText(e.target.value)} />
      <datalist id={id}>
        {suppliers.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <BarButton tone="ghost" disabled={busy || !text.trim() || text.trim() === value} onClick={() => onSave(text.trim())}>
        שמירה
      </BarButton>
    </span>
  );
}

function WeightField({ value, onSave, busy }: { value: number; onSave: (v: number) => void; busy: boolean }) {
  const [n, setN] = useState(value);
  useEffect(() => setN(value), [value]);
  return (
    <span className="flex items-center gap-2">
      <DecimalInput className="h-10 w-24 rounded-md border border-line bg-card px-2 text-sm" aria-label="משקל יחידה בגרם" value={n} blankZero onValue={(v) => setN(v)} />
      <span className="text-sm text-muted">גרם</span>
      <BarButton tone="ghost" disabled={busy || !(n > 0) || n === value} onClick={() => onSave(n)}>
        שמירה
      </BarButton>
    </span>
  );
}

/**
 * אריזה ומשקל כולל של המשלוח (בעלים 26.10: "משקל האריזה הכללי גם חשוב"): יח׳ בקרטון, קרטונים, משטחים, משקל ברוטו,
 * והערת אריזה (נשמרת לפריט). מתחיל ממה שידוע — התעודה, תוויות המיכל, משקל הקרטון של הפריט.
 */
function PackField({ data, onSave, busy }: { data: CocData; onSave: (pack: CocPackFacts, note: string) => void; busy: boolean }) {
  const [pack, setPack] = useState<CocPackFacts>({ perCarton: data.pack.perCarton, cartons: data.pack.cartons, pallets: data.pack.pallets, grossKg: data.pack.grossKg });
  const [note, setNote] = useState(data.pack.note);
  const net = netKg(data);
  const field = (key: keyof CocPackFacts, label: string, width = "w-20") => (
    <label className="grid gap-0.5 text-xs text-muted">
      {label}
      <DecimalInput
        className={`h-10 ${width} rounded-md border border-line bg-card px-2 text-sm text-ink`}
        aria-label={label}
        value={pack[key]}
        blankZero
        onValue={(v) =>
          setPack((cur) => {
            const next = { ...cur, [key]: v };
            // יח׳ בקרטון → מספר הקרטונים לפי הכמות, כל עוד לא הוקלד אחרת
            if (key === "perCarton" && v > 0 && data.qty > 0 && (!cur.cartons || cur.cartons === Math.ceil(data.qty / (cur.perCarton || v)))) next.cartons = Math.ceil(data.qty / v);
            return next;
          })
        }
      />
    </label>
  );
  return (
    <span className="grid gap-2">
      <span className="flex flex-wrap items-end gap-2">
        {field("perCarton", "יח׳ בקרטון")}
        {field("cartons", "קרטונים")}
        {field("pallets", "משטחים", "w-16")}
        {field("grossKg", "משקל כולל (ק״ג)", "w-28")}
        <BarButton tone="ghost" disabled={busy || !(pack.grossKg > 0)} onClick={() => onSave(pack, note.trim())}>
          שמירה
        </BarButton>
      </span>
      <input
        className="h-10 w-full rounded-md border border-line bg-card px-2 text-sm"
        aria-label="הערה לאריזה"
        placeholder="הערה לאריזה (לא חובה): קרטונים סגורים בסרט, משטח עטוף בניילון נמתח"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {net > 0 ? <span className="text-xs text-muted">משקל המוצר בלי אריזה: {net.toLocaleString("en-US")} ק״ג ({data.qty.toLocaleString("en-US")} × {data.product.unitWeightG} גר׳)</span> : null}
    </span>
  );
}

/**
 * C.O.C לשורה אחת: השאלות, התצוגה וההנפקה. onPrint — הדפסת הדפים (מהדפדפן או לסוכן), אחרי שהמסך שם אותם בסט ההדפסה.
 */
export function CocLine({ deliveryId, jobNo, title, onPrint }: { deliveryId: string; jobNo: string; title: string; onPrint: (pages: CocData[]) => Promise<void> }) {
  const [view, setView] = useState<CocDraftView | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ read: CocRead; facts: CocFactsPatch } | null>(null);
  const [edit, setEdit] = useState(false);

  useEffect(() => {
    void cocDraft({ data: { deliveryId, jobNo } }).then((res) => (res.ok ? setView(res.data) : setError(res.error)));
  }, [deliveryId, jobNo]);

  async function save(facts: CocFactsPatch, done: string) {
    setBusy(true);
    setError("");
    const res = await saveCocFacts({ data: { deliveryId, jobNo, ...facts } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setView(res.data);
    setInfo(done);
  }

  async function upload(file: File, want: "drawing" | "doc") {
    setBusy(true);
    setError("");
    setInfo(`קורא את ${file.name}…`);
    try {
      const res = await readCocDocument({ data: { deliveryId, jobNo, name: file.name, mime: file.type, data: await fileData(file), want } });
      if (!res.ok) {
        setInfo("");
        return setError(res.error);
      }
      setInfo(res.data.how);
      if (view) setPending({ read: res.data, facts: factsFromRead(res.data, view.item) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "לא הצלחתי לקרוא את הקובץ");
    } finally {
      setBusy(false);
    }
  }

  async function issueAndPrint() {
    setBusy(true);
    setError("");
    const res = await issueCoc({ data: { deliveryId, jobNo } });
    if (!res.ok) {
      setBusy(false);
      return setError(res.error);
    }
    await onPrint([res.data.data]);
    const next = await cocDraft({ data: { deliveryId, jobNo } });
    if (next.ok) setView(next.data);
    setBusy(false);
    setInfo(`הונפקה מהדורה ${res.data.data.edition}`);
  }

  async function reprint(id: string) {
    setBusy(true);
    const res = await issuedCoc({ data: id });
    if (res.ok) await onPrint([res.data]);
    else setError(res.error);
    setBusy(false);
  }

  if (!view) return <p className="no-print text-sm text-muted">{error || "טוען C.O.C…"}</p>;
  const asks = view.asks;
  const control = (ask: CocAsk) => {
    if (ask.key === "boardMaker") return <MakerField label="יצרן הקרטון" value={view.item.boardMaker} suppliers={view.suppliers} busy={busy} onSave={(v) => void save({ item: { boardMaker: v } }, `יצרן הקרטון: ${v}`)} />;
    if (ask.key === "linerMaker") return <MakerField label="ספק הגלי" value={view.item.linerMaker} suppliers={view.suppliers} busy={busy} onSave={(v) => void save({ item: { linerMaker: v } }, `ספק הגלי: ${v}`)} />;
    if (ask.key === "unitWeight") return <WeightField value={view.item.unitWeightG} busy={busy} onSave={(v) => void save({ item: { unitWeightG: v } }, `משקל יחידה: ${v} גרם`)} />;
    if (ask.key === "pack")
      return (
        <PackField
          data={view.data}
          busy={busy}
          onSave={(pack, packNote) => void save({ pack, item: { packNote } }, `אריזה נשמרה · משקל כולל ${pack.grossKg} ק״ג`)}
        />
      );
    return <UploadButton label="העלאת מסמך" accept="application/pdf,image/png,image/jpeg" busy={busy} onFile={(f) => void upload(f, "doc")} />;
  };
  const shownAsks = edit ? allAsks(view) : asks;

  return (
    <section className="flex flex-col gap-3" aria-label={`C.O.C · ${title}`}>
      <div className="no-print rounded-xl border border-line bg-card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-bold">תעודת התאמה (C.O.C) · {title}</h2>
          <button type="button" className="text-sm font-semibold text-action-ink hover:underline" onClick={() => setEdit((v) => !v)}>
            {edit ? "רק מה שחסר" : "שינוי נתונים"}
          </button>
        </div>
        {shownAsks.length ? (
          <>
            <p className="mt-1 text-sm text-muted">{edit ? "הנתונים שנשמרים לפריט ולספק:" : "חסר בתעודה (מה שלא יושלם — הסעיף לא יודפס):"}</p>
            <ul className="mt-2 grid gap-2">
              {shownAsks.map((ask) => (
                <li key={ask.key} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0">
                  <span className="text-sm font-semibold">{ask.text}</span>
                  {control(ask)}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="mt-1 text-sm text-muted">כל הנתונים לתעודה קיימים.</p>
        )}
        {!edit ? (
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            מסמך ספק (רשומת FSC, תעודת ספק הגלי):
            <UploadButton label="העלאת מסמך" accept="application/pdf,image/png,image/jpeg" busy={busy} onFile={(f) => void upload(f, "doc")} />
          </p>
        ) : null}
        {pending ? (
          <div className="mt-3 rounded-lg border-2 border-action bg-card p-3" role="dialog" aria-label="אישור מה שנקרא">
            <p className="text-sm font-bold">{pending.read.how || "נקרא מהמסמך"}</p>
            <ul className="mt-1 list-disc ps-5 text-sm">
              {readSummary(pending.read).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            {pending.read.drawing ? <img src={pending.read.drawing} alt="השרטוט שנקרא" className="mt-2 max-h-40 rounded border border-line" /> : null}
            <div className="mt-3 flex gap-2">
              <BarButton
                disabled={busy || !Object.keys(pending.facts).length}
                onClick={() => {
                  const facts = pending.facts;
                  setPending(null);
                  void save(facts, "נשמר. בפעם הבאה של הפריט / הספק לא נשאל שוב");
                }}
              >
                אישור ושמירה
              </BarButton>
              <BarButton tone="ghost" onClick={() => setPending(null)}>
                ביטול
              </BarButton>
            </div>
          </div>
        ) : null}
        {error ? (
          <p className="mt-2 text-sm font-semibold text-[#b42318]" role="alert">
            {error}
          </p>
        ) : info ? (
          <p className="mt-2 text-sm text-muted" role="status">
            {info}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <BarButton disabled={busy || !view.canIssue} onClick={() => void issueAndPrint()}>
            {view.issued.length ? `הנפקה מחדש (מהדורה ${view.data.edition}) והדפסה` : "הנפקה והדפסה"}
          </BarButton>
          {!view.canIssue ? <span className="text-sm text-muted">הנפקת C.O.C — מנהל אדמיניסטרטיבי, מנהל ייצור או בעלים</span> : null}
        </div>
        {view.issued.length ? (
          <ul className="mt-2 grid gap-1 text-sm" aria-label="מהדורות שהונפקו">
            {view.issued.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">מהדורה {row.edition}</span>
                <span className="text-muted">
                  {fmtDateTime(row.at)} · {row.by}
                </span>
                <button type="button" className="text-sm font-semibold text-action-ink hover:underline" disabled={busy} onClick={() => void reprint(row.id)}>
                  הדפסה כפי שהונפקה
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="no-print overflow-x-auto">
        <CocSheet data={view.data} />
      </div>
    </section>
  );
}

/** במצב "שינוי נתונים": כל השדות שנשמרים, גם מה שכבר מולא */
function allAsks(view: CocDraftView): CocAsk[] {
  return [
    { key: "boardMaker", section: "material", text: "יצרן הקרטון המודפס" },
    ...(view.hasLiner ? [{ key: "linerMaker", section: "material", text: "ספק הקרטון הגלי (ח״צ)" } as CocAsk] : []),
    { key: "unitWeight", section: "product", text: "משקל יחידה (גרם)" },
    { key: "pack", section: "pack", text: "אריזה ומשקל כולל של המשלוח" },
    { key: "fsc", section: "material", text: "מסמך ספק: רשומת FSC / תעודת ספק הגלי" },
  ];
}
