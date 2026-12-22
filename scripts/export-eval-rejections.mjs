#!/usr/bin/env node
/**
 * ייצוא "51 הדחיות" למדידת הקליטה (22.11.2026, מנהל הפיתוח: "אין קובץ; לבנות אותו מהיומן"): מיילים שמנהל דחה ידנית כ"לא הזמנה",
 * כמו שנרשמו ב־mail_proposals / mail_messages / mail_catalog, אל התיקייה הפרטית INTAKE_EVAL_DIR. קריאה בלבד.
 *
 *   DATABASE_URL=<חיבור לקריאה בלבד> INTAKE_EVAL_DIR=<תיקייה פרטית> node scripts/export-eval-rejections.mjs [--since 2026-10-01] [--limit 500] [--plant <id>]
 *
 * מה נכתב לתיקייה:
 *   rejections.json            — [{ id, subject, from, files, reason, category, receivedAt }]; הצורה שבדיקת כללי הסינון קוראת
 *                                (MAIL_RULES_FIXTURES=<תיקייה>/rejections.json): subject, from, files = שמות קבצים בלבד
 *   manifest.rejections.json   — חלק מהרשימה של כלי ההערכה (_test/eval): מקרה לכל דחייה, עם הסוג הצפוי (קטגוריית הקטלוג שמתאימה
 *                                לסוג), ו־"fixture": "subject-only"
 *   <id>/mail.json + קבצים ריקים בשמות הקבצים המקוריים — כדי שכלי ההערכה ימדוד כללים לפי נושא, שולח ושם קובץ. תוכן המיילים
 *                                והקבצים לא מיוצא: לא נקרא mail_files, ולא גוף המייל
 * ועל המסך: טבלה של מספרים לפי קטגוריה ולפי תחילת הסיבה, וגם כמה כפילויות (מספר בלבד, בלי נושאים).
 *
 * בטיחות: DATABASE_URL נקרא מהסביבה בלבד ולא נכתב ולא מודפס (גם לא בשגיאה). כל פקודה היא select (נבדק בקוד), בתוך
 * "BEGIN READ ONLY"; מומלץ לתת חיבור של משתמש קריאה בלבד במסד. התיקייה חייבת להיות מחוץ למאגר, או ב־.gitignore.
 * ללא תלות באתר: node + pg בלבד, כמו scripts/migrate.mjs.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readConnection } from "./read-connection.mjs";

/** קטגוריות הייצוא, וסוג הקטלוג (_test/eval) שכל אחת מצפה לו */
export const CATEGORY_CLASS = {
  graphics_prepress: "graphics",
  our_purchase_order: "supplier_po",
  supplier_document: "supplier_confirmation",
  delivery_invoice: "delivery_note",
  report_status: "open_orders_report",
  quote: "quote",
  internal: "other",
  cancelled: "other",
  other: "other",
};
export const CATEGORIES = Object.keys(CATEGORY_CLASS);

/** קטגוריית הקטלוג → קטגוריית הייצוא. other / system — לא אומרים כלום: ממשיכים לפי המילים */
const FROM_CATALOG = {
  graphics: "graphics_prepress",
  die: "graphics_prepress",
  supplier_po: "our_purchase_order",
  supplier_confirmation: "supplier_document",
  invoice: "delivery_invoice",
  delivery_note: "delivery_invoice",
  open_orders_report: "report_status",
  quote: "quote",
  customer_quote: "quote",
};

const WORDS = [
  ["cancelled", /בוטל|ביטול|מבוטל|cancel/i],
  ["graphics_prepress", /גרפיק|prepress|pre-press|פרי.?פרס|סקיצ|הגה[הת]|proof|FIWA|FITZ|FICA|מאושרת להדפסה|(?:^|\W)(?:UV|Foil)(?:\W|$)|dieline|דיילין/i],
  ["our_purchase_order", /מאות הזהב|HashDoc_5|הזמנת רכש שלנו|הזמנה שלנו לספק|our purchase order/i],
  ["supplier_document", /אישור הזמנה|order confirmation|מסמך של ספק|מסמך ספק|supplier doc|proforma/i],
  ["delivery_invoice", /תעוד(?:ת|ות)\s*משלוח|חשבונית|PKL|packing\s*list|invoice|delivery note/i],
  ["report_status", /הזמנות פתוחות|open orders|מוכן למשלוח|priority for next shipment|דוח|סטטוס|status/i],
  ["quote", /הצע(?:ת|ות)\s*מחיר|quotation|(?<![a-z])quote(?![a-z])/i],
];

const OWN_DOMAIN = /@plant\.example$/i;

/**
 * הקטגוריה של דחייה: קודם מה שהאדם כתב בסיבה, אחר כך הקטגוריה שהקטלוג קבע למייל, ובסוף הנושא ושמות הקבצים.
 * מייל פנימי (מאיתנו, בלי קובץ) — internal.
 */
export function categoryOf({ reason = "", subject = "", files = [], from = "", catalog = "" }) {
  const byReason = WORDS.find(([, re]) => re.test(reason));
  if (byReason) return byReason[0];
  if (OWN_DOMAIN.test(String(from).trim()) && !files.length) return "internal";
  const byCatalog = FROM_CATALOG[catalog];
  if (byCatalog) return byCatalog;
  const hay = `${subject}\n${files.join("\n")}`;
  const byWords = WORDS.find(([name, re]) => name !== "cancelled" && re.test(hay));
  if (byWords) return byWords[0];
  if (OWN_DOMAIN.test(String(from).trim())) return "internal";
  return "other";
}

/** כפילות: הסיבה אומרת "כפילות", או שההצעה הייתה "כבר נפתחה" */
export const isDuplicate = (row) => /כפילות/.test(row.reason ?? "") || row.kind === "already_open";

/** תחילת הסיבה, לטבלת המספרים: עד הנקודתיים / המקף הראשון */
export function reasonPrefix(reason) {
  const head = String(reason ?? "").split(/[:–—]|\s-\s/)[0].replace(/\s+/g, " ").trim();
  return head ? head.slice(0, 40) : "(no reason)";
}

/** שמות קבצים מ־mail_messages.attachments (JSON של [{ name, contentType, size }]). בלי תוכן */
export function fileNames(attachments) {
  try {
    const list = JSON.parse(String(attachments ?? "[]"));
    return Array.isArray(list) ? list.map((f) => String(f?.name ?? "").trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/* ───────────── מסד: קריאה בלבד ───────────── */

/** פקודה אחת, והיא select. מה שאחרת (כולל כמה פקודות יחד) לא יוצא למסד */
export function assertSelect(text) {
  const t = String(text).trim().replace(/;\s*$/, "");
  if (!/^select\s/i.test(t) || t.includes(";")) throw new Error("export-eval-rejections: only a single select statement is allowed");
  return t;
}

/**
 * query(text, params) → שורות. מריץ fn בתוך BEGIN READ ONLY שמסתיים תמיד ב־ROLLBACK, ונותן ל־fn פונקציה שמריצה רק select.
 * (אם הקריאה נכשלת — גם אז rollback.) ה־BEGIN וה־ROLLBACK קבועים בקוד ולא עוברים דרך assertSelect.
 */
export async function readOnlySession(query, fn) {
  await query("begin read only", []);
  try {
    return await fn((text, params = []) => query(assertSelect(text), params));
  } finally {
    await query("rollback", []).catch(() => undefined);
  }
}

/* ───────────── הייצוא ───────────── */

const REJECTED = `
  select p.id, p.kind, p.reason, p.decided_by_name, p.decided_at::text as decided_at, p.payload,
         m.subject, m.from_address, m.attachments, m.received_at::text as received_at, m.internet_message_id, mc.category as catalog
  from mail_proposals p
  join mail_messages m on m.id = p.message_id
  left join mail_catalog mc on mc.plant_id = p.plant_id and mc.message_key = m.internet_message_id
  where p.status = 'rejected' and p.decided_by_name <> '' and p.decided_by_name <> 'מערכת'
    and ($1::text is null or p.plant_id = $1)
    and ($2::timestamptz is null or p.decided_at >= $2)
  order by p.decided_at desc nulls last, p.id
`;

/** המנהל סימן "זו הזמנה": ההצעה נדחתה אחר כך, אבל לא כ"לא הזמנה" */
const markedOrder = (payload) => {
  try {
    return /^המנהל סימן/.test(String(JSON.parse(String(payload ?? "{}"))?.gate?.reason ?? ""));
  } catch {
    return false;
  }
};

/**
 * מה לייצא. query — פונקציית שאילתה (pg או PGlite); opts: { since?: "YYYY-MM-DD", limit?: number, plant?: string }.
 * מחזיר { rejections, manifest, summary }. אין כתיבה למסד.
 */
export async function exportRejections(query, opts = {}) {
  const since = opts.since ? new Date(`${opts.since}T00:00:00Z`) : null;
  if (since && Number.isNaN(since.getTime())) throw new Error(`bad --since: ${opts.since}`);
  const rows = await readOnlySession(query, (q) => q(REJECTED, [opts.plant ?? null, since ? since.toISOString() : null]));
  const summary = { manualRejections: rows.length, duplicates: 0, markedOrders: 0, otherKinds: 0, notOrders: 0, byCategory: {}, byReason: {} };
  const rejections = [];
  const seen = new Set();
  for (const row of rows) {
    if (isDuplicate(row)) {
      summary.duplicates += 1;
      continue;
    }
    if (markedOrder(row.payload)) {
      summary.markedOrders += 1;
      continue;
    }
    if (row.kind !== "new_order") {
      summary.otherKinds += 1;
      continue;
    }
    // מייל אחד עם כמה הצעות נספר פעם אחת
    const key = row.internet_message_id || `${row.from_address}|${row.subject}|${row.received_at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const files = fileNames(row.attachments);
    const category = categoryOf({ reason: row.reason, subject: row.subject, files, from: row.from_address, catalog: row.catalog ?? "" });
    rejections.push({
      id: `rej-${String(row.id).slice(0, 8)}`,
      subject: String(row.subject ?? ""),
      from: String(row.from_address ?? ""),
      files,
      reason: String(row.reason ?? ""),
      category,
      receivedAt: row.received_at ?? "",
    });
  }
  const limited = opts.limit ? rejections.slice(0, Math.max(0, Math.trunc(opts.limit))) : rejections;
  for (const r of limited) {
    summary.byCategory[r.category] = (summary.byCategory[r.category] ?? 0) + 1;
    const prefix = reasonPrefix(r.reason);
    summary.byReason[prefix] = (summary.byReason[prefix] ?? 0) + 1;
  }
  summary.notOrders = limited.length;
  const manifest = {
    version: 1,
    description: "Manual not-order rejections exported from the mail log (subject, sender and file names only). Expected class = the mail-catalog class of the rejection category.",
    cases: limited.map((r) => ({
      id: r.id,
      note: `${r.category}: ${r.reason}`.slice(0, 300),
      customer: null,
      expected: { class: CATEGORY_CLASS[r.category] ?? "other" },
      fixture: "subject-only",
    })),
  };
  return { rejections: limited, manifest, summary };
}

/** שם קובץ בטוח לתיקיית ה־fixture: בלי נתיב, ובלי השם שהכלי שומר ל־mail.json */
const safeName = (name) => path.basename(String(name)).replace(/[^\w.֐-׿ \-()#]/g, "_").slice(0, 120) || "file";

/** כותב לתיקייה: rejections.json, manifest.rejections.json, ותיקייה לכל מקרה (mail.json + קבצים ריקים בשמות המקוריים) */
export function writeExport(dir, result) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "rejections.json"), `${JSON.stringify(result.rejections, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "manifest.rejections.json"), `${JSON.stringify(result.manifest, null, 2)}\n`);
  for (const r of result.rejections) {
    const folder = path.join(dir, r.id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "mail.json"), `${JSON.stringify({ from: r.from, fromName: "", subject: r.subject, body: "", refs: [] }, null, 2)}\n`);
    for (const name of r.files) {
      const file = safeName(name);
      if (file === "mail.json") continue;
      fs.writeFileSync(path.join(folder, file), "");
    }
  }
}

/** הטבלה שמודפסת: להשוואה עם הביקורת (51 לא־הזמנות: 16 גרפיקה, 10 הזמנות רכש שלנו / מסמכי ספק, 7 תעודות / חשבוניות, 7 דוחות / סטטוס, 4 הצעות, 3 פנימי, 1 מבוטל, 3 אחר) */
export function renderSummary(s, dir = "") {
  const pad = (v, n) => String(v).padEnd(n);
  const out = [];
  out.push(`Manual rejections read: ${s.manualRejections}`);
  out.push(`  duplicates ("כפילות" / already opened): ${s.duplicates}  (numbers only, nothing exported)`);
  out.push(`  marked "this is an order" by a manager, rejected later: ${s.markedOrders}`);
  out.push(`  not new orders (other proposal kinds): ${s.otherKinds}`);
  out.push(`  not-orders exported: ${s.notOrders}`);
  out.push("");
  out.push(`${pad("category", 22)}count`);
  for (const c of CATEGORIES) if (s.byCategory[c]) out.push(`${pad(c, 22)}${s.byCategory[c]}`);
  out.push("");
  out.push(`${pad("reason starts with", 44)}count`);
  for (const [k, v] of Object.entries(s.byReason).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) out.push(`${pad(k, 44)}${v}`);
  if (dir) {
    out.push("");
    out.push(`Written to ${dir}: rejections.json, manifest.rejections.json, one folder per mail.`);
  }
  return out.join("\n");
}

/* ───────────── התיקייה הפרטית ───────────── */

/** כמו assertPrivateDir של _test/eval/lib.ts: מחוץ למאגר, או בתוכו רק כשהיא ב־.gitignore */
export function assertPrivateDir(dir, repoRoot) {
  const abs = path.resolve(dir);
  const root = path.resolve(repoRoot);
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return;
  try {
    execFileSync("git", ["-C", root, "check-ignore", "-q", abs], { stdio: "ignore" });
  } catch {
    throw new Error(`INTAKE_EVAL_DIR ${abs} is inside the repository and not ignored by git: customer mail must never reach git. Use a directory outside the repository.`);
  }
}

/** מסתיר חיבור וסיסמה מכל טקסט שיוצא (שגיאות) */
export function scrub(text, url) {
  let out = String(text ?? "");
  if (url) {
    out = out.split(url).join("***");
    try {
      const u = new URL(url);
      for (const secret of [u.password, decodeURIComponent(u.password), u.username].filter((s) => s && s.length >= 3)) out = out.split(secret).join("***");
    } catch {
      // לא URL: רק מה שכבר הוחלף
    }
  }
  return out.replace(/postgres(?:ql)?:\/\/\S+/gi, "***");
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--since") opts.since = argv[++i];
    else if (a === "--limit") opts.limit = Number(argv[++i]);
    else if (a === "--plant") opts.plant = argv[++i];
    else throw new Error(`unknown flag: ${a}`);
  }
  if (opts.limit !== undefined && !(opts.limit > 0)) throw new Error("--limit must be a positive number");
  if (opts.since && !/^\d{4}-\d{2}-\d{2}$/.test(opts.since)) throw new Error("--since must be YYYY-MM-DD");
  return opts;
}

async function main() {
  const databaseUrl = readConnection(process.env).url;
  try {
    const opts = parseArgs(process.argv.slice(2));
    const dir = process.env.INTAKE_EVAL_DIR;
    if (!dir) throw new Error("INTAKE_EVAL_DIR is not set: the export goes to a private directory outside the repository");
    assertPrivateDir(dir, path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
    if (!databaseUrl) throw new Error("DATABASE_URL is not set (use a read-only connection)");
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const result = await exportRejections(async (text, params) => (await client.query(text, params)).rows, opts);
      writeExport(path.resolve(dir), result);
      console.log(renderSummary(result.summary, path.resolve(dir)));
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch (error) {
    console.error(`export-eval-rejections: ${scrub(error instanceof Error ? error.message : String(error), databaseUrl)}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
