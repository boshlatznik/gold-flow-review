// The worker's hours report (module attendance, the owner 9.12.2026 via the CTO): the Excel book (a summary and a sheet per worker, right to
// left, print-ready), the PDF, and sending each worker their own report by WhatsApp (the notify path: a send_file job, never really
// sent here) or e-mail (a fake mailbox), with the confirm targets masked, the log of every send and print, the same report never going
// out twice, the plant scope, no destination → a clear error and nothing sent, and owner + administration only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadMember } from "@/lib/mes/api/core";
import { useBlobStore as setBlobStore } from "@/lib/mes/files/blob.server";
import type { OutMail } from "@/lib/mes/mail/send.server";
import { stepOf } from "@/modules/attendance/rules/code";
import { crc32, sheetNames, xlsxBook } from "@/modules/attendance/rules/xlsx";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};
const srv = () => import("@/modules/attendance/server/attendance.server");
const hours = () => import("@/modules/attendance/server/hours.server");
const rep = () => import("@/modules/attendance/server/report.server");
const code = () => import("@/modules/attendance/server/code.server");
const attApi = () => import("@/modules/attendance/api");

const il = (day: string, hm: string) => new Date(`${day}T${hm}:00+02:00`);
const FROM = "2026-12-01";
const TO = "2026-12-08";

/** the files of a stored zip, checked against their CRC */
function unzip(b: Uint8Array): Map<string, string> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (v.getUint32(at, true) === 0x04034b50) {
    assert.equal(v.getUint16(at + 8, true), 0, "stored");
    const crc = v.getUint32(at + 14, true);
    const size = v.getUint32(at + 18, true);
    const nameLen = v.getUint16(at + 26, true);
    const name = new TextDecoder().decode(b.subarray(at + 30, at + 30 + nameLen));
    const data = b.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out.set(name, new TextDecoder().decode(data));
    at += 30 + nameLen + size;
  }
  assert.equal(v.getUint32(b.length - 22, true), 0x06054b50, "the end record");
  return out;
}

test("the xlsx writer: a valid stored zip, right-to-left A4 sheets, the header repeated in print, Excel's sheet-name rules", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const files = unzip(
    xlsxBook([
      { name: "סיכום", title: ["מפעל"], head: ["עובד", "שעות"], rows: [["כהן & <בנים>", 8]], foot: [{ v: "סה״כ", bold: true }, 8], widths: [20, 8] },
      { name: "a/b:c?", title: [], head: ["x"], rows: [], widths: [5] },
    ]),
  );
  assert.deepEqual([...files.keys()], ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
  const s1 = files.get("xl/worksheets/sheet1.xml")!;
  assert.match(s1, /rightToLeft="1"/);
  assert.match(s1, /paperSize="9"/);
  assert.match(s1, /כהן &amp; &lt;בנים&gt;/, "escaped");
  assert.match(s1, /<c r="B4" s="2"><v>8<\/v><\/c>/, "a number stays a number");
  assert.match(files.get("xl/workbook.xml")!, /_xlnm\.Print_Titles" localSheetId="0">'סיכום'!\$3:\$3/);
  assert.match(files.get("xl/workbook.xml")!, /name="a b c"/);
  assert.doesNotMatch(files.get("xl/workbook.xml")!, /workbookView [^>]*rightToLeft/, "right to left is a sheet's view: on the book's view Excel would repair the file");
  assert.deepEqual(sheetNames(["א".repeat(40), "א".repeat(40), "", "Sheet"]), ["א".repeat(31), `${"א".repeat(29)} 2`, "Sheet", "Sheet 2"]);
});

// ---------------------------------------------------------------- against the database

async function plant(name: string) {
  const owner = `ar-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true), ($1, 'notify', true) on conflict do nothing`, [plantId]);
  await raw(`insert into attendance_settings (plant_id, require_passkey) values ($1, false)`, [plantId]);
  const add = async (label: string, role: "operator" | "manager", roles: string, card: number | null, emp: number | null = null) => {
    const id = `ar-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, label, `${id}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source, adkanit_card_no, adkanit_emp_no) values ($1, $2, $3, $4, $5, 'goldflow', $6, $7)`, [
      id,
      plantId,
      label,
      role,
      roles,
      card,
      emp,
    ]);
    return id;
  };
  const w1 = await add("עובד א", "operator", "", 3057, 33057);
  const w2 = await add("עובד ב", "operator", "", 41, 10041);
  const admin = await add("מנהלת", "manager", "admin", 900);
  const prod = await add("מנהל ייצור", "manager", "production", null);
  const sql = await getSql();
  const deviceId = await (await srv()).createDevice(sql, (await loadMember(owner))!, "כניסה", "");
  const { secret } = await (await srv()).deviceSecret(sql, plantId, deviceId);
  return { plantId, owner, w1, w2, admin, prod, deviceId, secret, sql };
}
type PL = Awaited<ReturnType<typeof plant>>;
async function scan(p: PL, who: string, at: Date, direction: "in" | "out") {
  const t = stepOf(at.getTime());
  const r = await (await srv()).punch(p.sql, (await loadMember(who))!, { k: p.deviceId, c: (await code()).codeAt(p.secret, t), t, direction }, { now: at, ip: "" });
  assert.equal(r.ok, true);
}
/** w1: two days (one with two pairs); w2: one day */
async function punches(p: PL) {
  await scan(p, p.w1, il("2026-12-07", "07:00"), "in");
  await scan(p, p.w1, il("2026-12-07", "12:00"), "out");
  await scan(p, p.w1, il("2026-12-07", "12:30"), "in");
  await scan(p, p.w1, il("2026-12-07", "16:00"), "out");
  await scan(p, p.w1, il("2026-12-08", "07:00"), "in");
  await scan(p, p.w1, il("2026-12-08", "15:00"), "out");
  await scan(p, p.w2, il("2026-12-08", "06:00"), "in");
  await scan(p, p.w2, il("2026-12-08", "14:00"), "out");
}
const sends = async (plantId: string) => (await raw(`select user_id, channel, dest_masked, status, attempts, by_user from attendance_report_sends where plant_id = $1 order by created_at`, [plantId])) as any[];
const waJobs = async (plantId: string) => (await raw(`select chat, body, file_kind, file_ref, dry_run from meal_wa_jobs where plant_id = $1 and file_kind = 'hours_pdf'`, [plantId])) as any[];

function withBlob() {
  const objects = new Map<string, Buffer>();
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-token";
  setBlobStore({
    put: async (path, body) => (objects.set(path, body), path),
    get: async (path) => (objects.has(path) ? { bytes: objects.get(path)!, contentType: "application/pdf" } : null),
    remove: async (path) => void objects.delete(path),
  });
  return {
    objects,
    done() {
      setBlobStore(null);
      if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
      else process.env.BLOB_READ_WRITE_TOKEN = before;
    },
  };
}

test("a worker's report holds only that worker's data: the days, the pairs and the totals; the Excel book of one worker and of the range; the PDF", async () => {
  const p = await plant("דוח שעות א");
  await punches(p);
  const h = await hours();
  const R_ = await rep();
  const d = await h.hoursData(p.sql, p.plantId, FROM, TO, il("2026-12-09", "09:00"));
  const r = R_.workerReport(d, p.w1, FROM, TO, "דוח שעות א")!;
  assert.deepEqual(
    r.days.map((x) => [x.date, x.pairs.map((q) => `${q.in}-${q.out} ${q.minutes}`), x.worked, x.breaks]),
    [
      ["2026-12-07", ["07:00-12:00 5:00", "12:30-16:00 3:30"], "8:30", "0:30"],
      ["2026-12-08", ["07:00-15:00 8:00"], "8:00", ""],
    ],
  );
  assert.deepEqual([r.name, r.empNo, r.totals.days, r.totals.worked, r.totals.breaks], ["עובד א", 33057, 2, "16:30", "0:30"]);
  assert.ok(!JSON.stringify(r).includes("06:00"), "w2's 06:00 is not in w1's report");
  assert.equal(R_.workerReport(d, "someone-else", FROM, TO, ""), null);

  const one = unzip(await R_.hoursXlsx(d, FROM, TO, "דוח שעות א", [p.w1]));
  const all = [...one.values()].join("");
  assert.ok(all.includes(">עובד א<") && !all.includes(">עובד ב<") && !all.includes("10041") && !all.includes("06:00"), "the worker's book: only them");
  assert.equal([...one.keys()].filter((k) => k.startsWith("xl/worksheets/")).length, 2, "the summary + their sheet");
  const summary = one.get("xl/worksheets/sheet1.xml")!;
  for (const head of ["עובד", "מחלקה", "ימים", "שעות", "הפסקות", "חריגים"]) assert.ok(summary.includes(`>${head}<`), head);
  const book = unzip(await R_.hoursXlsx(d, FROM, TO, "דוח שעות א", null));
  assert.equal([...book.keys()].filter((k) => k.startsWith("xl/worksheets/")).length, 3, "the range: the summary + a sheet for each worker who punched");
  assert.match(book.get("xl/workbook.xml")!, /name="עובד א".*name="עובד ב"/s);

  const pdf = await R_.hoursPdf(r);
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), "%PDF-");
  assert.ok(pdf.length > 5000);
});

test("WhatsApp: the confirm shows the masked destination; the same report never goes out twice; a correction makes a new report; every send is logged", async () => {
  process.env.NOTIFY_WA_ENABLED = "true";
  const blob = withBlob();
  try {
    const p = await plant("דוח שעות וואטסאפ");
    await punches(p);
    await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, false)`, [p.plantId]);
    const a = await attApi();
    asUser(p.owner);
    must(await a.setWorkerContact({ userId: p.w1, phone: "050-123-4567", email: "" } as never));
    const targets = must(await a.getReportTargets({ userIds: [p.w1, p.w2], from: FROM, to: TO, channel: "whatsapp" } as never));
    assert.deepEqual(
      targets.map((x) => [x.name, x.dest]),
      [
        ["עובד א", "•••• 4567"],
        ["עובד ב", ""],
      ],
    );
    const bulk = must(await a.getReportTargets({ userIds: [], from: FROM, to: TO, channel: "whatsapp" } as never));
    assert.deepEqual(bulk.map((x) => x.name).sort(), ["עובד א", "עובד ב"], "none named: every worker who punched in the range");

    const first = must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "whatsapp" } as never));
    assert.deepEqual(first.map((x) => [x.state, x.dest]), [["sent", "•••• 4567"]]);
    const again = must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "whatsapp" } as never));
    assert.deepEqual(again.map((x) => x.state), ["duplicate"], "the second press sends nothing");
    // two managers at once: still once
    asUser(p.admin);
    const [x1, x2] = await Promise.all([1, 2].map(() => a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "whatsapp" } as never)));
    assert.deepEqual([must(x1!)[0]!.state, must(x2!)[0]!.state], ["duplicate", "duplicate"]);
    let jobs = await waJobs(p.plantId);
    assert.equal(jobs.length, 1);
    assert.deepEqual([jobs[0].chat, jobs[0].dry_run], ["972501234567@c.us", false]);
    assert.match(jobs[0].body, /דוח השעות שלך/);
    const path = String(jobs[0].file_ref).replace(/^blob:/, "");
    assert.ok(blob.objects.has(path), "the PDF is in the Blob store, the job points at it");
    assert.equal(new TextDecoder().decode(blob.objects.get(path)!.subarray(0, 5)), "%PDF-");

    // a correction (a new punch) changes the report: it may go again
    await scan(p, p.w1, il("2026-12-06", "08:00"), "in");
    await scan(p, p.w1, il("2026-12-06", "10:00"), "out");
    assert.deepEqual(must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "whatsapp" } as never)).map((x) => x.state), ["sent"]);
    jobs = await waJobs(p.plantId);
    assert.equal(jobs.length, 2);
    const log = await sends(p.plantId);
    assert.deepEqual(
      log.map((x) => [x.user_id, x.channel, x.dest_masked, x.status]),
      [
        [p.w1, "whatsapp", "•••• 4567", "sent"],
        [p.w1, "whatsapp", "•••• 4567", "sent"],
      ],
    );
    assert.deepEqual([log[0].by_user, log[1].by_user], [p.owner, p.admin], "who sent it");
    assert.ok(!JSON.stringify(log).includes("1234567"), "the log holds the masked number only");
    asUser(p.owner);
    const shown = must(await a.getReportLog({ userId: p.w1 } as never));
    assert.equal(shown.length, 2);
  } finally {
    blob.done();
    delete process.env.NOTIFY_WA_ENABLED;
  }
});

test("no destination → a clear error and nothing sent; WhatsApp off → an error, nothing logged; a bulk send skips who has none", async () => {
  process.env.NOTIFY_WA_ENABLED = "true";
  const blob = withBlob();
  try {
    const p = await plant("דוח שעות בלי יעד");
    await punches(p);
    const a = await attApi();
    asUser(p.owner);
    // the plant's notify switch is still off
    const off = await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "whatsapp" } as never);
    assert.equal(off.ok, false);
    assert.match((off as { error: string }).error, /וואטסאפ כבויה/);
    await raw(`insert into notify_settings (plant_id, enabled, dry_run) values ($1, true, true)`, [p.plantId]);
    const none = await a.sendHoursReports({ userIds: [p.w2], from: FROM, to: TO, channel: "whatsapp" } as never);
    assert.equal(none.ok, false);
    assert.match((none as { error: string }).error, /אין לעובד מספר נייד/);
    const mail = await a.sendHoursReports({ userIds: [p.w2], from: FROM, to: TO, channel: "email" } as never);
    assert.equal(mail.ok, false);
    assert.match((mail as { error: string }).error, /אין תיבת מייל/, "no mailbox: refused before anything");
    assert.deepEqual(await sends(p.plantId), []);
    assert.deepEqual(await waJobs(p.plantId), []);
    // bulk: the one with a phone goes (test mode: logged as dry), the other is skipped
    must(await a.setWorkerContact({ userId: p.w1, phone: "0580000006", email: "" } as never));
    const bulk = must(await a.sendHoursReports({ userIds: [p.w1, p.w2], from: FROM, to: TO, channel: "whatsapp" } as never));
    assert.deepEqual(bulk.map((x) => [x.name, x.state]), [
      ["עובד א", "dry"],
      ["עובד ב", "noDest"],
    ]);
    assert.deepEqual((await waJobs(p.plantId)).map((x) => x.dry_run), [true]);
    // a contact that is not valid is refused
    const bad = await a.setWorkerContact({ userId: p.w2, phone: "12345", email: "" } as never);
    assert.equal(bad.ok, false);
    const badMail = await a.setWorkerContact({ userId: p.w2, phone: "", email: "not-mail" } as never);
    assert.equal(badMail.ok, false);
  } finally {
    blob.done();
    delete process.env.NOTIFY_WA_ENABLED;
  }
});

test("e-mail: the worker's own PDF attached, once; a failed send may be tried again; printing is logged", async () => {
  const p = await plant("דוח שעות מייל");
  await punches(p);
  const sent: { mail?: OutMail }[] = [];
  let fail = true;
  await fakeGmailOut(p.plantId, sent, { fail: () => fail });
  try {
    const a = await attApi();
    asUser(p.admin);
    must(await a.setWorkerContact({ userId: p.w1, phone: "", email: "Worker.One@Example.com" } as never));
    assert.deepEqual(must(await a.getReportTargets({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never)).map((x) => x.dest), ["w•••@example.com"]);
    const failed = must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never));
    assert.equal(failed[0]!.state, "failed");
    assert.equal(sent.length, 0);
    fail = false;
    assert.equal(must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never))[0]!.state, "sent", "the failed one may go again");
    assert.equal(must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never))[0]!.state, "duplicate");
    assert.equal(sent.length, 1);
    const m = sent[0]!.mail!;
    assert.deepEqual(m.to, ["worker.one@example.com"]);
    assert.match(m.subject, /דוח שעות/);
    assert.equal(m.attachments?.length, 1);
    assert.equal(new TextDecoder().decode(m.attachments![0]!.content.subarray(0, 5)), "%PDF-");
    assert.deepEqual((await sends(p.plantId)).map((x) => [x.channel, x.status, x.attempts]), [["email", "sent", 2]]);
    // print: the PDF, and a line in the log
    const pdf = must(await a.getHoursReportPdf({ userId: p.w1, from: FROM, to: TO, print: true } as never));
    assert.ok(pdf.base64.length > 1000 && pdf.name.endsWith(".pdf"));
    must(await a.getHoursReportPdf({ userId: p.w1, from: FROM, to: TO, print: false } as never));
    assert.deepEqual((await sends(p.plantId)).map((x) => [x.channel, x.status]), [
      ["email", "sent"],
      ["print", "printed"],
    ], "a download is not a print");
  } finally {
    resetGmailOut();
  }
});

test("plant scope and access: another plant's worker is not reachable; only the owner and the administration", async () => {
  const p = await plant("דוח שעות היקף");
  const other = await plant("דוח שעות היקף אחר");
  await punches(p);
  await punches(other);
  const a = await attApi();
  asUser(p.owner);
  const x = await a.getHoursReportPdf({ userId: other.w1, from: FROM, to: TO } as never);
  assert.equal(x.ok, false, "the other plant's worker");
  const xl = await a.getHoursXlsx({ userId: other.w1, from: FROM, to: TO } as never);
  assert.equal(xl.ok, false);
  assert.deepEqual(must(await a.getReportTargets({ userIds: [other.w1], from: FROM, to: TO, channel: "email" } as never)), []);
  const send = await a.sendHoursReports({ userIds: [other.w1], from: FROM, to: TO, channel: "email" } as never);
  assert.equal(send.ok, false);
  assert.equal((await a.setWorkerContact({ userId: other.w1, phone: "0580000010", email: "" } as never)).ok, false);
  assert.equal(((await raw(`select phone from members where user_id = $1`, [other.w1])) as any[])[0].phone, "", "untouched");
  // the book of the range holds this plant's workers only
  const book = must(await a.getHoursXlsx({ userId: "", from: FROM, to: TO } as never));
  const files = unzip(new Uint8Array(Buffer.from(book.base64, "base64")));
  assert.equal([...files.keys()].filter((k) => k.startsWith("xl/worksheets/")).length, 3);
  // a range too long, a broken range
  assert.equal((await a.getHoursXlsx({ userId: "", from: "2026-01-01", to: TO } as never)).ok, false);
  assert.equal((await a.getHoursXlsx({ userId: "", from: TO, to: FROM } as never)).ok, false);
  for (const who of [p.prod, p.w1]) {
    asUser(who);
    for (const r of [
      await a.getHoursXlsx({ userId: "", from: FROM, to: TO } as never),
      await a.getHoursReportPdf({ userId: p.w1, from: FROM, to: TO } as never),
      await a.getReportTargets({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never),
      await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never),
      await a.setWorkerContact({ userId: p.w1, phone: "0580000010", email: "" } as never),
    ])
      assert.equal(r.ok, false, `refused for ${who === p.prod ? "production" : "a worker"}`);
  }
  asUser(p.admin);
  must(await a.getHoursXlsx({ userId: p.w1, from: FROM, to: TO } as never));
});

test("a send stuck in 'sending' (the function died mid-send) no longer blocks the report for good: after 10 minutes it may go again; a fresh one stays a duplicate (audit 10.12 #18)", async () => {
  const p = await plant("דוח שעות תקוע");
  await punches(p);
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent, { fail: () => false });
  try {
    const a = await attApi();
    asUser(p.admin);
    must(await a.setWorkerContact({ userId: p.w1, phone: "", email: "stuck@example.com" } as never));
    const send = async () => must(await a.sendHoursReports({ userIds: [p.w1], from: FROM, to: TO, channel: "email" } as never))[0]!.state;
    assert.equal(await send(), "sent");
    // the row as a send that died half way: still 'sending'
    await raw(`update attendance_report_sends set status = 'sending', updated_at = now() - interval '3 minutes' where plant_id = $1`, [p.plantId]);
    assert.equal(await send(), "duplicate", "a send that may still be running is not sent twice");
    assert.equal(sent.length, 1);
    await raw(`update attendance_report_sends set updated_at = now() - interval '11 minutes' where plant_id = $1`, [p.plantId]);
    assert.equal(await send(), "sent", "stuck for more than 10 minutes: claimed and sent again");
    assert.equal(sent.length, 2);
    assert.deepEqual((await sends(p.plantId)).map((x) => [x.status, x.attempts]), [["sent", 2]]);
  } finally {
    resetGmailOut();
  }
});
