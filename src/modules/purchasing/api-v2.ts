/**
 * PURCHASING-V2 (הבעלים 1.12.2026, docs/specs/purchasing-v2.md): דרישות רכש מהפקע, ספקים ופריטים. השרת: server/requisitions.server.ts,
 * server/suppliers.server.ts; הכללים: rules/board.ts, rules/supplier-kpi.ts.
 * שום דבר לא יוצא לספק ולא נכתב לחשבשבת מכאן: דרישות נכנסות לטיוטות בלבד, והאישור / חשבשבת / המייל — במסך ההזמנה כמו היום.
 * מחיר, שווי וספק — רק לבעלים ולאדמיניסטרציה. העובד והתחנה רואים חומר, כמות ומצב.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { MesError, obj, requireMember, requireModule, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { hasRole } from "@/lib/mes/rules/roles";
import type { JobBoard, RaiseResult, ReqDraft, ReqSettings, ReqView } from "@/modules/purchasing/server/requisitions.server";
import type { SupplierCard, SupplierRow, TempCard } from "@/modules/purchasing/server/suppliers.server";

// .server — רק בתוך ה־handler (TanStack Start import protection)
const reqServer = () => import("@/modules/purchasing/server/requisitions.server");
const supServer = () => import("@/modules/purchasing/server/suppliers.server");

const numIn = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : NaN;
};
const intIn = (v: unknown): number | null => {
  const n = numIn(v);
  return n === null ? null : Number.isInteger(n) ? n : NaN;
};

async function moduleMember(userId: string, opts: { partner?: boolean } = {}): Promise<Member> {
  const member = await requireMember(userId, opts);
  requireModule(member, "purchasing");
  return member;
}

/** מי מחליט על דרישה של פקע: מנהל הדפוס, מנהל הייצור, אדמיניסטרציה (הבעלים תמיד), או עובד עם מכונה בתחנה של הדרישה */
function canDecide(member: Member, centerId: string): boolean {
  if (member.partnerId) return false;
  if (hasRole(member, "print", "production", "admin")) return true;
  return member.role === "operator" && member.machines.some((m) => m.centerId === centerId);
}

/** מחירים וספקים: בעלים ואדמיניסטרציה */
const prices = (member: Member) => hasRole(member, "admin");

async function officeMember(userId: string): Promise<Member> {
  const member = await moduleMember(userId);
  if (!hasRole(member, "admin")) throw new MesError("ספקים ופריטים — לבעלים ולאדמיניסטרציה");
  return member;
}

async function viewerMember(userId: string): Promise<Member> {
  const member = await moduleMember(userId);
  if (!hasRole(member, "admin", "production", "print")) throw new MesError("דרישות רכש — למשרד, לייצור ולמנהל הדפוס");
  return member;
}

// ───────────── דרישות ─────────────

/** "להזמין" מהמשימה / מרשימת הדרישות, עם כמות אחרת או בלי */
export const purchaseReqConfirm = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const qty = numIn(o.qty);
    if (qty !== null && !(qty > 0)) throw new MesError("כמות לא תקינה");
    return { id: str(o.id, 80), qty };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReqView>> =>
    settle(async () => {
      const member = await moduleMember(context.userId);
      const s = await reqServer();
      return withTransaction(async (tx) => {
        const r = await s.loadReq(tx, member.plantId, data.id);
        if (!canDecide(member, r.center_id)) throw new MesError("להזמין — למנהל הדפוס, למנהל הייצור, למשרד ולעובדי התחנה");
        const done = await s.confirmReq(tx, member.plantId, data.id, { id: member.userId, name: member.displayName }, { qty: data.qty ?? undefined });
        return (await s.listReqs(tx, member.plantId, prices(member), { woId: done.wo_id ?? undefined })).find((x) => x.id === done.id)!;
      });
    }),
  );

/** "יש במלאי" / "לא צריך" */
export const purchaseReqDismiss = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    if (o.why !== "stock" && o.why !== "not_needed") throw new MesError("סיבה לא מוכרת");
    return { id: str(o.id, 80), why: o.why as "stock" | "not_needed", note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const member = await moduleMember(context.userId);
      const s = await reqServer();
      await withTransaction(async (tx) => {
        const r = await s.loadReq(tx, member.plantId, data.id);
        if (!canDecide(member, r.center_id)) throw new MesError("רק מי שמחליט על הדרישה");
        await s.dismissReq(tx, member, data.id, data.why, data.note);
      });
      return null;
    }),
  );

/** הלחיצה בתחנת ההצמדה / בכרטיס הפקע: "להזמין ח״צ לפקע" */
export const purchaseReqPress = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const qty = numIn(o.qty);
    if (qty !== null && !(qty > 0)) throw new MesError("כמות לא תקינה");
    return { woId: str(o.woId, 80), qty, note: str(o.note, 200), source: o.source === "job" ? ("job" as const) : ("station" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReqView>> =>
    settle(async () => {
      const member = await moduleMember(context.userId);
      if (!canDecide(member, "mount")) throw new MesError("להזמין — לעובדי ההצמדה, למנהל הדפוס, למנהל הייצור ולמשרד");
      const s = await reqServer();
      return withTransaction(async (tx) => {
        const r = await s.pressForJob(tx, member, { woId: data.woId, qty: data.qty ?? undefined, note: data.note, source: data.source });
        return (await s.listReqs(tx, member.plantId, prices(member), { woId: data.woId })).find((x) => x.id === r.id)!;
      });
    }),
  );

/** "חומרים לפקע": ח״צ להצמדה — צריך, במלאי, הדרישה ומצבה. בלי מחיר ובלי ספק */
export const purchaseJobBoard = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<JobBoard | null>> =>
    settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      if (member.partnerId || !member.modules?.includes("purchasing")) return null;
      return (await reqServer()).jobBoard(await getSql(), member.plantId, data);
    }),
  );

/** החישוב המלא עכשיו (בלי לחכות ללילה) */
export const purchaseReqRaise = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<RaiseResult>> =>
    settle(async () => {
      const member = await moduleMember(context.userId);
      if (!hasRole(member, "admin", "production")) throw new MesError("חישוב החוסרים — למשרד ולמנהל הייצור");
      return withTransaction((tx) => reqServer().then((s) => s.raiseRequisitions(tx, member.plantId)));
    }),
  );

export const purchaseReqSettingsSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ wastePct: numIn(obj(input).wastePct) ?? NaN, escalateHour: intIn(obj(input).escalateHour) ?? NaN }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReqSettings>> =>
    settle(async () => {
      const member = await moduleMember(context.userId);
      if (!hasRole(member, "owner")) throw new MesError("הגדרות הרכש — לבעלים בלבד");
      const s = await reqServer();
      const sql = await getSql();
      await s.saveReqSettings(sql, member, data);
      return s.reqSettings(sql, member.plantId);
    }),
  );

// ───────────── ספקים ופריטים ─────────────

export const purchaseSuppliers = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SupplierRow[]>> =>
    settle(async () => {
      const member = await viewerMember(context.userId);
      const s = await supServer();
      const sql = await getSql();
      // הפריטים של כל ספק מהקריאה האחרונה — גם לפני הקריאה הבאה של הסוכן (בטוח לחזור עליו: רק מחיר / תאריך / הזמנה אחרונה)
      await s.seedSupplierItems(sql, member.plantId);
      return s.listSuppliers(sql, member.plantId, prices(member));
    }),
  );

export const purchaseSupplierCard = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ key: str(obj(input).key, 20), cardId: str(obj(input).cardId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SupplierCard>> =>
    settle(async () => {
      const member = await viewerMember(context.userId);
      const s = await supServer();
      const sql = await getSql();
      await s.seedSupplierItems(sql, member.plantId);
      const card = await s.supplierCard(sql, member.plantId, data, prices(member));
      // בלי מחירים: גם בלי הטלפון ואיש הקשר של הספק (רק למשרד)
      return prices(member) ? card : { ...card, phone: "", contact: "", emails: "", taxId: "" };
    }),
  );

const SEND = ["mail", "phone", "whatsapp"] as const;
export const purchaseSupplierCreate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const lead = intIn(o.leadDays);
    if (lead !== null && !(lead >= 0 && lead <= 365)) throw new MesError("זמן אספקה — ימים, 0 עד 365");
    return {
      name: str(o.name, 80),
      supplierKey: str(o.supplierKey, 15),
      taxId: str(o.taxId, 20),
      phone: str(o.phone, 30),
      contact: str(o.contact, 80),
      email: str(o.email, 300),
      sendPref: (SEND as readonly string[]).includes(String(o.sendPref)) ? (o.sendPref as (typeof SEND)[number]) : "mail",
      leadDays: lead,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; supplierKey: string }>> =>
    settle(async () => {
      const member = await officeMember(context.userId);
      return withTransaction(async (tx) => (await supServer()).createSupplier(tx, member, data));
    }),
  );

export const purchaseItemCreate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const sups = Array.isArray(o.suppliers) ? o.suppliers.slice(0, 10).map(obj) : [];
    return {
      name: str(o.name, 100),
      unit: str(o.unit, 20),
      family: str(o.family, 20) || "other",
      packQty: numIn(o.packQty),
      minQty: numIn(o.minQty),
      reorderPoint: numIn(o.reorderPoint),
      materialKey: str(o.materialKey, 120),
      itemKey: str(o.itemKey, 20),
      suppliers: sups.map((s) => ({
        supplierKey: str(s.supplierKey, 15),
        cardId: str(s.cardId, 80) || undefined,
        supplierCode: str(s.supplierCode, 40),
        price: numIn(s.price),
        leadDays: intIn(s.leadDays),
        preferred: s.preferred === true,
      })),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ itemKey: string; temp: boolean }>> =>
    settle(async () => {
      const member = await officeMember(context.userId);
      for (const v of [data.packQty, data.minQty, data.reorderPoint]) if (Number.isNaN(v)) throw new MesError("כמות לא תקינה");
      return withTransaction(async (tx) => (await supServer()).createItem(tx, member, data));
    }),
  );

export const purchaseSupplierItemSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      supplierKey: str(o.supplierKey, 15),
      cardId: str(o.cardId, 80) || undefined,
      itemKey: str(o.itemKey, 20),
      supplierCode: str(o.supplierCode, 40),
      packQty: numIn(o.packQty),
      minQty: numIn(o.minQty),
      leadDays: intIn(o.leadDays),
      preferred: o.preferred === true,
      active: o.active !== false,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const member = await officeMember(context.userId);
      for (const v of [data.packQty, data.minQty]) if (v !== null && !(v > 0)) throw new MesError("כמות לא תקינה");
      await withTransaction(async (tx) => (await supServer()).saveSupplierItem(tx, member, data));
      return null;
    }),
  );

export const purchaseSimilarItems = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 100))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ itemKey: string; name: string }[]>> =>
    settle(async () => {
      const member = await officeMember(context.userId);
      return (await supServer()).similarItems(await getSql(), member.plantId, data);
    }),
  );

/** חיבור כרטיס זמני למפתח האמיתי שנפתח בחשבשבת: פריט (temp → real) או ספק (cardId → real) */
export const purchaseLinkTemp = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { kind: o.kind === "supplier" ? ("supplier" as const) : ("item" as const), temp: str(o.temp, 20), cardId: str(o.cardId, 80), real: str(o.real, 20) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const member = await officeMember(context.userId);
      const s = await supServer();
      await withTransaction(async (tx) => (data.kind === "item" ? s.linkItemKey(tx, member, data.temp, data.real) : s.linkSupplierKey(tx, member, data.cardId, data.real)));
      return null;
    }),
  );

/** "דרישות וטיוטות": הדרישות, הטיוטות שנפתחו מהן (רק למשרד), והכרטיסים הזמניים (רק למשרד) */
export type ReqPage = { reqs: ReqView[]; drafts: ReqDraft[]; temps: TempCard[]; settings: ReqSettings; office: boolean; owner: boolean };
export const purchaseReqPage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ReqPage>> =>
    settle(async () => {
      const member = await viewerMember(context.userId);
      const sql = await getSql();
      const [r, s] = [await reqServer(), await supServer()];
      const office = prices(member);
      const [reqs, drafts, temps, settings] = await Promise.all([
        r.listReqs(sql, member.plantId, office),
        office ? r.reqDrafts(sql, member.plantId, true) : Promise.resolve([]),
        office ? s.tempCards(sql, member.plantId) : Promise.resolve([]),
        r.reqSettings(sql, member.plantId),
      ]);
      return { reqs, drafts, temps, settings, office, owner: hasRole(member, "owner") };
    }),
  );

// ───────────── קבלה בסריקה (PURCHASING-V2 §5.6) ─────────────

const scanServer = () => import("@/modules/purchasing/server/receive-scan.server");

/** מחסנאי (הרשאה בכרטיס העובד), אדמיניסטרציה, מנהל הייצור; הבעלים תמיד — כמו /receive */
async function keeperMember(userId: string): Promise<Member> {
  const member = await requireMember(userId, { partner: true });
  requireModule(member, "purchasing");
  const { hasGrant } = await import("@/modules/registry");
  if (!(hasRole(member, "admin", "production") || hasGrant(member, "purchasing.receive"))) throw new MesError("קבלת סחורה — למחסנאי, לאדמיניסטרציה ולמנהל הייצור");
  return member;
}

export const receiveScanHome = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<Awaited<ReturnType<Awaited<ReturnType<typeof scanServer>>["expectedPos"]>>>> =>
    settle(async () => {
      const member = await keeperMember(context.userId);
      const { israelYmd } = await import("@/lib/mes/rules/dates");
      return (await scanServer()).expectedPos(await getSql(), member.plantId, israelYmd());
    }),
  );

export const receiveScanResolve = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const po = Number(o.poNumber);
    return { code: typeof o.code === "string" ? o.code.slice(0, 200) : "", poNumber: Number.isInteger(po) && po > 0 ? po : undefined, supplierKey: str(o.supplierKey, 20) || undefined };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }) =>
    settle(async () => {
      const member = await keeperMember(context.userId);
      return (await scanServer()).resolveScan(await getSql(), member.plantId, data.code, { poNumber: data.poNumber, supplierKey: data.supplierKey });
    }),
  );

export const receiveScanSubmit = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const photo = typeof o.photo === "string" ? o.photo : "";
    if (photo.length > 4_000_000) throw new MesError("הצילום גדול מדי");
    return {
      poNumber: Number(o.poNumber) || 0,
      supplierKey: str(o.supplierKey, 20),
      pallets: (Array.isArray(o.pallets) ? o.pallets : []).slice(0, 200).map((x) => {
        const p = obj(x);
        return { lineId: Number(p.lineId) || 0, qty: Number(p.qty), label: str(p.label, 80), lot: str(p.lot, 40) };
      }),
      noteNumber: str(o.noteNumber, 40),
      photo,
      note: str(o.note, 300),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; number: string; warn: string[] }>> =>
    settle(async () => {
      const member = await keeperMember(context.userId);
      const { receiptNumberText } = await import("@/modules/purchasing/rules/receipt");
      const done = await withTransaction(async (tx) => (await scanServer()).submitScan(tx, member, data));
      return { id: done.id, number: receiptNumberText(done.number), warn: done.warn };
    }),
  );
