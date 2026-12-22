// שפת העובד ממסך הכניסה (בעלים 1.11.2026: "בחירת השפה וכניסה ראשונית תגדיר לעובד (לפי ה USER) את שפת הממשק").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("the language at sign-in is saved per user: the first login sets it, a language already set stays unless the worker picks another", async () => {
  const uid = `ll-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "עובד", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שפות" }));
  const stored = async () => ((await raw(`select lang from members where user_id = $1`, [uid]))[0] as { lang: string }).lang;
  assert.equal(await stored(), "he", "default");

  // כניסה ראשונה: המסך היה בתאית
  must(await api.setLoginLang({ lang: "th", picked: false }));
  assert.equal(await stored(), "th");
  // נכנס שוב ממכשיר שזוכר שפה אחרת, בלי לבחור: נשאר בשלו
  must(await api.setLoginLang({ lang: "en", picked: false }));
  assert.equal(await stored(), "th");
  // בחר עכשיו שפה אחרת: הבחירה גוברת
  must(await api.setLoginLang({ lang: "hi", picked: true }));
  assert.equal(await stored(), "hi");
  // חזרה לעברית בבחירה
  must(await api.setLoginLang({ lang: "he", picked: true }));
  assert.equal(await stored(), "he");

  const bad = (await api.setLoginLang({ lang: "xx", picked: true })) as { ok: false; error: string };
  assert.equal(bad.ok, false);
  assert.equal(await stored(), "he");
});

test("the worker's language books have every key, and sign-in and the worker home are not left in Hebrew", async () => {
  const { he } = await import("@/lib/i18n/he");
  const { en } = await import("@/lib/i18n/en");
  const { th } = await import("@/lib/i18n/th");
  const { hi } = await import("@/lib/i18n/hi");
  const HEB = /[֐-׿]/;
  for (const [name, book] of [["en", en], ["th", th], ["hi", hi]] as const) {
    const missing = Object.keys(he).filter((k) => !(k in book.ui));
    assert.deepEqual(missing, [], `${name}: missing keys`);
    const hebrew = Object.keys(he).filter((k) => /^(login|home|tablet|ss|tr|rem|sp|ti|deny|phone|mv)\./.test(k) && HEB.test(book.ui[k as keyof typeof he]));
    assert.deepEqual(hebrew, [], `${name}: still in Hebrew`);
  }
});
