/**
 * קישור חד פעמי לחתימת לקוח על תעודה מסוימת (בעלים 5.11; 9.11: החתימה סוגרת מיד). בלי התחברות, ולכן זו ההוכחה החלשה מכל הדרכים
 * ובמסך התעודה היא מסומנת בנפרד. נשרף בחתימה ולא בפתיחה, כי WhatsApp ושירותי מייל פותחים קישורים לבד.
 * 72 שעות, קישור פעיל אחד לתעודה, במסד רק ה־hash. הדף מציג רק מה שעל התעודה, בלי מחירים. לא מבקשים מיקום.
 */
import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { afterSigned, readDelivery, type DeliveryDoc } from "./delivery";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const clientIpServer = () => import("@/lib/auth/client-ip.server");

const LINK_HOURS = 72;
const MAX_PNG = 400_000;
const TOKEN = /^[0-9a-f]{48}$/;

export type SignLinkState = { status: "active" | "expired" | "used"; sentTo: string; openedAt: string; expiresAt: string; problem: string };
type SignLine = { item: string; description: string; qty: number };
/** תעודה בקישור משותף: signed = כבר נחתמה (בקישור הזה או בדרך אחרת) */
export type SignLinkNote = { id: string; docNo: string; date: string; lines: SignLine[]; signed: boolean };
/** notes — קישור משותף לכמה תעודות (בעלים 12.11.2026); בלי notes — קישור של תעודה אחת, כמו קודם */
export type SignLinkView = { docNo: string; customer: string; lang: string; date: string; lines: SignLine[]; notes?: SignLinkNote[] };

/** השורות הפעילות של קישור משותף (לא נשרפו, לא בוטלו, לא פגו), עם התעודה שעוד פתוחה לחתימה */
async function batchRows(sql: Sql, hash: string) {
  return sql<{ delivery_id: string; plant_id: string; doc_no: string; customer: string; lang: string; doc_date: string | null; open: boolean; created_by_name: string }>`
    select l.delivery_id, d.plant_id, d.doc_no, d.customer, d.lang, d.doc_date::text as doc_date, l.created_by_name,
      (l.used_at is null and d.status = 'issued' and d.pod_name = '') as open
    from delivery_sign_links l join deliveries d on d.id = l.delivery_id
    where l.batch_hash = ${hash} and l.revoked_at is null and l.expires_at > now()
    order by d.doc_no
  `;
}

export const createSignLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), sentTo: str(o.sentTo, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ token: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const token = randomBytes(24).toString("hex");
      await withTransaction(async (sql) => {
        const doc = (await sql`select id from deliveries where id = ${data.id} and plant_id = ${member.plantId} and status = 'issued' and pod_name = '' for update`)[0];
        if (!doc) throw new MesError("אפשר לשלוח קישור רק לתעודה שהונפקה ועוד לא נחתמה");
        await sql`update delivery_sign_links set revoked_at = now() where delivery_id = ${data.id} and used_at is null and revoked_at is null`;
        await sql`
          insert into delivery_sign_links (id, plant_id, delivery_id, token_hash, expires_at, sent_to, created_by_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${data.id}, ${await hashToken(token)}, now() + make_interval(hours => ${LINK_HOURS}), ${data.sentTo}, ${member.displayName})
        `;
        await sql`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${data.id}, 'note', ${`נוצר קישור חתימה ללקוח${data.sentTo ? ` · ${data.sentTo}` : ""}`}, ${member.displayName})
        `;
      });
      return { token };
    });
  });

export const revokeSignLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      await sql`update delivery_sign_links set revoked_at = now() where delivery_id = ${data.id} and plant_id = ${member.plantId} and used_at is null and revoked_at is null`;
      return true;
    });
  });

export const signLinkState = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SignLinkState | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const r = (await sql<{ sent_to: string; opened_at: string | null; expires_at: string; used_at: string | null; problem_text: string; live: boolean }>`
        select sent_to, opened_at::text as opened_at, expires_at::text as expires_at, used_at::text as used_at, problem_text, expires_at > now() as live
        from delivery_sign_links where delivery_id = ${data.id} and plant_id = ${member.plantId} and revoked_at is null order by created_at desc limit 1
      `)[0];
      if (!r) return null;
      return { status: r.used_at ? "used" : r.live ? "active" : "expired", sentTo: r.sent_to, openedAt: r.opened_at ?? "", expiresAt: r.expires_at, problem: r.problem_text };
    });
  });

/** הדף של הלקוח. פתיחה רק נרשמת ולא שורפת. קישור שפג, נשרף, בוטל, או שהתעודה כבר נסגרה: null */
export const signLinkView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .handler(async ({ data }): Promise<Result<SignLinkView | null>> => {
    return settle(async () => {
      if (!TOKEN.test(data.token)) return null;
      const sql = await getSql();
      const hash = await hashToken(data.token);
      const doc = (await sql<{ delivery_id: string; doc_no: string; customer: string; lang: string; doc_date: string | null }>`
        select l.delivery_id, d.doc_no, d.customer, d.lang, d.doc_date::text as doc_date
        from delivery_sign_links l join deliveries d on d.id = l.delivery_id
        where l.token_hash = ${hash} and l.used_at is null and l.revoked_at is null and l.expires_at > now() and d.status = 'issued' and d.pod_name = ''
      `)[0];
      if (!doc) {
        // קישור משותף: כל התעודות שבו, עם מה שכבר נחתם. אין אף אחת פתוחה — הקישור גמר את עבודתו
        const rows = await batchRows(sql, hash);
        const first = rows.find((r) => r.open);
        if (!first) return null;
        await sql`update delivery_sign_links set opened_at = now() where batch_hash = ${hash} and opened_at is null`;
        const lines = await sql<{ delivery_id: string; item_code: string; description: string; qty: number }>`
          select delivery_id, item_code, description, qty from delivery_lines where delivery_id = any(${rows.map((r) => r.delivery_id)}::text[]) order by item_code
        `;
        const notes = rows.map((r) => ({
          id: r.delivery_id,
          docNo: docLabel(r.doc_no),
          date: r.doc_date ?? "",
          signed: !r.open,
          lines: lines.filter((l) => l.delivery_id === r.delivery_id).map((l) => ({ item: l.item_code, description: l.description, qty: Number(l.qty) })),
        }));
        return { docNo: docLabel(first.doc_no), customer: first.customer, lang: rows.every((r) => r.lang === "en") ? "en" : "he", date: first.doc_date ?? "", lines: [], notes };
      }
      await sql`update delivery_sign_links set opened_at = now() where token_hash = ${hash} and opened_at is null`;
      const lines = await sql<{ item_code: string; description: string; qty: number }>`select item_code, description, qty from delivery_lines where delivery_id = ${doc.delivery_id} order by item_code`;
      return { docNo: docLabel(doc.doc_no), customer: doc.customer, lang: doc.lang, date: doc.doc_date ?? "", lines: lines.map((l) => ({ item: l.item_code, description: l.description, qty: Number(l.qty) })) };
    });
  });

/** מה שהתעודה המודפסת קוראת מהמפרט (delivery-docs, packing-list). כל השאר נשאר במפעל */
const SHEET_SPEC = ["packBundles", "packUnits", "productKind", "sheetL", "sheetW", "shipToCity", "city", "contact", "customerNo", "phone", "poRef", "salesperson", "shipAddress", "shipToContact", "shipToName", "shipToPhone", "taxId"] as const;

/** התעודה כמו שהלקוח מקבל אותה במייל (העתק), בלי מה שפנימי: קבצי חשבשבת, החתימה, תמונות, מיקום, מי שינה, הסריקה, הספק, ושדות מפרט שלא מודפסים */
export function publicNote(doc: DeliveryDoc, plant?: DeliveryDoc["plant"]): DeliveryDoc {
  return {
    ...doc,
    // a public page has no bootstrap: the note brings its own plant's identity (plant_profile, images inline; no mail recipients)
    ...(plant ? { plant } : {}),
    hashDoc: "",
    hashPrm: "",
    podGaps: [],
    podPhotos: [],
    podPhone: null,
    podUndo: "",
    canUndo: false,
    podName: "",
    podMime: "",
    podUrl: "",
    cancelledBy: "",
    docDateChangedBy: "",
    docDateChangedAt: "",
    scanning: "",
    scanPallets: [],
    partner: null,
    lines: doc.lines.map((l) => ({
      ...l,
      orderId: "",
      spec: Object.fromEntries(SHEET_SPEC.flatMap((k) => (l.spec?.[k] !== undefined ? [[k, l.spec[k]]] : []))) as DeliveryDoc["lines"][number]["spec"],
    })),
  };
}

/**
 * התעודה עצמה מתוך דף החתימה (בעלים 11.11: מספר התעודה "יהיה קישור לפתיחת התעודה עצמה"). אותו קישור ואותם תנאים כמו הדף: פעיל, לא נחתם, לא בוטל.
 * לא נרשמת פתיחה ולא נשרף דבר. null = הקישור כבר לא פעיל
 */
export const signLinkDoc = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: str(o.token, 80), id: str(o.id, 80) };
  })
  .handler(async ({ data }): Promise<Result<DeliveryDoc | null>> => {
    return settle(async () => {
      if (!TOKEN.test(data.token)) return null;
      const sql = await getSql();
      const hash = await hashToken(data.token);
      let doc: { delivery_id: string; plant_id: string } | undefined = (await sql<{ delivery_id: string; plant_id: string }>`
        select l.delivery_id, d.plant_id
        from delivery_sign_links l join deliveries d on d.id = l.delivery_id
        where l.token_hash = ${hash} and l.used_at is null and l.revoked_at is null and l.expires_at > now() and d.status = 'issued' and d.pod_name = ''
      `)[0];
      // קישור משותף: התעודה שנבחרה, רק אם היא בקישור והוא עוד פעיל (גם אחרי שהיא עצמה נחתמה — הלקוח רוצה לראות על מה חתם)
      if (!doc && data.id) {
        const rows = await batchRows(sql, hash);
        if (rows.some((r) => r.open)) doc = rows.find((r) => r.delivery_id === data.id);
      }
      if (!doc) return null;
      const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
      const [note, plant] = await Promise.all([readDelivery({ plantId: doc.plant_id } as Parameters<typeof readDelivery>[0], doc.delivery_id), loadDocProfile(sql, doc.plant_id, { inline: true })]);
      return publicNote(note, plant);
    });
  });

/** סוגר תעודה אחת שהקישור שלה כבר נשרף: חתימה, משלוח, היסטוריה, וסגירת הפקעות. null = התעודה כבר נסגרה בדרך אחרת */
async function closeByLink(sql: Sql, link: { delivery_id: string; plant_id: string }, signer: string, png: string, many: number, podData: string): Promise<string | null> {
  const doc = (await sql<{ id: string; doc_no: string; created_by: string }>`
    update deliveries
    set pod_name = ${`חתימה בקישור · ${signer}`}, pod_mime = 'image/png', pod_data = ${podData}, pod_signer = ${signer}, pod_signed_at = now(), pod_method = 'link',
        status = 'shipped', shipped_at = now(), shipped_by_name = 'קישור ללקוח'
    where id = ${link.delivery_id} and plant_id = ${link.plant_id} and status = 'issued' and pod_name = ''
    returning id, doc_no, created_by
  `)[0];
  if (!doc) return null;
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${link.plant_id}, ${doc.id}, 'ship', ${`נחתמה בקישור ע״י ${signer}${many > 1 ? ` (חתימה אחת על ${many} תעודות)` : ""}`}, 'קישור ללקוח')
  `;
  const closed = await afterSigned(link.plant_id, doc.created_by, doc, "נחתמה בקישור", sql);
  await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${doc.id}`;
  return docLabel(doc.doc_no);
}

/**
 * חתימה בקישור. קישור של תעודה אחת — כמו קודם. קישור משותף: ids = התעודות שעליהן חותמים (אחת, או כולן בחתימה אחת);
 * ריק = כל מה שעוד פתוח. תעודה שנסגרה בינתיים בדרך אחרת מדולגת; אף אחת לא נחתמה — שגיאה.
 */
export const signByLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: str(o.token, 80), signer: str(o.signer, 120), png: str(o.png, MAX_PNG + 1), ids: Array.isArray(o.ids) ? o.ids.slice(0, 50).map((v) => str(v, 80)).filter(Boolean) : [] };
  })
  .handler(async ({ data }): Promise<Result<{ docNo: string; signed: string[] }>> => {
    return settle(async () => {
      if (!TOKEN.test(data.token)) throw new MesError("הקישור כבר לא פעיל");
      if (!data.signer) throw new MesError("כותבים שם מלא");
      if (!data.png || data.png.length > MAX_PNG || !/^[A-Za-z0-9+/=]+$/.test(data.png)) throw new MesError("צריך לחתום, באצבע או בעכבר");
      const from = (await clientIpServer()).requestOrigin();
      const hash = await hashToken(data.token);
      // העלאת החתימה ל־Blob לפני העסקה, לכל תעודה שהקישור תקף עבורה (קריאה בלבד, בלי לשרוף את הקישור); בעסקה נכתבת רק ההפניה. כשל: האובייקטים נמחקים
      const pod = await import("@/lib/mes/files/pod-store.server");
      const pre = await (await getSql())<{ delivery_id: string; plant_id: string }>`
        select delivery_id, plant_id from delivery_sign_links
        where (token_hash = ${hash} or batch_hash = ${hash}) and used_at is null and revoked_at is null and expires_at > now()
          and (token_hash = ${hash} or ${data.ids.length === 0} or delivery_id = any(${data.ids}::text[]))
      `;
      const refs = new Map<string, string>();
      for (const row of pre) refs.set(row.delivery_id, await pod.storePod(row.plant_id, row.delivery_id, data.png));
      const used = new Set<string>();
      try {
        return await withTransaction(async (sql) => {
          // נשרף כאן: שתי לחיצות יחד, רק אחת תקבל שורה. כשל בהמשך מחזיר את הכל אחורה
          const link = (await sql<{ delivery_id: string; plant_id: string }>`
            update delivery_sign_links set used_at = now(), signer_ip = ${from.ip}, signer_agent = ${from.agent}
            where token_hash = ${hash} and used_at is null and revoked_at is null and expires_at > now()
            returning delivery_id, plant_id
          `)[0];
          if (link) {
            const label = await closeByLink(sql, link, data.signer, data.png, 1, refs.get(link.delivery_id) ?? data.png);
            if (!label) throw new MesError("התעודה כבר נסגרה");
            used.add(link.delivery_id);
            return { docNo: label, signed: [label] };
          }
          // קישור משותף: כל תעודה נשרפת בנפרד, באותה חתימה
          const rows = await sql<{ delivery_id: string; plant_id: string }>`
            update delivery_sign_links set used_at = now(), signer_ip = ${from.ip}, signer_agent = ${from.agent}
            where batch_hash = ${hash} and used_at is null and revoked_at is null and expires_at > now()
              and (${data.ids.length === 0} or delivery_id = any(${data.ids}::text[]))
            returning delivery_id, plant_id
          `;
          const signed: string[] = [];
          for (const row of rows) {
            const label = await closeByLink(sql, row, data.signer, data.png, rows.length, refs.get(row.delivery_id) ?? data.png);
            if (label) {
              signed.push(label);
              used.add(row.delivery_id);
            }
          }
          if (!signed.length) throw new MesError(rows.length ? "התעודות כבר נסגרו" : "הקישור כבר לא פעיל");
          return { docNo: signed.join(", "), signed };
        });
      } catch (e) {
        await pod.discardPod([...refs.values()]);
        throw e;
      } finally {
        // תעודה שנדלגה (נסגרה בינתיים בדרך אחרת): האובייקט שהועלה בשבילה לא משמש אף שורה
        await pod.discardPod([...refs].filter(([id]) => !used.has(id)).map(([, ref]) => ref));
      }
    });
  });

/** "יש בעיה": משימה אחת למשרד, התעודה נשארת פתוחה והקישור ממשיך לעבוד */
export const reportLinkProblem = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: str(o.token, 80), text: str(o.text, 500) };
  })
  .handler(async ({ data }): Promise<Result<boolean>> => {
    return settle(async () => {
      if (!TOKEN.test(data.token) || !data.text) throw new MesError("כותבים מה הבעיה");
      return withTransaction(async (sql) => {
        const hash = await hashToken(data.token);
        // קישור של תעודה אחת, או כל התעודות הפתוחות בקישור משותף: משימה אחת למשרד עם כולן
        const links = await sql<{ delivery_id: string; plant_id: string }>`
          update delivery_sign_links set problem_at = now(), problem_text = ${data.text}
          where (token_hash = ${hash} or batch_hash = ${hash}) and problem_at is null and used_at is null and revoked_at is null and expires_at > now()
          returning delivery_id, plant_id
        `;
        if (!links.length) return true;
        const docs = await sql<{ doc_no: string; customer: string }>`select doc_no, customer from deliveries where id = any(${links.map((l) => l.delivery_id)}::text[]) order by doc_no`;
        const day = israelYmd();
        await sql`
          insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
          values (${crypto.randomUUID()}, ${links[0]!.plant_id}, ${`בעיה בקישור חתימה: ${docs.map((d) => docLabel(d.doc_no)).join(", ")} · ${docs[0]?.customer ?? ""}`.slice(0, 300)}, ${data.text}, 'todo', 'high', 'admin', ${day}::date, ${day}::date)
        `;
        return true;
      });
    });
  });
