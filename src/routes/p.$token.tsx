import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { agentMailQuote, agentOpen, agentPhoto, agentPrice, agentRequest, agentSaveQuotePdf, type AgentOpen, type AgentPhotoAnswer, type AgentPrice } from "@/lib/mes/api/agent";
import { QuoteDocSheet } from "@/components/quote-doc";
import { quoteDocNotes, safeSvg, type QuoteDoc } from "@/lib/mes/rules/quote-doc";
import { jpegsToPdf, toBase64 } from "@/lib/mes/jpeg-pdf";
import { sheetsToJpeg } from "@/lib/mes/page-raster";
import { AGENT_MAX_COLORS, AGENT_MAX_PANTONES, AGENT_MAX_TIERS, AGENT_QTY_PRESETS } from "@/lib/mes/rules/agent";
import { AtlasPicker, ChoiceSheet, QtySheet, SheetOptions } from "@/components/pack-choices";
import { ATLAS_TEXT_HE, DIE_CSS, QTY_TEXT_HE } from "@/lib/mes/rules/pack";
import type { BlankDescription, BoardMaterial, PhotoHoles } from "@/lib/mes/rules/die-layout";
import { GALLERY_ACCEPT } from "@/lib/mes/rules/phone";

/**
 * /p/<קוד> — דף התמחור לסוכן שטח (בעלים, 22.10.2026; סקיצה א׳ — צעד אחר צעד). דף נפרד: בלי תפריט ובלי קישור לשאר
 * המערכת; מי שיש לו את הקישור מתמחר לעצמו. צילום הקופסה → חומר, צבעים וגימורים (הבחירות מהמחירון של המפעל; ההדבקה
 * וסוגה מהצילום) → מחיר לכל כמות (עלות מהמחירון + המרווח של הקישור), ושליחת בקשה להצעה. השרת: lib/mes/api/agent.ts.
 */
export const Route = createFileRoute("/p/$token")({
  component: AgentPage,
  head: () => ({ meta: [{ title: "מחשבון אריזות · GoldLetter" }, { name: "robots", content: "noindex" }] }),
});

const GOLD = "linear-gradient(90deg,#c39540,#f2d47f,#c99b45)";
/** variant — הסכין של הסוג (4 פינות: 1 מודבקות, 2 משולשי גוסט); "" — ברירת המחדל של הסוג */
type Box = { style: string; styleName: string; L: string; W: string; D: string; glue: string; glueName: string; description?: BlankDescription; size?: string; svg?: string; source?: "photo" | "atlas"; variant?: string; photoHoles?: PhotoHoles | null };
// צלמית (thumb): הציור כולו בתוך המסגרת, לפי הצד הארוך — בלי זה קו סכין גבוה (4 / 6 פינות) נחתך (בעלים 23.10)

/** תמונה מוקטנת ל־1568 פיקסל (מספיק למדידה, ופחות זמן העלאה מהטלפון) */
function downscale(file: File, max = 1568): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("התמונה לא נקראה"))), "image/jpeg", 0.88);
    };
    img.onerror = () => reject(new Error("התמונה לא נקראה"));
    img.src = URL.createObjectURL(file);
  });
}
const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
const shekel = (n: number) => `₪${n.toLocaleString("he-IL", { minimumFractionDigits: n < 10 ? 2 : 0, maximumFractionDigits: n < 10 ? 3 : 0 })}`;

function AgentPage() {
  const { token } = Route.useParams();
  const [open, setOpen] = useState<AgentOpen | null>(null);
  const [fatal, setFatal] = useState("");
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // צעד 1: הקופסה
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  // מזהה התמחור (בעלים, 23.10: "ההצעה תכנס גם לניהול ההצעות"): קופסה אחת — הצעה אחת; תמחור חוזר (כמויות, גימורים)
  // מעדכן אותה, ושליחה / בקשה ממשיכות אותה. קופסה אחרת (סוג או מידות) — מזהה חדש
  const [pricingId, setPricingId] = useState(() => crypto.randomUUID());
  const boxKey = box ? [box.style, box.L, box.W, box.D, box.size ?? ""].join("|") : "";
  useEffect(() => setPricingId(crypto.randomUUID()), [boxKey]);
  // בחירה מהאטלס: החלון עם הצלמיות, והסוג שנבחר (ואז מזינים מידות)
  const [atlas, setAtlas] = useState(false);
  const [atlasStyle, setAtlasStyle] = useState("");
  const [editDims, setEditDims] = useState(false);
  // צעד 2: חומר וגימורים
  const [material, setMaterial] = useState<BoardMaterial>("duplex");
  const [gsm, setGsm] = useState(350);
  const [colors, setColors] = useState(4);
  const [pantones, setPantones] = useState(0);
  const [finishes, setFinishes] = useState<Record<string, string>>({});
  // חלון בחירה (בעלים, 24.10: "לחיצה על כל אחד תפתח אפשרות בחירה"): גימור — הבחירות שלו, חומר — המשקלים, והכמויות
  const [choose, setChoose] = useState<{ kind: "finish"; id: string } | { kind: "board" } | { kind: "qty" } | null>(null);
  // צעד 3: מחיר
  const [tiers, setTiers] = useState<number[]>([]);
  const [extraQty, setExtraQty] = useState("");
  const [price, setPrice] = useState<AgentPrice | null>(null);
  const [contact, setContact] = useState({ name: "", company: "", phone: "", email: "", note: "", website: "" });
  // תנאי תשלום (בעלים 25.10): "" — לקוח קיים, מהכרטיס; לקוח חדש — בוחרים (השרת לא מוציא הצעה בלי)
  const [terms, setTerms] = useState("");
  // מה שהזיהוי אמר על התמונה (GOLD-NEST 1.9.6: ההחלטה וההסבר), ומודל גיבוי — שהסוכן יידע לבדוק את המידות
  const [photoInfo, setPhotoInfo] = useState<{ note: string; backup: string } | null>(null);
  // "send" — שליחת הצעה ללקוח במייל (PDF); "whatsapp" — ה־PDF בוואטסאפ מהטלפון; "request" — בקשה להצעה מהמפעל
  // (בעלים, 23.10: "הצעת מחיר לוואטסאפ יוצאת במלל במקום ב PDF. כל הצעת מחיר צריכה להיות PDF")
  const [asking, setAsking] = useState<"" | "send" | "whatsapp" | "request">("");
  const [sent, setSent] = useState<{ quoteNo: string; to: string; mode: "send" | "whatsapp" | "request" } | null>(null);
  const [shareNote, setShareNote] = useState("");
  // הקישור ללקוח ל־PDF (בעלים, 24.10: "וואטסאפ לא נפתח"): דפדפן שלא משתף קובץ — וואטסאפ עם הקישור
  const [shareUrl, setShareUrl] = useState("");
  const [linkShare, setLinkShare] = useState(false);
  // מכתב ההצעה (PDF): נבנה מחוץ למסך, מצולם לדפים, ונשמר להורדה
  const [sheet, setSheet] = useState<QuoteDoc | null>(null);
  const [pdf, setPdf] = useState<Uint8Array | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void agentOpen({ data: { token } }).then((res) => {
      if (!res.ok) return setFatal(res.error);
      setOpen(res.data);
      setTiers(res.data.tiers);
    });
    // BotID על זיהוי התמונה (הקריאה עולה כסף) — רק באתר עצמו: במחשב מקומי אין את שירות Vercel והעטיפה שלו מפילה את הקריאה
    // (גם השרת לא בודק מחוץ ל־Vercel — bot-check.server)
    if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname))
      void import("botid/client/core").then(({ initBotId }) => initBotId({ protect: [{ path: agentPhoto.url, method: "POST" }] })).catch(() => undefined);
  }, [token]);

  const spec = useMemo(
    () =>
      box
        ? {
            style: box.style,
            styleName: box.styleName,
            params: box.style === "photoBlank" ? { description: box.description ?? {} } : { L: Number(box.L) || 0, W: Number(box.W) || 0, D: Number(box.D) || 0, ...(box.variant ? { variant: Number(box.variant) } : {}), ...(box.photoHoles ? { photoHoles: box.photoHoles } : {}) },
            material,
            gsm,
            colors,
            pantones,
            finishes,
            glue: box.glue,
            tiers,
          }
        : null,
    [box, material, gsm, colors, pantones, finishes, tiers],
  );

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setError("");
    setAtlasStyle("");
    setEditDims(false);
    let blob: Blob;
    try {
      blob = await downscale(file);
    } catch {
      return setError("התמונה לא נקראה — נסו תמונה אחרת");
    }
    try {
      setPhoto({ blob, url: URL.createObjectURL(blob) });
      setBox(null);
      setPhotoInfo(null);
      setBusy("מזהה את הקופסה…");
      const res = await agentPhoto({ data: { token, images: [{ type: "image/jpeg", data: await base64(blob) }] } });
      setBusy("");
      if (!res.ok) return setError(res.error);
      const a: AgentPhotoAnswer = res.data;
      if (a.kind === "retry") return setError(a.text);
      setPhotoInfo({ note: a.note, backup: a.backupNote });
      if (a.kind === "box") {
        setBox({ style: a.style, styleName: a.styleName, L: String(a.L), W: String(a.W), D: String(a.D), glue: a.glue, glueName: a.glueName, svg: a.svg, photoHoles: a.photoHoles });
        if (a.material !== material) pickMaterial(a.material);
      } else setBox({ style: "photoBlank", styleName: a.styleName, L: "", W: "", D: "", glue: "", glueName: "", description: a.description, size: a.size, svg: a.svg });
    } catch (e) {
      setBusy("");
      setError(`הזיהוי לא הצליח: ${e instanceof Error ? e.message : typeof e === "object" && e ? JSON.stringify(e).slice(0, 200) : String(e)}. אפשר להזין מידות ידנית`);
    }
  }

  function pickMaterial(id: BoardMaterial) {
    setMaterial(id);
    const m = open?.materials.find((x) => x.id === id);
    if (m) setGsm(m.gsm);
  }

  function toggleFinish(id: string, choices: { id: string }[]) {
    setFinishes((cur) => {
      const next = { ...cur };
      if (id in next) delete next[id];
      else next[id] = choices[0]?.id ?? "";
      return next;
    });
  }

  async function calc(nextTiers = tiers) {
    if (!spec) return;
    setError("");
    setBusy("מחשב מחיר…");
    const res = await agentPrice({ data: { token, spec: { ...spec, tiers: nextTiers }, pricingId } });
    setBusy("");
    if (!res.ok) return setError(res.error);
    setPrice(res.data);
    setStep(3);
  }

  function addQty() {
    const q = Math.round(Number(extraQty.replace(/[,\s]/g, "")));
    if (!(q >= 100) || tiers.includes(q) || tiers.length >= AGENT_MAX_TIERS) return;
    const next = [...tiers, q].sort((a, b) => a - b);
    setTiers(next);
    setExtraQty("");
    void calc(next);
  }
  function removeQty(q: number) {
    if (tiers.length <= 1) return;
    const next = tiers.filter((x) => x !== q);
    setTiers(next);
    void calc(next);
  }

  async function sendRequest(mode: "send" | "whatsapp" | "request") {
    if (!spec || !price || !open) return;
    setError("");
    setBusy(mode === "send" ? "מכין את ההצעה…" : "שולח…");
    const res = await agentRequest({ data: { token, spec, contact, mode, website: contact.website, pricingId, terms, photo: photo ? { type: "image/jpeg", data: await base64(photo.blob) } : null } });
    if (!res.ok) {
      setBusy("");
      return setError(res.error);
    }
    const done = res.data;
    const { quoteNo } = done;
    // מכתב ההצעה עם השרטוט הקטן והמידות → PDF
    let bytes: Uint8Array | null = null;
    try {
      // מכתב אחד עם האתר (בעלים 25.10: "הפורמט צריך להיות זהה כמו בהצעה החדשה עם השרטוט עם המפרט"): components/quote-doc
      setSheet({
        plant: done.plant,
        quoteNo,
        date: done.date,
        version: 1,
        to: { name: contact.company || contact.name, address: done.address, city: done.city, phone: contact.phone, contact: contact.company ? contact.name : "" },
        product: { title: price.summary, spec: "", finishes: price.finishesText, addons: price.addonsText, dims: box && box.style !== "photoBlank" ? `${box.L} × ${box.W} × ${box.D}` : "", blank: price.blank, svg: safeSvg(price.svg), image: "" },
        rows: price.rows,
        vatRate: done.vatRate,
        currency: done.currency,
        notes: quoteDocNotes({ vatRate: done.vatRate, currency: done.currency, terms: done.terms, newDie: true, shipIncluded: done.shipIncluded, fromPhotoOrSizes: true, validDays: done.validDays }),
        seller: open.linkName,
      });
      await new Promise((r) => window.setTimeout(r, 120));
      if (sheetRef.current) bytes = jpegsToPdf(await sheetsToJpeg(sheetRef.current, ".agent-quote"));
    } catch {
      bytes = null;
    } finally {
      setSheet(null);
    }
    setPdf(bytes);
    setShareUrl("");
    setLinkShare(false);
    // ה־PDF נשמר עם ההצעה (ובמשימה של המכירות), ומקבל קישור ללקוח — לשליחה בוואטסאפ גם מדפדפן שלא משתף קבצים
    if (bytes) {
      setBusy("מכין את ה־PDF…");
      const saved = await agentSaveQuotePdf({ data: { token, quoteNo, pdf: toBase64(bytes) } }).catch(() => null);
      if (saved?.ok) setShareUrl(saved.data.shareUrl);
    }
    if (mode === "send") {
      if (!bytes) {
        setBusy("");
        return setError(`ההצעה ${quoteNo} נפתחה, אבל ה־PDF לא נוצר — נסו שוב מהמסך הבא או שתפו בוואטסאפ`);
      }
      setBusy("שולח ללקוח…");
      const mail = await agentMailQuote({ data: { token, quoteNo, pdf: toBase64(bytes) } });
      setBusy("");
      if (!mail.ok) return setError(mail.error);
      setSent({ quoteNo, to: mail.data.to, mode });
    } else if (mode === "whatsapp") {
      if (!bytes) {
        setBusy("");
        return setError(`ההצעה ${quoteNo} נפתחה, אבל ה־PDF לא נוצר — נסו שוב`);
      }
      setBusy("");
      setSent({ quoteNo, to: "", mode });
    } else {
      setBusy("");
      setSent({ quoteNo, to: "", mode });
    }
    setShareNote("");
    setStep(4);
  }

  /**
   * ה־PDF בוואטסאפ: חלון השיתוף של הטלפון עם הקובץ (בוחרים וואטסאפ ואת איש הקשר — יוצא כמסמך). בלחיצה, כדי שהדפדפן
   * יאפשר את חלון השיתוף. דפדפן בלי שיתוף קבצים (מחשב) — ה־PDF יורד, וּוואטסאפ נפתח לצרף אותו.
   */
  async function sharePdf() {
    if (!pdf || !sent) return;
    setShareNote("");
    const name = `הצעת מחיר ${sent.quoteNo.replace(/\//g, "-")}.pdf`;
    const file = new File([pdf as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" });
    // הקובץ בלבד (בלי כותרת וטקסט) — הצורה שהכי הרבה דפדפנים מקבלים
    if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        if ((e as { name?: string }).name === "AbortError") return;
      }
    }
    // הדפדפן לא משתף קובץ (Samsung Internet, מחשב) — וואטסאפ עם קישור ל־PDF; בלי קישור — הורדה
    if (shareUrl) {
      setLinkShare(true);
      setShareNote("הדפדפן לא שיתף את הקובץ — שולחים ללקוח קישור ל־PDF:");
    } else {
      downloadPdf();
      setShareNote("הדפדפן לא שיתף את הקובץ: ה־PDF ירד — צרפו אותו בוואטסאפ");
    }
  }
  const waLink = shareUrl && sent ? `https://wa.me/?text=${encodeURIComponent(`הצעת מחיר ${sent.quoteNo} — ${open?.plantName ?? "GoldLetter"}\n${window.location.origin}${shareUrl}`)}` : "";

  function downloadPdf() {
    if (!pdf || !sent) return;
    const url = URL.createObjectURL(new Blob([pdf as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `הצעת מחיר ${sent.quoteNo.replace(/\//g, "-")}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  const boxReady = Boolean(box && (box.style === "photoBlank" || (Number(box.L) > 0 && Number(box.W) > 0 && Number(box.D) > 0)));

  if (fatal) return <Frame step={0}><p className="py-16 text-center text-lg text-[#555]" role="alert">{fatal}</p></Frame>;
  if (!open) return <Frame step={0}><p className="py-16 text-center text-[#777]">טוען…</p></Frame>;

  return (
    <Frame step={step}>
      {busy ? (
        <p className="rounded-2xl bg-[#fbf6ea] px-4 py-3 text-center text-[15px] font-semibold text-[#8a6a22]" role="status">
          {busy}
        </p>
      ) : null}
      {error ? (
        <p className="rounded-2xl bg-[#fdeeee] px-4 py-3 text-[15px] text-[#9a2b2b]" role="alert">
          {error}
        </p>
      ) : null}

      {step === 1 ? (
        <section aria-label="צילום" className="flex flex-1 flex-col gap-4">
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <h1 className="text-[26px] font-bold">צלמו את הקופסה</h1>
              <p className="text-[15px] text-[#777]">פרוסה או סגורה, כל הקופסה בתמונה, עדיף עם סרגל לידה</p>
            </div>
            {/* בחירה מהאטלס — צלמיות עם קו הסכין של כל סוג (בעלים, 22.10) */}
            <button type="button" aria-label="בחירה מהאטלס" className="grid shrink-0 justify-items-center gap-1 rounded-2xl border-[1.5px] border-[#eadfc8] bg-[#fbf6ea] px-3 py-2 text-[13px] font-semibold text-[#8a6a22]" onClick={() => setAtlas(true)}>
              <AtlasIcon />
              מהאטלס
            </button>
          </div>
          <div className="relative grid min-h-[300px] flex-1 place-items-center overflow-hidden rounded-3xl border-[1.5px] border-[#eadfc8] bg-[#f7f4ee]">
            {photo ? <img src={photo.url} alt="הקופסה" className="max-h-[360px] w-full object-contain" /> : <BoxArt />}
            {box && box.source !== "atlas" ? (
              <div className="absolute inset-x-3 bottom-3 rounded-2xl bg-white px-4 py-3 shadow-[0_6px_18px_rgba(0,0,0,.08)]" aria-label="זוהתה">
                <b className="block text-[16px]">זוהתה: {box.styleName}</b>
                {photoInfo?.backup ? <p className="text-[13px] font-semibold text-[#b45309]" role="status">{photoInfo.backup}</p> : null}
                {box.style === "photoBlank" ? (
                  <span className="text-[15px] font-semibold text-[#a07a2c]">{box.size} מ״מ · קו סכין מהצילום</span>
                ) : editDims ? (
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {(["L", "W", "D"] as const).map((k) => (
                      <label key={k} className="grid text-[12px] text-[#777]">
                        {k === "L" ? "אורך" : k === "W" ? "רוחב" : "גובה"}
                        <input inputMode="decimal" aria-label={k === "L" ? "אורך" : k === "W" ? "רוחב" : "גובה"} className="h-10 w-full min-w-0 rounded-xl border border-[#e7e2d6] px-2 text-[16px]" value={box[k]} onChange={(e) => setBox({ ...box, [k]: e.target.value })} />
                      </label>
                    ))}
                  </div>
                ) : (
                  <span className="text-[15px]">
                    {/* bdi: רצף המידות מבודד משמאל לימין — אחרת בעברית "80 × 40 × 120" מוצג הפוך */}
                    <bdi dir="ltr" className="font-semibold text-[#a07a2c]">{`${box.L} × ${box.W} × ${box.D}`}</bdi>{" "}
                    מ״מ ·{" "}
                    <button type="button" className="font-semibold text-[#a07a2c] underline" onClick={() => setEditDims(true)}>
                      תיקון מידות
                    </button>
                  </span>
                )}
                {photoInfo?.note ? <p className="mt-1 line-clamp-2 text-[12px] text-[#777]">{photoInfo.note}</p> : null}
              </div>
            ) : null}
          </div>
          {box?.svg && !editDims && box.source !== "atlas" ? (
            <figure className="die m-0 rounded-2xl border border-[#eee] bg-white p-2" aria-label="קו הסכין">
              <style>{DIE_CSS}</style>
              <span dangerouslySetInnerHTML={{ __html: box.svg }} />
              <figcaption className="text-center text-[13px] text-[#888]">{box.style === "photoBlank" ? "קו סכין שצויר מהצילום — סוג שאינו ברשימה" : `קו הסכין של ${box.styleName} במידות שנמדדו`}</figcaption>
            </figure>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="h-12 rounded-2xl bg-[#111] text-[16px] font-semibold text-white" onClick={() => camRef.current?.click()}>
              📷 צילום
            </button>
            <button type="button" className="h-12 rounded-2xl border-[1.5px] border-[#ddd] bg-white text-[16px] font-semibold" onClick={() => pickRef.current?.click()}>
              מהגלריה
            </button>
          </div>
          <input ref={camRef} type="file" accept="image/*" capture="environment" className="sr-only" aria-label="צילום קופסה" onChange={(e) => void onPhoto(e.target.files?.[0]).finally(() => (e.target.value = ""))} />
          <input ref={pickRef} type="file" accept={GALLERY_ACCEPT} className="sr-only" aria-label="תמונת קופסה" onChange={(e) => void onPhoto(e.target.files?.[0]).finally(() => (e.target.value = ""))} />
          {atlasStyle && open.styles.some((s) => s.id === atlasStyle) ? (
            <AtlasBox key={atlasStyle} style={open.styles.find((s) => s.id === atlasStyle)!} onPick={setBox} onChange={() => setAtlas(true)} />
          ) : (
            <button type="button" className="text-[15px] font-semibold text-[#a07a2c]" onClick={() => setAtlas(true)}>
              אין תמונה? בחירה מהאטלס והזנת מידות
            </button>
          )}
          {atlas ? (
            <AtlasPicker
              text={ATLAS_TEXT_HE}
              styles={open.styles}
              onClose={() => setAtlas(false)}
              onPick={(id) => {
                setAtlasStyle(id);
                setAtlas(false);
                setBox(null);
                setError("");
              }}
            />
          ) : null}
          <Primary disabled={!boxReady || Boolean(busy)} onClick={() => setStep(2)}>
            המשך
          </Primary>
        </section>
      ) : null}

      {step === 2 && box ? (
        <section aria-label="חומר וגימורים" className="flex flex-1 flex-col gap-4">
          <div>
            <h1 className="text-[26px] font-bold">חומר הקופסה?</h1>
            <p className="text-[15px] text-[#777]">{box.styleName}</p>
          </div>
          <div className="grid gap-2" role="radiogroup" aria-label="חומר">
            {open.materials.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={material === m.id}
                className={`flex items-center justify-between gap-3 rounded-2xl border-[1.5px] px-4 py-3 text-start ${material === m.id ? "border-[#c39540] bg-[#fbf6ea]" : "border-[#e7e2d6] bg-white"}`}
                onClick={() => {
                  if (material !== m.id) pickMaterial(m.id);
                  setChoose({ kind: "board" });
                }}
              >
                <span>
                  <b className="text-[17px]">{m.name}</b>
                  <small className="block text-[14px] text-[#777]">{m.hint}</small>
                </span>
                {material === m.id ? <b className="shrink-0 rounded-full bg-white px-3 py-1 text-[14px] text-[#a07a2c]">{gsm} גר׳</b> : null}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Stepper label="צבעים" value={colors} min={0} max={AGENT_MAX_COLORS} onChange={setColors} />
            <Stepper label="פנטונים" hint={open.pantones ? "יקר יותר מצבע רגיל" : "בקרוב"} value={pantones} min={0} max={AGENT_MAX_PANTONES} onChange={setPantones} disabled={!open.pantones} />
          </div>
          <div>
            <p className="mb-2 text-[14px] font-semibold text-[#8a7a5a]">גימורים</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="גימורים">
              {open.finishes.map((f) => {
                const picked = f.id in finishes ? f.choices.find((c) => c.id === finishes[f.id]) : undefined;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={f.id in finishes}
                    className={`rounded-full border-[1.5px] px-4 py-2 text-[15px] ${f.id in finishes ? "border-[#111] bg-[#111] text-white" : "border-[#e7e2d6] bg-white"}`}
                    onClick={() => (f.choices.length > 1 ? setChoose({ kind: "finish", id: f.id }) : toggleFinish(f.id, f.choices))}
                  >
                    {f.label}
                    {picked && f.choices.length > 1 ? ` · ${picked.name}` : ""}
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <p className="mb-2 text-[14px] font-semibold text-[#8a7a5a]">כמויות</p>
            <button type="button" aria-label="שינוי כמויות" className="flex w-full flex-wrap items-center gap-2 rounded-2xl border-[1.5px] border-[#e7e2d6] bg-white px-4 py-3 text-start" onClick={() => setChoose({ kind: "qty" })}>
              {tiers.map((q) => (
                <span key={q} className="rounded-full bg-[#f7f4ee] px-3 py-1 text-[14px]">
                  {q.toLocaleString("he-IL")}
                </span>
              ))}
              <span className="ms-auto text-[14px] font-semibold text-[#a07a2c]">שינוי</span>
            </button>
          </div>
          <p className="rounded-2xl bg-[#f7f4ee] px-4 py-3 text-[14px] text-[#555]" aria-label="הדבקה">
            {box.glue ? `הדבקה: ${box.glueName} — ${box.source === "atlas" ? "לפי הסוג שנבחר" : "לפי הקופסה שבצילום"}` : "הדבקה: לא נדרשת לקופסה הזו"}
          </p>
          <div className="mt-auto grid grid-cols-[auto_1fr] gap-2">
            <Back onClick={() => setStep(1)} />
            <button type="button" disabled={Boolean(busy)} className="h-14 rounded-[18px] bg-[#111] text-[18px] font-semibold text-white disabled:opacity-50" onClick={() => void calc()}>
              חשב מחיר
            </button>
          </div>
          {choose?.kind === "board"
            ? (() => {
                const m = open.materials.find((x) => x.id === material);
                return m ? (
                  <ChoiceSheet title={m.name} onClose={() => setChoose(null)}>
                    <SheetOptions
                      label={material === "duplex" ? "משקל הקרטון" : "משקל הגיליון המודפס"}
                      options={m.gsms.map((g) => ({ id: String(g), name: `${g} גר׳` }))}
                      value={String(gsm)}
                      onPick={(v) => {
                        setGsm(Number(v));
                        setChoose(null);
                      }}
                    />
                  </ChoiceSheet>
                ) : null;
              })()
            : null}
          {choose?.kind === "finish"
            ? (() => {
                const f = open.finishes.find((x) => x.id === choose.id);
                return f ? (
                  <ChoiceSheet title={f.label} onClose={() => setChoose(null)}>
                    <SheetOptions
                      label={`סוג ה${f.label}`}
                      options={f.choices}
                      value={finishes[f.id] ?? ""}
                      onPick={(v) => {
                        setFinishes((cur) => ({ ...cur, [f.id]: v }));
                        setChoose(null);
                      }}
                    />
                    {f.id in finishes ? (
                      <button
                        type="button"
                        className="mt-3 h-12 w-full rounded-2xl border-[1.5px] border-[#ddd] bg-white text-[16px]"
                        onClick={() => {
                          toggleFinish(f.id, f.choices);
                          setChoose(null);
                        }}
                      >
                        בלי {f.label}
                      </button>
                    ) : null}
                  </ChoiceSheet>
                ) : null;
              })()
            : null}
          {choose?.kind === "qty" ? (
            <QtySheet text={QTY_TEXT_HE} presets={AGENT_QTY_PRESETS} tiers={tiers} max={AGENT_MAX_TIERS} format={(q) => q.toLocaleString("he-IL")} onChange={setTiers} onClose={() => setChoose(null)} />
          ) : null}
        </section>
      ) : null}

      {step === 3 && price ? (
        <section aria-label="מחיר" className="flex flex-1 flex-col gap-3">
          <div>
            <h1 className="text-[26px] font-bold">המחיר שלכם</h1>
            <p className="text-[15px] text-[#777]">{[price.summary, price.finishesText, price.addonsText].filter(Boolean).join(" · ")}</p>
          </div>
          {price.svg ? (
            <figure className="die m-0 flex items-center gap-3 rounded-2xl border border-[#eee] bg-white p-2" aria-label="השרטוט">
              <style>{DIE_CSS}</style>
              <span className="grid w-28 shrink-0 place-items-center [&_svg]:max-h-[90px]" dangerouslySetInnerHTML={{ __html: price.svg }} />
              <figcaption className="text-[13px] text-[#666]">
                קו הסכין במידות שנבחרו{price.blank ? (
                  <>
                    {" "}· פריסה <bdi dir="ltr">{price.blank}</bdi> מ״מ
                  </>
                ) : null}
              </figcaption>
            </figure>
          ) : null}
          <table className="w-full border-collapse text-[16px]" aria-label="מחיר לכל כמות">
            <tbody>
              {price.rows.map((r) => (
                <tr key={r.qty} className="border-b border-[#eee]">
                  <td className="py-3">{r.qty.toLocaleString("he-IL")} יח׳</td>
                  <td className="py-3 font-bold text-[#a07a2c]">{shekel(r.unit)}</td>
                  <td className="py-3 text-left font-bold">{shekel(r.total)}</td>
                  <td className="w-8 py-3 text-left">
                    {price.rows.length > 1 ? (
                      <button type="button" aria-label={`הסרת ${r.qty}`} className="text-[#bbb]" onClick={() => removeQty(r.qty)}>
                        ✕
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {tiers.length < AGENT_MAX_TIERS ? (
            <div className="flex gap-2">
              <input inputMode="numeric" aria-label="כמות נוספת" placeholder="כמות נוספת" className="h-11 min-w-0 flex-1 rounded-xl border border-[#e7e2d6] px-3 text-[16px]" value={extraQty} onChange={(e) => setExtraQty(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addQty()} />
              <button type="button" className="h-11 rounded-xl border-[1.5px] border-[#ddd] px-4 font-semibold" onClick={addQty}>
                הוספה
              </button>
            </div>
          ) : null}
          <p className="text-[13px] text-[#999]">{price.notes.join(" · ")}</p>
          {asking ? (
            <div className="grid gap-2 rounded-2xl border border-[#eadfc8] bg-[#fffdf8] p-3" role="group" aria-label={asking === "send" ? "שליחה ללקוח" : asking === "whatsapp" ? "שליחה בוואטסאפ" : "בקשה להצעה"}>
              <p className="text-[14px] font-semibold text-[#8a6a22]">{asking === "send" ? "ההצעה תישלח ללקוח במייל כ־PDF, עם השרטוט והמידות" : asking === "whatsapp" ? "ההצעה תצא כ־PDF עם השרטוט והמידות — שולחים אותה בוואטסאפ במסך הבא" : "הבקשה תגיע למפעל, ונחזור עם הצעה"}</p>
              {(
                [
                  ["name", "שם"],
                  ["company", "חברה"],
                  ["phone", "טלפון"],
                  ["email", asking === "send" ? "מייל הלקוח" : "מייל"],
                ] as const
              ).map(([k, label]) => (
                <input key={k} aria-label={label} placeholder={label} inputMode={k === "phone" ? "tel" : k === "email" ? "email" : undefined} className="h-11 w-full min-w-0 rounded-xl border border-[#e7e2d6] bg-white px-3 text-[16px]" value={contact[k]} onChange={(e) => setContact({ ...contact, [k]: e.target.value })} />
              ))}
              {/* תנאי תשלום (בעלים 25.10): לקוח קיים — מהכרטיס, אלא אם נבחר אחרת; לקוח חדש — בוחרים */}
              <label className="grid gap-1 text-[13px] font-semibold text-[#555]">
                תנאי תשלום
                <select aria-label="תנאי תשלום" className="h-11 w-full min-w-0 rounded-xl border border-[#e7e2d6] bg-white px-3 text-[16px] font-normal text-[#111]" value={terms} onChange={(e) => setTerms(e.target.value)}>
                  <option value="">לקוח קיים — לפי הכרטיס</option>
                  {open.paymentTerms.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <textarea aria-label="הערה" placeholder="הערה (לא חובה)" rows={2} className="rounded-xl border border-[#e7e2d6] bg-white px-3 py-2 text-[16px]" value={contact.note} onChange={(e) => setContact({ ...contact, note: e.target.value })} />
              <input tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={contact.website} onChange={(e) => setContact({ ...contact, website: e.target.value })} />
              <Primary disabled={Boolean(busy)} onClick={() => void sendRequest(asking)}>
                שליחה
              </Primary>
              <button type="button" className="text-[14px] text-[#888]" onClick={() => setAsking("")}>
                ביטול
              </button>
            </div>
          ) : (
            <>
              <Primary onClick={() => setAsking("send")}>שליחת הצעה ללקוח במייל</Primary>
              <button type="button" className="h-14 rounded-[18px] border-[1.5px] border-[#c39540] bg-white text-[18px] font-semibold" onClick={() => setAsking("request")}>
                בקשה להצעה מהמפעל
              </button>
            </>
          )}
          {asking ? null : (
            <button type="button" className="h-14 rounded-[18px] border-[1.5px] border-[#ddd] bg-white text-[18px] font-semibold" onClick={() => setAsking("whatsapp")}>
              שליחה בוואטסאפ (PDF)
            </button>
          )}
          <Back onClick={() => setStep(2)} wide />
        </section>
      ) : null}

      {step === 4 ? (
        <section aria-label="נשלח" className="grid flex-1 place-content-center gap-3 text-center">
          <div className="mx-auto grid size-16 place-items-center rounded-full text-3xl" style={{ background: GOLD }}>
            ✓
          </div>
          <h1 className="text-[24px] font-bold">{sent?.mode === "send" ? "ההצעה נשלחה" : sent?.mode === "whatsapp" ? "ההצעה מוכנה" : "הבקשה נשלחה"}</h1>
          <p className="text-[15px] text-[#555]">
            {sent?.mode === "send" ? (
              <>
                הצעה {sent.quoteNo} נשלחה ל־<bdi dir="ltr">{sent.to}</bdi>.
              </>
            ) : sent?.mode === "whatsapp" ? (
              <>הצעה {sent.quoteNo} מוכנה כ־PDF — שלחו אותה ללקוח בוואטסאפ.</>
            ) : (
              <>מספר הבקשה {sent?.quoteNo}. נחזור אליכם עם הצעה מסודרת.</>
            )}
          </p>
          {pdf ? (
            <button
              type="button"
              className={`mx-auto h-12 rounded-2xl px-6 font-semibold ${sent?.mode === "whatsapp" ? "bg-[#111] text-white" : "border-[1.5px] border-[#ddd] bg-white"}`}
              onClick={() => void sharePdf()}
            >
              שליחה בוואטסאפ
            </button>
          ) : null}
          {shareNote ? <p role="status" className="text-[14px] text-[#8a6a22]">{shareNote}</p> : null}
          {linkShare && waLink ? (
            <a className="mx-auto grid h-12 place-items-center rounded-2xl bg-[#25d366] px-6 font-semibold text-white" href={waLink} target="_blank" rel="noreferrer">
              פתיחת וואטסאפ עם קישור ל־PDF
            </a>
          ) : null}
          {pdf ? (
            <button type="button" className="mx-auto h-12 rounded-2xl border-[1.5px] border-[#ddd] bg-white px-6 font-semibold" onClick={downloadPdf}>
              הורדת PDF
            </button>
          ) : null}
          <button
            type="button"
            className="font-semibold text-[#a07a2c]"
            onClick={() => {
              setStep(1);
              setPhoto(null);
              setBox(null);
              setPrice(null);
              setAsking("");
              setFinishes({});
              setPdf(null);
              setSent(null);
            }}
          >
            תמחור קופסה נוספת
          </button>
        </section>
      ) : null}
      {sheet ? (
        <div ref={sheetRef} aria-hidden className="pointer-events-none fixed -left-[10000px] top-0">
          <QuoteDocSheet doc={sheet} />
        </div>
      ) : null}
    </Frame>
  );
}

function Frame({ step, children }: { step: number; children: React.ReactNode }) {
  return (
    <div dir="rtl" lang="he" className="min-h-dvh bg-[#f3f0ea] font-[Heebo,Arial,sans-serif] text-[#111]">
      <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col gap-4 bg-white px-5 pb-6 pt-5 sm:my-6 sm:min-h-[760px] sm:rounded-[32px] sm:shadow-[0_18px_40px_rgba(0,0,0,.08)]">
        <header className="flex items-center justify-between">
          <img src="/brand/goldletter-logo.png" alt="GoldLetter" className="h-6 w-auto" />
          {step ? (
            <div className="flex gap-1.5" aria-label={`שלב ${Math.min(step, 3)} מתוך 3`}>
              {[1, 2, 3].map((i) => (
                <i key={i} className="h-1 w-7 rounded" style={{ background: i <= step ? GOLD : "#e7e2d6" }} />
              ))}
            </div>
          ) : null}
        </header>
        {children}
      </main>
    </div>
  );
}

function Primary({ children, disabled, onClick }: { children: React.ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} className="h-14 rounded-[18px] text-[18px] font-semibold text-[#111] disabled:opacity-40" style={{ background: GOLD }} onClick={onClick}>
      {children}
    </button>
  );
}

function Back({ onClick, wide }: { onClick: () => void; wide?: boolean }) {
  return (
    <button type="button" className={`h-14 rounded-[18px] border-[1.5px] border-[#ddd] bg-white px-5 text-[16px] ${wide ? "" : ""}`} onClick={onClick}>
      חזרה
    </button>
  );
}

function Stepper({ label, hint, value, min, max, onChange, disabled }: { label: string; hint?: string; value: number; min: number; max: number; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <div className={`rounded-2xl border-[1.5px] border-[#e7e2d6] px-3 py-2 ${disabled ? "opacity-50" : ""}`} role="group" aria-label={label}>
      <p className="text-[13px] text-[#8a7a5a]">
        {label}
        {hint ? <span className="text-[#aaa]"> · {hint}</span> : null}
      </p>
      <div className="flex items-center justify-between">
        <button type="button" disabled={disabled || value <= min} aria-label={`פחות ${label}`} className="size-9 rounded-full border border-[#ddd] text-[20px]" onClick={() => onChange(value - 1)}>
          −
        </button>
        <b className="text-[22px]" aria-live="polite">
          {value}
        </b>
        <button type="button" disabled={disabled || value >= max} aria-label={`עוד ${label}`} className="size-9 rounded-full border border-[#ddd] text-[20px]" onClick={() => onChange(value + 1)}>
          +
        </button>
      </div>
    </div>
  );
}

/** הסוג שנבחר מהאטלס: הצלמית, השם ו"החלפה", ושדות המידות — כשהן מלאות, זו הקופסה */
function AtlasBox({ style, onPick, onChange }: { style: AgentOpen["styles"][number]; onPick: (b: Box | null) => void; onChange: () => void }) {
  const [dims, setDims] = useState({ L: "", W: "", D: "" });
  // הסכין של הסוג (בעלים 25.10: "שני אלה הם אותו דבר, שניהם 4 פינות" — אריח אחד, הסכין נבחרת אחריו)
  // בלי ברירת מחדל (BIO — הקרובה למידות) — "": אוטומטי, כמו קודם
  const [variant, setVariant] = useState(style.variants?.def ?? "");
  useEffect(() => {
    const ok = style.params.every((p) => Number(dims[p.key as "L" | "W" | "D"]) > 0);
    onPick(ok ? { style: style.id, styleName: style.name, L: dims.L, W: dims.W, D: dims.D, glue: style.glue, glueName: style.glueName, svg: style.svg, source: "atlas", variant } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- לפי המידות והסכין
  }, [dims.L, dims.W, dims.D, variant]);
  return (
    <div className="die grid gap-3 rounded-2xl border-[1.5px] border-[#eadfc8] bg-[#fffdf8] p-3" role="group" aria-label="נבחר מהאטלס">
      <style>{DIE_CSS}</style>
      <div className="flex items-center gap-3">
        <span className="thumb grid size-20 shrink-0 place-items-center overflow-hidden rounded-xl bg-white p-1" dangerouslySetInnerHTML={{ __html: style.svg }} />
        <div className="flex-1">
          <b className="block text-[16px] leading-tight">{style.short}</b>
          <button type="button" className="text-[14px] font-semibold text-[#a07a2c] underline" onClick={onChange}>
            החלפה
          </button>
        </div>
      </div>
      {style.variants ? (
        <label className="grid gap-1 text-[13px] font-semibold text-[#555]">
          {style.variants.title}
          <select aria-label={style.variants.title} className="h-11 w-full min-w-0 rounded-xl border border-[#e7e2d6] bg-white px-3 text-[16px] font-normal text-[#111]" value={variant} onChange={(e) => setVariant(e.target.value)}>
            {style.variants.def === "" ? <option value="">אוטומטי — לפי המידות</option> : null}
            {style.variants.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="grid grid-cols-3 gap-2">
        {style.params.map((p) => (
          // בטלפון שלושה שדות בשורה: הכותרת בלי ההסבר שבסוגריים ("אורך בסיס L"), המלאה — בריחוף ולקורא המסך
          <label key={p.key} className="grid min-w-0 content-end gap-0.5 text-[12px] leading-tight text-[#777]" title={p.label}>
            {p.label.split(" (")[0]}
            <input inputMode="decimal" aria-label={p.label} placeholder={p.def != null ? String(p.def) : ""} className="h-10 w-full min-w-0 rounded-xl border border-[#e7e2d6] bg-white px-2 text-[16px]" value={dims[p.key as "L" | "W" | "D"] ?? ""} onChange={(e) => setDims((cur) => ({ ...cur, [p.key]: e.target.value }))} />
          </label>
        ))}
      </div>
    </div>
  );
}

/** צלמית לכפתור האטלס: ארבע פריסות קטנות */
function AtlasIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
    </svg>
  );
}

/** קופסה מצוירת — עד שיש צילום */
function BoxArt() {
  return (
    <svg viewBox="0 0 200 170" className="h-[200px] w-[220px]" aria-hidden="true">
      <g fill="#fff" stroke="#2b2b2b" strokeWidth="2" strokeLinejoin="round">
        <path d="M60 40 L120 22 L160 40 L100 58 Z" />
        <path d="M60 40 L100 58 L100 150 L60 132 Z" />
        <path d="M100 58 L160 40 L160 132 L100 150 Z" />
        <path d="M60 40 L52 26 L112 8 L120 22" fill="none" />
      </g>
      <g fill="none" stroke="#c39540" strokeWidth="1.6" strokeDasharray="5 4">
        <path d="M54 36 L120 16 L166 37 L166 136 L100 156 L54 136 Z" />
      </g>
    </svg>
  );
}


