/**
 * כלי סידור הסכינים (GOLD-NEST בתוך GOLD FLOW, שלב 1 — 19.10.2026). אותו כלי בהצעת מחיר ("קליטה מקובץ סכין")
 * ובמסך קדם דפוס (/die-layout). שלושה מקורות ליחידה:
 * • קובץ סכין — PDF / CF2 (AI שמור כ־PDF); אפשר לתקן לכל צבע את התפקיד (חיתוך / ביג / … / התעלם);
 * • ממידות — סגנון קופסה ומידות פנימיות (מחולל GOLD-NEST);
 * • מתמונה — עד 6 תמונות של אותה קופסה פרוסה ליד סרגל (בטלפון "📷 צלם" פותח את המצלמה). אי התאמה בין התמונות —
 *   אזהרה ועצירה; אחד הסגנונות — הסגנון והמידות ממלאים את "ממידות" (מסומנים) לאישור; קופסה שאינה אחד הסגנונות
 *   (GOLD-NEST 1.5) — קו הסכין שלה מצויר מתיאור הפריסה בתמונה (סגנון photoBlank), ומסדרים אותו ישר מכאן.
 * ואז הסידור על הגיליון (שוליים, רווחים, סיבובים) → תצוגה, מדדים, PDF ו־CF2 → onApply(layout).
 * חומר (בעלים, 22.10.2026): בכל סגנון בוחרים דופלקס / גל E / גל B — החומר קובע את העובי ואת כל התוספות בסכין; ברשימת
 * הסגנונות — לאיזה חומרים כל סגנון נבנה. מההצעה: בלי הצמדה דופלקס (בעובי הנייר), הצמדה — הגל שלה. מכסה תואם: בסגנון
 * שיש לו מכסה מזינים את הבסיס, והמכסה מחושב לבד לפי העובי ומרווח החומר; השניים מסודרים כסט.
 * בחירת הסגנון (בעלים, 22.10.2026: "בחירה צריכה שמות מקוצרים, ותמונות של הפריסה"): אריחים — תמונת הפריסה של הסגנון
 * ושם קצר — במקום רשימה נפתחת; הנבחר מוצג עם תמונתו, "החלפה" פותח את כל הסגנונות.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { BarButton, Note, useProfile } from "@/components/mes-ui";
import { addPhotoRef } from "@/lib/mes/api/ai-photo";
import { hasRole } from "@/lib/mes/rules/roles";
import { GALLERY_ACCEPT } from "@/lib/mes/rules/phone";
import { dieAnalyze, dieGenerate, dieNest, diePhoto, dieRoles, dieStylePreviews, dieStyles, type NestAnswer, type PhotoAnswer } from "@/lib/mes/die-layout-api";
import { dieLevelFromLayout, knifeTotal, materialForCaliper, newDieCost, paramsOnStyleChange, photoStyle, styleShort, variantChoices, type BlankDescription, type DieLayoutRules, type QuoteBoard, type QuoteLayout } from "@/lib/mes/rules/die-layout";

/** פרמטר בחירה (choice) — החומר: value 'duplex' / 'E' / 'B', short לרשימה, caliper — העובי שהחומר נותן */
type ChoiceOption = { value: string; label: string; short?: string; caliper?: number };
type StyleParam = { key: string; label: string; unit?: string; def?: number | string | null; auto: boolean | string; min?: number; max?: number; step?: number; main: boolean; hint?: string; type?: string; options?: ChoiceOption[] };
/** template: סגנון שנבנה מסכין של סכינאי (BIO) — מתחיל תמיד מברירות המחדל שלו; materials — החומרים שהסגנון נבנה להם; lid — יש לו מכסה תואם */
type DieStyle = { id: string; name: string; ref: string; desc: string; template?: boolean; materials?: string[]; lid?: boolean; params: StyleParam[] };
type Dim = { key: string; label: string; nominal?: number; value: number | string };
type DieInfo = {
  colors: { color: string; paths: number; length: number; role: string }[];
  types: { type: number; count: number; w: number; h: number; svg: string; color: string; autoCrease: boolean }[];
  generated?: {
    name: string;
    dims: Dim[];
    warnings: string[];
    params?: { material?: string; caliper?: number };
    lid?: { dims: Dim[]; clearance: number; lidDepth: number; params?: { material?: string; caliper?: number } };
  };
};

/** החומרים שהסגנון נבנה להם, בשמות הקצרים (דופלקס / גל E) — ברשימת הסגנונות */
function materialsOf(s: DieStyle): string {
  const opts = s.params.find((p) => p.key === "material")?.options ?? [];
  return (s.materials ?? []).map((m) => opts.find((o) => o.value === m)?.short ?? m).join(" / ");
}

// הציור ממוקם בתוך המסגרת (absolute), לא "גובה 100%" בתוך grid — כמו DIE_CSS ב־rules/pack (קו גבוה נחתך בטלפון)
const THUMB_CSS = `.style-thumb{position:relative}.style-thumb svg{position:absolute;top:4%;left:4%;width:92%;height:92%}.style-thumb path{vector-effect:non-scaling-stroke}.style-thumb .r-cut{fill:none;stroke:#d6006e;stroke-width:1.1}.style-thumb .r-crease,.style-thumb .r-rcrease{fill:none;stroke:#1f6fd1;stroke-width:1.1;stroke-dasharray:3 2}.style-thumb .r-perf,.style-thumb .r-partial{fill:none;stroke:#2f855a;stroke-width:1.1}`;

/** תמונת הפריסה של סגנון (קו הסכין במידות ברירת המחדל); עד שהיא נטענת — מקום ריק באותו גודל, בלי קפיצה */
function StyleThumb({ svg, className }: { svg?: string; className: string }) {
  return svg ? <span aria-hidden="true" className={`style-thumb grid place-items-center overflow-hidden rounded bg-white p-0.5 ${className}`} dangerouslySetInnerHTML={{ __html: svg }} /> : <span aria-hidden="true" className={`rounded bg-paper ${className}`} />;
}

/** בחירת הסגנון: הנבחר — תמונה, שם קצר והחומרים, ו"החלפה"; פתוח — אריח לכל סגנון (תמונת הפריסה ושם קצר) */
function StylePicker({ styles, value, previews, onPick }: { styles: DieStyle[]; value: string; previews: Record<string, string>; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const cur = styles.find((s) => s.id === value);
  return (
    <div className="grid gap-0.5 text-xs text-muted">
      <style>{THUMB_CSS}</style>
      <span id="style-picker-label">סגנון קופסה</span>
      {open ? (
        <div role="radiogroup" aria-labelledby="style-picker-label" className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-6">
          {styles.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={s.id === value}
              title={s.name}
              className={`grid content-start gap-0.5 rounded-md border p-1 text-center ${s.id === value ? "border-action bg-action-tint" : "border-line bg-card"}`}
              onClick={() => {
                onPick(s.id);
                setOpen(false);
              }}
            >
              <StyleThumb svg={previews[s.id]} className="h-20 w-full" />
              <span className="text-[13px] font-semibold leading-tight text-ink">{styleShort(s)}</span>
              {materialsOf(s) ? <span className="text-[11px] leading-tight text-muted">{materialsOf(s)}</span> : null}
            </button>
          ))}
        </div>
      ) : (
        <button type="button" aria-label={`סגנון קופסה: ${cur ? styleShort(cur) : ""} — החלפה`} aria-expanded="false" title={cur?.name} className="flex items-center gap-2 rounded-md border border-line bg-card p-1 text-start" onClick={() => setOpen(true)}>
          <StyleThumb svg={cur ? previews[cur.id] : ""} className="h-14 w-20 shrink-0" />
          <span className="grid min-w-0 flex-1">
            <b className="text-sm text-ink">{cur ? styleShort(cur) : "…"}</b>
            {cur && materialsOf(cur) ? <span className="text-[11px]">{materialsOf(cur)}</span> : null}
          </span>
          <span className="shrink-0 px-1 font-semibold text-action-ink">החלפה</span>
        </button>
      )}
    </div>
  );
}

const ROLES: [string, string][] = [
  ["cut", "חיתוך"],
  ["crease", "ביג"],
  ["rcrease", "ביג הפוך"],
  ["perf", "פרפורציה"],
  ["partial", "ריץ"],
  ["ignore", "התעלם"],
];
const LEVEL_NAME = { easy: "קל", normal: "רגיל", hard: "קשה" } as const;
const MAX_PHOTOS = 6;

const FIELD = "h-10 w-full min-w-0 rounded-md border border-line bg-card px-2 text-sm text-ink outline-none focus:border-action";
const SVG_CSS = `
.die-svg svg { width: 100%; height: auto; max-height: 60vh; }
.die-svg .r-cut, .die-svg .r-crease, .die-svg .r-rcrease, .die-svg .r-perf, .die-svg .r-partial { fill: none; stroke-width: .6; vector-effect: non-scaling-stroke; }
.die-svg .r-cut { stroke: #d6006e; }
.die-svg .r-crease { stroke: #1f6fd1; }
.die-svg .r-rcrease { stroke: #2f9e6b; }
.die-svg .r-perf { stroke: #e8892b; stroke-dasharray: 3 2; }
.die-svg .r-partial { stroke: #7a3fb0; stroke-dasharray: 6 2 1 2; }
.die-svg .sheet-bg { fill: #fff; }
.die-svg .sheet-usable { fill: none; stroke: #9aa3b5; stroke-width: .5; stroke-dasharray: 4 3; vector-effect: non-scaling-stroke; }
.die-svg .gripper { fill: #d9ad4b; fill-opacity: .25; }
`;

function Num({ label, value, onChange, step, hint }: { label: string; value: number | string; onChange: (v: string) => void; step?: number; hint?: string }) {
  return (
    <label className="grid gap-0.5 text-xs text-muted" title={hint}>
      {label}
      <input className={FIELD} inputMode="decimal" step={step} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export const asBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** תמונה מוקטנת ל־1568 פיקסל (כמו ב־GOLD-NEST): מספיק למדידה, ופחות זמן העלאה מהטלפון */
export function downscale(file: File, max = 1568): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("המרת התמונה נכשלה"))), "image/jpeg", 0.9);
    };
    img.onerror = () => reject(new Error("לא ניתן לקרוא את התמונה"));
    img.src = URL.createObjectURL(file);
  });
}

export function DieLayoutTool({
  sheetW,
  sheetH,
  rules,
  applyLabel,
  onApply,
  board,
  start = "file",
}: {
  /** גיליון ההצעה במ״מ (אפשר לשנות בכלי) */
  sheetW: number;
  sheetH: number;
  /** ספי המורכבות ותעריפי המבלט מהמחירון (תצוגה מקדימה) */
  rules?: DieLayoutRules;
  applyLabel: string;
  /** בלי onApply (מודול הצעות המחיר כבוי) — אין כפתור שליחה להצעה; PDF ו־CF2 נשארים */
  onApply?: (layout: QuoteLayout) => void | Promise<void>;
  /** החומר מההצעה (הצמדה / גל / גרמאז׳): ברירת המחדל של "ממידות" */
  board?: QuoteBoard;
  /** הלשונית בפתיחה: קובץ סכין, ממידות (האטלס) או מתמונה — מהכפתור שנלחץ בהצעה */
  start?: "file" | "gen" | "photo";
}) {
  const [tab, setTab] = useState<"file" | "gen" | "photo">(start);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  // קובץ סכין
  const [file, setFile] = useState<{ ref: string; name: string } | null>(null);
  const [info, setInfo] = useState<DieInfo | null>(null);
  const [roles, setRoles] = useState<Record<string, string>>({});
  // ממידות
  const [styles, setStyles] = useState<DieStyle[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [styleId, setStyleId] = useState("ste");
  const [params, setParams] = useState<Record<string, string>>(() => (board ? { material: board.material, ...(board.caliper ? { caliper: String(board.caliper) } : {}) } : {}));
  // מכסה תואם לבסיס, וגובה המכסה (ריק = גובה הבסיס + 2)
  const [lid, setLid] = useState(false);
  const [lidDepth, setLidDepth] = useState("");
  const [suggested, setSuggested] = useState<string[]>([]);
  const [fromPhoto, setFromPhoto] = useState(false);
  const [gen, setGen] = useState<DieInfo | null>(null);
  // תמונות
  const [photos, setPhotos] = useState<{ blob: Blob; url: string }[]>([]);
  const [photoMsg, setPhotoMsg] = useState<{ ok: boolean; text: string; list?: string[]; details?: string } | null>(null);
  // קופסה שאינה אחד הסגנונות: קו הסכין מתיאור הפריסה בתמונה (photoBlank) — היחידה לסידור כשמסדרים מ"מתמונה"
  const [blank, setBlank] = useState<{ description: BlankDescription; info: DieInfo } | null>(null);
  const [badPhotos, setBadPhotos] = useState<number[]>([]);
  // התשובה האחרונה מהתמונה — לשמירה כתמונת בדיקה להשוואת המודלים (בעלים)
  const [lastPhoto, setLastPhoto] = useState<{ style: string; L: number; W: number; D: number } | null>(null);
  const owner = hasRole(useProfile(), "owner");
  // הסידור
  const [settings, setSettings] = useState({ sheetW: String(sheetW || 700), sheetH: String(sheetH || 1000), gripper: "bottom", gripperMm: "12", antiGripperMm: "10", sideMm: "10", gapX: "4", gapY: "4", rotations: "0,180", style: "max", timeLimit: "15" });
  const [result, setResult] = useState<NestAnswer | null>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void dieStyles().then((res) => {
      if (!res.ok) return setError(res.error);
      const list = JSON.parse(res.data.stylesJson) as DieStyle[];
      setStyles(list);
    });
    void dieStylePreviews().then((res) => {
      if (res.ok) setPreviews(res.data.previews);
    });
  }, []);
  const style = styles.find((s) => s.id === styleId);
  const withLid = Boolean(style?.lid && lid);

  // תצוגה מקדימה של היחידה ממידות (בהשהיה קצרה בזמן הקלדה)
  const genKey = JSON.stringify([styleId, params, withLid, lidDepth]);
  useEffect(() => {
    if (tab !== "gen" || !style) return;
    const t = window.setTimeout(() => {
      void dieGenerate({ data: { style: styleId, params: genParams(params), lid: withLid, lidDepth: Number(lidDepth) || 0 } }).then((res) => {
        if (res.ok) setGen(JSON.parse(res.data.infoJson) as DieInfo);
        else setGen(null);
      });
    }, 350);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- לפי הסגנון והמידות בלבד
  }, [genKey, tab, Boolean(style)]);

  async function onFile(f: File | undefined) {
    if (!f) return;
    setError("");
    setResult(null);
    if (f.size > 3_200_000) return setError("קובץ הסכין גדול מדי (עד כ־3MB). שומרים PDF של קו הסכין בלבד, בלי הגרפיקה");
    setBusy("קורא את קובץ הסכין…");
    const res = await dieAnalyze({ data: { name: f.name, data: await asBase64(f) } });
    setBusy("");
    if (!res.ok) return setError(res.error);
    setFile({ ref: res.data.ref, name: res.data.name });
    const parsed = JSON.parse(res.data.infoJson) as DieInfo;
    setInfo(parsed);
    setRoles(Object.fromEntries(parsed.colors.map((c) => [c.color, c.role])));
  }

  async function refreshRoles() {
    if (!file) return;
    setBusy("מזהה מחדש לפי התפקידים…");
    const res = await dieRoles({ data: { ref: file.ref, name: file.name, roles } });
    setBusy("");
    if (!res.ok) return setError(res.error);
    setInfo(JSON.parse(res.data.infoJson) as DieInfo);
    setResult(null);
  }

  async function addPhotos(list: FileList | null) {
    if (!list?.length) return;
    const files = [...list];
    if (photos.length + files.length > MAX_PHOTOS) setPhotoMsg({ ok: false, text: `עד ${MAX_PHOTOS} תמונות של אותה קופסה — נוספו הראשונות.` });
    const added: { blob: Blob; url: string }[] = [];
    for (const f of files.slice(0, MAX_PHOTOS - photos.length)) {
      try {
        const blob = await downscale(f);
        added.push({ blob, url: URL.createObjectURL(blob) });
      } catch (e) {
        setPhotoMsg({ ok: false, text: e instanceof Error ? e.message : "התמונה לא נקראה" });
      }
    }
    setPhotos((cur) => [...cur, ...added]);
    setBadPhotos([]);
  }

  async function suggest() {
    if (!photos.length) return;
    setPhotoMsg(null);
    setBlank(null);
    setBadPhotos([]);
    setBusy(photos.length > 1 ? `מנתח ${photos.length} תמונות ובודק שהן של אותה קופסה…` : "מנתח את התמונה…");
    const images = await Promise.all(photos.map(async (p) => ({ type: "image/jpeg", data: await asBase64(p.blob) })));
    const res = await diePhoto({ data: { images } });
    setBusy("");
    if (!res.ok) return setPhotoMsg({ ok: false, text: res.error });
    const answer: PhotoAnswer = res.data;
    if (answer.kind === "mismatch") {
      // אי התאמה: מסמנים את התמונות שהוזכרו, ולא ממלאים כלום
      setBadPhotos([...new Set([...answer.mismatch.matchAll(/תמונה (\d+)/g)].map((m) => Number(m[1])))]);
      const name = (id: string) => styles.find((s) => s.id === id)?.name ?? id;
      return setPhotoMsg({
        ok: false,
        text: `אי התאמה בין התמונות — לא ממשיכים. ${answer.mismatch}`,
        list: answer.photos.map((p) => `תמונה ${p.photo}: ${name(p.style)} · L ${p.L || "—"} · W ${p.W || "—"} · D ${p.D || "—"}${p.note ? ` · ${p.note}` : ""}`),
      });
    }
    const sure = `ודאות ${{ low: "נמוכה", medium: "בינונית", high: "גבוהה" }[answer.confidence] ?? answer.confidence}${answer.rulerFound ? "" : ", לא זוהה סרגל"}`;
    setLastPhoto({ style: answer.known && answer.style ? answer.style : "none", L: answer.L, W: answer.W, D: answer.D });
    if (!answer.known || !answer.style) {
      // לא בדיוק אחד הסגנונות: לא בוחרים סגנון ולא ממלאים — קו הסכין שלה מצויר מתיאור הפריסה (photoBlank); מה שהמודל ראה ב"פרטים"
      const near = answer.nearName ? `נראית דומה ל״${answer.nearName}״, אבל יש בה מה שאין בסגנון הזה${answer.unexplained.length ? `: ${answer.unexplained.join(", ")}` : ""}.` : "";
      const details = [near, answer.notes, ...answer.blankWarnings].filter(Boolean).join(" ");
      const retry = "צלמו שוב מלמעלה, כל הפריסה בתמונה וסרגל לידה.";
      if (!answer.blank) return setPhotoMsg({ ok: false, text: `לא נבנה קו סכין מהתמונה. ${answer.blankError ? `${answer.blankError}. ` : ""}${retry}`, details });
      setBusy("מצייר את קו הסכין מהתמונה…");
      const g = await dieGenerate({ data: { style: "photoBlank", params: { description: answer.blank } } });
      setBusy("");
      if (!g.ok) return setPhotoMsg({ ok: false, text: `לא נבנה קו סכין מהתמונה. ${g.error}. ${retry}`, details });
      const holes = Array.isArray(answer.blank.holes) ? answer.blank.holes.length : 0;
      setBlank({ description: answer.blank, info: JSON.parse(g.data.infoJson) as DieInfo });
      return setPhotoMsg({ ok: true, text: `קו סכין מהתמונה · ${answer.blankSize} מ״מ${holes ? ` · ${holes} חורים וחריצים` : ""}. המידות מוערכות מהתמונה (${sure}): בודקים מול הדוגמה לפני ייצור.`, details });
    }
    // זוהה: הסגנון בונה את הסכין, מהתמונה רק המידות (שאר השדות — ברירות המחדל של הסגנון)
    // סגנון שהוסתר מהרשימה (lidTray) — האריח והסכין שלו במסך (4 פינות, סכין 2)
    const shown = photoStyle(answer.style);
    setStyleId(shown.style);
    // החומר לפי העובי שהמודל העריך (התמונה לא אומרת אם זה גל)
    setParams({ L: String(answer.L), W: String(answer.W), D: String(answer.D), caliper: String(answer.caliper), material: materialForCaliper(answer.caliper), ...shown.params });
    setSuggested(["L", "W", "D", "caliper"]);
    setFromPhoto(true);
    setPhotoMsg({ ok: true, text: `זוהה: ${answer.styleName}. ${answer.count > 1 ? `מ־${answer.count} תמונות של אותה קופסה` : "מהתמונה"} (${sure}). ${answer.notes} ${answer.accuracy}` });
    setTab("gen");
  }

  async function run() {
    setError("");
    setResult(null);
    // מ"מתמונה" עם קו סכין מתמונה — היחידה היא photoBlank מהתיאור; אחרת — הטופס של "ממידות"
    const photoUnit = tab === "photo" ? blank : null;
    const from = tab === "file" ? "file" : photoUnit || fromPhoto ? "photo" : "generator";
    if (from === "file" && !file) return setError("לא נקלט קובץ סכין");
    setBusy("מסדר על הגיליון…");
    const res = await dieNest({
      data: {
        ref: file?.ref ?? "",
        name: file?.name ?? "",
        from,
        settings: {
          ...Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, k === "gripper" || k === "style" || k === "rotations" ? v : Number(v)])),
          rotations: settings.rotations.split(",").map(Number),
          genStyle: from === "file" ? "" : photoUnit ? "photoBlank" : styleId,
          genParams: from === "file" ? {} : photoUnit ? { description: photoUnit.description } : genParams(params),
          genLid: from !== "file" && !photoUnit && withLid,
          genLidDepth: from !== "file" && !photoUnit && withLid ? Number(lidDepth) || 0 : 0,
          roles: from === "file" ? roles : {},
        },
      },
    });
    setBusy("");
    if (!res.ok) return setError(res.error);
    if (!res.data.layout) return setError("לא נכנסה אף יחידה בגיליון — גיליון גדול יותר, שוליים קטנים יותר או סיבוב נוסף");
    setResult(res.data);
  }

  const layout = result?.layout ?? null;
  const preview = useMemo(() => (layout ? { level: dieLevelFromLayout(layout.metrics, rules), cost: newDieCost(layout.metrics, rules) } : null), [layout, rules]);
  const set = (key: keyof typeof settings) => (v: string) => setSettings((cur) => ({ ...cur, [key]: v }));

  return (
    <div className="grid gap-3">
      <style>{SVG_CSS}</style>
      <Note text={error} />
      {busy ? (
        <p className="text-sm font-semibold text-action-ink" role="status">
          {busy}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="מקור היחידה">
        {(
          [
            ["file", "קובץ סכין"],
            ["gen", "ממידות"],
            ["photo", "מתמונה"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`h-10 rounded-md border px-3 text-sm font-semibold ${tab === id ? "border-action bg-action-tint text-title" : "border-line bg-card text-muted"}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === "file" ? (
        <section className="grid gap-2" aria-label="קובץ סכין">
          <label className="flex min-h-12 cursor-pointer items-center justify-center rounded-lg border border-dashed border-line bg-paper px-3 text-sm">
            <span className="font-semibold text-action-ink">{file ? `${file.name} — החלפת קובץ` : "PDF או CF2 של קו הסכין (one-up)"}</span>
            <input type="file" accept="application/pdf,.pdf,.cf2" className="sr-only" aria-label="קובץ סכין" onChange={(e) => void onFile(e.target.files?.[0])} />
          </label>
          {info ? (
            <>
              <div className="flex flex-wrap gap-2">
                {info.types.map((t) => (
                  <figure key={t.type} className="die-svg w-36 rounded-md border border-line bg-card p-1 text-center text-xs">
                    <span dangerouslySetInnerHTML={{ __html: t.svg }} />
                    <figcaption>
                      {t.w}×{t.h} מ״מ{t.count > 1 ? ` · ×${t.count}` : ""}
                    </figcaption>
                  </figure>
                ))}
                {!info.types.length ? <p className="text-sm font-semibold text-hold-ink">לא זוהו יחידות — בודקים את תפקידי הצבעים</p> : null}
              </div>
              <table className="w-full text-sm" aria-label="צבעי הקווים">
                <tbody>
                  {info.colors.map((c) => (
                    <tr key={c.color}>
                      <td className="w-6">
                        <span className="inline-block size-4 rounded border border-line" style={{ background: c.color }} />
                      </td>
                      <td dir="ltr" className="text-left text-xs text-muted">
                        {c.color} · {Math.round(c.length)} מ״מ
                      </td>
                      <td>
                        <select aria-label={`תפקיד ${c.color}`} className={FIELD} value={roles[c.color] ?? c.role} onChange={(e) => setRoles((cur) => ({ ...cur, [c.color]: e.target.value }))}>
                          {ROLES.map(([id, name]) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div>
                <BarButton tone="ghost" onClick={() => void refreshRoles()}>
                  עדכון זיהוי לפי התפקידים
                </BarButton>
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      {tab === "gen" ? (
        <section className="grid gap-2" aria-label="יחידה ממידות">
          <StylePicker
            styles={styles}
            value={styleId}
            previews={previews}
            onPick={(id) => {
              const next = styles.find((s) => s.id === id);
              setStyleId(id);
              setParams((cur) => paramsOnStyleChange(next, cur));
              setSuggested([]);
              setFromPhoto(false);
            }}
          />
          {style ? <p className="text-xs text-muted">{style.desc}</p> : null}
          {board && board.material !== "duplex" ? (
            <p className="text-xs text-muted">
              מההצעה: הצמדה על {board.material === "B" ? "גל B" : "גל E"} (עובי הגיליון בהצעה {board.quoteCaliper} מ״מ, לגובה משטח). לסכין — העובי של החומר, אפשר לשנות.
            </p>
          ) : null}
          {owner && fromPhoto && lastPhoto && photos[0] ? <SaveAsTestPhoto photo={photos[0].blob} answer={lastPhoto} styles={styles} /> : null}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(style?.params ?? [])
              .filter((p) => p.main || variantChoices(p))
              .map((p) => {
                const variant = variantChoices(p);
                // הסכין של הסגנון (4 פינות: מודבקות / משולשי גוסט; BIO: שניצל / 3 / pack / המבורגר) — בשמות, לא מספר
                if (variant)
                  return (
                    <label key={p.key} className="grid gap-0.5 text-xs text-muted" title={p.label}>
                      {variant.title}
                      <select
                        className={FIELD}
                        aria-label={variant.title}
                        value={params[p.key] || String(p.def ?? "")}
                        onChange={(e) => setParams((cur) => ({ ...cur, [p.key]: e.target.value }))}
                      >
                        {p.def == null ? <option value="">{typeof p.auto === "string" ? `אוטומטי — ${p.auto}` : "אוטומטי"}</option> : null}
                        {variant.options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                return p.type === "choice" ? (
                  <label key={p.key} className="grid gap-0.5 text-xs text-muted" title={p.hint}>
                    {p.label}
                    <select
                      className={FIELD}
                      aria-label={p.label}
                      value={params[p.key] || String(p.def ?? "")}
                      onChange={(e) => {
                        // חומר אחר — העובי חוזר לשל החומר (ריק: המחולל נותן את העובי של החומר, או של הסגנון בחומר שלו)
                        setParams((cur) => ({ ...cur, [p.key]: e.target.value, ...(p.key === "material" ? { caliper: "" } : {}) }));
                        setSuggested((cur) => cur.filter((k) => k !== p.key && k !== "caliper"));
                      }}
                    >
                      {(p.options ?? []).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                <label key={p.key} className="grid gap-0.5 text-xs text-muted" title={p.hint}>
                  {p.label} ({p.unit})
                  <input
                    className={`${FIELD} ${suggested.includes(p.key) ? "border-action bg-action-tint" : ""}`}
                    inputMode="decimal"
                    aria-label={p.label}
                    placeholder={p.key === "caliper" && style ? caliperDefault(style, params.material) : p.def != null ? String(p.def) : p.auto ? "אוטו׳" : ""}
                    value={params[p.key] ?? ""}
                    onChange={(e) => {
                      setParams((cur) => ({ ...cur, [p.key]: e.target.value }));
                      setSuggested((cur) => cur.filter((k) => k !== p.key));
                    }}
                  />
                </label>
                );
              })}
          </div>
          {style?.lid ? (
            <div className="flex flex-wrap items-end gap-3" role="group" aria-label="מכסה תואם">
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" className="size-5" checked={lid} onChange={(e) => setLid(e.target.checked)} />
                מכסה תואם (לפי העובי)
              </label>
              {lid ? (
                <label className="grid w-36 gap-0.5 text-xs text-muted">
                  גובה המכסה (מ״מ)
                  <input className={FIELD} inputMode="decimal" aria-label="גובה המכסה" placeholder={lidDepthDefault(style, params)} value={lidDepth} onChange={(e) => setLidDepth(e.target.value)} />
                </label>
              ) : null}
            </div>
          ) : null}
          <details>
            <summary className="cursor-pointer text-sm text-action-ink">לשוניות, כנפיים ורדיוסים (ריק = אוטומטי)</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(style?.params ?? [])
                .filter((p) => !p.main && !variantChoices(p))
                .map((p) => (
                  <label key={p.key} className="grid gap-0.5 text-xs text-muted" title={p.hint}>
                    {p.label} ({p.unit})
                    <input className={FIELD} inputMode="decimal" placeholder={p.def != null ? String(p.def) : p.auto ? "אוטו׳" : ""} value={params[p.key] ?? ""} onChange={(e) => setParams((cur) => ({ ...cur, [p.key]: e.target.value }))} />
                  </label>
                ))}
            </div>
          </details>
          {gen?.generated?.params?.material ? (
            <p className="text-xs" aria-label="חומר ועובי">
              {boardText(style, gen.generated.params)}
              {gen.generated.lid ? ` · מכסה: מרווח ${gen.generated.lid.clearance} מ״מ לכל צד, גובה ${gen.generated.lid.lidDepth} מ״מ` : ""}
            </p>
          ) : null}
          {gen?.types[0] ? (
            <div className="flex flex-wrap items-start gap-3">
              {[gen.types[0], ...(gen.generated?.lid && gen.types[1] ? [gen.types[1]] : [])].map((t, i) => {
                const dims = i === 0 ? gen.generated?.dims : gen.generated?.lid?.dims;
                const name = gen.generated?.lid ? (i === 0 ? "בסיס" : "מכסה") : "";
                return (
                  <div key={i} className="flex flex-wrap items-start gap-3" aria-label={name || undefined}>
                    <figure className="die-svg m-0 w-48 rounded-md border border-line bg-card p-1">
                      {name ? <figcaption className="text-xs font-semibold">{name}</figcaption> : null}
                      <span dangerouslySetInnerHTML={{ __html: t.svg }} />
                    </figure>
                    {dims?.length ? (
                      <table className="text-xs" aria-label={name ? `מידות בין ביג לביג — ${name}` : "מידות בין ביג לביג"}>
                        <tbody>
                          {dims.map((d) => (
                            <tr key={d.key}>
                              <td className="pe-2 text-muted">{d.label}</td>
                              <td dir="ltr" className="font-semibold">
                                {d.value}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
          {gen?.generated?.warnings?.length ? <p className="text-xs font-semibold text-hold-ink">{gen.generated.warnings.join(" · ")}</p> : null}
          {photoMsg?.ok && !blank ? <p className="rounded-md bg-action-tint px-2 py-1 text-xs">{photoMsg.text}</p> : null}
        </section>
      ) : null}

      {tab === "photo" ? (
        <section className="grid gap-2" aria-label="מתמונה">
          <p className="text-xs text-muted">קופסה פרוסה ליד סרגל. אפשר עד 6 תמונות של אותה קופסה (כולה, זווית אחרת, קרוב על כנף) — הן נבדקות יחד, ואם הן לא מתאימות לא ממשיכים.</p>
          <div className="flex flex-wrap gap-2">
            <BarButton tone="ghost" onClick={() => camRef.current?.click()}>
              📷 צלם
            </BarButton>
            <BarButton tone="ghost" onClick={() => pickRef.current?.click()}>
              הוסף תמונות
            </BarButton>
            <BarButton disabled={!photos.length || Boolean(busy)} onClick={() => void suggest()}>
              {photos.length > 1 ? `הצע מ־${photos.length} התמונות` : "הצע מהתמונה"}
            </BarButton>
            <input
              ref={camRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              aria-label="צילום קופסה"
              onChange={(e) => {
                void addPhotos(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={pickRef}
              type="file"
              accept={GALLERY_ACCEPT}
              multiple
              className="sr-only"
              aria-label="תמונות קופסה"
              onChange={(e) => {
                void addPhotos(e.target.files);
                e.target.value = "";
              }}
            />
          </div>
          {photos.length ? (
            <div className="flex flex-wrap gap-2" aria-label="התמונות">
              {photos.map((p, i) => (
                <figure key={p.url} className="relative m-0">
                  <img src={p.url} alt={`תמונה ${i + 1}`} className={`size-16 rounded-md object-cover ${badPhotos.includes(i + 1) ? "border-2 border-late-ink" : "border border-line"}`} />
                  <span className="absolute end-1 top-1 rounded bg-card px-1 text-[11px] font-bold">{i + 1}</span>
                  <button
                    type="button"
                    aria-label={`הסרת תמונה ${i + 1}`}
                    className="absolute -start-2 -top-2 grid size-6 place-items-center rounded-full border border-line bg-card text-sm font-bold text-late-ink"
                    onClick={() => {
                      URL.revokeObjectURL(p.url);
                      setPhotos((cur) => cur.filter((x) => x !== p));
                      setBadPhotos([]);
                      setPhotoMsg(null);
                      setBlank(null);
                    }}
                  >
                    ×
                  </button>
                </figure>
              ))}
            </div>
          ) : null}
          {photoMsg && !photoMsg.ok ? (
            <div className="rounded-md border border-late-ink/40 bg-late px-3 py-2 text-sm text-late-ink" role="alert">
              <p className="font-semibold">{photoMsg.text}</p>
              {photoMsg.list?.length ? (
                <ul className="mt-1 list-disc ps-5 text-xs">
                  {photoMsg.list.map((row) => (
                    <li key={row}>{row}</li>
                  ))}
                </ul>
              ) : null}
              {photoMsg.list ? <p className="mt-1 text-xs">מסירים את התמונה שלא שייכת (×) או מצלמים שוב, ומנסים שוב.</p> : null}
              {photoMsg.details ? <PhotoDetails text={photoMsg.details} /> : null}
            </div>
          ) : null}
          {blank && photoMsg?.ok ? (
            <div className="grid gap-2 rounded-md border border-line bg-card p-2" aria-label="קו סכין מהתמונה">
              {blank.info.types[0] ? (
                <figure className="die-svg m-0 w-full max-w-sm">
                  <span dangerouslySetInnerHTML={{ __html: blank.info.types[0].svg }} />
                </figure>
              ) : null}
              <p className="text-sm font-semibold" role="status">
                {photoMsg.text}
              </p>
              {photoMsg.details ? <PhotoDetails text={photoMsg.details} /> : null}
            </div>
          ) : null}
          {owner && lastPhoto && photos[0] ? <SaveAsTestPhoto photo={photos[0].blob} answer={lastPhoto} styles={styles} /> : null}
        </section>
      ) : null}

      {/* הסידור */}
      <section className="grid gap-2 rounded-lg border border-line bg-paper p-2" aria-label="הגדרות הסידור">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
          <Num label="רוחב גיליון (מ״מ)" value={settings.sheetW} onChange={set("sheetW")} />
          <Num label="גובה גיליון (מ״מ)" value={settings.sheetH} onChange={set("sheetH")} />
          <label className="grid gap-0.5 text-xs text-muted">
            צד גריפר
            <select className={FIELD} value={settings.gripper} onChange={(e) => set("gripper")(e.target.value)}>
              <option value="bottom">תחתון</option>
              <option value="top">עליון</option>
              <option value="left">שמאל</option>
              <option value="right">ימין</option>
            </select>
          </label>
          <Num label="גריפר (מ״מ)" value={settings.gripperMm} onChange={set("gripperMm")} />
          <Num label="אנטי גריפר (מ״מ)" value={settings.antiGripperMm} onChange={set("antiGripperMm")} />
          <Num label="צדדים (מ״מ)" value={settings.sideMm} onChange={set("sideMm")} />
          <Num label="רווח בין סכינים X" value={settings.gapX} onChange={set("gapX")} hint="0 = חיתוך משותף בציר הזה" />
          <Num label="רווח בין סכינים Y" value={settings.gapY} onChange={set("gapY")} hint="0 = חיתוך משותף בציר הזה" />
          <label className="grid gap-0.5 text-xs text-muted">
            סיבובים (כיוון סיב)
            <select className={FIELD} value={settings.rotations} onChange={(e) => set("rotations")(e.target.value)}>
              <option value="0,180">0° / 180° — לפי הסיב</option>
              <option value="0">0° בלבד</option>
              <option value="0,90,180,270">כל הכיוונים</option>
            </select>
          </label>
          <label className="grid gap-0.5 text-xs text-muted">
            סגנון
            <select className={FIELD} value={settings.style} onChange={(e) => set("style")(e.target.value)}>
              <option value="max">מקסימום יחידות</option>
              <option value="grid">סידור סדיר</option>
            </select>
          </label>
          <Num label="זמן חיפוש (שניות)" value={settings.timeLimit} onChange={set("timeLimit")} />
        </div>
        <div>
          <BarButton disabled={Boolean(busy)} onClick={() => void run()}>
            סידור על הגיליון
          </BarButton>
        </div>
      </section>

      {result && layout && preview ? (
        <section className="grid gap-2" aria-label="תוצאת הסידור">
          <div className="die-svg rounded-lg border border-line bg-card p-2" dangerouslySetInnerHTML={{ __html: result.svg }} />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted">{layout.ups === layout.metrics.ups ? "יחידות במבלט" : "סטים בגיליון"}</dt>
              <dd className="text-lg font-bold">
                {layout.ups}
                {layout.ups !== layout.metrics.ups ? <span className="ms-1 text-sm font-normal text-muted">({layout.metrics.ups} חלקים)</span> : null}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">ניצול</dt>
              <dd className="font-semibold">{Math.round(layout.metrics.utilization * 100)}%</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">מסכין לסכין</dt>
              <dd dir="ltr" className="text-end font-semibold">
                {layout.metrics.k2kW} × {layout.metrics.k2kH}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted">סכין לגיליון</dt>
              <dd className="font-semibold">
                {Math.round(knifeTotal(layout.metrics) * 10) / 10} מ׳ (חיתוך {layout.metrics.cutM}, ביג {layout.metrics.creaseM})
              </dd>
            </div>
            <div className="col-span-2">
              <dt className="text-xs text-muted">מורכבות השטאנץ (אוטומטי בהצעה)</dt>
              <dd className="font-semibold">
                {LEVEL_NAME[preview.level.level]} <span className="text-xs font-normal text-muted">{preview.level.why}</span>
              </dd>
            </div>
            <div className="col-span-2">
              <dt className="text-xs text-muted">מבלט חדש (הערכה)</dt>
              <dd className="font-semibold">
                ₪ {preview.cost.amount.toLocaleString("he-IL")} <span className="text-xs font-normal text-muted">{preview.cost.note}</span>
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            {onApply ? <BarButton onClick={() => void onApply(layout)}>{applyLabel}</BarButton> : null}
            <a className="text-sm font-semibold text-action-ink" href={result.pdfUrl} download={`${layout.files.sourceName || "layout"}.pdf`}>
              PDF הסידור
            </a>
            <a className="text-sm font-semibold text-action-ink" href={result.cf2Url} download={`${layout.files.sourceName || "layout"}.cf2`}>
              CF2 לסכינאי
            </a>
          </div>
        </section>
      ) : null}
    </div>
  );
}

/** מה שהמודל ראה בתמונה (הסגנון הקרוב, מה לא מתאים לו, ההערות) — מקופל */
function PhotoDetails({ text }: { text: string }) {
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-semibold">פרטים</summary>
      <p className="mt-1">{text}</p>
    </details>
  );
}

/** הטופס למחולל: מספרים (פסיק עשרוני מותר), וערכי בחירה (החומר) כמו שהם */
function genParams(params: Record<string, string>): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries(params)) {
    const n = Number(String(v).replace(",", "."));
    if (String(v).trim() !== "" && Number.isFinite(n)) out[k] = n;
    else if (/^[A-Za-z][A-Za-z0-9_-]{0,19}$/.test(String(v))) out[k] = String(v);
  }
  return out;
}

/** העובי כשהשדה ריק: בחומר הראשון של הסגנון — של הסגנון (הסכין שממנו נבנה); בחומר אחר — של החומר */
function caliperDefault(style: DieStyle, material: string | undefined): string {
  const own = style.params.find((p) => p.key === "caliper")?.def;
  const opts = style.params.find((p) => p.key === "material")?.options ?? [];
  if (!material || material === (style.materials ?? ["duplex"])[0]) return own != null ? String(own) : "";
  const c = opts.find((o) => o.value === material)?.caliper;
  return c != null ? String(c) : own != null ? String(own) : "";
}

/** גובה המכסה כשהשדה ריק: גובה הבסיס + 2 */
function lidDepthDefault(style: DieStyle, params: Record<string, string>): string {
  const d = Number(String(params.D ?? "").replace(",", ".")) || Number(style.params.find((p) => p.key === "D")?.def) || 0;
  return d ? String(Math.round((d + 2) * 10) / 10) : "";
}

/** "דופלקס · עובי 0.45 מ״מ" — החומר והעובי שהמחולל בנה בהם */
function boardText(style: DieStyle | undefined, p: { material?: string; caliper?: number }): string {
  const opt = style?.params.find((x) => x.key === "material")?.options?.find((o) => o.value === p.material);
  return `חומר: ${opt?.label ?? p.material} · עובי ${p.caliper} מ״מ`;
}

/**
 * בעלים: התמונה נשמרת כתמונת בדיקה להשוואת המודלים (ניהול → השוואת מודלים), עם מה שהמודל ענה (מתקנים אם טעה), וקובץ הסכין
 * של היצרן (PDF / CF2) — חובה להשוואה: ממנו האמת. בלי הקובץ התמונה נשמרת ומסומנת "חסר PDF" עד שמצרפים אותו.
 */
function SaveAsTestPhoto({ photo, answer, styles }: { photo: Blob; answer: { style: string; L: number; W: number; D: number }; styles: DieStyle[] }) {
  const [expect, setExpect] = useState(answer.style);
  const [die, setDie] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setExpect(answer.style);
    setMsg(null);
  }, [answer]);
  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await addPhotoRef({ data: { data: await asBase64(photo), type: photo.type || "image/jpeg", expectStyle: expect, note: "", die: die ? { name: die.name, data: await asBase64(die) } : null } });
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: res.error });
    const t = res.data.truth;
    const name = (id: string) => (id === "none" ? "לא אחד הסגנונות" : (styles.find((x) => x.id === id)?.name ?? id));
    setMsg({
      ok: true,
      text: t
        ? `נשמרה כתמונת בדיקה. לפי קובץ הסכין: ${(t as { match?: string }).match === "structure" ? "התאמה מבנית ל־" : ""}${name(t.style)}${t.conflict ? ` — ${t.conflict}` : ""}. השוואת המודלים תשתמש בה (ניהול → השוואת מודלים).`
        : "נשמרה כתמונת בדיקה, בלי קובץ סכין — היא לא נכנסת להשוואה עד שמצרפים את קובץ ה־PDF / CF2 של היצרן (ניהול → השוואת מודלים).",
    });
  }
  return (
    <div className="grid gap-2 rounded-md border border-line bg-paper p-2 text-xs" aria-label="תמונת בדיקה">
      <p className="font-semibold text-title">שמירה כתמונת בדיקה לבחירת המודל</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-0.5 text-muted">
          התשובה הנכונה
          <select className={FIELD} value={expect} onChange={(e) => setExpect(e.target.value)} aria-label="התשובה הנכונה">
            <option value="none">לא אחד הסגנונות</option>
            {styles.map((s) => (
              <option key={s.id} value={s.id}>
                {styleShort(s)}
              </option>
            ))}
          </select>
        </label>
        <label className="grid min-w-0 flex-1 gap-0.5 text-muted">
          קובץ הסכין של היצרן (PDF / CF2) — חובה להשוואה
          <input type="file" accept="application/pdf,.pdf,.cf2" className="text-xs" aria-label="קובץ הסכין לתמונת הבדיקה" onChange={(e) => setDie(e.target.files?.[0] ?? null)} />
        </label>
        <button type="button" className="h-10 shrink-0 rounded-md border border-line bg-card px-3 font-semibold text-action-ink disabled:opacity-50" disabled={busy} onClick={() => void save()}>
          {busy ? "שומר…" : "שמור כתמונת בדיקה"}
        </button>
      </div>
      {msg ? (
        <p role="status" className={msg.ok ? "text-run-ink" : "text-late-ink"}>
          {msg.text}
        </p>
      ) : null}
    </div>
  );
}
