// קבצים מצורפים של מיילים בשתי צורות — base64 או הפניה ל־Blob (מפרט 04, שלב A): אותו קורא מבין את שתיהן, כשל כתיבה לא מאבד קובץ,
// והסרת הכפילויות של העותקים (partners) לא טוענת את מה שנזרק.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, control, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { deleteMailFileBlobs, loadMailFile, storeMailFile, uniqueMailFiles } from "@/lib/mes/files/mail-file-store.server";
import { mailFile } from "@/lib/mes/api/gmail";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

function memoryStore(opts: { failPut?: boolean } = {}) {
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  const store: BlobStore = {
    put: async (pathname, body, contentType) => {
      if (opts.failPut) throw new Error("blob down");
      objects.set(pathname, { bytes: body, contentType });
      return pathname;
    },
    get: async (pathname) => objects.get(pathname) ?? null,
    remove: async (pathname) => {
      objects.delete(pathname);
    },
  };
  return { store, objects };
}

async function withBlob<T>(store: BlobStore | null, fn: () => Promise<T>): Promise<T> {
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = store ? "test-token" : "";
  if (store) useBlobStore(store);
  try {
    return await fn();
  } finally {
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = before;
  }
}

const bytesOf = (text: string) => Buffer.from(text, "utf8");

test("the old form: a base64 value is decoded; with no Blob configured a new file is stored as base64 and reads back the same", async () => {
  const pdf = bytesOf("%PDF-1.4 old row");
  assert.deepEqual(await loadMailFile(pdf.toString("base64")), pdf);
  await withBlob(null, async () => {
    const stored = await storeMailFile("p-1", "m-1", pdf, "application/pdf");
    assert.equal(stored, pdf.toString("base64"), "no Blob: nothing changes, nothing is lost");
    assert.deepEqual(await loadMailFile(stored), pdf);
  });
});

test("the new form: with Blob the file is stored under plants/<plant>/mail/<message>/ and a reference is written; both forms read through one function", async () => {
  const { store, objects } = memoryStore();
  await withBlob(store, async () => {
    const pdf = bytesOf("%PDF-1.4 new row with some more bytes");
    const ref = await storeMailFile("p-1", "m-1", pdf, "application/pdf");
    assert.match(ref, /^blob:plants\/p-1\/mail\/m-1\/[0-9a-f-]{36}$/);
    assert.equal(objects.size, 1);
    assert.deepEqual(await loadMailFile(ref), pdf);
    assert.deepEqual(await loadMailFile(pdf.toString("base64")), pdf, "an old row still reads");
    // הפניה שהקובץ שלה חסר: null, לא קובץ ריק
    assert.equal(await loadMailFile("blob:plants/p-1/mail/m-1/missing"), null);
    // ניקוי: רק הפניות ל־Blob, base64 מדלגים עליו
    assert.equal(await deleteMailFileBlobs([ref, pdf.toString("base64")]), 1);
    assert.equal(objects.size, 0);
  });
});

test("a Blob write that fails falls back to base64: a file is never lost", async () => {
  const { store, objects } = memoryStore({ failPut: true });
  await withBlob(store, async () => {
    const pdf = bytesOf("%PDF-1.4 blob is down");
    const stored = await storeMailFile("p-1", "m-1", pdf, "application/pdf");
    assert.equal(stored, pdf.toString("base64"));
    assert.equal(objects.size, 0);
    assert.deepEqual(await loadMailFile(stored), pdf);
  });
});

async function seedPlant() {
  const uid = `mf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קבצי מייל" }));
  const box = `box-${uid}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box, p.plantId]);
  const message = async (subject: string) => {
    const id = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, from_address, subject) values ($1, $2, $3, $4, 'a@t.test', $5)`, [id, p.plantId, box, `g-${id}`, subject]);
    return id;
  };
  const file = async (messageId: string, name: string, data: string, size: number) => {
    const id = crypto.randomUUID();
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, $4, 'application/pdf', $5, $6)`, [id, p.plantId, messageId, name, size, data]);
    return id;
  };
  return { plantId: p.plantId, owner: uid, message, file };
}

/** מה שהקוד הישן עשה: כל הקבצים של כל העותקים, ואז הסרת כפילויות לפי שם:גודל בסדר (הודעה, שם) */
async function oldWay(messageIds: string[]) {
  const sql = await getSql();
  const rows = await sql<{ name: string; mime: string; size: number; data: string }>`select name, mime, size, data from mail_files where message_id = any(${messageIds}) order by message_id, name`;
  const seen = new Set<string>();
  return rows.filter((f) => (seen.has(`${f.name}:${f.size}`) ? false : (seen.add(`${f.name}:${f.size}`), true))).map((f) => ({ name: f.name, size: Number(f.size), content: Buffer.from(f.data, "base64") }));
}

test("copies of one mail: the same files as before without duplicates, in the same order, loading the content only of the files that stay (base64 and Blob rows mixed)", async () => {
  const { store } = memoryStore();
  await withBlob(store, async () => {
    const p = await seedPlant();
    const a = await p.message("העתק א");
    const b = await p.message("העתק ב");
    const c = await p.message("העתק ג");
    const order = bytesOf("%PDF order 5335");
    const logo = bytesOf("PNG logo");
    const extra = bytesOf("%PDF extra only in the third copy");
    // אותו קובץ בשלושה עותקים (גם כ־base64 וגם כהפניה: הכפילות לא תלויה בצורה), ועוד קובץ בעותק האחרון
    await p.file(a, "הזמנה 5335.pdf", order.toString("base64"), order.length);
    await p.file(b, "הזמנה 5335.pdf", order.toString("base64"), order.length);
    await p.file(c, "הזמנה 5335.pdf", await storeMailFile(p.plantId, c, order, "application/pdf"), order.length);
    await p.file(a, "logo.png", logo.toString("base64"), logo.length);
    await p.file(c, "נספח.pdf", await storeMailFile(p.plantId, c, extra, "application/pdf"), extra.length);

    const ids = [a, b, c];
    const expected = await oldWay(ids.filter((id) => id !== c)); // c has a blob row: the old code could not read it, compare the base64-only copies
    const rowsSeen: string[] = [];
    control.onRows = (text: string, rows: Record<string, unknown>[]) => {
      if (/from mail_files/.test(text)) rowsSeen.push(`${text.includes("data") ? "data" : "meta"}:${rows.length}`);
    };
    let got;
    try {
      got = await uniqueMailFiles(await getSql(), ids);
    } finally {
      control.onRows = undefined;
    }
    assert.deepEqual(got.map((f) => f.name).sort(), ["logo.png", "הזמנה 5335.pdf", "נספח.pdf"].sort(), "three unique files from five rows");
    for (const e of expected) {
      const f = got.find((x) => x.name === e.name)!;
      assert.equal(f.size, e.size);
      assert.deepEqual(f.content, e.content, e.name);
    }
    assert.deepEqual(got.find((f) => f.name === "נספח.pdf")!.content, extra, "a Blob row is loaded through the adapter");
    // השאילתה השנייה (עם data) החזירה רק את הייחודיים: 3, ולא 5
    assert.ok(rowsSeen.includes("data:3"), `the content query returned only the unique rows: ${rowsSeen.join(", ")}`);
    assert.equal(rowsSeen.some((r) => r === "data:5"), false);
  });
});

test("the screen's download keeps returning base64 for both forms of a row, and says so when a Blob object is missing", async () => {
  const { store } = memoryStore();
  await withBlob(store, async () => {
    const p = await seedPlant();
    asUser(p.owner);
    const m = await p.message("קובץ למסך");
    const pdf = bytesOf("%PDF-1.4 for the screen");
    const old = await p.file(m, "a.pdf", pdf.toString("base64"), pdf.length);
    const blob = await p.file(m, "b.pdf", await storeMailFile(p.plantId, m, pdf, "application/pdf"), pdf.length);
    const gone = await p.file(m, "c.pdf", "blob:plants/x/mail/y/none", 10);
    for (const id of [old, blob]) {
      const r = must(await mailFile(id as never));
      assert.equal(r.data, pdf.toString("base64"));
      assert.equal(r.mime, "application/pdf");
    }
    const missing = (await mailFile(gone as never)) as R<unknown>;
    assert.equal(missing.ok, false);
    assert.match((missing as { error: string }).error, /לא נמצא באחסון/);
  });
});

// P0 22.11: a .server module imported at the top of a file the browser bundle reaches fails `npm run build` (TanStack import protection).
// The api files that hold server functions import the adapter inside the handler.
test("mail-file-store.server is imported statically only by .server.ts files", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) files.push(path);
    }
  };
  walk("src");
  const offenders = files.filter((f) => !f.endsWith(".server.ts") && /^import [^\n]*mail-file-store\.server/m.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, [], `top-level import breaks npm run build: ${offenders.join(", ")}`);
});
