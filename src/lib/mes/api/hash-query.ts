/**
 * דוחות חשבשבת — הפעולות של המסך (rules/hash-query.ts מסביר את הזרימה, hash-query.server.ts את הממסר).
 *
 * • hashAsk: בקשה לחשבשבת. מחכה לתשובה עד 18 שניות; אם הסוכן בשרת עוד לא ענה (הצלצול אבד, והוא מגיע בפנייה הרגילה תוך 90 שניות) — מחזיר את
 *   מזהה הבקשה, והמסך ממשיך לחכות ב־hashWait.
 * • hashInfo: מה רואים (הכל / סוכן), האם הסוכן בשרת מחובר; פתיחת הדף מעירה אותו לשתי דקות.
 * • hashInterpret: בקשה חופשית (בעלים 1.11: "בקשות בכתיבה חופשית (יתחבר לסוכן של קלוד) - יבין איזה דוח מבוקש ויבצע - מתוך
 *   המידע שמאופשר וחשוף בלבד") — אינדקס הדוחות המוכרים (rules/hash-intent-index.ts), ורק לצורה חדשה AI (ai/hash-intent.server.ts).
 *   לקוח בשם מחפשים ב־GOLD FLOW ואז בחשבשבת, בהיקף של המשתמש.
 * • hashPairApprove: חיבור שרת חשבשבת — הבעלים מקליד את הקוד שמוצג בהתקנה (בלי רשימה של בקשות), בלי להעתיק מפתח.
 * • hashRepeat: הזמנה חוזרת (בעלים 1.11: "חיפוש סימון חוזרת יוביל למסך פתיחת ההזמנה עם הפריט / פריטים הרלוונטיים. ניתן
 *   להוספה / עריכה"; "שתי האפשרויות"): טיוטה במסך פתיחת ההזמנה — הסוכן פותח בעצמו (ללקוחות שלו), או שולח לאדמיניסטרציה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { canOpen, hasRole, salesOnly } from "@/lib/mes/rules/roles";
import { intentTarget, looksLikeAccountKey, pickCustomer, wantsCustomer, type HashIntent, type IntentReport, type IntentTab } from "@/lib/mes/rules/hash-intent";
import { agentGazetteer, agentReport, buildGazetteer, customerVariants, learnTemplate, matchAgents, matchTemplates, matchingAccounts, mentionsSales, NO_REPORT, parseRequest, pickListed, plainSearch, refuseRequest, vetAnswer, type GazAccount, type Gazetteer } from "@/lib/mes/rules/hash-intent-index";
import {
  type DocGroup,
  assertKindInScope,
  canAgentSales,
  canHash,
  codeKey,
  hashAgentOnline,
  hashScope,
  oneAccount,
  parseHashParams,
  repeatLines,
  requestScope,
  shapeHashAnswer,
  HISTORY_FROM,
  type HashAnswers,
  type HashKind,
  type HashParams,
  type HashScope,
} from "@/lib/mes/rules/hash-query";
import { MesError, obj, requireMember, settle, str, type Member, type Result } from "./core";
import type { IntentTimes } from "@/lib/mes/ai/hash-intent.server";

/** at: התשובה נשמרה מפתיחה קודמת — מתי חשבשבת ענתה (ms). בלי at — נשאלה עכשיו */
export type HashReply<K extends HashKind = HashKind> = { done: true; data: HashAnswers[K]; at?: number } | { done: false; id: string };

export type HashInfo = {
  scope: "all" | "agent";
  agentNo: number | null;
  online: boolean;
  seenAt: string | null;
  computer: string;
  version: string;
  latest: string;
  store: string;
  /** פותח הזמנה בעצמו (בעלים, אדמיניסטרציה, מנהל מכירות); אחרת — הזמנה חוזרת נשלחת לאדמיניסטרציה */
  canOpenOrder: boolean;
  /** דוח מכירות לפי סוכן: לבעלים בלבד. כאן רק להצגת הכפתורים; האכיפה ב־hashAsk */
  canAgentSales: boolean;
  historyFrom: string;
  /** הדף שולח אותו כל דקה כדי שהסוכן בשרת יישאר ער, בלי לגעת ב־Neon */
  awakeToken: string;
};

async function server() {
  return import("@/lib/mes/hash-query.server");
}

function scopeOf(member: Member): HashScope {
  try {
    return hashScope(member);
  } catch (e) {
    throw new MesError(e instanceof Error ? e.message : "דוחות חשבשבת לא בתפקיד שלך");
  }
}

function paramsOf(kind: string, raw: unknown, scope: HashScope): HashParams {
  try {
    const params = parseHashParams(kind, raw);
    assertKindInScope(params, scope);
    return params;
  } catch (e) {
    throw new MesError(e instanceof Error ? e.message : "בקשה לא תקינה");
  }
}

/** רשימת הסוכנים שחזרה מחשבשבת נשמרת: האינדקס של הבקשה החופשית */
async function keepAgents(r: HashReply, params: HashParams | null, member: Member): Promise<HashReply> {
  if (r.done && params?.kind === "agents") {
    const s = await server();
    await s.saveAgents(member.plantId, (r.data as HashAnswers["agents"]).agents.map(({ no, name }) => ({ no, name })));
  }
  return r;
}

/** ההיקף של הבקשה הזאת: בעלים שמבקש דוח של סוכן — המספר של הסוכן; כל מי שאינו בעלים — נעצר */
function scopeFor(params: HashParams, member: Member, scope: HashScope): HashScope {
  try {
    return requestScope(params, member, scope);
  } catch (e) {
    throw new MesError(e instanceof Error ? e.message : "בקשה לא תקינה");
  }
}

/** יתרה לאספקה, הוזמן מול סופק: לתשובה מחשבשבת מצטרפים הייצור והתעודות שב־GOLD FLOW, והמסך מקבל דוח שלם */
async function withGold(r: HashReply, params: HashParams | null, member: Member, scope: HashScope): Promise<HashReply> {
  if (r.done && params?.kind === "supply") {
    const { hash } = r.data as HashAnswers["supply"];
    if (!hash) return r;
    const { supplyFromGold } = await import("@/lib/mes/hash-supply.server");
    return { ...r, data: { report: await supplyFromGold(member.plantId, hash) } };
  }
  if (!r.done || params?.kind !== "balance") return r;
  const { hash } = r.data as HashAnswers["balance"];
  if (!hash) return r;
  const { balanceFromGold } = await import("@/lib/mes/hash-balance.server");
  return { ...r, data: { report: await balanceFromGold(member.plantId, hash, params.account, scope) } };
}

function reply(answer: { ok: true; data: unknown } | { ok: false; error: string } | null, params: HashParams | null, id: string): HashReply {
  if (!answer) return { done: false, id };
  if (!answer.ok) throw new MesError(`חשבשבת: ${answer.error}`);
  if (!params) throw new MesError("הבקשה פגה. נסו שוב");
  return { done: true, data: shapeHashAnswer(params, answer.data, israelYmd()) };
}

export const hashAsk = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    // fresh: "רענון" במסך — לא מהשמירה, ישר לחשבשבת
    return { kind: str(o.kind, 20), params: o.params ?? {}, fresh: o.fresh === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashReply>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const scope = scopeOf(member);
      const params = paramsOf(data.kind, data.params, scope);
      const s = await server();
      const asked = scopeFor(params, member, scope);
      if (!data.fresh) {
        const hit = await s.cachedAnswer(member.plantId, asked, params).catch(() => null);
        if (hit) return keepAgents(await withGold({ done: true, data: shapeHashAnswer(params, hit.data, israelYmd()), at: hit.at }, params, member, scope), params, member);
      }
      const id = await s.enqueueHashQuery(member.plantId, member.userId, params, asked);
      const { answer } = await s.awaitHashAnswer(id, member.userId, 18_000);
      return keepAgents(await withGold(reply(answer, params, id), params, member, scope), params, member);
    });
  });

export const hashWait = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 60))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<HashReply>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const scope = scopeOf(member);
      const s = await server();
      const { answer, params } = await s.awaitHashAnswer(id, member.userId, 20_000);
      return keepAgents(await withGold(reply(answer, params, id), params, member, scope), params, member);
    });
  });

export const hashInfo = createServerFn({ method: "GET" })
  // quiet: הגדרות ← חשבשבת רק מציגות את מצב החיבור — בלי להעיר את הסוכן ובלי אסימון "ער" (שאר הקריאות: כמו קודם)
  .validator((input: unknown) => ({ quiet: Boolean(input && typeof input === "object" && (input as { quiet?: unknown }).quiet === true) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashInfo>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!canHash(member)) throw new MesError("דוחות חשבשבת לא בתפקיד שלך");
      const s = await server();
      // פתיחת הדף מעירה את הסוכן בשרת: עד שמקלידים חיפוש — הוא כבר שואל כל שנייה
      if (!data.quiet) await s.markAwake(member.plantId);
      const seen = await s.hashAgentSeen(member.plantId);
      let scope: HashInfo["scope"] = "agent";
      let agentNo: number | null = member.hashAgentNo ?? null;
      try {
        const sc = hashScope(member);
        scope = "all" in sc ? "all" : "agent";
        if ("agent" in sc) agentNo = sc.agent;
      } catch {
        scope = "agent";
      }
      return {
        scope,
        agentNo,
        online: hashAgentOnline(new Date(), seen?.at ?? null),
        seenAt: seen ? new Date(seen.at).toISOString() : null,
        computer: seen?.computer ?? "",
        version: seen?.version ?? "",
        latest: s.HASH_QUERY_VERSION,
        store: s.hashStoreKind(),
        canOpenOrder: canOpen(member, "/order"),
        canAgentSales: canAgentSales(member),
        historyFrom: HISTORY_FROM,
        awakeToken: data.quiet ? "" : await s.issueAwakeToken(member.plantId),
      };
    });
  });

/** הלקוח ב־GOLD FLOW של חשבון בחשבשבת: מספר הלקוח = מפתח החשבון, אחרת שם זהה */
type Card = { id: string; name: string; customer_no: string; tax_id: string; contact: string; phone: string; email: string; address: string; city: string; agent_user_id: string | null; foreign_customer: boolean; doc_lang: string };

export const hashRepeat = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ids: Array.isArray(o.ids) ? o.ids.map(Number) : [], mode: o.mode === "send" ? ("send" as const) : ("open" as const), note: str(o.note, 400) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ draftId: string; customer: string; customerKnown: boolean; lines: number; sent: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const scope = scopeOf(member);
      const mayOpen = canOpen(member, "/order");
      if (data.mode === "open" && !mayOpen) throw new MesError("פתיחת הזמנה לא בתפקיד שלך — שלחו אותה לאדמיניסטרציה");
      const params = paramsOf("lines", { ids: data.ids }, scope);
      const s = await server();
      const id = await s.enqueueHashQuery(member.plantId, member.userId, params, scope);
      const { answer } = await s.awaitHashAnswer(id, member.userId, await s.answerWaitMs(member.plantId));
      if (!answer) throw new MesError("חשבשבת לא ענתה עדיין. נסו שוב בעוד רגע");
      const shaped = reply(answer, params, id);
      if (!shaped.done) throw new MesError("חשבשבת לא ענתה עדיין. נסו שוב בעוד רגע");
      const lines = (shaped.data as HashAnswers["lines"]).lines;
      if (!lines.length) throw new MesError("השורות לא נמצאו בחשבשבת (או שאינן של הלקוחות שלך)");
      let accountKey: string;
      try {
        accountKey = oneAccount(lines.map((l) => l.accountKey));
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "הזמנה חוזרת היא של לקוח אחד");
      }
      const accountName = lines[0]!.accountName;
      const sql = await getSql();
      const cards = await sql<Card>`
        select id, name, customer_no, tax_id, contact, phone, email, address, city, agent_user_id, foreign_customer, doc_lang from customers
        where plant_id = ${member.plantId} and (customer_no = ${accountKey} or name = ${accountName})
        order by (customer_no = ${accountKey}) desc, name
      `;
      const card = cards[0] ?? null;
      // מנהל מכירות שפותח בעצמו — רק ללקוח שלו ב־GOLD FLOW (כמו בכל פתיחת הזמנה)
      if (data.mode === "open" && salesOnly(member) && card?.agent_user_id !== member.userId) {
        throw new MesError(card ? "הלקוח הזה רשום ב־GOLD FLOW על סוכן אחר — שלחו את ההזמנה לאדמיניסטרציה" : "הלקוח עוד לא קיים ב־GOLD FLOW — שלחו את ההזמנה לאדמיניסטרציה");
      }
      const keys = [...new Set(lines.map((l) => codeKey(l.itemKey)).filter(Boolean))];
      const known = keys.length
        ? await sql<{ code_key: string }>`select distinct code_key from items where plant_id = ${member.plantId} and code_key in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))`
        : [];
      const rl = repeatLines(lines, new Set(known.map((k) => k.code_key)));
      const docs = [...new Set(lines.map((l) => l.docNumber))];
      const head = {
        customerId: card?.id ?? "",
        customer: card?.name ?? accountName,
        customerNo: card?.customer_no || accountKey,
        taxId: card?.tax_id ?? "",
        contact: card?.contact ?? "",
        phone: card?.phone ?? "",
        email: card?.email ?? "",
        shipAddress: card?.address ?? "",
        city: card?.city ?? "",
        foreign: Boolean(card?.foreign_customer),
        ...(card?.doc_lang ? { docLang: card.doc_lang } : {}),
        notes: data.note,
      };
      const draft = {
        v: 1,
        head,
        lines: rl.map((l, i) => ({ key: String(i + 1), itemCode: l.itemCode, barcode: "", description: l.description, qty: l.qty, due: "", unitPrice: l.unitPrice, details: l.details, src: l.src })),
        stationNote: {},
        openStations: {},
        seq: rl.length + 1,
        agentId: card?.agent_user_id ?? (member.salesAgent || salesOnly(member) ? member.userId : ""),
        mailProposalId: "",
        repeat: { docs, by: member.displayName, at: new Date().toISOString(), sent: data.mode === "send", once: `${[...data.ids].sort((a, b) => a - b).join(",")}|${data.mode}|${data.note}` },
      };
      const title = `הזמנה חוזרת · ${head.customer}${data.mode === "send" ? ` · מ${member.displayName}` : ""}`.slice(0, 160);
      // אותה בקשה שוב תוך 5 דקות היא אותה הזמנה: ההמתנה יכולה להיות ארוכה, והריצה הראשונה ממשיכה בשרת גם אם הטלפון ננעל או שהדף נטען מחדש
      const repeated = await sql<{ id: string; data: string }>`
        select id, data from order_drafts
        where plant_id = ${member.plantId} and created_by = ${member.userId} and title = ${title} and created_at > now() - interval '5 minutes'
      `;
      const same = repeated.find((d) => d.data.includes(`"once":${JSON.stringify(draft.repeat.once)}`));
      if (same) return { draftId: same.id, customer: head.customer, customerKnown: Boolean(card), lines: rl.length, sent: data.mode === "send" };
      const draftId = crypto.randomUUID();
      await sql`
        insert into order_drafts (id, plant_id, title, customer, order_no, lines, data, created_by, created_by_name, updated_by_name)
        values (${draftId}, ${member.plantId}, ${title}, ${head.customer}, '', ${rl.length}, ${JSON.stringify(draft)},
                ${member.userId}, ${member.displayName}, ${member.displayName})
      `;
      if (data.mode === "send") {
        const today = israelYmd();
        const description = [
          `${member.displayName} מבקש לפתוח הזמנה חוזרת ל${head.customer} (מחשבשבת: ${docs.map((n) => `הזמנה ${n}`).join(", ")}).`,
          ...rl.map((l) => `• ${l.itemCode} ${l.description} · ${l.qty || "—"} יח׳ · ${l.unitPrice ? `${l.currency}${l.unitPrice}` : "בלי מחיר"}`),
          data.note ? `הערה: ${data.note}` : "",
          card ? "" : "הלקוח עוד לא קיים ב־GOLD FLOW — קליטת לקוח לפני הפתיחה.",
          "הטיוטה מחכה בפתיחת הזמנה ← טיוטות.",
        ]
          .filter(Boolean)
          .join("\n");
        await sql`
          insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${`הזמנה חוזרת לפתיחה: ${head.customer} · מ${member.displayName}`.slice(0, 200)}, ${description.slice(0, 2000)},
                  'todo', 'normal', 'admin', ${today}::date, ${today}::date, ${member.userId}, ${member.displayName})
        `;
      }
      return { draftId, customer: head.customer, customerKnown: Boolean(card), lines: rl.length, sent: data.mode === "send" };
    });
  });

/** תוצאת בקשה חופשית: לאן לפתוח, או לקוחות לבחירה (כמה מתאימים), או למה לא */
export type HashInterpretResult =
  | { kind: "open"; target: Record<string, string>; explanation: string }
  | { kind: "choose"; choices: { key: string; name: string; city: string }[]; intent: HashIntent; today: string; explanation: string }
  /** שם שהוא גם סוכן וגם לקוח: כל אפשרות כבר עם הכתובת שלה */
  | { kind: "options"; message: string; options: { label: string; target: Record<string, string>; explanation: string }[] }
  | { kind: "message"; message: string };

export const hashInterpret = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ text: str(obj(input).text, 400), source: askSource(obj(input).source) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashInterpretResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const scope = scopeOf(member);
      const text = data.text.trim();
      if (text.length < 3) throw new MesError("כתבו מה צריך — למשל: כל תעודות המשלוח של החודש");
      const started = Date.now();
      const trail: AskTrail = { via: "rules" };
      const record = (outcome: AskOutcome, detail: string) => logAsk(member, { text, source: data.source, outcome, detail, ms: Date.now() - started, ...trail });
      try {
        const result = await interpretRequest(text, member, scope, trail);
        // שאלה בין סוכן ללקוח נרשמת כבחירה, כמו בחירה בין לקוחות
        await record(result.kind === "options" ? "choose" : result.kind, askDetail(result));
        return result;
      } catch (e) {
        await record("error", e instanceof Error ? e.message : "");
        throw e;
      }
    });
  });

/** הזרימה: כללים, הודעה קבועה, תבנית, AI. trail אומר ליומן באיזה מסלול עברה הבקשה */
async function interpretRequest(text: string, member: Member, scope: HashScope, trail: AskTrail): Promise<HashInterpretResult> {
  const today = israelYmd();
  const owner = canAgentSales(member);
  const sql = await getSql();
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  // הלקוחות שהמשתמש רואה: מזהים שם לפני כל השאר. כמו בדפדפן; כאן מגיעים כשהרשימה עוד לא נטענה שם, או כשצריך תבנית או AI
  const listed = await customerList(member, scope, false);
  const gaz = buildGazetteer(listed);
  /** AI רק לצורה חדשה. התשובה נבדקת מול המילים שנאמרו, ורק מה שעבר נשמר כתבנית, בלי שם הלקוח ובלי תאריכים */
  const askAi = async (): Promise<HashIntent> => {
    trail.via = "ai";
    const asked = Date.now();
    let said: HashIntent;
    try {
      said = await withAiLimit(ai.interpretIntent(text, today, trail));
    } finally {
      trail.aiMs = Date.now() - asked;
    }
    const answer = vetAnswer(said, text, today, gaz);
    const learned = learnTemplate(text, answer, today, gaz);
    if (learned) {
      await sql`
        insert into hash_intent_index (plant_id, template, report, grp, tab)
        values (${member.plantId}, ${learned.template}, ${learned.report}, ${learned.group}, ${learned.tab})
        on conflict (plant_id, template) do update set report = excluded.report, grp = excluded.grp, tab = excluded.tab, learned_at = now()
      `;
    }
    return answer;
  };

  const parsed = parseRequest(text, today, gaz);
  // שם שלא ברשימה, או מילים לחיפוש בלי מספר וקוד: הכללים לא בטוחים
  const candidate = parsed && wantsCustomer(parsed.intent) && !parsed.accounts?.length && !looksLikeAccountKey(parsed.intent.customer ?? "") ? parsed : null;
  const sure = parsed && !candidate && !(plainSearch(parsed.intent) && !parsed.accounts?.length) ? parsed : null;
  // לפי סוכן: לבעלים זה דוח, ולכל האחרים ההודעה. רק כאן, בשרת: הדפדפן לא פותח את זה בעצמו. גם כשהכללים בטוחים בלקוח: שם שהוא גם סוכן נשאל (בעלים 6.11)
  if (owner) {
    const wanted = agentReport(text, today, await agentIndex(text, member, scope), gaz);
    if (wanted && "ask" in wanted) return { kind: "options" as const, message: wanted.ask, options: wanted.options.map((o) => ({ label: o.label, target: o.search, explanation: o.explanation })) };
    if (wanted) return "message" in wanted ? { kind: "message" as const, message: wanted.message } : { kind: "open" as const, target: wanted.search, explanation: wanted.explanation };
  }
  if (!sure) {
    // בקשה שאין לה דוח: הודעה קבועה, בלי AI ובלי חשבשבת
    const refused = refuseRequest(text, today, gaz, !parsed, owner);
    if (refused) {
      trail.via = "refused";
      return { kind: "message" as const, message: refused };
    }
  }
  let intent: HashIntent | null = sure ? sure.intent : null;
  let accounts: GazAccount[] | null = sure ? sure.accounts : null;
  let found: FoundCustomer = null;
  // "של X", "לקוח X": ברור שזה שם, וכל דוח עליו צריך את חשבשבת בכל מקרה. AI לא יוסיף כאן כלום, ותבנית לא גוברת על הכללים
  if (candidate?.marked) {
    found = await findCustomer(candidate.intent, member, scope, listed);
    if (found) intent = candidate.intent;
  }
  // שם בלי סימן, או מילים שלא הוסברו: בלי סיבוב לחשבשבת (מילה שאינה לקוח חיכתה שם עד 20 שניות). קודם תבנית, ואז AI. רק לקוח שהם אישרו נבדק בחשבשבת
  if (!intent) {
    // תבנית שגויה לא נשארת לתמיד: אחרי 60 יום ה־AI נשאל שוב (קריאה אחת לצורה)
    const templates = await sql<{ template: string; report: IntentReport; grp: DocGroup | null; tab: IntentTab | null }>`
      select template, report, grp, tab from hash_intent_index
      where plant_id = ${member.plantId} and learned_at > now() - interval '60 days'
      order by hits desc limit 500
    `;
    const hit = matchTemplates(text, today, templates.map((t) => ({ template: t.template, report: t.report, group: t.grp, tab: t.tab })), gaz);
    const vetted = hit ? vetAnswer(hit.intent, text, today, gaz) : null;
    // שם שהתבנית תפסה ולא ברשימה: עוד לא ידוע שזה לקוח. ה־AI יחליט, בלי לחכות לחשבשבת על מילים ("הזמנות מבוטלות" ב"הזמנות {customer}")
    const unknownName = vetted && wantsCustomer(vetted) && !hit?.accounts?.length && !looksLikeAccountKey(vetted.customer ?? "");
    if (hit && vetted && vetted.report !== "unclear" && !unknownName) {
      trail.via = "template";
      intent = vetted;
      accounts = hit.accounts;
      await sql`update hash_intent_index set hits = hits + 1, last_used_at = now() where plant_id = ${member.plantId} and template = ${hit.template}`;
    }
  }
  if (!intent) {
    try {
      intent = await askAi();
    } catch (e) {
      // ה־AI לא זמין: מה שהכללים הבינו, גם אם לא בטוחים. לא הבינו כלום, או רק מילים לחיפוש: ההודעה ("כל הקליינטים" נפתח פעם כחיפוש)
      trail.via = "no-ai";
      if (!parsed || plainSearch(parsed.intent)) throw new MesError(e instanceof Error ? e.message : "שירות ה־AI לא ענה");
      intent = parsed.intent;
    }
  }
  // ה־AI הציע דוח של סוכן: רק הבעלים. כמו במילים, לכל האחרים ההודעה
  if (intent.report === "agent" && !owner) return { kind: "message" as const, message: NO_REPORT.agent };
  // שם שכבר חיפשנו ולא נמצא לא מחפשים פעם שנייה (עד 20 שניות לכל ניסיון)
  if (!found && intent.customer !== (candidate?.marked ? candidate.intent.customer : null)) {
    const fromList = accounts?.length && wantsCustomer(intent) && intent.customer ? pickListed(accounts) : null;
    found = fromList && "key" in fromList ? { key: fromList.key, name: accounts?.find((a) => a.key === fromList.key)?.name } : fromList;
    if (!found) found = await findCustomer(intent, member, scope, listed);
  }
  if (found && "choices" in found) return { kind: "choose" as const, choices: found.choices, intent, today, explanation: intent.explanation };
  const target = intentTarget(intent, today, found?.key ?? null);
  if ("message" in target) return { kind: "message" as const, message: target.message };
  // ההסבר עם השם שנמצא, ולא עם "למאפיית"
  const foundName = found?.name;
  const explanation = foundName && intent.customer ? target.explanation.replace(intent.customer, () => foundName) : target.explanation;
  return { kind: "open" as const, target: target.search, explanation };
}

export type AskVia = "browser" | "rules" | "template" | "ai" | "no-ai" | "refused";
export type AskSource = "typed" | "spoken" | "example";
export type AskOutcome = "open" | "choose" | "message" | "error";
type AskTrail = IntentTimes & { via: AskVia; aiMs?: number };

const askSource = (v: unknown): AskSource => (v === "spoken" || v === "example" ? v : "typed");
const askDetail = (r: HashInterpretResult) => (r.kind === "open" ? r.explanation : r.kind === "choose" ? r.choices.map((c) => c.name).join(" · ") : r.kind === "options" ? r.options.map((o) => o.label).join(" · ") : r.message);

/**
 * יומן הבקשות (בעלים 1.11: "תבדוק את כל הבקשות ותלמד"): הנוסח, המסלול, הזמנים ומה קרה. הדוגמאות שעל המסך לא נרשמות.
 * הנוסח כולל שמות לקוחות, ולכן רק במסד ולא בלוג. נכתב אחרי התשובה, ותקלה כאן לא מפילה בקשה.
 */
async function logAsk(member: Member, row: AskTrail & { text: string; source: AskSource; outcome: AskOutcome; detail: string; ms: number }): Promise<void> {
  if (row.source === "example") return;
  const run = async () => {
    try {
      const sql = await getSql();
      await sql`
        insert into hash_ask_log (plant_id, user_id, user_name, asked, source, via, outcome, detail, ms, ai_ms, gateway_ms, backup_ms)
        values (${member.plantId}, ${member.userId}, ${member.displayName}, ${row.text}, ${row.source}, ${row.via}, ${row.outcome}, ${row.detail.slice(0, 300)}, ${row.ms},
                ${row.aiMs ?? null}, ${row.gatewayMs ?? null}, ${row.backupMs ?? null})
      `;
    } catch (e) {
      console.error("[hash-ask-log] not saved", e instanceof Error ? e.name : "");
    }
  };
  if (process.env.VERCEL === "1") {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(run());
  } else await run();
}

/** בקשה שנענתה בדפדפן לא מגיעה לשרת: הדוח כבר נפתח, וזו רק שורה ביומן */
export const hashLogAsk = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ text: str(obj(input).text, 400), source: askSource(obj(input).source), outcome: obj(input).outcome === "choose" ? ("choose" as const) : ("open" as const), detail: str(obj(input).detail, 300) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      scopeOf(member);
      if (data.text.length >= 3) await logAsk(member, { text: data.text, source: data.source, via: "browser", outcome: data.outcome, detail: data.detail, ms: 0 });
      return null;
    });
  });

export type HashAskRow = { id: string; at: string; who: string; text: string; source: AskSource; via: AskVia; outcome: AskOutcome; detail: string; ms: number; aiMs: number | null; gatewayMs: number | null; backupMs: number | null };

/** כל הבקשות, האחרונות קודם, לקריאה בלבד. לבעלים */
export const hashAskLog = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<HashAskRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "owner")) return [];
      const sql = await getSql();
      const rows = await sql<Omit<HashAskRow, "at"> & { at: string | Date }>`
        select id::text as id, created_at as at, user_name as who, asked as text, source, via, outcome, detail, ms, ai_ms as "aiMs", gateway_ms as "gatewayMs", backup_ms as "backupMs"
        from hash_ask_log where plant_id = ${member.plantId}
        order by created_at desc, id desc limit 1000
      `;
      return rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
    });
  });

export type HashLearnedShape = { template: string; report: IntentReport; group: DocGroup | null; tab: IntentTab | null; hits: number };

/** הניסוחים שנלמדו מתשובות AI, לקריאה בלבד: מה נפתח בלי לשאול שוב. לבעלים */
export const hashLearnedShapes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<HashLearnedShape[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "owner")) return [];
      const sql = await getSql();
      return sql<HashLearnedShape>`
        select template, report, grp as "group", tab, hits from hash_intent_index
        where plant_id = ${member.plantId}
        order by hits desc, learned_at desc limit 200
      `;
    });
  });

/**
 * תקרה לשלב ה־AI (בעלים 1.11: "גרוע ממש. חייב להשתפר"; באתר נמדדו עד 16 שניות). אחריה — מה שהכללים הבינו, או הודעה.
 * שורת הזמן בלוג, בלי הטקסט של הבקשה: אומרת כמה לקח, בלי לנחש.
 */
const AI_LIMIT_MS = 6000;
async function withAiLimit<T>(asked: Promise<T>): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      asked,
      new Promise<never>((_, refuse) => {
        timer = setTimeout(() => refuse(new Error("לא הספקתי להבין את הבקשה. נסחו אותה קצר יותר, או בחרו דוח מהרשימה")), AI_LIMIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    console.info(`[hash-intent] ai ${Date.now() - started} ms`);
  }
}

type FoundCustomer = { key: string; name?: string } | { choices: { key: string; name: string; city: string }[] } | null;

/** הלקוחות ב־GOLD FLOW שנקלטו מחשבשבת (יש להם מספר), בהיקף של המשתמש: בלי לעבור דרך השרת של חשבשבת. name null — כולם */
async function customersHere(name: string | null, member: Member, scope: HashScope): Promise<GazAccount[]> {
  const sql = await getSql();
  const like = name === null ? "%" : `%${name.replace(/[\\%_]/g, "\\$&").replace(/\s+/g, "%")}%`;
  const agent = "all" in scope ? null : scope.agent;
  return sql<GazAccount>`
    select customer_no as key, name, city from customers
    where plant_id = ${member.plantId} and customer_no <> '' and name ilike ${like}
      and (${agent}::int is null or hash_agent_no = ${agent}::int)
    order by name limit ${name === null ? 5000 : 20}
  `;
}

/** רשימת הלקוחות לדפדפן: בקשה חופשית עם לקוח נפתחת שם מיד, בלי פנייה לשרת. רק מי שהמשתמש רואה */
export const hashCustomerNames = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<GazAccount[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return customerList(member, scopeOf(member), true);
    });
  });

/**
 * כל הלקוחות שהמשתמש רואה, ישירות מחשבשבת והפעיל ביותר קודם (בעלים 1.11: "גרוע ממש. חייב להשתפר"): בטבלת הלקוחות של GOLD FLOW היו כ־430 מתוך 740,
 * ומי שחסר הגיע ל־AI ולסוכן, לאט או לסירוב. נשמר בזיכרון הזמני לכמה שעות, בלי Neon. אין עדיין, או שהשרת לא מחובר — הטבלה.
 * ask: לבקש מהשרת אם אין (הדפדפן). בקשה חופשית לא מחכה לזה.
 */
async function customerList(member: Member, scope: HashScope, ask: boolean): Promise<GazAccount[]> {
  const s = await server();
  const agent = "all" in scope ? 0 : scope.agent;
  const cached = await s.cachedNames(member.plantId, agent);
  if (cached?.length) return cached;
  const seen = ask ? await s.hashAgentSeen(member.plantId) : null;
  if (seen && hashAgentOnline(new Date(), seen.at)) {
    try {
      const params = paramsOf("names", {}, scope);
      const id = await s.enqueueHashQuery(member.plantId, member.userId, params, scope);
      const { answer } = await s.awaitHashAnswer(id, member.userId, 6000);
      const shaped = reply(answer, params, id);
      if (shaped.done) {
        const rows = (shaped.data as HashAnswers["names"]).accounts;
        if (rows.length) {
          await s.saveNames(member.plantId, agent, rows);
          return rows;
        }
      }
    } catch {
      // סוכן בגרסה ישנה או תקלה בשרת: נשארים עם הטבלה
    }
  }
  return customersHere(null, member, scope);
}

/**
 * אינדקס שמות הסוכנים, לבעלים: "כמה מכרה X השנה". מהזיכרון הזמני, בלי סיבוב. ריק: רק בבקשה עם מילת מכירות ובלי המילה סוכן שואלים את חשבשבת עד 6 שניות, פעם אחת.
 * "חשבוניות של X" לא מחכה לזה, כדי לא לעכב כל בקשה של לקוח. אין רשימה או שהשרת לא מחובר: בלי אינדקס, וה־AI קורא.
 */
async function agentIndex(text: string, member: Member, scope: HashScope): Promise<Gazetteer | null> {
  const rows = await agentRows(text, member, scope);
  return rows.length ? agentGazetteer(rows) : null;
}

/** שמות הסוכנים לדפדפן של הבעלים, בלי סיבוב לחשבשבת: מה שבזיכרון, והסוכנים שמסומנים בעובדים */
export const hashAgentNames = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ no: number | null; name: string }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const scope = scopeOf(member);
      if (!canAgentSales(member)) return [];
      return agentRows(null, member, scope);
    });
  });

type AgentRow = { no: number | null; name: string };

async function agentRows(text: string | null, member: Member, scope: HashScope): Promise<AgentRow[]> {
  const s = await server();
  // הסוכנים שכבר מסומנים בעובדים (members.hash_agent_no): תמיד כאן, גם כשהזיכרון הזמני ריק והשרת של חשבשבת לא עונה (בעלים 6.11: "כמה מכרה X" נענה "לא זיהיתי")
  const sql = await getSql();
  // גם סוכן שסומן בלי "הסוכן בחשבשבת" (בעלים 7.11: "סוכנת ב כן מסומנת כסוכנת"): בלי מספר, והמסך מוצא אותו לפי השם. מי שכבר ברשימה מחשבשבת בשם הזה — משם
  const marked = await sql<{ no: number | null; name: string }>`
    select nullif(hash_agent_no, 0) as no, display_name as name from members
    where plant_id = ${member.plantId} and display_name <> ''
      and (hash_agent_no > 0 or sales_agent or (role = 'manager' and (',' || roles || ',') like '%,sales,%'))
  `;
  const withMarked = (rows: AgentRow[]) => [
    ...rows,
    ...marked.map((m) => ({ no: m.no == null ? null : Number(m.no), name: m.name })).filter((m) => m.no !== null || !matchAgents(m.name, rows.filter((r): r is { no: number; name: string } => r.no !== null)).length),
  ];
  const cached = await s.cachedAgents(member.plantId);
  if (cached?.length) return withMarked(cached);
  if (text === null || !mentionsSales(text)) return withMarked([]);
  const seen = await s.hashAgentSeen(member.plantId);
  if (!seen || !hashAgentOnline(new Date(), seen.at)) return withMarked([]);
  try {
    const params = paramsOf("agents", {}, scope);
    const id = await s.enqueueHashQuery(member.plantId, member.userId, params, scope);
    const { answer } = await s.awaitHashAnswer(id, member.userId, 6000);
    const shaped = reply(answer, params, id);
    if (!shaped.done) return withMarked([]);
    const rows = (shaped.data as HashAnswers["agents"]).agents.map(({ no, name }) => ({ no, name }));
    await s.saveAgents(member.plantId, rows);
    return withMarked(rows);
  } catch {
    return withMarked([]);
  }
}

/**
 * איזה לקוח התכוונו. קודם ברשימה (מיד), אחר כך ב־GOLD FLOW, ורק אם אין — בחשבשבת, שם זה עולה סיבוב של שניות.
 * בשני המקרים רק בין הלקוחות שהמשתמש רואה; הדוח עצמו ממילא רץ בחשבשבת בהיקף שלו. null — לא נמצא.
 */
async function findCustomer(intent: HashIntent, member: Member, scope: HashScope, listed: GazAccount[]): Promise<FoundCustomer> {
  if (!wantsCustomer(intent) || !intent.customer) return null;
  const said = intent.customer.trim();
  if (looksLikeAccountKey(said)) return { key: said };
  const named = (pick: ReturnType<typeof pickCustomer>, accounts: { key: string; name: string }[]): FoundCustomer =>
    pick && "key" in pick ? { key: pick.key, name: accounts.find((a) => a.key === pick.key)?.name } : pick;
  const variants = customerVariants(said);
  // קודם הרשימה מחשבשבת, שכבר כאן: בטבלה שלנו רק חלק מהלקוחות, וכל שם אחר עלה סיבוב עד 20 שניות
  for (const name of variants) {
    const accounts = matchingAccounts(name, listed);
    if (accounts.length) return named(pickCustomer(name, accounts), accounts);
  }
  for (const name of variants) {
    const accounts = matchingAccounts(name, await customersHere(name, member, scope));
    if (accounts.length) return named(pickCustomer(name, accounts), accounts);
  }
  const s = await server();
  // סיבוב לחשבשבת עולה שניות: בלי המ׳ רק כאן — "מאפיית" היא כמעט תמיד מילה בשם, לא "מ־אפיית"
  for (const name of variants.filter((v) => v === said || !said.startsWith("מ"))) {
    const params = paramsOf("customers", { q: name }, scope);
    const id = await s.enqueueHashQuery(member.plantId, member.userId, params, scope);
    const { answer } = await s.awaitHashAnswer(id, member.userId, await s.answerWaitMs(member.plantId));
    const shaped = reply(answer, params, id);
    if (!shaped.done) throw new MesError("חשבשבת לא ענתה עדיין. נסו שוב בעוד רגע");
    const accounts = matchingAccounts(name, (shaped.data as HashAnswers["customers"]).accounts);
    if (accounts.length) return named(pickCustomer(name, accounts), accounts);
  }
  return null;
}

/**
 * חיבור שרת חשבשבת: הבעלים מקליד את הקוד בן 6 הספרות שמוצג עכשיו במסך ההתקנה בשרת. אין רשימה של בקשות ממתינות —
 * בקשה עוד לא שייכת לאף מפעל, ורשימה כזו הציגה לכל מפעל את הקודים של כולם (#158, RISK-01).
 */
export const hashPairApprove = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 60).replace(/\s+/g, ""))
  .middleware([authMiddleware])
  .handler(async ({ data: code, context }): Promise<Result<{ computer: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // חיבור שרת = מפתח למפעל — רק הבעלים
      if (!hasRole(member, "owner")) throw new MesError("רק הבעלים מאשר חיבור של שרת חשבשבת");
      const done = await (await server()).approvePairCode(code, member.plantId, member.userId);
      if (!done.ok && done.reason === "tries") throw new MesError("יותר מדי ניסיונות עם קוד שגוי. נסו שוב בעוד רבע שעה");
      if (!done.ok) throw new MesError("הקוד לא נמצא — בדקו את הקוד במסך של שרת חשבשבת, או הריצו שוב את ההתקנה בשרת");
      return { computer: done.computer };
    });
  });

/** skipped: מנהל החזיר ל"הונפקה" · onTruck: משובצת למשאית של היום או של יום שעוד לא הגיע (note-hash-check.server.ts) — מחויבות, ולא סומנו */
export type NoteHashCheck = { asked: boolean; waiting: boolean; checked: number; marked: string[]; skipped: string[]; onTruck: string[]; at: string; error: string };

/**
 * תעודות שמחכות למשלוח, מול חשבשבת (בעלים 17.11: "חלק מהתעודות במסך כבר סופקו - נא לסנכרן מול החשבשבת").
 * שאלה אחת לסוכן: כל תעודות המשלוח מהתאריך של הוותיקה שמחכה. תעודה שכבר חויבה שם (כולה או חלקה) סופקה —
 * מסומנת "נמסרה" (כמו חתימה, אפשר לבטל) ויוצאת מכל סידור. force: בלחיצה; בלי force — לכל היותר פעם בשעה, ואחרי כישלון — אחרי 10 דקות.
 * השרת שואל את אותה שאלה בעצמו פעם בשעה (note-hash-check.server.ts), גם כשאף אחד לא פותח את המסך.
 */
export const checkNotesInHash = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ force: obj(input).force === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NoteHashCheck>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "admin") && !hasRole(member, "production") && !hasRole(member, "owner")) throw new MesError("רק למנהל");
      const sql = await getSql();
      const check = await import("@/lib/mes/note-hash-check.server");
      const last = await check.lastNoteCheck(sql, member.plantId);
      if (!data.force && last?.fresh) return { asked: false, waiting: false, checked: last.checked, marked: [], skipped: [], onTruck: [], at: last.at, error: last.error };
      const notes = await check.notesForHashCheck(sql, member.plantId, israelYmd());
      const save = (checked: number, marked: number, error: string) => check.saveNoteCheck(sql, member.plantId, checked, marked, error);
      if (!notes.length) {
        await save(0, 0, "");
        return { asked: true, waiting: false, checked: 0, marked: [], skipped: [], onTruck: [], at: new Date().toISOString(), error: "" };
      }
      const scope = scopeOf(member);
      const s = await server();
      // בכניסה למסך: רק כשהסוכן בשרת מחובר, ובלי לחכות הרבה — המסך לא נתקע בגלל חשבשבת
      const seen = await s.hashAgentSeen(member.plantId);
      if (!data.force && !hashAgentOnline(new Date(), seen?.at ?? null)) {
        await save(0, 0, "הסוכן בשרת חשבשבת לא מחובר");
        return { asked: false, waiting: false, checked: 0, marked: [], skipped: [], onTruck: [], at: new Date().toISOString(), error: "הסוכן בשרת חשבשבת לא מחובר" };
      }
      const from = notes.map((n) => n.issued).sort()[0]!;
      const params = paramsOf("docs", { group: "notes", from, to: israelYmd(), key: "" }, scope);
      const id = await s.enqueueHashQuery(member.plantId, member.userId, params, scope);
      const wait = await s.answerWaitMs(member.plantId);
      const { answer } = await s.awaitHashAnswer(id, member.userId, data.force ? wait : Math.min(wait, 8_000));
      if (!answer) {
        await save(0, 0, "חשבשבת לא ענתה");
        return { asked: true, waiting: true, checked: 0, marked: [], skipped: [], onTruck: [], at: new Date().toISOString(), error: "חשבשבת לא ענתה עדיין. אפשר ללחוץ שוב בעוד רגע" };
      }
      const shaped = reply(answer, params, id);
      if (!shaped.done) return { asked: true, waiting: true, checked: 0, marked: [], skipped: [], onTruck: [], at: last?.at ?? "", error: "חשבשבת לא ענתה עדיין" };
      const invoiced = check.invoicedNotes((shaped.data as HashAnswers["docs"]).docs);
      // POD-UNDO: תעודה שמנהל החזיר ל"הונפקה" לא מסומנת שוב (note-hash-check.server), והמסך אומר שדולגה. גם תעודה שמשובצת
      // למשאית של היום או של יום שעוד לא הגיע (14.12, Custr: חויבה לפני המשלוח והמשאית עוד בדרך)
      const d = await import("@/lib/mes/dispatch.server");
      const mark = await import("@/lib/mes/note-hash-check-apply.server");
      const { marked, skipped, onTruck, trucks } = await withTransaction((tx) => mark.markChargedNotes(tx, member, notes, invoiced));
      await d.refreshTrucks(sql, member.plantId, trucks);
      await save(notes.length, marked.length, "");
      return { asked: true, waiting: false, checked: notes.length, marked, skipped, onTruck, at: new Date().toISOString(), error: "" };
    });
  });
