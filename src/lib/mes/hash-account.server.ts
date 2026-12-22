/**
 * Opening a customer's Hashavshevet account when the order is opened (the owner 13.12.2026: "מנגנון שפותח את הלקוח בפתיחת ההזמנה אם הוא לא
 * קיים ומקבל את מספר הלקוח מהמספר הפנוי האחרון בחשבשבת"). Part 1, on the site: the queue.
 *
 *   • openPurchaseOrder calls queueAccount after the order is saved: a customer with no Hashavshevet key on its card gets one row in
 *     hash_account_requests (migration 0369), state waiting. Once per customer (primary key plant + customer): a later order of the same
 *     customer finds the row already there and adds nothing.
 *   • Only for a plant that sends to Hashavshevet (hash_sync.mode <> 'off'), never for a stock build, never for a trial plant.
 *   • Nothing here writes to Hashavshevet or talks to a plant computer. Part 2 (GOLD FLOW Server, after the accounts study and the owner's yes)
 *     takes the waiting rows, decides on the live accounts (rules/hash-account-open.ts decideAccount: link / open / hold) and writes.
 * Never throws: opening the order never fails because of the queue.
 */
import type { Sql } from "@/lib/db";
import { incident } from "@/lib/incidents/hook";
import { nextAccountKeys } from "@/lib/mes/hash-cards";
import { decideAccount, type HashAccountRow } from "@/lib/mes/rules/hash-account-open";
import { prepareAccount } from "@/lib/mes/rules/hash-fit";
import { HESHIN } from "@/lib/mes/rules/hash-limits";
import { accountsFailedKey } from "@/lib/mes/rules/hash-cards-retry";

export type AccountRequestState = "waiting" | "writing" | "opened" | "linked" | "held" | "failed";

export async function queueAccount(sql: Sql, plantId: string, a: { customerId: string; name: string; taxId: string; orderNo: string }): Promise<"queued" | "already" | "skip"> {
  try {
    const uses = (await sql<{ n: number }>`select count(*)::int as n from hash_sync where plant_id = ${plantId} and mode <> 'off'`)[0]?.n ?? 0;
    if (!uses) return "skip";
    let customerId = a.customerId;
    if (!customerId && a.name.trim()) {
      // an order for a name with no card (registerCustomer off): the card the Hashavshevet send would make anyway (hash-sync.server.ts), now
      await sql`insert into customers (id, plant_id, name, tax_id) values (${crypto.randomUUID()}, ${plantId}, ${a.name}, ${a.taxId}) on conflict (plant_id, name) do nothing`;
      customerId = (await sql<{ id: string }>`select id from customers where plant_id = ${plantId} and name = ${a.name} limit 1`)[0]?.id ?? "";
    }
    if (!customerId) return "skip";
    const card = (await sql<{ customer_no: string }>`select customer_no from customers where id = ${customerId} and plant_id = ${plantId}`)[0];
    if (!card || card.customer_no.trim() !== "") return "skip";
    const rows = await sql<{ customer_id: string }>`
      insert into hash_account_requests (plant_id, customer_id, order_no)
      values (${plantId}, ${customerId}, ${a.orderNo.slice(0, 60)})
      on conflict (plant_id, customer_id) do nothing
      returning customer_id
    `;
    if (rows.length) await flagAccountsWaiting(plantId);
    return rows.length ? "queued" : "already";
  } catch (e) {
    console.warn("[hash-account] queue failed:", (e as Error).message);
    return "skip";
  }
}

/** the waiting and held customers of a plant, for the office screen and part 2 */
export async function accountRequests(sql: Sql, plantId: string, states: AccountRequestState[] = ["waiting", "writing", "held", "failed"]) {
  return sql<{ customer_id: string; name: string; tax_id: string; order_no: string; state: AccountRequestState; why: string; account_key: string; created_at: string }>`
    select r.customer_id, c.name, c.tax_id, r.order_no, r.state, r.why, r.account_key, r.created_at::text as created_at
    from hash_account_requests r join customers c on c.id = r.customer_id
    where r.plant_id = ${plantId} and r.state = any(${states}::text[])
    order by r.created_at
  `;
}

// ── part 2: GOLD FLOW Server opens the account (Hashavshevet part "accounts", gold-flow-server/app/src/erp-hashavshevet/accounts-open.mjs) ──
// The watch call of the ERP module (hash-parity.server.ts serverHashWatch) asks accountsWaiting: a flag in the temporary store says a
// customer was queued, so Neon is read only then. The module reads the live customer accounts and posts them to decideAccounts; each
// waiting customer is linked (an account is there), held (not sure: the office decides) or handed to the module to open with its key.
// The host writes and checks again; accountResults records what happened. Only while the plant sends to Hashavshevet for real (live).

const waitKey = (plantId: string) => `hash-acct-wait:${plantId}`;
/** a customer handed to the module and not answered in this long is handed again (the module or the computer stopped) */
export const WRITING_STALE_MIN = 15;
/** a key found taken this many times: the customer stops and waits for the office */
export const MAX_TRIES = 5;
const DECIDE_MAX = 20;

const wakeStore = async () => (await import("@/lib/mes/hash-wake.server")).store();

/** a customer was queued: the next watch call reads how many wait */
export async function flagAccountsWaiting(plantId: string): Promise<void> {
  await (await wakeStore()).set(waitKey(plantId), Date.now(), 7 * 86_400).catch(() => undefined);
}

/** how many customers wait for the server to open their account (0 when the flag is down: no read of Neon) */
export async function accountsWaiting(sql: Sql, plantId: string): Promise<number> {
  const s = await wakeStore();
  const flag = await s.get<number>(waitKey(plantId)).catch(() => null);
  if (!flag) return 0;
  const n = (await sql<{ n: number }>`
    select count(*)::int as n from hash_account_requests r join hash_sync h on h.plant_id = r.plant_id and h.mode = 'live'
    where r.plant_id = ${plantId} and (r.state = 'waiting' or (r.state = 'writing' and r.updated_at < now() - make_interval(mins => ${WRITING_STALE_MIN})))
  `)[0]?.n ?? 0;
  if (!n) await s.set(waitKey(plantId), 0, 60).catch(() => undefined);
  return n;
}

/** a customer whose card already got a key (the old HESHIN step): the server opens that same account */
export async function queueAccountKey(sql: Sql, plantId: string, customerId: string, key: string): Promise<void> {
  await sql`
    insert into hash_account_requests (plant_id, customer_id, account_key)
    values (${plantId}, ${customerId}, ${key})
    on conflict (plant_id, customer_id) do update set account_key = excluded.account_key, state = 'waiting', why = '', updated_at = now()
      where hash_account_requests.state in ('waiting', 'failed') and hash_account_requests.account_key in ('', excluded.account_key)
  `;
  await flagAccountsWaiting(plantId);
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v)).trim().slice(0, max);

/** the module's live accounts, checked: at most 20,000, each with a key */
export function liveAccounts(input: Record<string, unknown>): { accounts: HashAccountRow[]; taken: string[] } | null {
  if (!Array.isArray(input.accounts) || !Array.isArray(input.taken) || input.accounts.length > 20_000 || input.taken.length > 20_000) return null;
  const accounts = input.accounts
    .map((a) => (a && typeof a === "object" ? (a as Record<string, unknown>) : {}))
    .map((a) => ({ key: str(a.key, 15), name: str(a.name, 80), taxId: str(a.taxId, 30), last: a.last ? str(a.last, 10) : null }))
    .filter((a) => a.key);
  return { accounts, taken: input.taken.map((k) => str(k, 15)).filter(Boolean) };
}

/** the card the host writes: the same fitting as the HESHIN file (rules/hash-fit prepareAccount), the tax id as digits up to 11 */
export function hostCard(c: { name: string; phone: string; address: string; city: string; email: string; tax_id: string }, key: string) {
  const { card } = prepareAccount({ key, name: c.name, sortCode: 100, phone: c.phone, address: c.address, city: c.city, agent: 0, taxId: c.tax_id, email: c.email });
  const tax = String(c.tax_id ?? "").replace(/\D/g, "");
  return { key: card.key, name: card.name, address: card.address, city: card.city, phone: card.phone, email: card.email, taxId: tax.length <= HESHIN.taxId.len ? tax : "" };
}

type Waiting = { customer_id: string; account_key: string; tries: number; name: string; customer_no: string; tax_id: string; phone: string; address: string; city: string; email: string };

/**
 * POST /api/server/hash-account/decide { accounts, taken } from the ERP module. Each waiting customer (at most 20):
 *   • its card's key is already a Hashavshevet account → linked;
 *   • decideAccount on the live accounts: link (the key goes on the card), hold (why: a t() key), or open with the card's key when it
 *     is free, else the next key after the office's sequence (nextAccountKeys, the owner 14.12: "הבא אחרי הלקוח האחרון") → writing.
 * Answers the ones to open with their cards.
 */
export async function decideAccounts(sql: Sql, plantId: string, input: Record<string, unknown>) {
  const live = liveAccounts(input);
  if (!live) return { status: 400, body: { ok: false, error: "accounts and taken must be lists" } };
  const mode = (await sql<{ mode: string }>`select mode from hash_sync where plant_id = ${plantId}`)[0]?.mode ?? "off";
  if (mode !== "live") return { status: 200, body: { ok: true, decided: 0, open: [], why: `hash_sync mode ${mode}: nothing is written` } };
  const rows = await sql<Waiting>`
    select r.customer_id, r.account_key, r.tries, c.name, c.customer_no, c.tax_id, c.phone, c.address, c.city, c.email
    from hash_account_requests r join customers c on c.id = r.customer_id and c.plant_id = r.plant_id
    where r.plant_id = ${plantId} and (r.state = 'waiting' or (r.state = 'writing' and r.updated_at < now() - make_interval(mins => ${WRITING_STALE_MIN})))
    order by r.created_at limit ${DECIDE_MAX}
  `;
  const there = new Set([...live.taken, ...live.accounts.map((a) => a.key)]);
  const ours = (await sql<{ customer_no: string }>`select customer_no from customers where plant_id = ${plantId} and customer_no <> ''`).map((r) => r.customer_no.trim());
  const busy = (await sql<{ account_key: string }>`select account_key from hash_account_requests where plant_id = ${plantId} and account_key <> '' and state in ('waiting', 'writing')`).map((r) => r.account_key);
  const handed: string[] = [];
  const open: { customerId: string; card: ReturnType<typeof hostCard> }[] = [];
  const set = async (r: Waiting, state: AccountRequestState, key: string, why: string, done: boolean) => {
    await sql`
      update hash_account_requests set state = ${state}, account_key = ${key}, why = ${why.slice(0, 300)}, updated_at = now(),
        done_at = ${done ? new Date().toISOString() : null}::timestamptz
      where plant_id = ${plantId} and customer_id = ${r.customer_id}
    `;
  };
  const link = async (r: Waiting, key: string, why: string) => {
    await set(r, "linked", key, why, true);
    await sql`update customers set customer_no = ${key} where id = ${r.customer_id} and plant_id = ${plantId} and (customer_no = '' or customer_no = ${r.customer_no})`;
  };
  for (const r of rows) {
    try {
      const own = r.customer_no.trim();
      if (own && live.accounts.some((a) => a.key === own)) {
        await link(r, own, "hashAcct.linked.card");
        continue;
      }
      const d = decideAccount({ name: r.name, taxId: r.tax_id, foreign: false }, live.accounts);
      if (d.kind === "link") {
        await link(r, d.key, d.by === "tax" ? "hashAcct.linked.tax" : "hashAcct.linked.name");
        continue;
      }
      if (d.kind === "hold") {
        await set(r, "held", "", d.why, false);
        continue;
      }
      // open: the card's key when nobody has it in Hashavshevet, else the next after the office's sequence
      let key = own && !there.has(own) ? own : "";
      if (!key) {
        const used = [...there, ...ours.filter((k) => k !== own), ...busy.filter((k) => k !== r.account_key), ...handed];
        key = nextAccountKeys(used, 1)?.[0] ?? "";
      }
      if (!key) {
        await set(r, "failed", "", "hashAcct.fail.noKey", false);
        continue;
      }
      await set(r, "writing", key, d.warn, false);
      handed.push(key);
      open.push({ customerId: r.customer_id, card: hostCard(r, key) });
    } catch (e) {
      console.warn("[hash-account] decide failed:", (e as Error).message);
      await set(r, "held", "", "hashAcct.hold.error", false).catch(() => undefined);
    }
  }
  return { status: 200, body: { ok: true, decided: rows.length, open } };
}

/**
 * POST /api/server/hash-account/result { results: [{ customerId, key, outcome, existing?, why? }] } from the ERP module, for rows this
 * plant handed out (state writing with that key): opened → the key on the card, the notes may go (wantHashSync); exists → linked to that
 * account; taken → back to waiting with no key (the next decide gives the next one, MAX_TRIES at most); refused / failed → failed, an
 * incident for the office.
 */
export async function accountResults(sql: Sql, plantId: string, input: Record<string, unknown>) {
  if (!Array.isArray(input.results) || input.results.length > 50) return { status: 400, body: { ok: false, error: "results must be a list" } };
  let recorded = 0;
  let opened = 0;
  for (const raw of input.results) {
    const x = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const customerId = str(x.customerId, 80);
    const key = str(x.key, 15);
    const outcome = str(x.outcome, 20);
    const row = (await sql<{ tries: number; customer_no: string }>`
      select r.tries, c.customer_no from hash_account_requests r join customers c on c.id = r.customer_id
      where r.plant_id = ${plantId} and r.customer_id = ${customerId} and r.state = 'writing' and r.account_key = ${key}
    `)[0];
    if (!row || !key) continue;
    recorded++;
    if (outcome === "opened") {
      opened++;
      await sql`update hash_account_requests set state = 'opened', why = '', done_at = now(), updated_at = now() where plant_id = ${plantId} and customer_id = ${customerId}`;
      await sql`update customers set customer_no = ${key} where id = ${customerId} and plant_id = ${plantId} and customer_no in ('', ${key})`;
      continue;
    }
    if (outcome === "exists") {
      const existing = str(x.existing, 15);
      await sql`update hash_account_requests set state = 'linked', account_key = ${existing}, why = ${str(x.by, 10) === "tax" ? "hashAcct.linked.tax" : "hashAcct.linked.name"}, done_at = now(), updated_at = now() where plant_id = ${plantId} and customer_id = ${customerId}`;
      if (existing) await sql`update customers set customer_no = ${existing} where id = ${customerId} and plant_id = ${plantId} and customer_no in ('', ${key})`;
      continue;
    }
    if (outcome === "taken" && row.tries + 1 < MAX_TRIES) {
      await sql`update hash_account_requests set state = 'waiting', account_key = '', tries = tries + 1, why = '', updated_at = now() where plant_id = ${plantId} and customer_id = ${customerId}`;
      await sql`update customers set customer_no = '' where id = ${customerId} and plant_id = ${plantId} and customer_no = ${key}`;
      await flagAccountsWaiting(plantId);
      continue;
    }
    const why = str(x.why, 300) || outcome || "failed";
    await sql`update hash_account_requests set state = 'failed', tries = tries + 1, why = ${why}, updated_at = now() where plant_id = ${plantId} and customer_id = ${customerId}`;
    await incident({ plantId, area: "hash", kind: "account-open", severity: "high", key: `hash:account-open:${key}`, message: `GOLD FLOW Server לא פתח חשבון לקוח ${key} בחשבשבת: ${why}`.slice(0, 300), detail: { key, outcome }, fixHint: "מסך חשבשבת ← פתיחת חשבונות לקוח: בדקו את הסיבה, ואם צריך פתחו את החשבון בחשבשבת ביד" });
  }
  if (opened) {
    // the notes that waited for these accounts may go now: the 1-hour hold after a failed HESHIN is lifted for them
    // (the key directly, not through hash-sync.server: that one imports this file, and the relay must not reach itself, hash-bell test)
    await (await wakeStore()).set(accountsFailedKey(plantId), null, 60).catch(() => undefined);
    const { wantHashSync } = await import("@/lib/mes/hash-sync-flag");
    await wantHashSync(plantId);
  }
  return { status: 200, body: { ok: true, recorded, opened } };
}
