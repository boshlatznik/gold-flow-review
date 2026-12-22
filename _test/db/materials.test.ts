// חומרי עזר לתחנה: העובד בתחנה מבקש (שם, צילום, כמות) — מייל ל־office@ ול־tom@ עם הצילום, החומר נכנס לרשימה של התחנה,
// וההיסטוריה מראה "נשלח". בקשה חוזרת — בוחרים מהרשימה ומשנים רק כמות. מייל שלא יצא — לא נרשם כנשלח, ושולחים שוב.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// JPEG זעיר (רק הכותרת — מספיק לצרופה)
const PHOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]).toString("base64")}`;

test("station materials: a worker at the die station asks for a new material with a photo → mail to office@ and tom@ with the photo, the material joins the station list, history shows sent; a repeat picks from the list; a failed mail is not marked sent and can be resent; another station has its own list", async () => {
  const uid = `mt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`,
    [uid, "מנהל", `${uid}@t.test`],
  );
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חומרים" }));
  // the plant's recipients for material requests (plant_profile, migration 0351): before, the code sent every plant's requests here
  await raw(`insert into plant_profile (plant_id, recipients) values ($1, $2::jsonb)`, [p.plantId, JSON.stringify({ materials: ["user18@example.com", "user3@example.com"] })]);
  const worker = async (name: string, machine: string) => {
    asUser(uid);
    must(
      await api.createOperator({
        name,
        username: `${name}${crypto.randomUUID().slice(0, 4)}`,
        password: "12345678",
        role: "operator",
        machineIds: [`${p.plantId}-${machine}`],
      }),
    );
    return (
      (
        await raw(
          `select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`,
          [name, p.plantId],
        )
      )[0] as any
    ).user_id as string;
  };
  const yossi = await worker("יוסי", "bobst");
  const printer = await worker("דפס", "kba");
  const sent: { mail?: OutMail }[] = [];
  let failing = false;
  await fakeGmailOut(p.plantId, sent, { fail: () => failing });
  try {
    asUser(yossi);
    // חומר חדש בלי צילום — לא
    assert.equal(
      (
        await api.requestMaterial({
          centerId: "die",
          materialId: "",
          name: "סרט הדבקה",
          photo: "",
          qty: 6,
        })
      ).ok,
      false,
      "a new material needs a photo",
    );
    assert.equal(
      (
        await api.requestMaterial({
          centerId: "die",
          materialId: "",
          name: "סרט הדבקה",
          photo: PHOTO,
          qty: 0,
        })
      ).ok,
      false,
      "a quantity is required",
    );

    const first = must(
      await api.requestMaterial({
        centerId: "die",
        materialId: "",
        name: "סרט הדבקה דו־צדדי 25 מ״מ",
        photo: PHOTO,
        qty: 6,
      }),
    );
    assert.equal(first.sent, true);
    assert.ok(first.sentAt, "recorded when it was sent");
    assert.equal(sent.length, 1);
    const mail = sent[0]!.mail!;
    assert.deepEqual(
      mail.to,
      ["user18@example.com", "user3@example.com"],
      "to both recipients",
    );
    assert.match(mail.subject, /שטאנץ/);
    for (const part of [
      "תחנה: שטאנץ",
      "חומר: סרט הדבקה דו־צדדי 25 מ״מ",
      "כמות: 6",
      "ביקש: יוסי",
    ])
      assert.ok(mail.text.includes(part), `the mail has "${part}"`);
    assert.equal(mail.attachments?.length, 1, "the photo is attached");
    assert.equal(mail.attachments![0]!.contentType, "image/jpeg");
    assert.ok(mail.attachments![0]!.filename.endsWith(".jpg"));
    assert.equal(
      first.view.materials.length,
      1,
      "the new material joined the station list",
    );
    assert.equal(first.view.materials[0]!.photo, PHOTO);
    assert.equal(first.view.history[0]!.by, "יוסי");
    assert.equal(first.view.history[0]!.qty, 6);
    assert.ok(first.view.history[0]!.sentAt);

    // בקשה חוזרת: מהרשימה — רק כמות; הצילום מהפעם הראשונה מצורף שוב
    const materialId = first.view.materials[0]!.id;
    const again = must(
      await api.requestMaterial({
        centerId: "die",
        materialId,
        name: "",
        photo: "",
        qty: 10,
      }),
    );
    assert.equal(again.sent, true);
    assert.equal(sent.length, 2);
    assert.match(sent[1]!.mail!.text, /כמות: 10/);
    assert.equal(
      sent[1]!.mail!.attachments?.length,
      1,
      "the first photo is reused",
    );
    assert.equal(
      again.view.materials.length,
      1,
      "still one material in the list",
    );
    assert.equal(again.view.materials[0]!.lastQty, 10);
    assert.deepEqual(
      again.view.history.map((h) => h.qty),
      [10, 6],
      "history, newest first",
    );
    // אותו שם שוב (בלי לבחור מהרשימה) — אותו חומר, בלי כפילות
    must(
      await api.requestMaterial({
        centerId: "die",
        materialId: "",
        name: "סרט הדבקה דו־צדדי 25 מ״מ",
        photo: "",
        qty: 2,
      }),
    );
    assert.equal(must(await api.listMaterials("die")).materials.length, 1);

    // המייל לא יצא — לא נרשם "נשלח"; שליחה חוזרת
    failing = true;
    const failed = must(
      await api.requestMaterial({
        centerId: "die",
        materialId,
        name: "",
        photo: "",
        qty: 4,
      }),
    );
    assert.equal(failed.sent, false);
    assert.ok(failed.error);
    const row = failed.view.history[0]!;
    assert.equal(row.sentAt, "", "not recorded as sent");
    assert.ok(row.error);
    failing = false;
    const resent = must(await api.resendMaterial(row.id));
    assert.equal(resent.sent, true);
    assert.ok(resent.view.history[0]!.sentAt);
    assert.equal(resent.view.history[0]!.error, "");
    assert.equal(
      (await api.resendMaterial(row.id)).ok,
      false,
      "a sent request is not sent twice",
    );

    // הדפס — לא מבקש לתחנת השטאנץ; לתחנה שלו רשימה נפרדת
    asUser(printer);
    assert.equal(
      (await api.listMaterials("die")).ok,
      false,
      "only workers at the station",
    );
    assert.equal(
      must(await api.listMaterials("print")).materials.length,
      0,
      "each station has its own list",
    );
    must(
      await api.requestMaterial({
        centerId: "print",
        materialId: "",
        name: "סרט הדבקה דו־צדדי 25 מ״מ",
        photo: PHOTO,
        qty: 1,
      }),
    );
    assert.equal(must(await api.listMaterials("print")).materials.length, 1);
    // המנהל — כל תחנה
    asUser(uid);
    assert.equal(must(await api.listMaterials("die")).history.length, 4);
  } finally {
    resetGmailOut();
  }
});

test("material photos go to the private Blob: the DB keeps a blob: reference (not base64), the screen gets /api/files/…, the mail still attaches the photo, an old base64 photo moves on first read, and only a signed-in user of the same plant can open the file", async () => {
  const { useBlobStore } = await import("@/lib/mes/files/blob.server");
  const { serveFile } = await import("@/lib/mes/files/serve.server");
  const files = new Map<string, { bytes: Buffer; contentType: string }>();
  useBlobStore({
    put: async (pathname, bytes, contentType) => {
      files.set(pathname, { bytes, contentType });
      return pathname;
    },
    get: async (pathname) => files.get(pathname) ?? null,
  });
  const before = process.env.BLOB_STORE_ID;
  process.env.BLOB_STORE_ID = "store_test";
  const uid = `mb-${crypto.randomUUID().slice(0, 8)}`;
  const other = `mb-${crypto.randomUUID().slice(0, 8)}`;
  for (const id of [uid, other])
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, "מנהל", `${id}@t.test`]);
  asUser(other);
  must(await api.bootstrap({ plantName: "מפעל אחר" }));
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תמונות" }));
  await raw(`insert into plant_profile (plant_id, recipients) values ($1, $2::jsonb)`, [p.plantId, JSON.stringify({ materials: ["office@plant.test"] })]);
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent);
  try {
    const r = must(await api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: PHOTO, qty: 3 }));
    const stored = ((await raw(`select photo from station_materials where plant_id = $1`, [p.plantId]))[0] as any).photo as string;
    assert.match(stored, new RegExp(`^blob:plants/${p.plantId}/materials/[\\w-]+\\.jpg$`), "a reference, not base64");
    const pathname = stored.slice("blob:".length);
    assert.deepEqual(files.get(pathname)!.bytes, Buffer.from(PHOTO.split(",")[1]!, "base64"));
    assert.equal(r.view.materials[0]!.photo, `/api/files/${pathname}`);
    assert.equal(r.view.history[0]!.photo, `/api/files/${pathname}`);
    assert.deepEqual(sent[0]!.mail!.attachments![0]!.content, files.get(pathname)!.bytes, "the mail attaches the photo from Blob");

    // צילום ישן ב־base64 — עובר ל־Blob כשהרשימה נקראת
    await raw(
      `insert into station_materials (id, plant_id, center_id, name, photo, created_by, created_by_name) values ($1, $2, 'die', 'ישן', $3, $4, 'x')`,
      [crypto.randomUUID(), p.plantId, PHOTO, uid],
    );
    const list = must(await api.listMaterials("die"));
    assert.ok(list.materials.every((m) => m.photo.startsWith("/api/files/plants/")), "every photo is served from Blob");
    assert.equal(Number(((await raw(`select count(*) n from station_materials where plant_id = $1 and photo like 'data:%'`, [p.plantId]))[0] as any).n), 0);

    const splat = r.view.materials[0]!.photo.slice("/api/files/".length);
    const ok = await serveFile(splat, { userId: async () => uid });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), files.get(pathname)!.bytes);
    assert.equal((await serveFile(splat, { userId: async () => other })).status, 404, "another plant can't open it");
    assert.equal(
      (await serveFile(splat, { userId: async () => { throw new Error("Unauthorized"); } })).status,
      401,
      "signed out",
    );
    assert.equal((await serveFile(`plants/${p.plantId}/../x.jpg`, { userId: async () => uid })).status, 400);
  } finally {
    resetGmailOut();
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_STORE_ID;
    else process.env.BLOB_STORE_ID = before;
  }
});

test("a plant with no recipients for material requests (plant_profile, migration 0351) sends no mail to anyone: the request goes to the office's tasks", async () => {
  const uid = `mn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בלי נמענים" }));
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent);
  try {
    const r = must(await api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: PHOTO, qty: 2 }));
    assert.equal(sent.length, 0, "no mail: before 0351 it went to the reference plant's office");
    assert.deepEqual([r.sent, r.error, (r as { tasked?: boolean }).tasked, r.view.mail], [false, "", true, false]);
    assert.deepEqual((r as { to?: string[] }).to, []);
    const task = await raw(`select title from tasks where plant_id = $1`, [p.plantId]);
    assert.equal(task.length, 1, "the office's task is there");
  } finally {
    await resetGmailOut(p.plantId);
  }
});
