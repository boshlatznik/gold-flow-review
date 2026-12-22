/**
 * מדידת קליטת ההזמנות מהמייל (T6, 22.11.2026): רשימת מיילים עם התשובה הנכונה לכל אחד (manifest), תיקייה פרטית עם המיילים עצמם,
 * והרצה של אותו קוד שרץ באתר — הניתוב (routeMail) והקריאה (mailOrders). יוצאים מספרים: כמה סווגו נכון לכל סוג, כמה שדות נקראו
 * נכון, ולכל לקוח בנפרד. לפני מיזוג של שינוי בקליטה מריצים, ומשווים למספרים הקודמים.
 *
 * כאן: המבנה של הרשימה ושל מייל בתיקייה, הטעינה, וההשוואה. טהור מהמסד; ההרצה: run.ts / evaluate.ts.
 * המיילים האמיתיים לא נכנסים לגיט לעולם: תיקייה בתוך המאגר מתקבלת רק כשהיא ב־.gitignore (assertPrivateDir), מלבד הדוגמאות
 * הבדויות שב־_test/eval/synthetic.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** הסוגים: הקטגוריות של קטלוג הדואר (mail/catalog/categories.ts) */
export type EvalClass = string;

export type EvalLine = { itemCode?: string | null; qty?: number | null; unitPrice?: number | null; due?: string | null };
export type EvalCase = {
  /** מזהה המייל, וגם שם התיקייה / הקובץ שלו בתיקיית המיילים */
  id: string;
  /** למה המקרה ברשימה (פריט בתור, מה קרה) */
  note?: string;
  customer?: string | null;
  expected: {
    class: EvalClass;
    orderNo?: string | null;
    taxId?: string | null;
    lines?: EvalLine[] | null;
  };
  /**
   * missing — הקובץ עוד לא נמסר: המקרה נספר כ"חסר" ולא נמדד.
   * subject-only — יש רק נושא, שולח ושמות קבצים (scripts/export-eval-rejections.mjs): נמדד כרגיל, והקבצים ריקים
   */
  fixture?: "missing" | "subject-only" | "";
};
export type EvalManifest = { version: 1; description?: string; cases: EvalCase[] };

export type MailFixture = {
  from: string;
  fromName: string;
  subject: string;
  body: string;
  refs: string[];
  files: { name: string; mime: string; size: number; content: Buffer }[];
};

/** לקוחות וספקים שנטענים למפעל של ההרצה, כדי שהשולח יזוהה כמו באתר (partners.json בתיקיית המיילים) */
export type EvalPartner = { name: string; role?: "customer" | "supplier"; taxId?: string; email?: string; customerNo?: string };

export function loadManifest(file: string): EvalManifest {
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as EvalManifest;
  if (raw.version !== 1 || !Array.isArray(raw.cases)) throw new Error(`manifest ${file}: expected { version: 1, cases: [...] }`);
  const seen = new Set<string>();
  for (const c of raw.cases) {
    if (!c.id || !c.expected?.class) throw new Error(`manifest ${file}: every case needs id and expected.class`);
    if (seen.has(c.id)) throw new Error(`manifest ${file}: duplicate id ${c.id}`);
    seen.add(c.id);
  }
  return raw;
}

const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
};

/**
 * מייל אחד מהתיקייה. שתי צורות:
 *   <id>.eml                     — המייל כמו שיוצא מ־Gmail / Outlook ("הורדת ההודעה")
 *   <id>/mail.json + הקבצים      — { from, fromName?, subject, body, refs? } והקבצים המצורפים לידו (כל קובץ אחר בתיקייה)
 * null — אין מייל כזה בתיקייה.
 */
export async function loadFixture(dir: string, id: string): Promise<MailFixture | null> {
  const eml = path.join(dir, `${id}.eml`);
  if (fs.existsSync(eml)) {
    const { simpleParser } = await import("mailparser");
    const mail = await simpleParser(fs.readFileSync(eml));
    const refs = [mail.references ?? [], mail.inReplyTo ?? []].flat().map(String).filter(Boolean);
    return {
      from: mail.from?.value[0]?.address ?? "",
      fromName: mail.from?.value[0]?.name ?? "",
      subject: mail.subject ?? "",
      body: mail.text ?? "",
      refs,
      files: (mail.attachments ?? []).map((a) => ({ name: a.filename ?? "file", mime: a.contentType, size: a.size, content: a.content })),
    };
  }
  const folder = path.join(dir, id);
  const json = path.join(folder, "mail.json");
  if (!fs.existsSync(json)) return null;
  const m = JSON.parse(fs.readFileSync(json, "utf8")) as Partial<MailFixture>;
  const files = fs
    .readdirSync(folder)
    .filter((f) => f !== "mail.json" && !f.startsWith(".") && fs.statSync(path.join(folder, f)).isFile())
    .sort()
    .map((f) => {
      const content = fs.readFileSync(path.join(folder, f));
      return { name: f, mime: MIME[path.extname(f).toLowerCase()] ?? "application/octet-stream", size: content.length, content };
    });
  return { from: String(m.from ?? ""), fromName: String(m.fromName ?? ""), subject: String(m.subject ?? ""), body: String(m.body ?? ""), refs: Array.isArray(m.refs) ? m.refs.map(String) : [], files };
}

/**
 * תיקיית המיילים חייבת להיות פרטית: מחוץ למאגר, או בתוך המאגר רק כשהיא ב־.gitignore. אחרת ההרצה נעצרת —
 * כדי שמייל של לקוח לא ייכנס לגיט בטעות. allow: תיקיות של דוגמאות בדויות שכן שמורות בגיט.
 */
export function assertPrivateDir(dir: string, repoRoot: string, allow: string[] = []): void {
  const abs = path.resolve(dir);
  const root = path.resolve(repoRoot);
  if (allow.some((a) => path.resolve(a) === abs)) return;
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return;
  try {
    execFileSync("git", ["-C", root, "check-ignore", "-q", abs], { stdio: "ignore" });
  } catch {
    throw new Error(`תיקיית המיילים ${abs} נמצאת בתוך המאגר ואינה ב־.gitignore: מיילים של לקוחות לא נכנסים לגיט. העבירו אותה אל מחוץ למאגר`);
  }
}

/* ───────────── ההשוואה ───────────── */

export type ReadLine = { itemCode: string; qty: string; unitPrice: string; due: string };
export type CaseRead = { orderNo: string; taxId: string; customer: string; lines: ReadLine[] } | null;
export type CaseResult = {
  id: string;
  customer: string;
  expectedClass: EvalClass;
  /** "" — לא הוכרע (צריך AI, או נכשל) */
  gotClass: EvalClass;
  /** הוכרע בכלל קבוע, בלי AI */
  byRule: boolean;
  /** ההכרעה או הקריאה היו צריכות AI שלא היה זמין בהרצה */
  needsAi: boolean;
  error: string;
  reason: string;
  read: CaseRead;
  fields: Record<FieldName, FieldScore>;
  ms: number;
};
export const FIELDS = ["orderNo", "taxId", "lineCount", "itemCode", "qty", "unitPrice", "due"] as const;
export type FieldName = (typeof FIELDS)[number];
/** ok מתוך total: כמה ערכים שהרשימה יודעת נקראו נכון. total = 0 — הרשימה לא אומרת כלום על השדה */
export type FieldScore = { ok: number; total: number };

const normNo = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9א-ת]/g, "")
    .replace(/^(?:po|so)(?=\d)/, "")
    .replace(/^0+(?=\d)/, "");
const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
const code = (v: unknown) => String(v ?? "").toUpperCase().replace(/[\s\-_.]/g, "");
const num = (v: unknown) => Number(String(v ?? "").replace(/[,\s]/g, ""));
const sameNum = (a: unknown, b: unknown) => String(a ?? "").trim() !== "" && Number.isFinite(num(a)) && Math.abs(num(a) - num(b)) < 0.0005;

/** השדות של מייל אחד מול מה שהרשימה מצפה. שורה נמצאת לפי המק״ט; בלי מק״ט ברשימה — לפי המקום */
export function scoreFields(expected: EvalCase["expected"], read: CaseRead): Record<FieldName, FieldScore> {
  const out = Object.fromEntries(FIELDS.map((f) => [f, { ok: 0, total: 0 }])) as Record<FieldName, FieldScore>;
  const got = read ?? { orderNo: "", taxId: "", customer: "", lines: [] };
  if (expected.orderNo != null) {
    out.orderNo.total = 1;
    out.orderNo.ok = normNo(expected.orderNo) === normNo(got.orderNo) ? 1 : 0;
  }
  if (expected.taxId != null) {
    out.taxId.total = 1;
    out.taxId.ok = digits(expected.taxId) === digits(got.taxId) ? 1 : 0;
  }
  const lines = expected.lines;
  if (!lines) return out;
  out.lineCount.total = 1;
  out.lineCount.ok = got.lines.length === lines.length ? 1 : 0;
  const used = new Set<number>();
  lines.forEach((want, i) => {
    let at = -1;
    if (want.itemCode != null) {
      out.itemCode.total += 1;
      at = got.lines.findIndex((l, k) => !used.has(k) && code(l.itemCode) === code(want.itemCode));
      if (at >= 0) out.itemCode.ok += 1;
    } else if (i < got.lines.length && !used.has(i)) at = i;
    if (at >= 0) used.add(at);
    const line = at >= 0 ? got.lines[at]! : null;
    if (want.qty != null) {
      out.qty.total += 1;
      if (line && sameNum(line.qty, want.qty)) out.qty.ok += 1;
    }
    if (want.unitPrice != null) {
      out.unitPrice.total += 1;
      if (line && sameNum(line.unitPrice, want.unitPrice)) out.unitPrice.ok += 1;
    }
    if (want.due != null) {
      out.due.total += 1;
      if (line && String(line.due).slice(0, 10) === String(want.due).slice(0, 10)) out.due.ok += 1;
    }
  });
  return out;
}

export type ClassScore = { class: EvalClass; expected: number; predicted: number; correct: number; precision: number | null; recall: number | null };
export type EvalSummary = {
  cases: number;
  missing: string[];
  measured: number;
  needsAi: string[];
  errors: { id: string; error: string }[];
  byRule: number;
  classAccuracy: number | null;
  /** מתוך מה שהוכרע (בלי מה שהיה צריך AI שלא היה זמין, ובלי תקלות): כמה הוכרע נכון */
  decidedAccuracy: number | null;
  classes: ClassScore[];
  fields: Record<FieldName, FieldScore & { accuracy: number | null }>;
  fieldAccuracy: number | null;
  customers: { customer: string; mails: number; classOk: number; fieldsOk: number; fieldsTotal: number }[];
  wrong: { id: string; expected: EvalClass; got: EvalClass; reason: string }[];
};

const ratio = (ok: number, total: number) => (total ? Math.round((ok / total) * 1000) / 1000 : null);

export function summarize(manifest: EvalManifest, results: CaseResult[], missing: string[]): EvalSummary {
  const classes = [...new Set([...results.map((r) => r.expectedClass), ...results.map((r) => r.gotClass).filter(Boolean)])].sort();
  const fields = Object.fromEntries(FIELDS.map((f) => [f, { ok: 0, total: 0, accuracy: null as number | null }])) as EvalSummary["fields"];
  for (const r of results) {
    for (const f of FIELDS) {
      fields[f].ok += r.fields[f].ok;
      fields[f].total += r.fields[f].total;
    }
  }
  for (const f of FIELDS) fields[f].accuracy = ratio(fields[f].ok, fields[f].total);
  const allOk = FIELDS.reduce((s, f) => s + fields[f].ok, 0);
  const allTotal = FIELDS.reduce((s, f) => s + fields[f].total, 0);
  const customers = new Map<string, EvalSummary["customers"][number]>();
  for (const r of results) {
    const key = r.customer || "(unknown)";
    const c = customers.get(key) ?? { customer: key, mails: 0, classOk: 0, fieldsOk: 0, fieldsTotal: 0 };
    c.mails += 1;
    if (r.gotClass === r.expectedClass) c.classOk += 1;
    for (const f of FIELDS) {
      c.fieldsOk += r.fields[f].ok;
      c.fieldsTotal += r.fields[f].total;
    }
    customers.set(key, c);
  }
  return {
    cases: manifest.cases.length,
    missing,
    measured: results.length,
    needsAi: results.filter((r) => r.needsAi).map((r) => r.id),
    errors: results.filter((r) => r.error).map((r) => ({ id: r.id, error: r.error })),
    byRule: results.filter((r) => r.byRule).length,
    classAccuracy: ratio(results.filter((r) => r.gotClass === r.expectedClass).length, results.length),
    decidedAccuracy: ratio(results.filter((r) => r.gotClass && r.gotClass === r.expectedClass).length, results.filter((r) => r.gotClass).length),
    classes: classes.map((c) => {
      const expected = results.filter((r) => r.expectedClass === c).length;
      const predicted = results.filter((r) => r.gotClass === c).length;
      const correct = results.filter((r) => r.gotClass === c && r.expectedClass === c).length;
      return { class: c, expected, predicted, correct, precision: ratio(correct, predicted), recall: ratio(correct, expected) };
    }),
    fields,
    fieldAccuracy: ratio(allOk, allTotal),
    customers: [...customers.values()].sort((a, b) => b.mails - a.mails || a.customer.localeCompare(b.customer)),
    wrong: results
      .filter((r) => r.gotClass !== r.expectedClass)
      .map((r) => ({ id: r.id, expected: r.expectedClass, got: r.gotClass || (r.needsAi ? "(needs AI)" : "(none)"), reason: r.reason || r.error })),
  };
}

const pct = (v: number | null) => (v === null ? "  —  " : `${(v * 100).toFixed(1).padStart(5)}%`);
const pad = (s: string | number, n: number) => String(s).padEnd(n);

/** הטבלה שמודפסת בסוף ההרצה */
export function renderTable(s: EvalSummary, mode: string): string {
  const out: string[] = [];
  out.push(`Intake evaluation — AI ${mode} — ${s.measured} mails measured of ${s.cases}${s.missing.length ? ` (${s.missing.length} with no fixture yet)` : ""}`);
  out.push(`Decided by a fixed rule: ${s.byRule} · needed AI that was not available: ${s.needsAi.length} · errors: ${s.errors.length}`);
  out.push("");
  out.push(`Classification accuracy: ${pct(s.classAccuracy)} of all measured mails · ${pct(s.decidedAccuracy)} of the mails that were decided`);
  out.push(`${pad("class", 24)}${pad("expected", 10)}${pad("predicted", 11)}${pad("correct", 9)}${pad("precision", 11)}recall`);
  for (const c of s.classes) out.push(`${pad(c.class, 24)}${pad(c.expected, 10)}${pad(c.predicted, 11)}${pad(c.correct, 9)}${pad(pct(c.precision), 11)}${pct(c.recall)}`);
  out.push("");
  out.push(`Field accuracy (all fields): ${pct(s.fieldAccuracy)}`);
  out.push(`${pad("field", 12)}${pad("correct", 9)}${pad("of", 6)}accuracy`);
  for (const f of FIELDS) out.push(`${pad(f, 12)}${pad(s.fields[f].ok, 9)}${pad(s.fields[f].total, 6)}${pct(s.fields[f].accuracy)}`);
  out.push("");
  out.push(`${pad("customer", 28)}${pad("mails", 7)}${pad("class ok", 10)}fields`);
  for (const c of s.customers) out.push(`${pad(c.customer.slice(0, 26), 28)}${pad(c.mails, 7)}${pad(c.classOk, 10)}${c.fieldsTotal ? `${c.fieldsOk}/${c.fieldsTotal}` : "—"}`);
  if (s.wrong.length) {
    out.push("");
    out.push("Wrong class:");
    for (const w of s.wrong) out.push(`  ${w.id}: expected ${w.expected}, got ${w.got}${w.reason ? ` — ${w.reason.slice(0, 140)}` : ""}`);
  }
  if (s.missing.length) {
    out.push("");
    out.push(`No fixture yet (not measured): ${s.missing.join(", ")}`);
  }
  return out.join("\n");
}

export type Thresholds = { minClass?: number; minFields?: number; maxMissing?: number };
/** מה לא עומד בסף. ריק — עובר */
export function belowThresholds(s: EvalSummary, t: Thresholds): string[] {
  const fail: string[] = [];
  if (t.minClass !== undefined && (s.classAccuracy ?? 0) < t.minClass) fail.push(`classification accuracy ${pct(s.classAccuracy).trim()} is below ${(t.minClass * 100).toFixed(1)}%`);
  if (t.minFields !== undefined && (s.fieldAccuracy ?? 0) < t.minFields) fail.push(`field accuracy ${pct(s.fieldAccuracy).trim()} is below ${(t.minFields * 100).toFixed(1)}%`);
  if (t.maxMissing !== undefined && s.missing.length > t.maxMissing) fail.push(`${s.missing.length} cases have no fixture (allowed: ${t.maxMissing})`);
  return fail;
}
