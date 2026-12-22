/**
 * מפרט מתוך מסמך ההזמנה (תוכנית הקליטה P1-6, 18.11.2026): מידות, חומר ומשקל, גיליון, צבעים, לכה, למינציה,
 * מבלט ואריזה שכתובים בשורת ההזמנה (תיאור + פרטים) נכנסים לשדות המפרט הקיימים של ההזמנה. עד עכשיו המפרט נשאר ריק
 * כמעט בכל הזמנה חדשה, והמידע נשאר רק כטקסט ב"פרטים".
 *
 * הכלל: רק מה שכתוב. ערך לא חד־משמעי (שני חומרים, שני מבלטים, מידות בלי יחידה שלא ברור אם מ״מ) נשאר ריק — אין ניחוש.
 * • מבלט: רק מספר בפורמט שלנו (DOT / MY / DGL / W / X / MTA / ספרות) נכנס ל"מספר כלי" והופך ל־DOT של הפקע.
 *   מספר מבלט של הלקוח (לקוח א: S068731) אינו מבלט במחסן שלנו (בעלים 15.10) — נשמר כהערה במפרט ולא פותח מבלט.
 * • "פרטים" נשארים הטקסט של הלקוח: מכאן רק קוראים, לא כותבים לשם.
 *
 * לא עושה: לא ניגש למסד, לא פותח מבלט, ולא דורס שדה שכבר מולא (fillSpec ממלא רק ריקים).
 */
import { diesInMail, dotKey } from "./dies";
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";

/** שדות המפרט שנקראים מהמסמך — כולם שדות קיימים של OrderSpec (catalog.ts) */
export const PO_SPEC_KEYS = [
  "lengthMm",
  "widthMm",
  "heightMm",
  "material",
  "gsm",
  "sheetW",
  "sheetL",
  "colorsFace",
  "varnish",
  "lamination",
  "die",
  "dieTool",
  "packUnits",
  "packType",
  "finishNote",
] as const;
export type PoSpecKey = (typeof PO_SPEC_KEYS)[number];
export type PoSpec = Partial<Record<PoSpecKey, string>>;

/** השדות שיש להם שדה בראש טופס ההזמנה (מפרט מלא): ערך זהה בכל השורות עולה לשם */
export const HEAD_SPEC_KEYS = ["lengthMm", "widthMm", "heightMm", "material", "gsm", "colorsFace", "varnish", "die", "dieTool", "packType"] as const satisfies readonly PoSpecKey[];

/** מה שנחשב "ריק" בראש הטופס: גם ברירות המחדל של הרשימות (לכה: אין, שטאנץ: לא) */
export function specEmpty(value: string | undefined): boolean {
  const v = String(value ?? "").trim();
  return v === "" || v === "אין" || v === "לא";
}

const NUM = String.raw`\d{1,4}(?:\.\d+)?`;
const MM = String.raw`(?:מ["״']{1,2}מ|ממ|mm)`;
const CM = String.raw`(?:ס["״']{1,2}מ|סמ|cm)`;
const UNIT = String.raw`(${MM}|${CM})`;
const SEP = String.raw`[xX×*]`;
const HEB = "א-ת";
/** רווח בתוך שורה בלבד: מספר בסוף שורה אחת לא שייך למילה שבתחילת השורה הבאה ("גובה: 30" ואחריו "בחבילה: 40") */
const H = String.raw`[ \t]`;

const plain = (n: number) => String(Math.round(n * 100) / 100);

/** מספרים ביחידה שנכתבה → מ״מ. בלי יחידה: רק מספרים שלמים שהגדול בהם 100 ומעלה (מידות קרטון במ״מ); אחרת לא ברור */
function toMm(values: string[], unit: string | undefined): string[] | null {
  const nums = values.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return null;
  if (unit && new RegExp(`^${CM}$`, "i").test(unit)) return nums.map((n) => plain(n * 10));
  if (unit) return nums.map(plain);
  if (nums.every(Number.isInteger) && Math.max(...nums) >= 100) return nums.map(plain);
  return null;
}

/** מידות המוצר: "אורך 362 רוחב 278 גובה 30", "אורך/רוחב/גובה: 362/278/30", או שלישייה "362×278×30" */
function dims(text: string): PoSpec {
  const out: PoSpec = {};
  const put = (mm: string[] | null) => {
    if (!mm) return;
    out.lengthMm = mm[0]!;
    out.widthMm = mm[1]!;
    if (mm[2]) out.heightMm = mm[2];
  };
  // שורת כותרת ואחריה הערכים
  const row = new RegExp(String.raw`אורך\s*[\/|,\s]\s*רוחב(?:\s*[\/|,\s]\s*גובה)?\s*[:\-]?\s*(${NUM})\s*[\/|,xX×*\s]\s*(${NUM})(?:\s*[\/|,xX×*\s]\s*(${NUM}))?\s*${UNIT}?`, "i").exec(text);
  if (row) {
    put(toMm([row[1]!, row[2]!, ...(row[3] ? [row[3]] : [])], row[4]));
    if (out.lengthMm) return out;
  }
  // כל מידה עם התווית שלה
  const one = (label: string) => new RegExp(String.raw`(?<![${HEB}])${label}${H}*[:=\-]?${H}*(${NUM})(?![\d.,\/]*\d)${H}*${UNIT}?`, "i").exec(text);
  const l = one("אורך");
  const w = one("רוחב");
  const h = one("גובה");
  if (l && w) {
    put(toMm([l[1]!, w[1]!, ...(h ? [h[1]!] : [])], l[2] ?? w[2] ?? h?.[2]));
    if (out.lengthMm) return out;
  }
  // שלישייה: רק מפרידי כפל (לא "/" ולא "." — אלה תאריכים), ורק אחת במסמך. מידות של קרטון מאסטר / משטח ופירוט קרטונים — לא מידות המוצר
  const found = new Map<string, string[]>();
  for (const m of text.matchAll(new RegExp(String.raw`(?<![\d.,\/])(${NUM})\s*${SEP}\s*(${NUM})\s*${SEP}\s*(${NUM})(?![\d.,]*\d)\s*${UNIT}?`, "gi"))) {
    const at = m.index ?? 0;
    const before = text.slice(Math.max(0, at - 24), at);
    const after = text.slice(at + m[0].length, at + m[0].length + 4);
    if (/(?:קרטון|מאסטר|ארגז|משטח|carton|pallet)[^\n]{0,16}$/i.test(before) || /[+(]\s*$/.test(before) || /^\s*[+)]/.test(after)) continue;
    const mm = toMm([m[1]!, m[2]!, m[3]!], m[4]);
    if (mm) found.set(mm.join("x"), mm);
  }
  if (found.size === 1) put([...found.values()][0]!);
  return out;
}

/** גודל גיליון: ליד "גיליון", או זוג בשורת שירות (לקוח ג: "70*100"). מתחת ל־200 = ס״מ, מ־200 = מ״מ; מעורב — לא ברור */
function sheet(text: string, service: boolean): PoSpec {
  const sizes = new Map<string, [string, string]>();
  const add = (a: string, b: string, unit: string | undefined) => {
    const x = Number(a);
    const y = Number(b);
    if (!(x > 0) || !(y > 0)) return;
    const cm = unit ? new RegExp(`^${CM}$`, "i").test(unit) : x < 200 && y < 200;
    if (!unit && !cm && !(x >= 200 && y >= 200)) return;
    const pair: [string, string] = cm ? [plain(x * 10), plain(y * 10)] : [plain(x), plain(y)];
    if (Number(pair[0]) < 200 || Number(pair[1]) < 200 || Number(pair[0]) > 2000 || Number(pair[1]) > 2000) return;
    sizes.set(pair.join("x"), pair);
  };
  for (const m of text.matchAll(new RegExp(String.raw`(?:גי?ליון|גיל['׳]|sheet)(?:\s+(?:size|בגודל|גודל|מידה))?\s*[:\-]?\s*(${NUM})\s*[xX×*\/]\s*(${NUM})(?![\d.,]*\d)\s*${UNIT}?`, "gi"))) add(m[1]!, m[2]!, m[3]);
  if (service && sizes.size === 0) {
    for (const m of text.matchAll(new RegExp(String.raw`(?<![\d.,\/*xX×])(\d{2,3}(?:\.\d)?)\s*[xX×*\/]\s*(\d{2,3}(?:\.\d)?)(?![\d.,]*\d)(?!\s*[xX×*\/]\s*\d)\s*${UNIT}?`, "gi"))) add(m[1]!, m[2]!, m[3]);
  }
  if (sizes.size !== 1) return {};
  const [w, l] = [...sizes.values()][0]!;
  return { sheetW: w, sheetL: l };
}

const MATERIALS = ["דופלקס", "בריסטול", "כרומו", "בילרוד", "קראפט", "פולדינג", "אינברקוט", "נטול עץ", "קרטון גלי", "קרטון דחוס"];
const QUALIFIERS = ["גב לבן", "גב אפור", "גב חום", "לבן", "אפור", "חום", "דו״צ", 'דו"צ', "דו צדדי", "חד צדדי", "מצופה", "GC1", "GC2"];
const QUAL = String.raw`(?:${H}+(?:${QUALIFIERS.join("|")})(?![${HEB}]))*`;
const GSM_UNIT = String.raw`(?:גרם|גר['׳]?|ג['׳]|gsm|g\/m2|gr)(?![${HEB}a-z])`;
/** מספר שאחריו יחידת כמות או מידה אינו משקל נייר ("בריסטול 250 יח׳") */
const NOT_GSM = String.raw`(?!${H}*(?:יח|גיל|גל|קרטונ|ק["״]ג|מ["״]מ|ס["״]מ|[xX×*]))`;
/** הסיומת של קוד חומר: ציפויים וגב, צמודים בקו או בפלוס ("-W+PE"), ומילת הגב אחרי רווח ("KRAFTBACK") */
const GRADE_TAIL = String.raw`(?:[-+][A-Z][A-Z0-9]{0,9}(?![A-Za-z0-9]))*(?:${H}+(?:KRAFT|WHITE|GREY|GRAY|BROWN)${H}?BACK(?![A-Za-z]))?`;
const gsmOk = (v: string | undefined) => (v && Number(v) >= 100 && Number(v) <= 900 ? v : "");
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** חומר ומשקל: "דופלקס לבן 300 גר'", "בילרוד 290", "DP-320 גב לבן". שני חומרים שונים — לא ברור, נשאר ריק */
function material(text: string): PoSpec {
  const hits: { material: string; gsm: string }[] = [];
  const named = new RegExp(String.raw`(?<![${HEB}])(${MATERIALS.join("|")})(?![${HEB}])(${QUAL})(?:${H}*[-–]?${H}*(\d{3})(?!\d)${NOT_GSM}(?:${H}*${GSM_UNIT})?)?(${QUAL})`, "gi");
  for (const m of text.matchAll(named)) hits.push({ material: tidy(`${m[1]}${m[2] ?? ""}${m[4] ?? ""}`), gsm: gsmOk(m[3]) });
  // קוד חומר עם המשקל בתוכו: DP-320, GC1 300 — החומר כמו שנכתב, כולל הסיומת של הציפוי והגב ("DP400-W+PE KRAFTBACK")
  const coded = new RegExp(String.raw`(?<![A-Za-z0-9])((?:DP|GC1|GC2|GD2|GT|SBS|FBB)${H}*[-–]?${H}*(\d{3})(?!\d)${GRADE_TAIL}${QUAL})`, "g");
  for (const m of text.matchAll(coded)) if (gsmOk(m[2])) hits.push({ material: tidy(m[1]!), gsm: m[2]! });
  const names = new Set(hits.map((h) => h.material));
  const out: PoSpec = {};
  if (names.size === 1) {
    out.material = hits[0]!.material;
    const weights = new Set(hits.map((h) => h.gsm).filter(Boolean));
    if (weights.size === 1) out.gsm = [...weights][0]!;
  }
  if (!out.gsm && names.size <= 1) {
    // משקל לבד, עם היחידה או עם התווית שלו
    const alone = new Set<string>();
    for (const m of text.matchAll(new RegExp(String.raw`(?<![\d.,])(\d{3})${H}*(?:גרם|גר['׳]|gsm|g\/m2)(?![${HEB}a-z])`, "gi"))) if (gsmOk(m[1])) alone.add(m[1]!);
    for (const m of text.matchAll(new RegExp(String.raw`(?<![${HEB}])(?:גרם|משקל(?:${H}+ה?נייר)?|גרמז['׳]?)${H}*[:\-]${H}*(\d{3})(?!\d)`, "g"))) if (gsmOk(m[1])) alone.add(m[1]!);
    if (alone.size === 1) out.gsm = [...alone][0]!;
  }
  return out;
}

const NEG = /(?:ללא|בלי|אין|without|no)\s*$/i;
const negated = (text: string, at: number) => NEG.test(text.slice(Math.max(0, at - 8), at));

/** צבעי פנים: "פרוצס" / CMYK = 4 (בלי פנטון לידו — אז לא ברור כמה), או "5 צבעים" */
function colors(text: string): PoSpec {
  const count = new RegExp(String.raw`(?<![\d.,\/])([1-8])\s*צבע(?:ים)?(?![${HEB}])`).exec(text);
  if (count) return { colorsFace: count[1]! };
  if (/(?<![א-ת])פרוצס(?![א-ת])|\bCMYK\b/i.test(text) && !/פנטון|pantone|\+\s*\d\s*צבע/i.test(text)) return { colorsFace: "4" };
  return {};
}

/** למינציה: רק סוג שכתוב (מבריק / מט / סאטן / רך / סקראץ). "למינציה" בלי סוג — לא ברור. "ציפוי פוליפרופילן מט" (לקוח א) = למינציה */
function lamination(text: string): PoSpec {
  const m = new RegExp(String.raw`(?:למינצי(?:ה|ית)|ציפוי${H}+(?:פוליפרופילן|PP|BOPP))${H}+(מבריקה?|מא?ט|סאטן|רכה|סופט(?:\s*טאץ['׳]?)?|soft\s*touch|אנטי\s*סקראץ['׳]?)(?![${HEB}])`, "i").exec(text);
  if (!m || negated(text, m.index)) return {};
  const word = m[1]!.toLowerCase();
  const kind = /^מבריק/.test(word) ? "מבריק" : /^מא?ט$/.test(word) ? "מט" : word === "סאטן" ? "סאטן" : /סקראץ/.test(word) ? "סקראץ" : "רך";
  return { lamination: kind };
}

/** לכה: רק ערכים שברשימת הלכות של טופס ההזמנה (לכה מים, UV, UV סלקטיבי, מט). "לכה UV מוגבה" אינה ברשימה — נשארת בפרטים */
function varnish(text: string): PoSpec {
  const spot = /(?:ספוט|spot)\s*UV|UV\s*(?:סלקטיבית?|ספוט|spot)|לכ[הת]\s+UV\s*סלקטיבית?/i.exec(text);
  if (spot && !negated(text, spot.index)) return { varnish: "UV סלקטיבי" };
  const m = new RegExp(String.raw`לכ[הת]${H}+(מים|UV|מא?ט)(?![${HEB}A-Za-z])(?!${H}+(?:מוגבה|מוגבהת|בולט|תלת))`, "i").exec(text);
  if (!m || negated(text, m.index)) return {};
  const word = m[1]!.toUpperCase();
  return { varnish: word === "מים" ? "לכה מים" : word === "UV" ? "UV" : "מט" };
}

/** מספר מבלט בפורמט שלנו: ספרות (ספק כו, עם אות בסוף), DOT / MY / MTA + ספרות, DGLW…, W / X + 4 ספרות (גם LW…, עם P) */
export function ourDieFormat(code: string): boolean {
  const key = dotKey(code);
  return /^\d{3,}[A-Z]?$/.test(key) || /^(?:MY|MTA)\d{4,}[A-Z0-9]*$/.test(key) || /^DGL[A-Z]\d{3,}[A-Z0-9]*$/.test(key) || /^L?[WX]\d{4}P?$/.test(key);
}

/** מבלט אחד שכתוב בשורה. בפורמט שלנו — שטאנץ: כן ומספר הכלי. מספר של הלקוח — הערה בלבד (לא DOT, לא נפתח במחסן) */
function die(text: string): PoSpec {
  const found = diesInMail(text, false);
  // "מבלט חדש 183640" / "מבלט קיים 126504": המילה שבין "מבלט" למספר (לקוח י)
  for (const m of text.matchAll(/מבלט\s+(?:חדש|קיים)\s*[:-]?\s*([A-Za-z]{0,6}\d{3,}[A-Za-z0-9]*)/g)) {
    if (!found.some((d) => dotKey(d) === dotKey(m[1]!))) found.push(m[1]!);
  }
  if (found.length !== 1) return {};
  const code = found[0]!.trim();
  if (ourDieFormat(code)) return { die: "כן", dieTool: code };
  // המספר של הלקוח כמו שנכתב, עם ההמשך שלו ("S080802-646X990-2")
  const whole = new RegExp(String.raw`${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[A-Za-z0-9\-]*`).exec(text)?.[0] ?? code;
  return { finishNote: customerDieNote(whole) };
}

/** מספר מבלט של הלקוח (לא מבלט במחסן שלנו): הערה במפרט ההזמנה */
export function customerDieNote(code: string): string {
  return `מס' מבלט אצל הלקוח: ${code.trim().replace(/-+$/, "")}`;
}

const QTY = String.raw`(\d{1,3}(?:,\d{3})+|\d{1,6})`;
const bare = (n: string) => n.replace(/,/g, "");

/** אריזה: "40 בחבילה" = יח׳ בצרור; "860 בקרטון" ו"עד 25 בחבילה" = סוג האריזה, כמו שנכתב */
function pack(text: string): PoSpec {
  const out: PoSpec = {};
  const bundle =
    new RegExp(String.raw`(?<![\d.,\/])${QTY}${H}*(?:יח(?:['׳]|ידות)?${H}*)?ב(?:חבילה|צרור|אגד)(?![${HEB}])`).exec(text) ??
    new RegExp(String.raw`(?<![${HEB}])ב?(?:חבילה|צרור)(?:${H}*\/${H}*ב?אריזה)?${H}*[:\-]${H}*${QTY}(?![\d.,\/]*\d)`).exec(text);
  if (bundle) {
    const n = bare(bundle[1]!);
    if (/עד\s*$/.test(text.slice(Math.max(0, bundle.index - 4), bundle.index))) out.packType = `עד ${n} בחבילה`;
    else if (Number(n) > 0) out.packUnits = n;
  }
  const carton =
    new RegExp(String.raw`(?<![\d.,\/])${QTY}${H}*(?:יח(?:['׳]|ידות)?${H}*)?בקרטון(?![${HEB}])`).exec(text) ??
    new RegExp(String.raw`(?<![${HEB}])בקרטון${H}*[:\-]${H}*${QTY}(?![\d.,\/]*\d)`).exec(text);
  if (carton && Number(bare(carton[1]!)) > 0 && !out.packType) out.packType = `${bare(carton[1]!)} בקרטון`;
  return out;
}

/**
 * המפרט שכתוב בטקסט של שורה אחת (תיאור + פרטים). service — שורת שירות (לקוח ג 700xx): זוג מספרים בה הוא גודל הגיליון.
 * ריק כשאין בטקסט מפרט.
 */
export function lineSpec(text: string, opts: { service?: boolean } = {}): PoSpec {
  const raw = String(text ?? "");
  if (!raw.trim()) return {};
  return { ...dims(raw), ...material(raw), ...sheet(raw, Boolean(opts.service)), ...colors(raw), ...varnish(raw), ...lamination(raw), ...die(raw), ...pack(raw) };
}

const BIDI = /[‎‏‪-‮⁦-⁩]/g;

/**
 * שורה במסמך שהיא כולה מפרט החומר של הפריט שמעליה ("DP400-W+PE KRAFTBACK", "חומר: דופלקס גב אפור 350 גרם") — לא שורת פריט
 * (אין בה כמות עם יחידה, סכום כסף או תאריך) ולא משפט. מחזיר את השורה כמו שהיא מודפסת; "" — לא שורת מפרט.
 */
export function specRow(row: string | null | undefined): string {
  const text = tidy(String(row ?? "").replace(BIDI, ""));
  if (text.length < 5 || text.length > 80 || text.split(" ").length > 8) return "";
  if (/\d{1,2}[./]\d{1,2}[./]\d{2,4}/.test(text)) return "";
  if (/(?<![\d.,])\d{1,3}(?:,\d{3})*\.\d{2}(?!\d)/.test(text)) return "";
  if (new RegExp(String.raw`\d${H}*(?:יח|אלף|פע['׳]|גיל|קרטונ|pcs|units)|(?:יח['׳]|אלף|פע['׳])${H}*\d`, "i").test(text)) return "";
  // תווית עם נקודתיים: רק תווית של חומר ("חומר:", "נייר:", Material:). כל תווית אחרת היא שורה אחרת של המסמך
  const label = /^([^:：]{1,20})[:：]/.exec(text);
  if (label && !/^(?:חומר|סוג\s+(?:ה)?(?:חומר|נייר|קרטון)|נייר|קרטון|material|board|paper)$/i.test(label[1]!.trim())) return "";
  return material(text).material ? text : "";
}

const flat = (s: string) => s.replace(BIDI, "").replace(/\s+/g, "").toUpperCase();

/**
 * שורת המפרט שמודפסת מתחת לשורת הפריט נכנסת ל"פרטים" של אותה שורה (בעלים 18.11.2026: "DP400-W+PE KRAFTBACK" לא הגיע לפרטים).
 * לפי המק״ט: השורה במסמך שבה המק״ט מופיע, והשורות שמיד אחריה כל עוד הן שורות מפרט (specRow). מה שכבר כתוב בתיאור או
 * בפרטים לא נוסף שוב; מק״ט שלא נמצא בטקסט — השורה נשארת כמו שהיא.
 */
export function specLinesFromText<T extends Pick<PulledLine, "itemCode" | "description" | "details">>(lines: T[], text: string | null | undefined): T[] {
  const rows = String(text ?? "").split(/\r?\n/).map((r) => r.replace(BIDI, "").trim());
  if (rows.length < 2) return lines;
  return lines.map((line) => {
    const code = line.itemCode.trim();
    if (code.length < 3 || code === "—") return line;
    const token = new RegExp(`(?<![A-Za-z0-9])${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9])`);
    const found: string[] = [];
    rows.forEach((row, i) => {
      if (!token.test(row)) return;
      for (let next = i + 1; next < rows.length && next <= i + 3; next += 1) {
        if (!rows[next]) continue;
        const spec = specRow(rows[next]);
        if (!spec) break;
        if (!found.some((f) => flat(f) === flat(spec))) found.push(spec);
      }
    });
    const have = flat(`${line.description}\n${line.details}`);
    const fresh = found.filter((f) => !have.includes(flat(f)));
    if (!fresh.length) return line;
    return { ...line, details: [line.details.trim(), ...fresh].filter(Boolean).join("\n").slice(0, 1500) };
  });
}

/** ממלא רק שדות ריקים: מה שכבר כתוב (הוקלד, או נקרא קודם) נשאר */
export function fillSpec<T extends Record<string, string | undefined>>(base: T, extra: PoSpec | undefined): T {
  const out: Record<string, string | undefined> = { ...base };
  for (const key of PO_SPEC_KEYS) {
    const value = extra?.[key];
    if (value && specEmpty(out[key])) out[key] = value;
  }
  return out as T;
}

/** מה שהגיע מהדפדפן / מה־AI: רק השדות המותרים, רק טקסט קצר */
export function cleanLineSpec(raw: unknown): PoSpec {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: PoSpec = {};
  for (const key of PO_SPEC_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    if (text) out[key] = text;
  }
  return out;
}

/** עמודות המפרט שה־AI החזיר לשורה ("אורך: 362 | בחבילה: 40", או אובייקט תווית → ערך) — כטקסט אחד לקריאה ב־lineSpec */
export function specColumnsText(raw: unknown): string {
  if (typeof raw === "string") return raw.split("|").map((part) => part.trim()).filter(Boolean).join("\n").slice(0, 600);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "";
  return Object.entries(raw as Record<string, unknown>)
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([k, v]) => `${k}: ${String(v).trim()}`)
    .join("\n")
    .slice(0, 600);
}

/** שורת שירות של לקוח ג: מק״ט 700xx, או יחידה "פע'" (פעימות) */
export function serviceLine(line: Pick<PulledLine, "itemCode" | "description" | "details">): boolean {
  return /^700\d{2}$/.test(line.itemCode.trim()) || new RegExp(String.raw`(?<![${HEB}])פע['׳]`).test(`${line.description} ${line.details}`);
}

const has = (spec: PoSpec | undefined) => Boolean(spec && Object.keys(spec).length);

/**
 * ההזמנה עם המפרט של כל שורה (line.spec): מהתיאור ומהפרטים, ומה שה־AI קרא מעמודות נפרדות משלים ריקים.
 * • גודל הגיליון משורת שירות (לקוח ג) עובר לשורות המוצר, רק כשכל שורות השירות אומרות אותו גודל.
 * • הזמנה של שורה אחת: גם ההערות שמחוץ לטבלה משלימות ריקים.
 */
export function withLineSpecs(order: PulledOrder): PulledOrder {
  const service = order.lines.map(serviceLine);
  let specs = order.lines.map((line, i) => fillSpec(lineSpec(`${line.description}\n${line.details}`, { service: service[i] }), cleanLineSpec(line.spec)));
  const products = order.lines.filter((_, i) => !service[i]);
  if (products.length === 1 && order.notes?.trim()) specs = specs.map((spec, i) => (service[i] ? spec : fillSpec(spec, lineSpec(order.notes))));
  const sizes = new Set(specs.filter((spec, i) => service[i] && spec.sheetW && spec.sheetL).map((spec) => `${spec.sheetW}x${spec.sheetL}`));
  if (sizes.size === 1) {
    const [sheetW, sheetL] = [...sizes][0]!.split("x") as [string, string];
    specs = specs.map((spec, i) => (service[i] || spec.sheetW || spec.sheetL ? spec : { ...spec, sheetW, sheetL }));
  }
  if (!specs.some(has)) return order;
  return {
    ...order,
    lines: order.lines.map((line, i) => {
      const { spec: _old, ...rest } = line;
      return has(specs[i]) ? { ...rest, spec: specs[i] } : rest;
    }),
  };
}

/** מה שכל השורות אומרות באותו ערך (לראש הטופס). שורה שלא אומרת, או ערך שונה — השדה נשאר על השורות */
export function sharedSpec(specs: (PoSpec | undefined)[], keys: readonly PoSpecKey[] = HEAD_SPEC_KEYS): PoSpec {
  const out: PoSpec = {};
  if (!specs.length) return out;
  for (const key of keys) {
    const first = specs[0]?.[key];
    if (first && specs.every((spec) => spec?.[key] === first)) out[key] = first;
  }
  return out;
}

/** המפרט בלי השדות שעלו לראש הטופס */
export function withoutKeys(spec: PoSpec | undefined, keys: readonly PoSpecKey[]): PoSpec {
  const out: PoSpec = {};
  for (const key of PO_SPEC_KEYS) if (spec?.[key] && !keys.includes(key)) out[key] = spec[key];
  return out;
}

/** כמה שורות שאוחדו: המפרט של הראשונה, והשאר משלימות ריקים */
export function mergeSpecs(specs: (PoSpec | undefined)[]): PoSpec {
  let out: PoSpec = {};
  for (const spec of specs) out = fillSpec(out, spec);
  return out;
}
