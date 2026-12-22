/**
 * הדף הטכני (בעלים 2.11.2026: "לחיצה על הדפסת מאפיינים תדפיס מיד למדפסת המשרד דף טכני — שליפת חומרים מהמחסן, בדיקת פנטונים,
 * בדיקת ח״צ, בדיקת קרטוני מאסטר"): עמוד A4 אחד. כאן — מה נכנס אליו, בלי מסד.
 *
 * • רק תחנות שבמסלול; שדה ריק לא תופס מקום. חומר שחייבים לשלוף וחסר — "חסר".
 * • "לא" בשדה בחירה = אין, כמו ריק.
 * • גיליונות — לפי הכרטיס (qty_in_sheets: הכמות היא הגיליונות). /sheet הישן חילק שוב ביח׳ במבלט: 188 במקום 3,375.
 *
 * לא עושה: לא מדפיס, לא מצייר, לא שומר.
 */
import { heNum, sheetCount } from "@/lib/mes/catalog";
import { cartonsFor, cartonsSplit, perCartonOf } from "@/lib/mes/rules/carton-count";
import { dotText } from "@/lib/mes/rules/dies";
import { parsePantones } from "@/lib/mes/rules/pantone";
import { jobQtyUnit } from "@/lib/mes/rules/job-card";

export type TechSub = { k: string; v: string; ltr?: boolean };
export type TechLine = { kind: "line"; label: string; v: string[]; s: TechSub[]; missing: string[] };
export type TechPantone = { code: string; note: string; none: boolean };
export type TechPantones = { kind: "pantones"; label: string; items: TechPantone[]; more: number };
export type TechPartRow = { no: string; item: string; qty: string; ups: string; carton: string; split: string; missing: boolean };
export type TechParts = { kind: "parts"; label: string; parts: TechPartRow[]; more: number };
export type TechRow = TechLine | TechPantones | TechParts;

export type TechPartInput = { no: string; item: string; qty: number; ups: number; carton: string; perCarton: string };

export type TechSide = {
  /** התחנות במסלול, לפי הסדר (תחנה חוזרת — פעם אחת בשורות, כל מעבר במסלול) */
  route: string[];
  traits: Record<string, Record<string, string>>;
  sheets: number;
  units: number;
  /** המבלט במחסן */
  die: { location: string; stripLocation: string; status: string; statusLabel: string } | null;
  pantones: { label: string; balanceKg: number | null; kgPer1000: number | null }[];
  parts: TechPartInput[];
  /** גודל גיליון ממפרט ההזמנה, כשאין בתחנת הנייר */
  specSize: string;
  stationNotes: { centerId: string; text: string }[];
  /** פקע בלי תחנת אריזה: התחנה שמחזיקה את מאפייני האריזה (api/pack-host.ts) */
  packHost?: string;
};

export type TechJob = {
  no: string;
  /** "קומבינציה", "דו צדדי · צד B: 245353D", "חלק מקומבינציה 245353"; ריק בפקע רגילה */
  tag: string;
  name: string;
  who: string[];
  keys: { k: string; v: string }[];
  /** שמות התחנות */
  names: Record<string, string>;
  /** שדות של שלב שהמפעל הוסיף */
  fields: Record<string, { key: string; label: string }[]>;
  a: TechSide;
  /** הצד השני של פקע דו צדדית */
  b: TechSide | null;
  sideA: string;
  sideB: string;
};

export type TechSheet = {
  no: string;
  tag: string;
  name: string;
  who: string[];
  keys: { k: string; v: string }[];
  route: string[];
  rows: TechRow[];
  notes: { station: string; text: string }[];
  /** כמה נתונים חסרים בדף */
  missing: number;
  by: string;
};

/** ה־QR בדף הטכני (בעלים 5.11: "להוסיף ברקוד לדף הטכני. כניסה לתוך הפקע"): הטלפון פותח את כרטיס הפקע, וסריקה בתחנה קוראת ממנו את מספר הפקע */
export function techSheetLink(origin: string, no: string): string {
  return `${origin.replace(/\/+$/, "")}/lookup?q=${encodeURIComponent(no)}`;
}

const MAX_PANTONES = 10;
const MAX_PARTS = 12;
const MAX_NOTES = 4;
const MAX_NOTE = 160;

const text = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");
/** "לא" / ריק = אין */
const on = (v: unknown) => {
  const t = text(v);
  return t === "לא" ? "" : t;
};
const sub = (k: string, v: string): TechSub[] => (v ? [{ k, v }] : []);
const line = (label: string, v: (string | false)[], s: TechSub[] = [], missing: string[] = []): TechLine => ({ kind: "line", label, v: v.filter(Boolean) as string[], s, missing });

/**
 * הכמות בפקע עכשיו, באותה יחידה שכרטיס הפקע מציג (jobQtyUnit). qty_in_sheets נשאר דלוק אחרי השטאנץ, אבל בשלב הפיצול
 * הכמות והברוטו נכתבים ביחידות (api/station.ts); גם בן של גיליון (הדבקה ← משלוח) כבר ביחידות.
 * בלי זה הדף הטכני קרא 9,400 יח׳ כגיליונות (בעלים 1.12.2026, 1003536: "הכמות רשומה היא כפולה" — 18,800 יח׳, 9,400 גיליונות, 21 קרטונים).
 * רק מכבה את הסימון, לעולם לא מדליק.
 */
export function asOfNow<W extends Parameters<typeof jobQtyUnit>[0]>(w: W, dieReports: Parameters<typeof jobQtyUnit>[1]): W {
  if (!w.qtyInSheets) return w;
  return jobQtyUnit(w, dieReports) === "sheets" ? w : { ...w, qtyInSheets: false };
}

/** הגיליונות לשליפה: הברוטו, ובכמות בגיליונות — לפני ההכפלה בחיתוך */
export function sheetsToPull(w: { qty: number; grossQty: number; sheetUps: number; perSheet: number; qtyInSheets: boolean; sheetCut: number; cutStepId: string | null }): number {
  const base = Math.max(w.qty, w.grossQty);
  const cut = w.cutStepId ? Math.max(1, w.sheetCut) : 1;
  if (w.sheetUps > 0 || w.qtyInSheets) return Math.ceil(base / cut);
  return Math.ceil(sheetCount(base, Math.max(1, w.perSheet)) / cut);
}

/** היחידות שיוצאות מהפקע, לחישוב הקרטונים */
export function plannedUnits(w: { qty: number; perSheet: number; qtyInSheets: boolean; parts: { qty: number }[] }): number {
  if (w.parts.length) return w.parts.reduce((sum, p) => sum + p.qty, 0);
  return w.qtyInSheets ? Math.round(w.qty * Math.max(1, w.perSheet)) : w.qty;
}

/** "4" → "4 צבעי פנים"; טקסט ("שחור") נשאר; 0 / "לא" — אין */
function colours(raw: unknown, word: string): string {
  const t = on(raw);
  if (!t || t === "0") return "";
  return /^\d+$/.test(t) ? `${t} צבעי ${word}` : t;
}

function pantoneNote(p: TechSide["pantones"][number], sheets: number): TechPantone {
  const none = p.balanceKg == null || p.balanceKg <= 0;
  const need = p.kgPer1000 && sheets ? Math.ceil(((p.kgPer1000 * sheets) / 1000) * 2) / 2 : 0;
  const stock = none ? "אין במחסן" : `במחסן ${p.balanceKg} ק״ג`;
  return { code: p.label, note: need ? `${stock} · צריך ${need} ק״ג` : stock, none };
}

/** "שם הנייר" (זניט): שדה של המפעל בתחנת הנייר, ולכן לפי השם שלו ולא לפי מפתח קבוע (בעלים 3.11.2026) */
const nameFieldOf = (fields: TechJob["fields"]) => (fields.paper ?? []).find((f) => /^שם\s+(ה)?נייר/.test(f.label.trim()))?.key ?? "";

function paperRow(side: TechSide, fields: TechJob["fields"]): TechLine | null {
  const p = side.traits.paper ?? {};
  const inRoute = side.route.includes("paper");
  const size = text(p.sheetSize) || on(p.specialSize) || side.specSize;
  const material = text(p.material);
  const gsm = text(p.gsm);
  const nameField = nameFieldOf(fields);
  const name = nameField ? on(p[nameField]) : "";
  if (!inRoute && !material && !name && !gsm && !size) return null;
  const special = on(p.specialSize);
  const cutTo = side.route.includes("cut") ? text(side.traits.cut?.size) : "";
  return line(
    "נייר",
    [material, name, gsm && `${gsm} גרם`, size],
    [
      ...sub("כיוון", text(p.grain)),
      ...(side.sheets > 0 ? sub("לשלוף", `${heNum(side.sheets)} גיליונות`) : []),
      ...(special && special !== size ? sub("להדפסה", special) : []),
      ...sub("חיתוך ל", on(cutTo)),
      ...sub("ספק", (nameField === "vendor" ? "" : on(p.vendor)) || on(p.supplier)),
    ],
    inRoute ? [...(material ? [] : ["סוג נייר"]), ...(gsm ? [] : ["משקל נייר"]), ...(size ? [] : ["גודל גיליון"])] : [],
  );
}

function printRows(side: TechSide): TechRow[] {
  const p = side.traits.print ?? {};
  const raw = on(p.pantones);
  const refs = parsePantones(raw);
  // "שחור", "כסף מטאלי" — צבע, לא פנטון שנבדק במחסן הצבע
  const named = raw && !refs.length ? raw : "";
  const v = [colours(p.face, "פנים"), colours(p.back, "גב"), named];
  const has = v.some(Boolean) || refs.length > 0;
  const rows: TechRow[] = [
    line("צבעים", v, [...sub("לכה", on(p.varnish)), ...sub("פרוצס", on(p.process) === "כן" ? "כן" : ""), ...sub("דו״צ", on(p.double))], has ? [] : ["צבעים או פנטונים"]),
  ];
  const list = side.pantones.length ? side.pantones : refs.map((r) => ({ label: r.label, balanceKg: null, kgPer1000: null }));
  if (list.length) rows.push({ kind: "pantones", label: "פנטונים", items: list.slice(0, MAX_PANTONES).map((x) => pantoneNote(x, side.sheets)), more: Math.max(0, list.length - MAX_PANTONES) });
  return rows;
}

function dieRow(side: TechSide): TechLine | null {
  const d = side.traits.die ?? {};
  const dot = text(d.dot);
  const place = text(d.diePlace) || side.die?.location || "";
  // מבלט שלא במחסן (במכונה, הוזמן, בתיקון): זה מה שצריך לדעת, לא מקום על המדף
  const away = side.die && side.die.status !== "stock" ? side.die.statusLabel : "";
  const strip = on(d.strip);
  const stripPlace = text(d.stripPlace) || side.die?.stripLocation || "";
  return line(
    "מבלט",
    [dot && dotText(dot), place && `מיקום ${place}`, away],
    [...(strip || stripPlace ? sub("פירוק", stripPlace ? `מיקום ${stripPlace}` : strip) : []), ...sub("סכין", text(d.knife)), ...(on(d.repeat) === "כן" ? sub("עבודה חוזרת", "כן") : [])],
    [...(dot ? [] : ["מבלט"]), ...(place || away || !dot ? [] : ["מיקום מבלט"])],
  );
}

function stationRow(side: TechSide, center: string, job: TechJob): TechLine | null {
  const t = side.traits[center] ?? {};
  switch (center) {
    case "prepress": {
      const plates = on(t.repeatPlates) === "כן" ? "לוחות חוזרים" : text(t.repeatPlates) === "לא" ? "לוחות חדשים" : "";
      const edition = on(t.edition);
      const s = [...sub("אישור גרפי", on(t.approval)), ...sub("ברקוד", on(t.barcode))];
      return plates || edition || s.length ? line("לוחות", [plates, edition && `מהדורה ${edition}`], s) : null;
    }
    case "foil":
      return line("פויל", [on(t.type), on(t.shade), on(t.width) && `רוחב ${on(t.width)}`], [...sub("גלופה", on(t.block)), ...sub("מצב גלופות", on(t.blockState)), ...sub("סוג", on(t.press))], [...(on(t.type) ? [] : ["סוג פויל"]), ...(on(t.block) || on(t.blockState) ? [] : ["גלופה"])]);
    case "windows":
      return line("חלון", [on(t.type)], [], on(t.type) ? [] : ["סוג חלון"]);
    case "lam":
      return line("למינציה", [on(t.type)], sub("רוחב", on(t.width)), on(t.type) ? [] : ["סוג למינציה"]);
    case "uv":
      return line("UV", [on(t.type), on(t.raised)], [...sub("פילם", on(t.film)), ...(on(t.urgency) === "דחוף" ? sub("דחיפות", "דחוף") : [])], on(t.type) ? [] : ["סוג UV"]);
    case "mount": {
      const type = on(t.type);
      const back = on(t.backToBack);
      return line(/ח["״׳']?צ/.test(type) ? "ח״צ" : "הצמדה", [type, back && "גב אל גב"], [...sub("כיוון גל", on(t.flute)), ...sub("מידה", on(t.size))], type ? [] : ["סוג הצמדה"]);
    }
    case "glue": {
      const type = on(t.type) || on(t.glue);
      const head = on(t.headState);
      return type || head ? line("הדבקה", [type], sub("ראש הקמה", head)) : null;
    }
    // חומר אין כאן: מידת החיתוך בשורת הנייר, ההערות למטה
    case "paper":
    case "print":
    case "die":
    case "pack":
    case "cut":
    case "ship":
    case "recv":
      return null;
    default: {
      // שלב שהמפעל הוסיף: מה שמולא בשדות שלו
      const filled = (job.fields[center] ?? []).filter((f) => f.key !== "note" && on(t[f.key])).map((f) => ({ k: f.label, v: on(t[f.key]) }));
      return filled.length ? line(job.names[center] ?? center, [], filled) : null;
    }
  }
}

/** תחנת אריזה בניתוב, או תחנה אחרונה שמחזיקה את מאפייניה */
const packsOnRoute = (side: TechSide) => side.route.includes("pack") || Boolean(side.packHost);

function cartonRow(side: TechSide): TechRow | null {
  if (side.parts.length) {
    const parts = side.parts.map((p): TechPartRow => {
      const per = perCartonOf(p.perCarton);
      const count = cartonsFor(p.qty, per);
      return { no: p.no, item: p.item, qty: heNum(p.qty), ups: p.ups ? heNum(p.ups) : "", carton: text(p.carton), split: count ? cartonsSplit(count) : "", missing: !count || !text(p.carton) };
    });
    return { kind: "parts", label: "קרטון מאסטר", parts: parts.slice(0, MAX_PARTS), more: Math.max(0, parts.length - MAX_PARTS) };
  }
  // נארזים באריזה ובהדבקה (MASTER_PACK_CENTERS), ובלעדיהן בתחנה האחרונה
  if (!packsOnRoute(side) && !side.route.includes("glue")) return null;
  const t = side.traits.pack ?? {};
  const carton = text(t.carton);
  const per = perCartonOf(t.perCarton);
  const count = cartonsFor(side.units, per);
  const packType = on(t.type);
  // שרינק / שקית: בלי קרטון מאסטר אין מה לדרוש
  const noCarton = packType && !/קרטון|מעורב/.test(packType);
  const s: TechSub[] = [
    ...(count ? sub("לשלוף", `${heNum(count.cartons)} קרטונים`) : []),
    ...(count ? [{ k: "חלוקה", v: cartonsSplit(count), ltr: true }] : []),
    ...sub("קרטונים במשטח", on(t.cartonsPerPallet)),
    ...sub("סימון", on(t.marking)),
    ...sub("צירור", on(t.bundling)),
    ...sub("בקשת לקוח", on(t.customerRequest)),
  ];
  const v = [carton && `סוג ${carton}`, per > 0 && `${heNum(per)} יח׳ בקרטון`, packType];
  // "חסר" רק באריזה ובהדבקה (MASTER_PACK_CENTERS). תחנה אחרונה אחרת (הדפסה, שטאנץ): מה שמולא מודפס, ולא דורשים קרטון מעבודה שאולי לא נארזת בו
  const demands = side.route.includes("pack") || side.route.includes("glue");
  const missing = noCarton || !demands ? [] : [...(carton ? [] : ["סוג קרטון"]), ...(per > 0 ? [] : ["יח׳ בקרטון"])];
  if (!v.some(Boolean) && !s.length && !missing.length) return null;
  return line(noCarton ? "אריזה" : "קרטון מאסטר", v, s, missing);
}

function palletRow(side: TechSide, names: Record<string, string>): TechLine | null {
  const seen = new Set<string>();
  const v: string[] = [];
  for (const center of ["print", "mount", "glue", "pack"]) {
    if (center === "pack" ? !packsOnRoute(side) : !side.route.includes(center)) continue;
    const t = side.traits[center] ?? {};
    const pallet = on(t.pallet);
    const height = on(t.palletHeight);
    if (!pallet && !height) continue;
    const value = [pallet, height && `גובה ${height}`].filter(Boolean).join(", ");
    if (seen.has(value)) continue;
    seen.add(value);
    v.push(`${names[center] ?? center}: ${value}`);
  }
  return v.length ? line("משטחים", v) : null;
}

function sideRows(side: TechSide, job: TechJob): TechRow[] {
  const rows: TechRow[] = [];
  const paper = paperRow(side, job.fields);
  if (paper) rows.push(paper);
  for (const center of new Set(side.route)) {
    if (center === "print") rows.push(...printRows(side));
    else if (center === "die") {
      const die = dieRow(side);
      if (die) rows.push(die);
    } else {
      const row = stationRow(side, center, job);
      if (row) rows.push(row);
    }
  }
  const carton = cartonRow(side);
  if (carton) rows.push(carton);
  const pallets = palletRow(side, job.names);
  if (pallets) rows.push(pallets);
  return rows;
}

const sameRow = (a: TechRow, b: TechRow) => JSON.stringify(a) === JSON.stringify(b);

/** דו צדדי: שורה זהה — פעם אחת; שונה — שורה לכל צד, זו ליד זו; פנטונים — רשימה אחת עם הצד לפני הקוד */
export function mergeSides(a: TechRow[], b: TechRow[], sideA = "A", sideB = "B"): TechRow[] {
  const tagged = (row: TechRow, side: string): TechRow => ({ ...row, label: `${row.label} צד ${side}` });
  const out: TechRow[] = [];
  const left = [...b];
  const take = (label: string) => {
    const i = left.findIndex((r) => r.label === label);
    return i < 0 ? null : left.splice(i, 1)[0]!;
  };
  for (const row of a) {
    const twin = take(row.label);
    if (!twin) {
      out.push(row);
    } else if (sameRow(row, twin)) {
      out.push(row);
    } else if (row.kind === "pantones" && twin.kind === "pantones") {
      const items = [...row.items.map((x) => ({ ...x, code: `${sideA} · ${x.code}` })), ...twin.items.map((x) => ({ ...x, code: `${sideB} · ${x.code}` }))];
      out.push({ ...row, items: items.slice(0, MAX_PANTONES), more: row.more + twin.more + Math.max(0, items.length - MAX_PANTONES) });
    } else {
      out.push(tagged(row, sideA), tagged(twin, sideB));
    }
  }
  // שורה שיש רק בצד השני: לפני הקרטונים והמשטחים
  const end = out.findIndex((r) => r.label.startsWith("קרטון מאסטר") || r.label.startsWith("משטחים"));
  const extra = left.map((r) => tagged(r, sideB));
  out.splice(end < 0 ? out.length : end, 0, ...extra);
  return out;
}

function sideNotes(side: TechSide, names: Record<string, string>): { station: string; text: string }[] {
  const out: { station: string; text: string }[] = [];
  const add = (center: string, raw: unknown) => {
    const t = on(raw);
    if (!t || out.some((n) => n.text === t)) return;
    out.push({ station: names[center] ?? center, text: t });
  };
  for (const center of new Set(side.route)) add(center, side.traits[center]?.note);
  if (side.packHost) add("pack", side.traits.pack?.note);
  for (const note of side.stationNotes) add(note.centerId, note.text);
  return out;
}

const clip = (t: string, max: number) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);

function missingIn(rows: TechRow[]): number {
  return rows.reduce((n, r) => n + (r.kind === "line" ? r.missing.length : r.kind === "parts" ? r.parts.filter((p) => p.missing).length : 0), 0);
}

export function buildTechSheet(job: TechJob, by: string): TechSheet {
  const a = sideRows(job.a, job);
  const rows = job.b ? mergeSides(a, sideRows(job.b, job), job.sideA, job.sideB) : a;
  const routeText = (side: TechSide) => side.route.map((c, i) => `${i + 1} ${job.names[c] ?? c}`).join(" · ");
  const notes = [...sideNotes(job.a, job.names), ...(job.b ? sideNotes(job.b, job.names).filter((n) => !sideNotes(job.a, job.names).some((m) => m.text === n.text)) : [])];
  const shown = notes.slice(0, MAX_NOTES).map((n) => ({ station: n.station, text: clip(n.text, MAX_NOTE) }));
  if (notes.length > MAX_NOTES) shown.push({ station: "עוד", text: `${notes.length - MAX_NOTES} הערות בכרטיס הפקע` });
  return {
    no: job.no,
    tag: job.tag,
    name: job.name,
    who: job.who.filter(Boolean),
    keys: job.keys.filter((k) => k.v),
    route: job.b ? [`צד ${job.sideA}: ${routeText(job.a)}`, `צד ${job.sideB}: ${routeText(job.b)}`] : [routeText(job.a)],
    rows,
    notes: shown,
    missing: missingIn(rows),
    by,
  };
}
