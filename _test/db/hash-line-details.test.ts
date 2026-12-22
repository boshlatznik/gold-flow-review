// the owner 25.11: בתעודת הסוכן בחשבשבת (2600268, פקע 1003507) עמודת "פרטים" של השורה קיבלה את מספר הפקע במקום ה"פרטים" של העבודה ("גרינברג
// מטוגנים"). "ניתן לקלוט למספר הזמנה פנימי במקום לפרטים (או למקום אחר שמוצג בחשבונית) — את הפרטים מ GOLD FLOW צריך לקלוט למקומם".
// המפרט (stockfromtext.pdf): שורה 71 = "פרטים בתנועה" (עד 20), שורה 51 = "סכום נוסף 2 כותרת" (9.3) — בחברה של המפעל היא "מס' הזמנה פנימי"
// בלשונית "נתונים נוספים" (אחרי "עמלת סוכן" = סכום נוסף 1, לפני "סכום נוסף 3"). שדה כותרת: חשבשבת קוראת אותו מהרשומה הראשונה של התעודה.
// הקליטה האוטומטית מחילה היום את H:\rep\imovein.prm הישן (854, SKILL.md): שורה 71 באותו מקום עובדת כבר עכשיו; שורה 51 מאריכה את הרשומה,
// ולכן רק במתג HASH_INTERNAL_ORDER=1, אחרי שהסוכן עם Mirror-Prm (#208) מותקן.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleHashSync } from "@/lib/mes/hash-sync.server";
import { buildHashMove, encode1255, internalOrderNo, type HashLine } from "@/lib/mes/hashavshevet";
import { FIXED_PREFIX, IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

type File = { bytes: Buffer; prm: string };
/** the file as Masofon2 reads it: Windows-1255 bytes, one record per CRLF line, fields by the PRM's byte positions */
function recordsOf(bytes: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let start = 0;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      out.push(bytes.subarray(start, i));
      start = i + 2;
    }
  }
  if (start < bytes.length) out.push(bytes.subarray(start));
  return out.filter((r) => r.length);
}
const range = (prm: string, row: number) => prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number) as [number, number];
function fieldOf(file: File, row: number, record = 0): string {
  const [from, to] = range(file.prm, row);
  assert.ok(from > 0, `row ${row} is in the PRM`);
  return new TextDecoder("windows-1255").decode(recordsOf(file.bytes)[record]!.subarray(from - 1, to));
}
const built = (f: { doc: string; prm: string }): File => ({ bytes: Buffer.from(encode1255(f.doc)), prm: f.prm });

const line = (over: Partial<HashLine> = {}): HashLine => ({
  customerKey: "10434",
  customerName: 'ספק לו בע"מ',
  address: "בעלי המלאכה 3",
  city: "נתיבות",
  phone: "08-5550020",
  email: "",
  contact: "",
  docNo: 2600268,
  orderRef: 14696,
  customerOrder: "14696",
  date: "2026-11-25",
  details: "תעודת משלוח 26/M00268",
  itemCode: "X1968",
  altKey: "",
  itemName: "מארז מטוגנים",
  qty: 30240,
  price: 0.141,
  jobNo: "1003507",
  lineDetails: "גרינברג מטוגנים",
  lineNo: 1,
  ...over,
});

test("by default: row 71 (פרטים בתנועה) holds the line's details, never the job number, and the file keeps the PRM the automatic import applies today (854, byte for byte)", () => {
  const f = built(buildHashMove([line(), line({ itemCode: "X1969", jobNo: "1003508", lineDetails: "", lineNo: 2 })], "2026-11-25"));
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row, 0).trimEnd(), "גרינברג מטוגנים", "the details, as on the note");
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row, 1).trim(), "", "no details: empty, never the job number");
  assert.deepEqual(range(f.prm, IMOVEIN.lineDetails.row).reduce((a, b) => b - a + 1), 20, "20 wide, as in the spec");
  // H:\rep\imovein.prm, the PRM Masofon2 applies until the agent copies ours there, is byte-identical to a local note's PRM of before (854)
  const before = (JSON.parse(readFileSync("_test/golden/hash-imovein-main.json", "utf8")) as { local: { prm: string } }).local.prm;
  assert.equal(f.prm, before, "the same PRM: row 71 where it was");
  assert.equal(f.prm.split("\r\n")[IMOVEIN.internalOrder.row - 1], "0  0", "no row 51");
  assert.ok(recordsOf(f.bytes).every((r) => r.length === 854));
});

test("with the switch on (a line carries internalOrder): row 51 (סכום נוסף 2 = מס' הזמנה פנימי) holds the note's job number — the first record's — in every record of the note, last in the record", () => {
  const on = (over: Partial<HashLine>) => line({ internalOrder: internalOrderNo(over.jobNo ?? "1003507"), ...over });
  const f = built(
    buildHashMove(
      [on({}), on({ itemCode: "X1969", jobNo: "1003508", lineDetails: "מכסה", lineNo: 2 }), on({ docNo: 2600269, itemCode: "Y1", jobNo: "1003600", lineDetails: "", lineNo: 1 })],
      "2026-11-25",
    ),
  );
  assert.deepEqual([0, 1, 2].map((r) => fieldOf(f, IMOVEIN.internalOrder.row, r)), ["  1003507.000", "  1003507.000", "  1003600.000"]);
  assert.deepEqual(range(f.prm, IMOVEIN.internalOrder.row), [855, 867], "13 wide (9.3), after every other field");
  assert.equal(f.prm.split("\r\n")[0], "867");
  assert.ok(recordsOf(f.bytes).every((r) => r.length === 867));
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row, 1).trimEnd(), "מכסה");
  // every other byte is where it was: the record without its last 13 is the default record
  const off = built(buildHashMove([line(), line({ itemCode: "X1969", jobNo: "1003508", lineDetails: "מכסה", lineNo: 2 })], "2026-11-25"));
  recordsOf(off.bytes).forEach((r, i) => assert.deepEqual(recordsOf(f.bytes)[i]!.subarray(0, 854), r, `record ${i}`));
});

test("the number: digits only, up to 9; a job with a letter (old system) or none is 0", () => {
  assert.equal(internalOrderNo("1003507"), 1003507);
  assert.equal(internalOrderNo(" 1003507 "), 1003507);
  for (const job of ["190397c", "", "חומר עזר", "1234567890", null, undefined]) assert.equal(internalOrderNo(job), 0, String(job));
});

// ───────── through the agent's run, as in production ─────────

let seq = 0;
async function plant() {
  const uid = `ld-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פרטים" }));
  const { token } = must(await api.createHashToken());
  must(await api.setHashSyncMode({ mode: "live" }));
  const call = async (action: string, body: unknown) => {
    const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  return { plantId: p.plantId, call };
}

async function job(plantId: string, o: { code: string; details: string }) {
  const jobNo = String(1003507 + Math.floor(Math.random() * 90000) + ++seq);
  const customer = 'ספק לו בע"מ';
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "14696", customer, itemCode: o.code, description: "מארז מטוגנים", details: o.details, qty: 100, dueDate: israelYmd(), spec: { unitPrice: "0.141" } } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '11318') on conflict (plant_id, name) do update set customer_no = '11318'`, [crypto.randomUUID(), plantId, customer]);
  return { orderId, jobNo };
}

async function issued(jobs: { orderId: string }[]) {
  const id = must(await api.createDelivery({ lines: jobs.map((j) => ({ orderId: j.orderId, qty: 100 })) } as never)).id as string;
  must(await api.issueDelivery({ id } as never));
  return id;
}

async function sendFile(call: (action: string, body: unknown) => Promise<Record<string, any>>, id: string): Promise<File> {
  const pending = (await call("pending", {})).notes.find((n: { id: string }) => n.id === id) as { items: { code: string }[] };
  const sent = await call("files", { ids: [id], items: pending.items.map((i) => i.code) });
  assert.equal(sent.notes.length, 1);
  return { bytes: Buffer.from(sent.files.imovein.doc, "base64"), prm: sent.files.imovein.prm };
}

test("the agent's run: each line's details go to פרטים (cut at a word to 20, with a remark), a detail typed on the note line wins as on the printed note; no job number in the file and the record stays 854", async () => {
  delete process.env.HASH_INTERNAL_ORDER;
  const { plantId, call } = await plant();
  const a = await job(plantId, { code: `X${++seq}`, details: "גרינברג מטוגנים" });
  const b = await job(plantId, { code: `L${++seq}`, details: "הדפסה ארבעה צבעים לכה מבריקה" });
  const c = await job(plantId, { code: `N${++seq}`, details: "מהזמנה" });
  const id = await issued([a, b, c]);
  // the note line's own details (written on the note) are what the note prints — and what goes to Hashavshevet
  await raw(`update delivery_lines set details = 'שונה בתעודה' where delivery_id = $1 and order_id = $2`, [id, c.orderId]);
  const f = await sendFile(call, id);
  // the lines go in job order (hashLinesFor)
  const jobs = [a, b, c].map((j) => j.jobNo).sort();
  const at = (j: { jobNo: string }) => jobs.indexOf(j.jobNo);
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row, at(a)).trimEnd(), "גרינברג מטוגנים");
  const long = "הדפסה ארבעה צבעים לכה מבריקה";
  const cut = fieldOf(f, IMOVEIN.lineDetails.row, at(b)).trimEnd();
  assert.ok(cut.length <= 20 && long.startsWith(cut) && long[cut.length] === " ", `cut at a word: ${cut}`);
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row, at(c)).trimEnd(), "שונה בתעודה");
  const records = recordsOf(f.bytes);
  for (let r = 0; r < records.length; r++) assert.doesNotMatch(fieldOf(f, IMOVEIN.lineDetails.row, r), new RegExp(jobs.join("|")), "no job number in פרטים");
  assert.ok(records.every((r) => r.length === 854), "the layout the automatic import applies today");
  assert.equal(f.prm.split("\r\n")[IMOVEIN.internalOrder.row - 1], "0  0");
  const guard = ((await raw(`select hash_guard from deliveries where id = $1`, [id]))[0] as { hash_guard: string }).hash_guard;
  assert.match(guard, new RegExp(`${FIXED_PREFIX}פרטי השורה \\([^)]*פקע ${b.jobNo}\\) קוצר ל־20 תווים \\(היו 28\\)`), "the cut is said on the note");
});

test("the agent's run with HASH_INTERNAL_ORDER=1: the note's job number (its first record's) in row 51 of every record; the details stay in row 71", async () => {
  process.env.HASH_INTERNAL_ORDER = "1";
  try {
    const { plantId, call } = await plant();
    const a = await job(plantId, { code: `X${++seq}`, details: "גרינברג מטוגנים" });
    const b = await job(plantId, { code: `Y${++seq}`, details: "מכסה" });
    const f = await sendFile(call, await issued([a, b]));
    const jobs = [a, b].map((j) => j.jobNo).sort();
    const records = recordsOf(f.bytes);
    assert.ok(records.every((r) => r.length === 867));
    for (let r = 0; r < records.length; r++) assert.equal(Number(fieldOf(f, IMOVEIN.internalOrder.row, r)), Number(jobs[0]), `record ${r}`);
    assert.equal(fieldOf(f, IMOVEIN.lineDetails.row, jobs.indexOf(a.jobNo)).trimEnd(), "גרינברג מטוגנים");
  } finally {
    delete process.env.HASH_INTERNAL_ORDER;
  }
});

test("the manual download writes the same: the details in row 71; the job number in row 51 only with the switch on", async () => {
  delete process.env.HASH_INTERNAL_ORDER;
  const { plantId } = await plant();
  const a = await job(plantId, { code: `M${++seq}`, details: "גרינברג מטוגנים" });
  const out = must(await api.exportHash({ ids: [await issued([a])] }));
  const f = built({ doc: out.doc, prm: out.prm });
  assert.equal(fieldOf(f, IMOVEIN.lineDetails.row).trimEnd(), "גרינברג מטוגנים");
  assert.equal(out.prm.split("\r\n")[IMOVEIN.internalOrder.row - 1], "0  0");
  process.env.HASH_INTERNAL_ORDER = "1";
  try {
    const b = await job(plantId, { code: `M${++seq}`, details: "מכסה" });
    const on = must(await api.exportHash({ ids: [await issued([b])] }));
    assert.equal(Number(fieldOf(built({ doc: on.doc, prm: on.prm }), IMOVEIN.internalOrder.row)), Number(b.jobNo));
  } finally {
    delete process.env.HASH_INTERNAL_ORDER;
  }
});
