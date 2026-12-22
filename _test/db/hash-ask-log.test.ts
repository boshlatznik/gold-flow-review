// יומן הבקשות החופשיות (בעלים 1.11.2026: "תבדוק את כל הבקשות ותלמד"): הנוסח לא נשמר בשום מקום, ולא היה על מה לעבור.
// כל בקשה נרשמת עם המסלול, הזמנים ומה קרה; הבעלים בלבד קורא; תקלה ביומן לא מפילה בקשה.
// וגם: לקוח נמצא קודם ברשימה מחשבשבת, בלי סיבוב לסוכן, ולקוח אחד הוא בחירה אחת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pickCustomer, type HashIntent } from "@/lib/mes/rules/hash-intent";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const intent = (o: Partial<HashIntent>): HashIntent => ({ report: "unclear", group: null, from: null, to: null, customer: null, item: null, query: null, tab: null, explanation: "", ...o });

test("one customer is one choice, however many times it was found", () => {
  const a = { key: "71001", name: "קרמיקה הצפון", city: "" };
  const b = { key: "71002", name: "קרמיקה הדרום", city: "" };
  assert.deepEqual(pickCustomer("קרמיקה", [a, { ...a }]), { key: "71001" });
  assert.deepEqual(pickCustomer("קרמיקה", [a, { ...a }, b]), { choices: [a, b] });
});

test("the request log: every request with its path, times and what happened; only the owner reads it", async () => {
  const { useHashStore, saveNames } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `al-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל יומן בקשות" }));
  await saveNames(p.plantId, 0, [
    { key: "71128", name: "קרמיקה יפו", city: "" },
    { key: "71615", name: "מעדני הצפון", city: "" },
  ]);
  let next: HashIntent | Error = intent({});
  ai.useIntentAsk(async (_text, _today, times) => {
    if (times) {
      times.gatewayMs = 40;
      times.backupMs = 1200;
    }
    if (next instanceof Error) throw next;
    return next;
  });
  const last = async () => must(await api.hashAskLog())[0]!;
  try {
    // rules on the server, with the words as said
    must(await api.hashInterpret({ text: "כל תעודות המשלוח של החודש" }));
    let row = await last();
    assert.equal(row.text, "כל תעודות המשלוח של החודש");
    assert.deepEqual([row.via, row.outcome, row.source, row.who], ["rules", "open", "typed", "בעלים"]);
    assert.match(row.detail, /תעודות משלוח/);
    assert.equal(row.aiMs, null);

    // spoken
    must(await api.hashInterpret({ text: "מי בפיגור", source: "spoken" }));
    assert.equal((await last()).source, "spoken");

    // a fixed message, no AI
    must(await api.hashInterpret({ text: "תשלח לי את החשבונית במייל" }));
    row = await last();
    assert.deepEqual([row.via, row.outcome], ["refused", "message"]);
    assert.ok(row.detail.length > 0, "what the user was told");

    // the AI, with each provider's time
    next = intent({ report: "docs", group: "notes", from: "2026-10-01", to: "2026-10-31", explanation: "תעודות" });
    must(await api.hashInterpret({ text: "חשבוניות ומשלוחים של אוקטובר 2026" }));
    row = await last();
    assert.deepEqual([row.via, row.outcome, row.gatewayMs, row.backupMs], ["ai", "open", 40, 1200]);
    assert.ok(row.aiMs !== null && row.aiMs >= 0);

    // the same shape again: learned, no AI
    next = new Error("not to be asked");
    must(await api.hashInterpret({ text: "חשבוניות ומשלוחים של ספטמבר 2026" }));
    assert.equal((await last()).via, "template");

    // the AI failed and the rules have nothing: an error row, and the user gets the message
    const failed = await api.hashInterpret({ text: "חשבוניות ומשלוחים ביחד" });
    assert.equal(failed.ok, false);
    row = await last();
    assert.deepEqual([row.via, row.outcome, row.detail], ["no-ai", "error", "not to be asked"]);

    // answered in the browser: one row, and an example on the screen is not a request
    must(await api.hashLogAsk({ text: "מי בפיגור", source: "typed", outcome: "open", detail: "חובות" }));
    row = await last();
    assert.deepEqual([row.via, row.outcome, row.detail, row.ms], ["browser", "open", "חובות", 0]);
    const before = must(await api.hashAskLog()).length;
    must(await api.hashLogAsk({ text: "מי בפיגור", source: "example", outcome: "open", detail: "חובות" }));
    must(await api.hashInterpret({ text: "כל תעודות המשלוח של החודש", source: "example" }));
    assert.equal(must(await api.hashAskLog()).length, before, "examples aren't logged");

    // the log is the plant's, and only the owner reads it
    const sales = `al-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [sales, "מנהל", `${sales}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהל', 'manager', 'admin')`, [sales, p.plantId]);
    asUser(sales);
    assert.deepEqual(must(await api.hashAskLog()), []);
    asUser(uid);

    // a broken log doesn't break a request
    await raw(`alter table hash_ask_log rename to hash_ask_log_off`);
    try {
      const silent = console.error;
      console.error = () => undefined;
      try {
        assert.equal(must(await api.hashInterpret({ text: "כל תעודות המשלוח של החודש" })).kind, "open");
      } finally {
        console.error = silent;
      }
    } finally {
      await raw(`alter table hash_ask_log_off rename to hash_ask_log`);
    }
  } finally {
    ai.useIntentAsk(null);
  }
});

test("a customer the words didn't reach is found on the Hashavshevet list, with no round to the server", async () => {
  const { useHashStore, saveNames } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `al-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל רשימה" }));
  // on the list only, not in the customers table; no agent answers here, so a round to it would fail after 20 seconds
  await saveNames(p.plantId, 0, [{ key: "71777", name: "טרמינל ארזים בע\"מ", city: "לוד" }]);
  ai.useIntentAsk(async () => intent({ report: "customer", tab: "debt", customer: "טרמינ" }));
  try {
    const started = Date.now();
    const r = must(await api.hashInterpret({ text: "מה מצב החוב של טרמינ" }));
    assert.equal(r.kind, "open");
    assert.equal((r as { target: Record<string, string> }).target.key, "71777");
    assert.ok(Date.now() - started < 5000, "no round to the server");
  } finally {
    ai.useIntentAsk(null);
  }
});
