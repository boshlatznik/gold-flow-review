// הקובץ הפרטי מה־Blob (/api/files): מי רשאי לקרוא מה (אבטחה), וכותרות שלא מאפשרות להריץ קובץ שהועלה. הלוגיקה ב־files/serve.server.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readStored, removeStored, useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { dieNest, dieRoles } from "@/lib/mes/die-layout-api";
import { decodeSafePath, isSafePathname } from "@/lib/mes/files/safe-path";
import { sniffFileType } from "@/lib/mes/files/file-type";
import { serveFile } from "@/lib/mes/files/serve.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n", "utf8");
const objects = new Map<string, { bytes: Buffer; contentType: string }>();
/** כל הקריאות לחנות, כמו שהן הגיעו אליה (המחרוזת הגולמית) */
const calls: string[] = [];
/**
 * חנות שמנרמלת כמו @vercel/blob האמיתי: get() מחבר את הנתיב ל־URL ו־fetch מנרמל (לוכסן הפוך הופך ל־/, %2e הופך ל־., קטעי .. נבלעים). לא התאמה מדויקת של מחרוזת.
 * זה מה שאיפשר לבקשה אחת לעבור את בדיקת ההרשאה על נתיב אחד ולקרוא קובץ מנתיב אחר.
 */
const normalise = (p: string) => decodeURIComponent(new URL(`https://blob.example/${p}`).pathname.slice(1));
const store: BlobStore = {
  put: async (p, body, contentType) => (objects.set(p, { bytes: body, contentType }), p),
  get: async (p) => {
    calls.push(p);
    return objects.get(normalise(p)) ?? null;
  },
  remove: async (p) => {
    calls.push(`remove:${p}`);
    objects.delete(normalise(p));
  },
};
useBlobStore(store);

async function plant(name: string) {
  const uid = `fa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: `מפעל ${name}` }));
  return { uid, plantId: p.plantId };
}
const get = (path: string, userId: string | null) => serveFile(path, { userId: async () => { if (!userId) throw new Error("no session"); return userId; } });
const put = (path: string, bytes: Buffer, contentType: string) => objects.set(path, { bytes, contentType });

test("anonymous: 401; another plant: 404; same-plant manager: 200 with the hardening headers", async () => {
  const a = await plant("א");
  const b = await plant("ב");
  put(`plants/${a.plantId}/mail/m1/x`, PDF, "application/pdf");
  assert.equal((await get(`plants/${a.plantId}/mail/m1/x`, null)).status, 401);
  assert.equal((await get(`plants/${a.plantId}/mail/m1/x`, b.uid)).status, 404, "another plant sees nothing");
  const ok = await get(`plants/${a.plantId}/mail/m1/x`, a.uid);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.equal(ok.headers.get("content-security-policy"), null, "no sandbox on an allowlisted file: it would break Chrome's PDF viewer");
  assert.match(ok.headers.get("content-disposition") ?? "", /^inline/);
  assert.equal(ok.headers.get("content-type"), "application/pdf");
});

test("an image or PDF is shown inline only when the BYTES say so; HTML, SVG or a lie about the type is a download with no runnable type", async () => {
  const a = await plant("ג");
  put(`plants/${a.plantId}/materials/p.png`, PNG, "image/png");
  put(`plants/${a.plantId}/materials/lie.png`, Buffer.from("<html><script>alert(1)</script>", "utf8"), "image/png");
  put(`plants/${a.plantId}/materials/x.svg`, Buffer.from("<svg onload='alert(1)'/>", "utf8"), "image/svg+xml");
  put(`plants/${a.plantId}/mail/m/h.html`, Buffer.from("<script>1</script>", "utf8"), "text/html");
  const png = await get(`plants/${a.plantId}/materials/p.png`, a.uid);
  assert.deepEqual([png.headers.get("content-type"), /^inline/.test(png.headers.get("content-disposition") ?? ""), png.headers.get("content-security-policy"), png.headers.get("x-content-type-options")], ["image/png", true, null, "nosniff"]);
  for (const path of [`materials/lie.png`, `materials/x.svg`, `mail/m/h.html`]) {
    const r = await get(`plants/${a.plantId}/${path}`, a.uid);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "application/octet-stream", path);
    assert.match(r.headers.get("content-disposition") ?? "", /^attachment/, path);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.match(r.headers.get("content-security-policy") ?? "", /^sandbox/, `${path}: everything that is not an allowlisted type is sandboxed`);
  }
  // SVG שהשרת עצמו מייצר (תוכנית שטאנץ) מוצג כתמונה
  put(`plants/${a.plantId}/die-layouts/l.svg`, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>", "utf8"), "image/svg+xml");
  assert.equal((await get(`plants/${a.plantId}/die-layouts/l.svg`, a.uid)).headers.get("content-type"), "image/svg+xml");
});

test("a supplier account (of the plant) reads only the signed note of its own delivery; mail, other suppliers' notes and everything else are denied", async () => {
  const a = await plant("ד");
  const mine = crypto.randomUUID();
  const theirs = crypto.randomUUID();
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק א', 'supplier'), ($3, $2, 'ספק ב', 'supplier')`, [mine, a.plantId, theirs]);
  const sup = `fs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ספק', $2, true)`, [sup, `${sup}@x.test`]);
  await raw(`insert into members (user_id, plant_id, role, display_name, partner_id) values ($1, $2, 'operator', 'ספק', $3)`, [sup, a.plantId, mine]);
  const own = crypto.randomUUID();
  const other = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, partner_id, created_by_name) values ($1, $2, 'D1', 'לקוח', 'shipped', $3, 'x'), ($4, $2, 'D2', 'לקוח', 'shipped', $5, 'x')`, [own, a.plantId, mine, other, theirs]);
  put(`plants/${a.plantId}/pod/${own}/u1`, PNG, "image/png");
  put(`plants/${a.plantId}/pod/${other}/u2`, PNG, "image/png");
  put(`plants/${a.plantId}/mail/m1/x`, PDF, "application/pdf");
  put(`plants/${a.plantId}/materials/m.png`, PNG, "image/png");
  assert.equal((await get(`plants/${a.plantId}/pod/${own}/u1`, sup)).status, 200, "its own delivery");
  for (const path of [`pod/${other}/u2`, `mail/m1/x`, `materials/m.png`, `pod/${own}`]) {
    assert.equal((await get(`plants/${a.plantId}/${path}`, sup)).status, 404, path);
  }
  // המנהל של המפעל כן רואה את כולם
  for (const path of [`pod/${own}/u1`, `pod/${other}/u2`, `mail/m1/x`]) assert.equal((await get(`plants/${a.plantId}/${path}`, a.uid)).status, 200, path);
});

test("a floor worker sees the plant's pictures but not mail, signed notes or money documents; a sales agent the same", async () => {
  const a = await plant("ה");
  must(await api.createOperator({ name: "עובד קבצים", username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${a.plantId}-pack`] } as never));
  const worker = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'עובד קבצים' and m.plant_id = $1`, [a.plantId]))[0] as any).user_id as string;
  put(`plants/${a.plantId}/materials/m.png`, PNG, "image/png");
  for (const f of ["mail", "pod", "purchase-invoices", "purchase-receipts", "paper", "agent-quotes", "agent-requests", "driver"]) put(`plants/${a.plantId}/${f}/z/f`, PDF, "application/pdf");
  assert.equal((await get(`plants/${a.plantId}/materials/m.png`, worker)).status, 200);
  for (const f of ["mail", "pod", "purchase-invoices", "purchase-receipts", "paper", "agent-quotes", "agent-requests", "driver"]) assert.equal((await get(`plants/${a.plantId}/${f}/z/f`, worker)).status, 404, f);
  await raw(`update members set sales_agent = true where user_id = $1`, [a.uid]);
  assert.equal((await get(`plants/${a.plantId}/mail/z/f`, a.uid)).status, 404, "a sales agent is not staff for files");
  assert.equal((await get(`plants/${a.plantId}/materials/m.png`, a.uid)).status, 200);
});

test("file types by their bytes: PNG, JPEG, WEBP, HEIC and PDF only", () => {
  const t = (hex: string) => sniffFileType(Buffer.from(hex, "hex"))?.mime ?? null;
  assert.equal(t("89504e470d0a1a0a00"), "image/png");
  assert.equal(t("ffd8ffe000104a46"), "image/jpeg");
  assert.equal(t("52494646000000005745425056503820"), "image/webp");
  assert.equal(t("000000186674797068656963"), "image/heic");
  assert.equal(sniffFileType(Buffer.from("%PDF-1.7"))?.mime, "application/pdf");
  for (const bad of ["<svg xmlns='http://www.w3.org/2000/svg'/>", "<html>", "GIF89a", "MZ\x90"]) assert.equal(sniffFileType(Buffer.from(bad)), null, bad);
});

test("path traversal: a logged-in user of plant A cannot reach plant B's files with %5C, %2e%2e, double encoding, %2f, literal dots or control characters; the store never sees a normalising path", async () => {
  const a = await plant("ו");
  const b = await plant("ז");
  put(`plants/${b.plantId}/mail/m1/x`, PDF, "application/pdf");
  put(`plants/${a.plantId}/mail/m1/x`, PDF, "application/pdf");
  const B = b.plantId;
  // הוכחה שהחנות המדומה מנרמלת כמו האמיתית: הנתיב המסוכן קורא את הקובץ של מפעל B
  const evil = `plants/${a.plantId}/x\\..\\..\\${B}\\mail\\m1\\x`;
  assert.deepEqual((await store.get(evil))?.bytes, PDF, "the fake store resolves the backslash path to plant B's file, like the real one");
  calls.length = 0;
  const bypasses = [
    `plants/${a.plantId}/x%5C..%5C..%5C${B}%5Cmail%5Cm1%5Cx`, // הדוגמה מהסקירה: לוכסן הפוך מקודד
    `plants/${a.plantId}/x\\..\\..\\${B}\\mail\\m1\\x`, // לוכסן הפוך גולמי
    `plants/${a.plantId}/%2e%2e/%2e%2e/${B}/mail/m1/x`,
    `plants/${a.plantId}/%2E%2E/${B}/mail/m1/x`,
    `plants/${a.plantId}/%252e%252e/%252e%252e/${B}/mail/m1/x`, // קידוד כפול
    `plants/${a.plantId}/..%2f..%2f${B}/mail/m1/x`, // %2f בתוך קטע
    `plants/${a.plantId}/x/../../${B}/mail/m1/x`,
    `plants/${a.plantId}/./mail/m1/x`,
    `plants/${a.plantId}/mail/m1/x?y=1`,
    `plants/${a.plantId}/mail/m1/x%3Fy`,
    `plants/${a.plantId}/mail/m1/x%23y`,
    `plants/${a.plantId}/mail/m1/x%00`,
    `plants/${a.plantId}/mail/m1/x%0a`,
    `plants/${a.plantId}/mail/m1/x%25`,
    `plants/${a.plantId}//mail/m1/x`,
  ];
  for (const path of bypasses) {
    const r = await get(path, a.uid);
    assert.ok(r.status === 400 || r.status === 404, `${path} → ${r.status}`);
    assert.notEqual(r.status, 200, path);
  }
  assert.deepEqual(calls, [], "none of them reached the store");
  // הנתיב התקין עדיין עובד
  assert.equal((await get(`plants/${a.plantId}/mail/m1/x`, a.uid)).status, 200);
  assert.equal(calls.length, 1);
  // שכבה שנייה: גם מי שקורא ישירות לחנות (readStored / removeStored) לא עובר
  calls.length = 0;
  assert.equal(await readStored(`blob:plants/${a.plantId}/x\\..\\..\\${B}\\mail\\m1\\x`), null);
  assert.equal(await readStored(`blob:plants/${a.plantId}/%2e%2e/${B}/mail/m1/x`), null);
  assert.equal(await removeStored([`blob:plants/${a.plantId}/x\\..\\..\\${B}\\mail\\m1\\x`]), 0);
  assert.deepEqual(calls, [], "the second layer stopped them before the store");
  assert.ok(objects.has(`plants/${B}/mail/m1/x`), "plant B's file is still there");
  assert.deepEqual((await readStored(`blob:plants/${a.plantId}/mail/m1/x`))?.bytes, PDF);
  // הבדיקות עצמן
  for (const ok of ["plants/p1/mail/m1/abc", "plants/p1/pod/d-1/0a1b-2c.png"]) assert.equal(isSafePathname(ok), true, ok);
  for (const bad of ["", "/plants/p1/x", "plants/p1/../x", "plants/p1/./x", "plants/p1\\x", "plants/p1/x%2e", "plants/p1/a?b", "plants/p1/a#b", "plants/p1//x", "plants/p1/a\u0001"]) assert.equal(isSafePathname(bad), false, JSON.stringify(bad));
  assert.equal(decodeSafePath("plants/p1/mail/m1/x"), "plants/p1/mail/m1/x");
  assert.equal(decodeSafePath("plants/p1/..%2f"), null);
  assert.equal(decodeSafePath("plants/p1/%E0%A4%A"), null, "a broken encoding");
});

test("die layout tools: a reference to another plant's Blob file from the browser (dieRoles, dieNest) is refused before anything is read; the plant's own reference is still read", async () => {
  const a = await plant("ח");
  const b = await plant("ט");
  put(`plants/${b.plantId}/die-layouts/secret.pdf`, PDF, "application/pdf");
  calls.length = 0;
  asUser(a.uid);
  const foreign = `blob:plants/${b.plantId}/die-layouts/secret.pdf`;
  const roles = await dieRoles({ ref: foreign, name: "x.pdf", roles: {} } as never);
  assert.equal(roles.ok, false);
  assert.match((roles as { error: string }).error, /לא נמצא/);
  const gen = await dieNest({ ref: foreign, name: "x.pdf", from: "file", settings: { sheetW: 700, sheetH: 1000 } } as never);
  assert.equal(gen.ok, false);
  assert.doesNotMatch((gen as { error: string }).error ?? "", /^$/);
  assert.deepEqual(calls, [], "the foreign file was never fetched");
  // הקובץ של המפעל עצמו נקרא (גם אם התוכן לא PDF של סכין תקין: מגיעים עד הקריאה)
  put(`plants/${a.plantId}/die-layouts/own.pdf`, PDF, "application/pdf");
  await dieRoles({ ref: `blob:plants/${a.plantId}/die-layouts/own.pdf`, name: "x.pdf", roles: {} } as never);
  assert.ok(calls.includes(`plants/${a.plantId}/die-layouts/own.pdf`), "its own file was fetched");
});

test("a signed-in sales agent reads only the quote files of links that belong to them; other agents' quotes, requests and the rest of the sensitive folders stay closed", async () => {
  const a = await plant("י");
  const mkAgent = async () => {
    const id = `ag-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [id, `${id}@x.test`]);
    await raw(`insert into members (user_id, plant_id, role, roles, display_name, sales_agent) values ($1, $2, 'manager', 'sales', 'סוכן', true)`, [id, a.plantId]);
    return id;
  };
  const mine = await mkAgent();
  const other = await mkAgent();
  const mkQuote = async (agent: string) => {
    const link = crypto.randomUUID();
    await raw(`insert into agent_links (id, plant_id, token_hash, name, member_user_id) values ($1, $2, $3, 'קישור', $4)`, [link, a.plantId, crypto.randomUUID(), agent]);
    const path = `plants/${a.plantId}/agent-quotes/${crypto.randomUUID()}.pdf`;
    put(path, PDF, "application/pdf");
    await raw(`insert into agent_quotes (quote_id, plant_id, link_id, quote_no, share_pdf) values ($1, $2, $3, 'Q1', $4)`, [crypto.randomUUID(), a.plantId, link, `blob:${path}`]);
    return path;
  };
  const myQuote = await mkQuote(mine);
  const theirQuote = await mkQuote(other);
  put(`plants/${a.plantId}/agent-requests/r/photo.png`, PNG, "image/png");
  put(`plants/${a.plantId}/mail/m/x`, PDF, "application/pdf");
  put(`plants/${a.plantId}/materials/m.png`, PNG, "image/png");
  assert.equal((await get(myQuote, mine)).status, 200, "its own quote");
  assert.equal((await get(theirQuote, mine)).status, 404, "another agent's quote");
  assert.equal((await get(`plants/${a.plantId}/agent-requests/r/photo.png`, mine)).status, 404);
  assert.equal((await get(`plants/${a.plantId}/mail/m/x`, mine)).status, 404);
  assert.equal((await get(`plants/${a.plantId}/materials/m.png`, mine)).status, 200, "the non-sensitive folders as before");
  assert.equal((await get(myQuote, other)).status, 404);
  assert.equal((await get(theirQuote, a.uid)).status, 200, "the plant's manager reads all");
  // חבר שאינו סוכן (עובד רצפה, ומנהל שאינו מסומן כסוכן אבל הקישור משויך לעובד): עובד נדחה גם על קישור שמשויך אליו
  const worker = `wk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@x.test`]);
  await raw(`insert into members (user_id, plant_id, role, display_name) values ($1, $2, 'operator', 'עובד')`, [worker, a.plantId]);
  const workerLink = crypto.randomUUID();
  await raw(`insert into agent_links (id, plant_id, token_hash, name, member_user_id) values ($1, $2, $3, 'קישור', $4)`, [workerLink, a.plantId, crypto.randomUUID(), worker]);
  const workerQuotePath = `plants/${a.plantId}/agent-quotes/${crypto.randomUUID()}.pdf`;
  put(workerQuotePath, PDF, "application/pdf");
  await raw(`insert into agent_quotes (quote_id, plant_id, link_id, quote_no, share_pdf) values ($1, $2, $3, 'Q2', $4)`, [crypto.randomUUID(), a.plantId, workerLink, `blob:${workerQuotePath}`]);
  assert.equal((await get(workerQuotePath, worker)).status, 404, "a member who is not a sales agent is denied, even for a link recorded on them");
  // לא מחובר 401, מפעל אחר 404
  assert.equal((await get(myQuote, null)).status, 401);
  const b = await plant("כ");
  assert.equal((await get(myQuote, b.uid)).status, 404);
});
