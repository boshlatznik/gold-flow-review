/**
 * ההרצה של מדידת הקליטה: כל מייל מהרשימה עובר באותו קוד של האתר.
 *   הסוג   — routeMail (הכללים הקבועים, ואחריהם השער) ← catalogMail (קטלוג הדואר): אותה קטגוריה שהאתר רושם למייל.
 *   השדות  — mailOrders (בחירת קובץ ההזמנה, התבניות, הקורא, ה־AI): רק למייל שהוכרע "הזמנה".
 * AI כבוי (ברירת המחדל): נמדדים רק הכללים והקוראים הקבועים; מייל שהיה צריך את המודל נרשם "צריך AI" ולא מנחשים.
 * AI דולק: המודל שמוגדר בסביבה נשאל באמת (עולה כסף; המפתח לא מודפס).
 * רץ על מפעל ריק במסד של הבדיקות (PGlite); partners.json בתיקיית המיילים טוען לקוחות וספקים כדי שהשולח יזוהה כמו באתר.
 * מה לא נמדד כאן: "עדכון להזמנה קיימת" וכפילויות — הם תלויים בהזמנות שכבר במערכת.
 */
import fs from "node:fs";
import path from "node:path";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { catalogMail } from "@/lib/mes/mail/catalog/engine.server";
import { mailOrders } from "@/lib/mes/mail/gmail.server";
import { fileTexts, gateTrouble, setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { notePartner } from "@/lib/mes/mail/partners.server";
import { routeMail, routeVerdict } from "@/lib/mes/mail/route.server";
import { FIELDS, loadFixture, scoreFields, summarize, type CaseRead, type CaseResult, type EvalCase, type EvalManifest, type EvalPartner, type EvalSummary, type FieldName, type FieldScore, type MailFixture } from "./lib.ts";

export type EvalOptions = { dir: string; ai: boolean; only?: string[]; onCase?: (r: CaseResult) => void };

const emptyFields = () => Object.fromEntries(FIELDS.map((f) => [f, { ok: 0, total: 0 }])) as Record<FieldName, FieldScore>;

/** מפעל ריק להרצה, עם הלקוחות והספקים של partners.json */
async function evalPlant(dir: string): Promise<string> {
  const uid = `ev-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מדידה", `${uid}@eval.test`]);
  asUser(uid);
  const made = await api.bootstrap({ plantName: `מדידת קליטה ${uid}` });
  if (!made.ok) throw new Error(made.error);
  const plantId = (made.data as { plantId: string }).plantId;
  const file = path.join(dir, "partners.json");
  if (!fs.existsSync(file)) return plantId;
  for (const p of JSON.parse(fs.readFileSync(file, "utf8")) as EvalPartner[]) {
    if (!p.name) continue;
    const role = p.role === "supplier" ? "supplier" : "customer";
    const domain = (p.email ?? "").split("@")[1]?.toLowerCase() ?? "";
    if (role === "customer") {
      await raw(`insert into customers (id, plant_id, name, tax_id, email, customer_no) values ($1, $2, $3, $4, $5, $6)`, [crypto.randomUUID(), plantId, p.name, p.taxId ?? "", p.email ?? "", p.customerNo ?? ""]);
    }
    await notePartner(plantId, { name: p.name, taxId: p.taxId, domain: domain || undefined, role, by: "מדידת קליטה" });
  }
  return plantId;
}

async function evalCase(plantId: string, c: EvalCase, mail: MailFixture, ai: boolean): Promise<CaseResult> {
  const started = Date.now();
  const base: CaseResult = { id: c.id, customer: c.customer ?? "", expectedClass: c.expected.class, gotClass: "", byRule: false, needsAi: false, error: "", reason: "", read: null, fields: emptyFields(), ms: 0 };
  try {
    const texts = await fileTexts(mail.files).catch(() => [] as string[]);
    const route = await routeMail(plantId, { from: mail.from, fromName: mail.fromName, subject: mail.subject, body: mail.body, files: mail.files }, [], { learn: false, texts, refs: mail.refs });
    if (!route) {
      // השער לא ענה: בלי AI זה "צריך AI"; עם AI — תקלה
      base.needsAi = !ai;
      base.error = ai ? `השער לא ענה: ${gateTrouble().detail || "בלי פירוט"}` : "";
      base.fields = scoreFields(c.expected, null);
      return { ...base, ms: Date.now() - started };
    }
    base.byRule = route.verdict?.by !== "xai";
    base.reason = route.reason;
    const decided = catalogMail({
      from: mail.from,
      subject: mail.subject,
      body: mail.body,
      texts,
      files: mail.files.map((f) => ({ name: f.name, mime: f.mime, size: f.size })),
      route: { decision: route.decision, reason: route.reason, role: route.role, verdict: route.verdict ? { by: route.verdict.by, docType: route.verdict.docType } : null },
    });
    base.gotClass = decided.category;
    let read: CaseRead = null;
    if (route.decision === "order") {
      const drafts = await mailOrders(plantId, mail.files.map((f) => ({ name: f.name, contentType: f.mime, content: f.content })), { body: mail.body, subject: mail.subject, from: mail.from }, routeVerdict(route));
      const first = drafts.find((d) => d.order) ?? drafts[0];
      const order = first?.order ?? null;
      if (order) {
        read = {
          orderNo: order.orderNo ?? "",
          taxId: order.taxId ?? "",
          customer: order.customer ?? "",
          lines: order.lines.map((l) => ({ itemCode: l.itemCode ?? "", qty: String(l.qty ?? ""), unitPrice: String(l.unitPrice ?? ""), due: l.due || order.dueDate || "" })),
        };
      }
      const failed = drafts.find((d) => d.error);
      if (failed && !read?.lines.length) {
        base.needsAi = !ai;
        base.error = ai ? failed.error : "";
      }
    }
    base.read = read;
    base.fields = scoreFields(c.expected, read);
  } catch (error) {
    base.error = error instanceof Error ? error.message : String(error);
    base.fields = scoreFields(c.expected, null);
  }
  return { ...base, ms: Date.now() - started };
}

export async function evaluate(manifest: EvalManifest, opts: EvalOptions): Promise<{ summary: EvalSummary; results: CaseResult[] }> {
  const prevAi = process.env.MAIL_AI;
  const prevFetch = globalThis.fetch;
  // AI כבוי: השער והקורא לא פונים לשום מודל ולשום שרת, גם אם יש מפתח בסביבה
  if (!opts.ai) {
    process.env.MAIL_AI = "off";
    const off: typeof fetch = async () => new Response("network is off in this evaluation run", { status: 503 });
    setGateFetcher(off);
    globalThis.fetch = off;
  }
  try {
    const plantId = await evalPlant(opts.dir);
    const results: CaseResult[] = [];
    const missing: string[] = [];
    for (const c of manifest.cases) {
      if (opts.only?.length && !opts.only.includes(c.id)) continue;
      const mail = c.fixture === "missing" ? null : await loadFixture(opts.dir, c.id);
      if (!mail) {
        missing.push(c.id);
        continue;
      }
      const r = await evalCase(plantId, c, mail, opts.ai);
      results.push(r);
      opts.onCase?.(r);
    }
    return { summary: summarize(manifest, results, missing), results };
  } finally {
    if (!opts.ai) {
      setGateFetcher(null);
      globalThis.fetch = prevFetch;
      if (prevAi === undefined) delete process.env.MAIL_AI;
      else process.env.MAIL_AI = prevAi;
    }
  }
}
