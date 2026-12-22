/**
 * דף התמחור לסוכן שטח (בעלים, 22.10.2026) — השרת. הכללים: rules/agent.ts; הדף: routes/p.$token.tsx.
 *
 * הבעלים (ניהול → מחירון → קישורי סוכנים):
 * • listAgentLinks / createAgentLink / revokeAgentLink / setAgentLinkMargin. קוד הגישה נוצר כאן ומוצג פעם אחת (נשמר רק
 *   הגיבוב — sha256); מרווח לכל קישור, ברירת מחדל 10%; תוקף בימים (0 = בלי תפוגה); ביטול סוגר את הקישור מיד.
 *
 * הדף (agentLinkMiddleware — בלי התחברות; קוד הגישה נבדק בכל פעולה, וכל פעולה נספרת מול AGENT_LIMITS ליום):
 * • agentOpen — שם המפעל, הגימורים והבחירות מהמחירון (שמות בלבד), סגנונות הקופסה (להזנה ידנית).
 * • agentPhoto — זיהוי הקופסה מהצילום, עם המודל שנבחר בהשוואת המודלים וה־SKILL שלו (כמו diePhoto); ההדבקה וסוגה
 *   מהסגנון. BotID לפני הקריאה (היא עולה כסף).
 * • agentPrice — קו הסכין מהמחולל → סידור על 50×70 ו־70×100 (הזול ליחידה) → calcQuote עם המחירון של המפעל → המרווח של
 *   הקישור. יוצא רק כמות, ליחידה וסה״כ.
 * • agentRequest — "שליחת בקשה להצעה": הצעת מחיר טיוטה במערכת (עם מחירי המכירה של הדף, איש הקשר והתמונה) ומשימה
 *   לאנשי המכירות.
 *
 * לא עושה: לא יוצר משתמשים או מפעלים, לא מחזיר עלויות / מחירון / מרווח, ולא פותח שום מסך אחר של המערכת.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServerFn } from "@tanstack/react-start";
import { agentLinkMiddleware, authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { insertQuote, plantRules } from "@/lib/mes/quote-api";
import { calcQuote } from "@/lib/mes/quote";
import { israelYmd } from "@/lib/mes/rules/dates";
import { cleanTerms, PAYMENT_TERMS, quoteTerms } from "@/lib/mes/rules/payment-terms";
import { QUOTE_VALID_DAYS, safeSvg } from "@/lib/mes/rules/quote-doc";
import { vatRateFor } from "@/lib/mes/rules/plant-locale";
import { plantLocale } from "@/lib/mes/plant-locale-read";
import { readGenParams, type BlankDescription, type PhotoHoles } from "@/lib/mes/rules/die-layout";
import {
  AGENT_DEFAULT_MARGIN,
  AGENT_LIMITS,
  AGENT_MATERIALS,
  AGENT_SHEETS,
  AGENT_TIERS,
  agentFinishes,
  agentQuoteInput,
  calcSheet,
  calcSheetCsv,
  calcSheetHtml,
  describeAgentSpec,
  describeAddons,
  describeFinishes,
  readAgentSpec,
  type AgentFinish,
  type AgentRow,
  type AgentSpec,
  type AgentUse,
} from "@/lib/mes/rules/agent";
import { GLUE_TYPES } from "@/lib/mes/quote";
import { MesError, obj, plantHasModule, requireMember, requireModule, requireRole, settle, str, type Result } from "./core";

const nest = () => import("@/lib/nest/nest.server");

/* ───────────── קוד הגישה ───────────── */

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

type LinkRow = { id: string; plant_id: string; name: string; margin_pct: string; created_by: string; created_by_name: string; member_user_id: string; expires_at: Date | null; revoked_at: Date | null };

/** הקישור לפי קוד הגישה: קיים, לא בוטל ולא פג */
async function linkOf(token: string): Promise<LinkRow & { plantName: string }> {
  if (!TOKEN.test(token)) throw new MesError("הקישור לא תקין");
  const sql = await getSql();
  const row = (
    await sql<LinkRow & { plant_name: string }>`
      select l.id, l.plant_id, l.name, l.margin_pct, l.created_by, l.created_by_name, l.member_user_id, l.expires_at, l.revoked_at, p.name as plant_name
      from agent_links l join plants p on p.id = l.plant_id
      where l.token_hash = ${hashToken(token)}
    `
  )[0];
  if (!row || row.revoked_at || (row.expires_at && new Date(row.expires_at).getTime() < Date.now())) throw new MesError("הקישור לא בתוקף — בקשו קישור חדש");
  // קישורי התמחור שייכים למודול הצעות המחיר (הבעלים 13.12.2026): כבוי במפעל = הקישור לא עובד
  if (!(await plantHasModule(row.plant_id, "quotes", sql))) throw new MesError("הקישור לא בתוקף — בקשו קישור חדש");
  return { ...row, plantName: row.plant_name };
}

/** סופרים שימוש ובודקים את המכסה היומית של הקישור (לפי שעון ישראל) */
async function useQuota(link: { id: string; plant_id: string }, kind: AgentUse): Promise<void> {
  const linkId = link.id;
  const sql = await getSql();
  const day = israelYmd();
  const row = (
    await sql<{ count: number }>`
      insert into agent_link_uses (link_id, day, kind, count) values (${linkId}, ${day}, ${kind}, 1)
      on conflict (link_id, day, kind) do update set count = agent_link_uses.count + 1
      returning count
    `
  )[0];
  await sql`update agent_links set last_used_at = now() where id = ${linkId} and plant_id = ${link.plant_id}`;
  if ((row?.count ?? 0) > AGENT_LIMITS[kind]) throw new MesError(kind === "photo" ? "הגעתם למכסת הצילומים להיום — אפשר להזין מידות ידנית" : "הגעתם למכסה היומית של הקישור");
}

/* ───────────── הבעלים: הקישורים ───────────── */

/** memberId / memberName: המנהל במפעל שהוא הסוכן (בעלים 25.10: "האם הסוכן הוא חלק ממצבת העובדים?") — ההצעות מהדף על שמו */
export type AgentLink = { id: string; name: string; marginPct: number; createdAt: string; createdBy: string; memberId: string; memberName: string; expiresAt: string | null; revoked: boolean; lastUsedAt: string | null; usesToday: number };

export const listAgentLinks = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<AgentLink[]>> => {
    return settle(async () => {
      const m = await requireMember(context.userId);
      requireModule(m, "quotes");
      requireRole(m, "owner");
      const sql = await getSql();
      const rows = await sql<{ id: string; name: string; margin_pct: string; created_at: Date; created_by_name: string; member_user_id: string; member_name: string | null; expires_at: Date | null; revoked_at: Date | null; last_used_at: Date | null; uses: string | null }>`
        select l.id, l.name, l.margin_pct, l.created_at, l.created_by_name, l.member_user_id, l.expires_at, l.revoked_at, l.last_used_at,
          (select m.display_name from members m where m.user_id = l.member_user_id and m.plant_id = l.plant_id) as member_name,
          (select sum(u.count) from agent_link_uses u where u.link_id = l.id and u.day = ${israelYmd()}) as uses
        from agent_links l where l.plant_id = ${m.plantId} order by l.created_at desc limit 200
      `;
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        marginPct: Number(r.margin_pct),
        createdAt: new Date(r.created_at).toISOString(),
        createdBy: r.created_by_name,
        memberId: r.member_name ? r.member_user_id : "",
        memberName: r.member_name ?? "",
        expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
        revoked: Boolean(r.revoked_at),
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
        usesToday: Number(r.uses ?? 0),
      }));
    });
  });

const marginOf = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(300, Math.max(0, Math.round(n * 10) / 10)) : AGENT_DEFAULT_MARGIN;
};

/** קישור חדש: קוד הגישה חוזר פעם אחת (לשליחה לסוכן); נשמר רק הגיבוב */
export const createAgentLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 80), memberId: str(o.memberId, 80), marginPct: o.marginPct == null || o.marginPct === "" ? AGENT_DEFAULT_MARGIN : marginOf(o.marginPct), days: Math.max(0, Math.min(730, Math.round(Number(o.days) || 0))) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; token: string }>> => {
    return settle(async () => {
      const m = await requireMember(context.userId);
      requireModule(m, "quotes");
      requireRole(m, "owner");
      const sql = await getSql();
      const staff = data.memberId ? await staffMember(m.plantId, data.memberId) : null;
      const name = data.name || staff?.name || "";
      if (name.length < 2) throw new MesError("חסר שם לקישור (למשל שם הסוכן) — או בוחרים את העובד");
      const token = randomBytes(24).toString("base64url");
      const id = crypto.randomUUID();
      const expires = data.days ? new Date(Date.now() + data.days * 86_400_000) : null;
      await sql`
        insert into agent_links (id, plant_id, token_hash, name, margin_pct, created_by, created_by_name, member_user_id, expires_at)
        values (${id}, ${m.plantId}, ${hashToken(token)}, ${name}, ${data.marginPct}, ${context.userId}, ${m.displayName}, ${staff?.userId ?? ""}, ${expires})
      `;
      return { id, token };
    });
  });

/** מנהל במפעל (הסוכן של קישור) — או שגיאה */
async function staffMember(plantId: string, userId: string): Promise<{ userId: string; name: string }> {
  const sql = await getSql();
  // מנהל, או עובד שסומן סוכן (בעלים 1.11: "הסוכן עובד א הוא גם עובד — יראה ברשימת הסוכנים")
  const row = (await sql<{ display_name: string }>`select display_name from members where plant_id = ${plantId} and user_id = ${userId} and (role = 'manager' or sales_agent)`)[0];
  if (!row) throw new MesError("העובד לא נמצא בין המנהלים והסוכנים של המפעל");
  return { userId, name: row.display_name };
}

/** המנהלים במפעל ועובדים שסומנו סוכן — לבחירת העובד שהוא הסוכן של קישור */
export const listAgentStaff = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ userId: string; name: string }[]>> => {
    return settle(async () => {
      const m = await requireMember(context.userId);
      requireModule(m, "quotes");
      requireRole(m, "owner");
      const sql = await getSql();
      const rows = await sql<{ user_id: string; display_name: string }>`select user_id, display_name from members where plant_id = ${m.plantId} and (role = 'manager' or sales_agent) order by display_name`;
      return rows.map((r) => ({ userId: r.user_id, name: r.display_name }));
    });
  });

/** קישור ↔ עובד: מעכשיו ההצעות מהקישור על שמו; "" — בלי עובד (ההצעות על שם מי שיצר את הקישור) */
export const setAgentLinkMember = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), memberId: str(o.memberId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> => {
    return settle(async () => {
      const m = await requireMember(context.userId);
      requireModule(m, "quotes");
      requireRole(m, "owner");
      if (data.memberId) await staffMember(m.plantId, data.memberId);
      const sql = await getSql();
      const done = await sql`update agent_links set member_user_id = ${data.memberId} where id = ${data.id} and plant_id = ${m.plantId} returning id`;
      if (!done.length) throw new MesError("הקישור לא נמצא");
      return { ok: true as const };
    });
  });

export const revokeAgentLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> => {
    return settle(async () => {
      const m = await requireMember(context.userId);
      requireModule(m, "quotes");
      requireRole(m, "owner");
      const sql = await getSql();
      const done = await sql`update agent_links set revoked_at = now() where id = ${data.id} and plant_id = ${m.plantId} and revoked_at is null returning id`;
      if (!done.length) throw new MesError("הקישור לא נמצא או כבר בוטל");
      return { ok: true as const };
    });
  });

export const setAgentLinkMargin = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), marginPct: marginOf(o.marginPct) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> => {
    return settle(async () => {
      const m = await requireMember(context.userId);
      requireModule(m, "quotes");
      requireRole(m, "owner");
      const sql = await getSql();
      const done = await sql`update agent_links set margin_pct = ${data.marginPct} where id = ${data.id} and plant_id = ${m.plantId} returning id`;
      if (!done.length) throw new MesError("הקישור לא נמצא");
      return { ok: true as const };
    });
  });

/* ───────────── הדף ───────────── */

/** סוג קופסה לבחירה מהאטלס: svg — קו הסכין שלו במידות ברירת המחדל (צלמית), glue — ההדבקה שלו */
export type AgentStyle = { id: string; name: string; short: string; desc: string; params: { key: string; label: string; def: number | null }[]; svg: string; glue: string; glueName: string; variants: { title: string; options: { value: string; label: string }[]; def: string } | null };

export type AgentOpen = {
  plantName: string;
  linkName: string;
  finishes: AgentFinish[];
  materials: typeof AGENT_MATERIALS;
  tiers: number[];
  /** מנוע התמחור יודע לתמחר פנטון (pantones) — עד אז השדה סגור */
  pantones: boolean;
  styles: AgentStyle[];
  glueNames: Record<string, string>;
  /** תנאי התשלום לבחירה (לקוח חדש — חובה; לקוח קיים — מהכרטיס, אלא אם נבחר אחרת) */
  paymentTerms: string[];
};

const tokenOf = (input: unknown) => str(obj(input).token, 80);

export const agentOpen = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: tokenOf(input) }))
  .middleware([agentLinkMiddleware])
  .handler(async ({ data }): Promise<Result<AgentOpen>> => {
    return settle(async () => {
      const link = await linkOf(data.token);
      const book = await plantRules(link.plant_id);
      const { atlasStyles } = await import("@/lib/mes/pack-pricing.server");
      return {
        plantName: link.plantName,
        linkName: link.name,
        finishes: agentFinishes(book),
        materials: AGENT_MATERIALS,
        tiers: AGENT_TIERS,
        pantones: PANTONES_PRICED,
        styles: (await atlasStyles()).map((s) => ({ ...s, glueName: GLUE_TYPES.find((g) => g.id === s.glue)?.name ?? "" })),
        glueNames: Object.fromEntries(GLUE_TYPES.map((g) => [g.id, g.name])),
        paymentTerms: [...PAYMENT_TERMS],
      };
    });
  });

/**
 * פנטונים: נפתח כשמנוע ההצעות יתמחר אותם (השדה pantones ב־quote.ts — ביקשנו מהסשן "GOLD FLOW תמחור אוטומטי", 22.10).
 * עד אז השדה בדף סגור, והצבעים נספרים כצבעי הדפסה רגילים.
 */
const PANTONES_PRICED = false;

export type AgentPhotoAnswer =
  /** svg — קו הסכין של הסוג שזוהה, במידות שנמדדו (מנוע GOLD-NEST, אותם סוגים כמו באטלס) */
  // note — ההסבר של הזיהוי (GOLD-NEST: למה הוחלט); backupNote — כשמודל הגיבוי ענה (ה־Gateway סירב), שהסוכן יידע לבדוק
  | { kind: "box"; style: string; styleName: string; L: number; W: number; D: number; material: "duplex" | "E" | "B"; glue: string; glueName: string; note: string; backupNote: string; svg: string; photoHoles: PhotoHoles | null }
  | { kind: "blank"; styleName: string; size: string; description: BlankDescription; glue: string; glueName: string; note: string; backupNote: string; svg: string }
  | { kind: "retry"; text: string };

export const agentPhoto = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const list = Array.isArray(o.images) ? o.images : [];
    return { token: tokenOf(input), images: list.slice(0, 3).map((x) => ({ type: str(obj(x).type, 40), data: str(obj(x).data, 2_500_000) })) };
  })
  .middleware([agentLinkMiddleware])
  .handler(async ({ data }): Promise<Result<AgentPhotoAnswer>> => {
    return settle(async () => {
      const link = await linkOf(data.token);
      if (!data.images.length) throw new MesError("לא צורפה תמונה");
      const { isBotRequest } = await import("@/lib/auth/bot-check.server");
      if (await isBotRequest()) throw new MesError("הבקשה נחסמה — נסו שוב מהדפדפן");
      await useQuota(link, "photo");
      // הזיהוי המשותף לדף הסוכן ולמפעל הניסיון (pack-pricing.server): ה־Gateway מסרב — ישירות ל־xAI; גם הוא לא — הודעה
      // ברורה לסוכן ומשימה לבעלים
      const { recognizeBox } = await import("@/lib/mes/pack-pricing.server");
      const { BACKUP_NOTE } = await import("@/lib/mes/ai/photo-guard.server");
      const images = data.images.map((img) => ({ bytes: Buffer.from(img.data, "base64"), mediaType: img.type }));
      const box = await recognizeBox(images, { plantId: link.plant_id, who: "agent" });
      // GOLD-NEST 1.9.6: הצילום נפסל בגלל מה שבו (נייר על הקופסה, סרגל שחוצה אותה, שוליים) — הסוכן רואה למה ואיך לצלם שוב
      const retry = "צלמו שוב מלמעלה: כל הקופסה בתמונה, על משטח כהה, בלי חפצים לידה, וסרגל לידה ולא עליה — או הזינו מידות ידנית";
      if (box.kind === "retry") {
        const why = box.why === "mismatch" ? "התמונות לא של אותה קופסה." : box.problem ? `${box.problem}.` : "לא זוהתה קופסה.";
        return { kind: "retry" as const, text: `${why} ${retry}` };
      }
      const note = box.note;
      const backupNote = box.backup ? BACKUP_NOTE : "";
      const glueName = (id: string) => GLUE_TYPES.find((g) => g.id === id)?.name ?? "";
      // קו הסכין של מה שזוהה — הסוכן רואה שזה סוג מוכר ובאילו מידות (בלי ציור — אם המחולל לא בנה)
      if (box.kind === "box")
        return { kind: "box" as const, style: box.style, styleName: box.styleName, L: box.L, W: box.W, D: box.D, material: box.material, glue: box.glue, glueName: glueName(box.glue), note, backupNote, svg: box.svg, photoHoles: box.photoHoles };
      return { kind: "blank" as const, styleName: "קופסה מהצילום", size: box.size, description: box.description, glue: "", glueName: "", note, backupNote, svg: box.svg };
    });
  });

/** plan — הגיליון לכל כמות (פנימי: לא מוצג לסוכן; נכנס למשימה של המכירות) */
export type AgentPrice = {
  rows: AgentRow[];
  summary: string;
  finishesText: string;
  /** תוספות (ידית) — בנפרד מהגימורים */
  addonsText: string;
  plan: { qty: number; sheet: string; ups: number; runs: number }[];
  notes: string[];
  /** קו הסכין במידות שנבחרו (לדף ולשרטוט הקטן ב־PDF), ומידות הפריסה (מ״מ) */
  svg: string;
  blank: string;
};

import type { PricingDetail } from "@/lib/mes/pack-pricing.server";
export type { PricingDetail };

/**
 * המחיר לסוכן: האלגוריתם המשותף (pack-pricing.server priceBox) על רשימת הגיליונות של אות הזהב, עם המחירון של המפעל
 * והמרווח של הקישור; המבלט תמיד חדש. כאן — רק הטקסטים של הדף.
 */
async function priceSpec(link: LinkRow, spec: AgentSpec): Promise<{ price: AgentPrice; input: ReturnType<typeof agentQuoteInput>; sale: number[]; detail: PricingDetail[]; params: Record<string, unknown> }> {
  const { priceBox } = await import("@/lib/mes/pack-pricing.server");
  const book = await plantRules(link.plant_id);
  // פירוק, אריזה ומשלוח — במחיר של דף הסוכן (בעלים 25.10 על ההצעה 26/Q00004: "לא רואה פירוק - לא רואה אריזה - לא רואה משלוח").
  // בלי נתוני אריזה שמורים — הערכה מהמחירון (quote.ts perCartonByVolume); משלוח בלי עיר — אזור "לא זוהה". בדף בלבד (shape):
  // הליבה המשותפת עם מפעלי הניסיון (rules/agent agentQuoteInput) לא משתנה
  const got = await priceBox({ spec, book, sheets: AGENT_SHEETS, marginPct: Number(link.margin_pct), by: link.name, shape: (input) => ({ ...input, steps: { ...input.steps, strip: true, pack: true, ship: true } }) });
  // קו הסכין נשמר עם ההצעה (layout.files.die): אותה הצעה שמודפסת ממסך ההצעות באתר מראה את אותו שרטוט
  if (got.input.layout) got.input.layout = { ...got.input.layout, files: { ...got.input.layout.files, die: safeSvg(got.svg) } };
  const finishes = agentFinishes(book);
  const glueName = GLUE_TYPES.find((g) => g.id === spec.glue)?.name ?? "";
  const notes = ["כולל מבלט (סכין) חדש", "לפני מע״מ"];
  if (got.missing.length) notes.push("חלק מהנתונים משוערים — המחיר הסופי בהצעה מהמפעל");
  return {
    price: { rows: got.rows, summary: describeAgentSpec(spec), finishesText: describeFinishes(spec, finishes, glueName), addonsText: describeAddons(spec, finishes), plan: got.plan, notes, svg: got.svg, blank: got.blank },
    input: got.input,
    sale: got.sale,
    detail: got.detail,
    params: got.params,
  };
}

/**
 * כל תמחור בדף הוא הצעת טיוטה בניהול ההצעות (בעלים, 23.10: "ההצעה תכנס גם לניהול ההצעות מחיר באתר"). pricingId — הקופסה
 * בדף: תמחור חוזר של אותה קופסה מעדכן את ההצעה; הצעה שכבר נשלחה ללקוח במייל — לא נוגעים, נפתחת חדשה. בלי pricingId
 * (דף ישן) — הצעה חדשה בכל תמחור.
 */
async function keepPricing(
  link: LinkRow & { plantName: string },
  pricingId: string,
  input: ReturnType<typeof agentQuoteInput>,
  sale: number[],
  price: AgentPrice,
  customer?: string,
): Promise<{ quoteId: string; quoteNo: string; fresh: boolean }> {
  const sql = await getSql();
  const description = [price.summary, price.finishesText, price.addonsText].filter(Boolean).join(" · ").slice(0, 300);
  const data = { ...input, customer: customer || `תמחור סוכן · ${link.name}`, description, sale };
  const priced = calcQuote(data, await plantRules(link.plant_id), null);
  const cur = pricingId
    ? (
        await sql<{ quote_id: string; quote_no: string; mailed_at: Date | null }>`
          select quote_id, quote_no, mailed_at from agent_quotes where link_id = ${link.id} and plant_id = ${link.plant_id} and pricing_id = ${pricingId}
        `
      )[0]
    : undefined;
  if (cur && !cur.mailed_at) {
    // הלקוח שכבר נרשם (בקשה / שליחה) נשאר; תמחור חוזר מעדכן את הקופסה והמחירים
    const was = (await sql<{ customer: string }>`select customer from quotes where id = ${cur.quote_id} and plant_id = ${link.plant_id}`)[0]?.customer ?? "";
    const keep = { ...data, customer: customer || was || data.customer };
    await sql`
      update quotes set customer = ${keep.customer}, payload = ${JSON.stringify(keep)}, total = ${priced.total}, unit_price = ${priced.unit},
             description = ${description}, updated_at = now()
      where id = ${cur.quote_id} and plant_id = ${link.plant_id} and status = 'draft'
    `;
    await sql`update agent_quotes set priced_at = now() where quote_id = ${cur.quote_id} and plant_id = ${link.plant_id}`;
    return { quoteId: cur.quote_id, quoteNo: cur.quote_no, fresh: false };
  }
  // ההצעה של התמחור הזה כבר נשלחה ללקוח — היא נשארת כמו שנשלחה, והתמחור ממשיך בהצעה חדשה
  if (cur) await sql`update agent_quotes set pricing_id = '' where quote_id = ${cur.quote_id} and plant_id = ${link.plant_id}`;
  // על שם העובד שהוא הסוכן (קישור ↔ עובד), אחרת — מי שיצר את הקישור
  const { id: quoteId, quoteNo } = await insertQuote(link.plant_id, link.member_user_id || link.created_by, data, { total: priced.total, unit: priced.unit });
  await sql`
    insert into agent_quotes (quote_id, plant_id, link_id, quote_no, email, pricing_id, priced_at)
    values (${quoteId}, ${link.plant_id}, ${link.id}, ${quoteNo}, '', ${pricingId}, now())
  `;
  return { quoteId, quoteNo, fresh: true };
}

/** עבודה אחרי התשובה לסוכן (המייל לבעלים): ב־Vercel — waitUntil, שהדף לא יחכה; מחוץ ל־Vercel (בדיקות) — מחכים */
async function later(work: () => Promise<void>): Promise<void> {
  const run = () => work().catch((e) => console.error("[agent] after the answer", e));
  if (process.env.VERCEL === "1") {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run());
  } else await run();
}

/**
 * מייל לבעלים על כל תמחור (בעלים, 23.10: "כל תמחור שבוצע תשלח הפריסה והתחשיב אלי למייל. מידת הנייר שהייתה וכל פרטי
 * ההצעה"): הסוכן, הקופסה והמידות, החומר והגימורים, לכל כמות — הגיליון, יחידות במבלט, גיליונות בריצה, עלות ליחידה,
 * מחיר, מרווח ושורות העלות; מצורפת הפריסה על כל גיליון שנבחר (PDF). מתיבת המפעל, לבעלים בלבד.
 */
async function mailPricing(link: LinkRow & { plantName: string }, spec: AgentSpec, params: Record<string, unknown>, price: AgentPrice, detail: PricingDetail[], quoteNo: string, fresh: boolean): Promise<void> {
  const sql = await getSql();
  const to = [
    ...new Set(
      (
        await sql<{ email: string }>`
          select u.email from members m join "user" u on u.id = m.user_id
          where m.plant_id = ${link.plant_id} and m.role = 'manager' and (',' || m.roles || ',') like '%,owner,%' and u.email <> ''
        `
      ).map((r) => r.email.trim()),
    ),
  ].filter(Boolean);
  if (!to.length) return;
  const { sendPlantMail, canSendPlantMail } = await import("@/lib/mes/mail/send.server");
  // אין תיבה מחוברת — אין לאן לשלוח; לא מסדרים פריסה לחינם
  if (!(await canSendPlantMail(link.plant_id))) return;
  const n = await nest();
  const { nestSettings, sheetName } = await import("@/lib/mes/pack-pricing.server");
  const job = await n.loadJob({ kind: "gen", style: spec.style, params: readGenParams(params) });
  const attachments: { filename: string; content: Buffer; contentType: string }[] = [];
  for (const sheet of [...new Map(detail.map((d) => [d.sheetName, d.sheet])).values()]) {
    const r = await n.nestJob(job, null, { ...nestSettings(sheet), timeLimit: 2, jobName: `${quoteNo} ${sheetName(sheet)}` });
    if (r.pdf) attachments.push({ filename: `פריסה ${quoteNo.replace(/\//g, "-")} ${sheetName(sheet)}.pdf`, content: r.pdf, contentType: "application/pdf" });
  }
  const nis = (x: number) => `₪${x.toLocaleString("he-IL", { maximumFractionDigits: x < 10 ? 3 : 2 })}`;
  const margin = Number(link.margin_pct);
  const lines = [
    `תמחור מדף הסוכן — ${link.name} (מרווח ${margin}% על העלות)`,
    `הצעה ${quoteNo}${fresh ? "" : " (עדכון של אותה קופסה)"} — טיוטה בניהול ההצעות`,
    "",
    `הקופסה: ${price.summary}`,
    price.blank ? `פריסה (גודל היחידה): ${price.blank} מ״מ` : "",
    price.finishesText ? `גימורים: ${price.finishesText}` : "",
    price.addonsText ? `תוספות: ${price.addonsText}` : "",
    "",
    ...detail.flatMap((d) => [
      `■ ${d.qty.toLocaleString("he-IL")} יח׳ — גיליון ${d.sheetName} ס״מ · ${d.ups} יח׳ במבלט · ${d.runs.toLocaleString("he-IL")} גיליונות בריצה (${d.sheets.toLocaleString("he-IL")} עם הפחת)`,
      `  עלות ליחידה ${nis(d.unitCost)} · מחיר ליחידה ${nis(d.unit)} · סה״כ ${nis(d.total)} · מרווח ${d.unitCost > 0 ? Math.round((d.unit / d.unitCost - 1) * 1000) / 10 : 0}%`,
      ...d.lines.map((l) => `  - ${l.label}: ${nis(l.amount)}${l.grade ? ` (${l.grade})` : ""}`),
      "",
    ]),
    ...price.notes.map((x) => `* ${x}`),
  ].filter((x, i, a) => x !== "" || a[i - 1] !== "");
  // התחשיב כמו באקסל של המפעל (בעלים, 24.10): טבלה במייל, ואותה טבלה כקובץ לאקסל
  const sheetRows = calcSheet(detail);
  const first = detail[0];
  const mat = AGENT_MATERIALS.find((m) => m.id === spec.material);
  const paperParams: [string, string][] = [
    ["סוג הנייר", mat?.name ?? spec.material],
    ["משקל מרחבי", `${spec.gsm} גר׳`],
    ["מחיר הנייר לטון", first ? `₪${Math.round(first.ton).toLocaleString("he-IL")}` : ""],
    ["מספר צבעים", `${spec.colors}${spec.pantones ? ` + ${spec.pantones} פנטון` : ""}`],
    ["גיליונות במשטח", first ? first.sheetsPerPallet.toLocaleString("he-IL") : ""],
    ["גימורים", price.finishesText || "—"],
    ["תוספות", price.addonsText || "—"],
  ];
  const title = `${price.summary} · הצעה ${quoteNo}${fresh ? "" : " (עדכון)"} · ${link.name} (מרווח ${margin}%)`;
  attachments.unshift({ filename: `תחשיב ${quoteNo.replace(/\//g, "-")}.csv`, content: Buffer.from(calcSheetCsv(sheetRows, paperParams), "utf8"), contentType: "text/csv; charset=utf-8" });
  await sendPlantMail(link.plant_id, {
    to,
    subject: `תמחור מדף הסוכן: ${price.summary} · ${link.name} · הצעה ${quoteNo}`.slice(0, 200),
    text: lines.join("\n"),
    html: calcSheetHtml(sheetRows, paperParams, title),
    fromName: link.plantName,
    attachments,
  });
}

/** מזהה התמחור מהדף (הקופסה): אותיות, ספרות ומקפים */
const pricingIdOf = (input: unknown) => {
  const v = str(obj(input).pricingId, 64);
  return /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : "";
};

export const agentPrice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: tokenOf(input), spec: readAgentSpec(obj(input).spec, readGenParams), pricingId: pricingIdOf(input) }))
  .middleware([agentLinkMiddleware])
  .handler(async ({ data }): Promise<Result<AgentPrice>> => {
    return settle(async () => {
      const link = await linkOf(data.token);
      await useQuota(link, "price");
      const { price, input, sale, detail, params } = await priceSpec(link, data.spec);
      // הצעה בניהול ההצעות, ומייל לבעלים עם הפריסה והתחשיב — אחרי התשובה, שהסוכן לא יחכה
      const kept = await keepPricing(link, data.pricingId, input, sale, price);
      await later(() => mailPricing(link, data.spec, params, price, detail, kept.quoteNo, kept.fresh));
      return price;
    });
  });

const PHONE = /^[0-9+\-\s()]{7,20}$/;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export const agentRequest = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const c = obj(o.contact);
    const photo = obj(o.photo);
    return {
      token: tokenOf(input),
      spec: readAgentSpec(o.spec, readGenParams),
      contact: { name: str(c.name, 80), company: str(c.company, 120), phone: str(c.phone, 30), email: str(c.email, 120).toLowerCase(), note: str(c.note, 600) },
      photo: photo.data ? { type: str(photo.type, 40), data: str(photo.data, 2_500_000) } : null,
      // send — "שליחת הצעה ללקוח במייל": מייל הלקוח חובה, וה־PDF יוצא אליו (agentMailQuote); whatsapp — הסוכן שולח את
      // ה־PDF בוואטסאפ מהטלפון (בעלים, 23.10: "כל הצעת מחיר צריכה להיות PDF"); request — בקשה למפעל בלבד
      mode: o.mode === "send" ? ("send" as const) : o.mode === "whatsapp" ? ("whatsapp" as const) : ("request" as const),
      // מלכודת לרובוטים
      website: str(o.website, 200),
      // התמחור שממנו הבקשה — ההצעה שכבר נפתחה בתמחור ממשיכה (לא הצעה שנייה)
      pricingId: pricingIdOf(input),
      // תנאי התשלום שנבחרו בדף ("" — מכרטיס הלקוח)
      terms: cleanTerms(o.terms),
    };
  })
  .middleware([agentLinkMiddleware])
  .handler(async ({ data }): Promise<Result<AgentRequestDone>> => {
    return settle(async () => {
      if (data.website) throw new MesError("נסו שוב");
      const link = await linkOf(data.token);
      const c = data.contact;
      if (c.name.length < 2) throw new MesError("חסר שם");
      if (data.mode === "send" && !EMAIL.test(c.email)) throw new MesError("חסר מייל של הלקוח");
      if (!PHONE.test(c.phone) && !EMAIL.test(c.email)) throw new MesError("חסר טלפון או מייל לחזרה");
      await useQuota(link, "request");
      const { input, sale, price } = await priceSpec(link, data.spec);
      const customer = c.company || c.name;
      // כרטיס הלקוח (שם זהה בדיוק): תנאי התשלום, מע״מ (לקוח חו״ל — בלי) והכתובת למכתב
      const card = (
        await (await getSql())<{ payment_terms: string; address: string; city: string; foreign_customer: boolean }>`
          select payment_terms, address, city, foreign_customer from customers where plant_id = ${link.plant_id} and name = ${customer} limit 1
        `
      )[0];
      const terms = quoteTerms(data.terms, card?.payment_terms);
      // ההצעה יוצאת ללקוח (מייל / וואטסאפ) — בלי תנאי תשלום אין הצעה (בעלים 25.10: "לקוח חדש בחירה"); בקשה למפעל — אפשר בלי
      if (!terms && data.mode !== "request") throw new MesError(card ? "בכרטיס הלקוח אין תנאי תשלום — בוחרים תנאי תשלום" : "לקוח חדש — בוחרים תנאי תשלום");
      const contactLine = [c.name, c.company, c.phone, c.email].filter(Boolean).join(" · ");
      let photoUrl = "";
      if (data.photo && /^image\/(jpeg|png|webp)$/.test(data.photo.type)) {
        const { saveDataUrl, viewUrl } = await import("@/lib/mes/files/blob.server");
        photoUrl = viewUrl(await saveDataUrl(link.plant_id, "agent-requests", `data:${data.photo.type};base64,${data.photo.data}`));
      }
      // ההצעה של התמחור (אותה הצעה שנפתחה בניהול ההצעות), עכשיו עם הלקוח; בשליחה ללקוח — המייל שאליו (ורק אליו) ה־PDF יוצא
      const { quoteId, quoteNo } = await keepPricing(link, data.pricingId, { ...input, paymentTerms: terms }, sale, price, customer);
      const sql = await getSql();
      await sql`update agent_quotes set email = ${data.mode === "send" ? c.email : ""} where quote_id = ${quoteId}`;
      const today = israelYmd();
      const description = [
        `מדף התמחור לסוכן — קישור "${link.name}" (מחיר בדף: עלות + ${Number(link.margin_pct)}%)`,
        `איש קשר: ${contactLine}`,
        `הקופסה: ${price.summary}`,
        price.finishesText ? `גימורים: ${price.finishesText}` : "",
        price.addonsText ? `תוספות: ${price.addonsText}` : "",
        `כמויות: ${price.rows.map((r) => `${r.qty.toLocaleString("he-IL")} — ₪${r.unit}`).join(" · ")}`,
        `גיליון לכל כמות: ${price.plan.map((p) => `${p.qty.toLocaleString("he-IL")} — ${p.sheet}, ${p.ups} בגיליון, ${p.runs.toLocaleString("he-IL")} גיליונות`).join(" · ")}`,
        c.note ? `הערה: ${c.note}` : "",
        data.mode === "send" ? `ההצעה נשלחת ללקוח במייל (${c.email}) כ־PDF מהדף` : data.mode === "whatsapp" ? "ההצעה נשלחת ללקוח בוואטסאפ כ־PDF מהטלפון של הסוכן" : "",
        photoUrl ? `תמונה: ${photoUrl}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
        values (${crypto.randomUUID()}, ${link.plant_id}, ${`בקשת הצעה מדף הסוכן: ${customer} · הצעה ${quoteNo}`.slice(0, 200)}, ${description.slice(0, 2000)}, 'todo', 'high', 'sales', ${today}::date, ${today}::date, ${`דף הסוכן · ${link.name}`})
      `;
      const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
      const [book, plant] = await Promise.all([plantRules(link.plant_id), loadDocProfile(sql, link.plant_id, { inline: true })]);
      const locale = await plantLocale(link.plant_id);
      return {
        plant,
        quoteNo,
        date: new Date().toISOString(),
        terms,
        validDays: book?.quoteValidDays ?? QUOTE_VALID_DAYS,
        vatRate: vatRateFor(locale, Boolean(card?.foreign_customer)),
        currency: locale.currency,
        address: card?.address ?? "",
        city: card?.city ?? "",
        shipIncluded: Boolean(input.steps.ship),
      };
    });
  });

/** מה שהדף צריך למכתב ההצעה (components/quote-doc QuoteDocSheet) אחרי שההצעה נפתחה */
export type AgentRequestDone = { plant: import("@/lib/mes/rules/plant-profile").PlantDocProfile; quoteNo: string; date: string; terms: string; validDays: number; vatRate: number; currency: string; address: string; city: string; shipIncluded: boolean };

/**
 * ה־PDF של הצעה שהסוכן שולח בוואטסאפ (בעלים, 23.10: "הצעת מחיר לוואטסאפ יוצאת במלל במקום ב PDF. כל הצעת מחיר צריכה
 * להיות PDF"): הדף מכין את המכתב ושולח אותו מהטלפון; כאן הוא נשמר ונוסף למשימה של המכירות — שיראו מה יצא ללקוח.
 * רק הצעה של הקישור הזה, וקובץ PDF אמיתי.
 */
export const agentSaveQuotePdf = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: tokenOf(input), quoteNo: str(o.quoteNo, 40), pdf: str(o.pdf, 8_000_000) };
  })
  .middleware([agentLinkMiddleware])
  .handler(async ({ data }): Promise<Result<{ url: string; shareUrl: string }>> => {
    return settle(async () => {
      const link = await linkOf(data.token);
      const sql = await getSql();
      const row = (await sql<{ quote_id: string }>`select quote_id from agent_quotes where link_id = ${link.id} and plant_id = ${link.plant_id} and quote_no = ${data.quoteNo}`)[0];
      if (!row) throw new MesError("ההצעה לא נמצאה");
      if (Buffer.from(data.pdf.slice(0, 16), "base64").subarray(0, 5).toString("latin1") !== "%PDF-") throw new MesError("קובץ ההצעה לא תקין");
      const { saveDataUrl, viewUrl } = await import("@/lib/mes/files/blob.server");
      const stored = await saveDataUrl(link.plant_id, "agent-quotes", `data:application/pdf;base64,${data.pdf}`);
      const url = viewUrl(stored);
      // קישור ללקוח (בעלים, 24.10: "וואטסאפ לא נפתח"): דפדפן שלא משתף קובץ — וואטסאפ עם קישור ל־PDF הזה בלבד, ל־90 יום.
      // נשמר רק הגיבוב של הקוד (כמו קישורי הסוכנים); קוד חדש לכל שמירה
      const share = randomBytes(24).toString("base64url");
      await sql`update agent_quotes set share_hash = ${hashToken(share)}, share_pdf = ${stored}, share_until = now() + interval '90 days' where quote_id = ${row.quote_id} and plant_id = ${link.plant_id}`;
      await sql`
        update tasks set description = left(description || ${`
ה־PDF לוואטסאפ: ${url}`}, 2000)
        where plant_id = ${link.plant_id} and title like ${`%הצעה ${data.quoteNo}`}
      `;
      return { url, shareUrl: `/api/quote/${share}` };
    });
  });

/**
 * "שליחת הצעה ללקוח במייל": ה־PDF שהדף הכין (מכתב ההצעה עם השרטוט והמידות) יוצא מתיבת המפעל — רק לכתובת שנרשמה עם
 * ההצעה (agent_quotes), ופעם אחת. ה־PDF נשמר ונוסף למשימה של המכירות.
 */
export const agentMailQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: tokenOf(input), quoteNo: str(o.quoteNo, 40), pdf: str(o.pdf, 8_000_000) };
  })
  .middleware([agentLinkMiddleware])
  .handler(async ({ data }): Promise<Result<{ to: string }>> => {
    return settle(async () => {
      const link = await linkOf(data.token);
      const sql = await getSql();
      const row = (
        await sql<{ quote_id: string; email: string; mailed_at: Date | null; customer: string }>`
          select a.quote_id, a.email, a.mailed_at, q.customer from agent_quotes a join quotes q on q.id = a.quote_id
          where a.link_id = ${link.id} and a.plant_id = ${link.plant_id} and q.plant_id = ${link.plant_id} and a.quote_no = ${data.quoteNo}
        `
      )[0];
      if (!row || !row.email) throw new MesError("ההצעה לא נמצאה לשליחה");
      if (row.mailed_at) throw new MesError("ההצעה כבר נשלחה");
      const bytes = Buffer.from(data.pdf, "base64");
      if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new MesError("קובץ ההצעה לא תקין");
      const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
      const { saveDataUrl, viewUrl } = await import("@/lib/mes/files/blob.server");
      const file = `הצעת מחיר ${data.quoteNo.replace(/\//g, "-")}.pdf`;
      await sendPlantMail(link.plant_id, {
        to: [row.email],
        subject: `הצעת מחיר ${data.quoteNo} — ${link.plantName}`,
        text: [`שלום ${row.customer},`, "", "מצורפת הצעת המחיר לאריזה, עם שרטוט קטן ומידות.", "לשאלות ולאישור — אפשר להשיב למייל הזה.", "", `בברכה,`, `${link.plantName}`].join("\n"),
        fromName: link.plantName,
        attachments: [{ filename: file, content: bytes, contentType: "application/pdf" }],
      });
      const url = viewUrl(await saveDataUrl(link.plant_id, "agent-quotes", `data:application/pdf;base64,${data.pdf}`));
      await sql`update agent_quotes set mailed_at = now() where quote_id = ${row.quote_id} and plant_id = ${link.plant_id}`;
      await sql`
        update tasks set description = left(description || ${`\nנשלח ללקוח (${row.email}): ${url}`}, 2000)
        where plant_id = ${link.plant_id} and title like ${`%הצעה ${data.quoteNo}`}
      `;
      return { to: row.email };
    });
  });
