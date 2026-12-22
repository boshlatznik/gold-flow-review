// בקשת חומר עזר ← הפריט בחשבשבת (בעלים 3.11: "למצוא את הקשר בין התווית של הדבק לבין הפריט", "לבדוק רק בין פריטים שהוזמנו בחצי שנה האחרונה", "בכל פעם").
// התווית האמיתית של הבקשה הראשונה: EUKALIN 4197 DD 240 ומדבקה 130196.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, execSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { matchMaterial, type MaterialLabel, type PurchasedItem } from "@/lib/mes/rules/material-match";
import { assertKindInScope, parseHashParams, shapeHashAnswer } from "@/lib/mes/rules/hash-query";
import { fakeGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

const MATERIAL_TO = ["office@plant.test", "buyer@plant.test"];

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const LABEL: MaterialLabel = { product: "EUKALIN 4197 DD 240", manufacturer: "EUKALIN", codes: ["130196"] };
const item = (itemKey: string, itemName: string, extra: Partial<PurchasedItem> = {}): PurchasedItem => ({
  itemKey,
  itemName,
  alterNum: "",
  orders: 1,
  details: "",
  docId: 70000,
  number: 14000,
  date: "2026-07-10",
  due: null,
  accountKey: "21000",
  accountName: "ספק",
  qty: 1,
  price: 1,
  currency: 'ש"ח',
  ...extra,
});
const OTHERS = [item("979094", "קרטון בליסיניה גדול"), item("SH02", "מבלט"), item("88001", "נייר 240 גרם"), item("88002", "דבק פלסטי")];

test("the label and the items: a code or a long number decides, wherever it is written; the brand spelled in Latin counts; only then is it 'sure'", () => {
  for (const [what, right] of [
    ["the product number in the name", item("DBK-7", "דבק EUKALIN 4197")],
    ["the sticker's code as the item key", item("130196", "דבק לאריזה")],
    ["the sticker's code as the other code", item("DBK-8", "דבק", { alterNum: "130196" })],
    ["the number inside the item key", item("EU4197DD", "דבק לאריזה")],
    ["a short number with the brand", item("DBK-9", "EUKALIN 240")],
  ] as [string, PurchasedItem][]) {
    const m = matchMaterial(LABEL, "דבק", [...OTHERS, right]);
    assert.equal(m.best?.item.itemKey, right.itemKey, what);
    assert.equal(m.sure, true, what);
  }
  // המקרה האמיתי (3.11): גם מוצר אחר נושא בשמו את הקוד 130196, ומספר המוצר הוא שמכריע
  const real = matchMaterial(LABEL, "דבק", [...OTHERS, item("MIT500", 'EUKALIN 7185 VL 100  130182 - גלון 31 ק"ג'), item("MIT410", 'EUKALIN 4514 extra   130196 - גלון 31 ק"ג'), item("MIT429", 'EUKALIN 4197 DD 240   130196 - גלון 31 ק"ג')]);
  assert.equal(real.best?.item.itemKey, "MIT429");
  assert.equal(real.sure, true);
  const m = matchMaterial(LABEL, "דבק", [...OTHERS, item("DBK-1", "דבק EUKALIN 4197 DD 240")]);
  assert.deepEqual(m.best?.hits.sort(), ["240", "4197", "DD", "EUKALIN", "דבק"].sort(), "the mail says what it went by");
});

test("the label and the items: a sibling product loses to the right one; a word or a short number alone is never 'sure'; two equal items are left to a person", () => {
  const near = matchMaterial(LABEL, "דבק", [...OTHERS, item("A", "EUKALIN 4198 DD 240"), item("B", "EUKALIN 4197 DD 240")]);
  assert.equal(near.best?.item.itemKey, "B");
  assert.equal(near.sure, true);
  assert.equal(near.candidates[1]?.item.itemKey, "A", "the sibling stays an option");

  const word = matchMaterial(LABEL, "דבק", OTHERS);
  assert.equal(word.sure, false, "'דבק' and 'נייר 240' are not this glue");
  assert.ok(word.candidates.some((c) => c.item.itemKey === "88002"), "but they are shown");

  const tie = matchMaterial(LABEL, "", [item("C", "EUKALIN 4197 DD 240 ק״ג 31"), item("D", "EUKALIN 4197 DD 240 ק״ג 5")]);
  assert.equal(tie.sure, false, "two packs of the same product");

  assert.equal(matchMaterial(null, "דבק", [item("E", "דבק")]).sure, false, "no label, only the worker's word");
  assert.equal(matchMaterial(LABEL, "דבק", []).best, null);
});

test("the agent's question: purchase orders of the last 6 months only, one row per item with its last order, read only, and only for who sees everything", () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const block = ps.slice(ps.indexOf('"purchased" {'), ps.indexOf('"lines" {'));
  assert.ok(block.length > 100);
  assert.match(block, /\$agent -ne 0\) \{ throw/, "a sales agent gets nothing");
  assert.match(block, /DocName like N'%הזמנ%רכש%'/, "by the document's name, the printed title on our purchase orders");
  assert.match(block, /\(@key = '' and s\.ValueDate >= dateadd\(month, -6, getdate\(\)\)\) or m\.ItemKey = @key/, "six months, or a locked item at any age");
  assert.match(block, /row_number\(\) over \(partition by m\.ItemKey order by s\.ValueDate desc/, "the last order of each item");
  assert.match(block, /join \$Issued s/, "temporary documents stay out");
  assert.match(block, /isnull\(s\.DocCancel, 0\) = 0/);
  assert.doesNotMatch(block, /\b(insert|update|delete|drop|alter|exec|merge|truncate)\b/i);

  const params = parseHashParams("purchased", {});
  assert.deepEqual(params, { kind: "purchased", key: "" });
  assert.deepEqual(parseHashParams("purchased", { key: " MIT429 " }), { kind: "purchased", key: "MIT429" });
  assert.throws(() => assertKindInScope(params, { agent: 3 }), /לבעלים ולאדמיניסטרציה/);
  assert.doesNotThrow(() => assertKindInScope(params, { all: true }));

  const shaped = shapeHashAnswer(params, { items: [{ itemKey: " 130196 ", itemName: " דבק ", number: 14358, date: "2026-07-10T00:00:00", qty: "3", price: 420, accountName: "ספק " }, { itemKey: "" }] }, "2026-11-03") as { items: PurchasedItem[] };
  assert.equal(shaped.items.length, 1);
  assert.equal(shaped.items[0]!.itemKey, "130196");
  assert.equal(shaped.items[0]!.date, "2026-07-10");
  assert.equal(shaped.items[0]!.qty, 3);
});

test("the delivery date (live check 3.11: 'תאריך אספקה: 05.03.2027' was the payment date of PO 14403): the line's DueDate is never the delivery; a date equal to the payment date, or before the order, shows nothing", () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const block = ps.slice(ps.indexOf('"purchased" {'), ps.indexOf('"lines" {'));
  assert.doesNotMatch(block, /as due\b/, "no column pretends to be the delivery date");
  for (const c of ["m.DueDate as lineDue", "m.ExpireDate as expire", "m.ExtraDate1 as extra1", "m.ExtraDate2 as extra2", "m.BaseDate as baseDate", "s.DueDate as docDue", "s.PayDate as payDate"]) assert.ok(block.includes(c), c);
  assert.doesNotMatch(block, /m\.ValueDate/, "StockMoves has no such column, and the query would fail");

  const params = parseHashParams("purchased", {});
  const due = (row: object) => (shapeHashAnswer(params, { items: [{ itemKey: "A", date: "2026-11-03", ...row }] }, "2026-11-03") as { items: PurchasedItem[] }).items[0]!.due;
  assert.equal(due({ expire: "2026-11-05", lineDue: "2027-03-05" }), "2026-11-05");
  assert.equal(due({ due: "2027-03-05", lineDue: "2027-03-05" }), null, "the agent before 1.9.0 answers 'due': not trusted");
  assert.equal(due({ expire: "2027-03-05", lineDue: "2027-03-05" }), null, "the same as the payment date");
  assert.equal(due({ expire: "1999-01-01", lineDue: "2027-03-05" }), null, "an old default");
  const raw = (shapeHashAnswer(params, { items: [{ itemKey: "A", date: "2026-11-03", expire: "2026-11-05", extra1: "2026-11-03", payDate: "2027-03-05" }] }, "2026-11-03") as { items: PurchasedItem[] }).items[0]!;
  assert.deepEqual(raw.dates, { lineDue: null, expire: "2026-11-05", extra1: "2026-11-03", extra2: null, base: null, docDue: null, pay: "2027-03-05" });
});

const FLOW = async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/material-label.server");
  const mi = await import("@/lib/mes/material-item.server");
  hq.useHashStore("memory");
  const uid = `mi-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל איתור" }));
  // the plant's recipients for material requests (plant_profile, migration 0351)
  await raw(`insert into plant_profile (plant_id, recipients) values ($1, $2::jsonb)`, [p.plantId, JSON.stringify({ materials: MATERIAL_TO })]);
  must(await api.createOperator({ name: "אביתר", username: `avi${crypto.randomUUID().slice(0, 8)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-bobst`] }));
  const worker = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, ["אביתר", p.plantId]))[0] as any).user_id as string;
  const { token } = must(await api.createHashToken());
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent, {});
  const ctl = { reads: 0, picks: 0, pick: null as string | null, label: LABEL as MaterialLabel | null, readWait: 0, hints: [] as string[] };
  ai.useMaterialAi({
    read: async () => {
      ctl.reads++;
      if (ctl.readWait) await new Promise((res) => setTimeout(res, ctl.readWait));
      return ctl.label;
    },
    pick: async (_label: MaterialLabel, _name: string, _items: PurchasedItem[], hints?: string[]) => {
      ctl.picks++;
      ctl.hints = hints ?? [];
      return ctl.pick;
    },
  });
  const post = async (action: string, body: unknown) => (await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json() as Promise<any>;
  await post("next", {});
  const glue = { ...item("MIT429", 'EUKALIN 4197 DD 240   130196 - גלון 31 ק"ג', { number: 14403, date: "2026-11-03", accountName: "לקוח ז CUSTG", qty: 124, price: 7.6, currency: "אירו", details: '4 גלונים של 31 ק"ג' }), expire: "2026-11-05", lineDue: "2027-03-05", payDate: "2027-03-05" } as PurchasedItem;
  const agent = { items: [OTHERS[0], glue] as PurchasedItem[], error: "", asked: [] as string[] };
  const whileAgent = async <T,>(work: Promise<T>): Promise<T> => {
    let done = false;
    const loop = (async () => {
      while (!done) {
        for (const r of (await post("next", {})).requests as { id: string; params: { kind: string; key?: string }; agent: number }[]) {
          agent.asked.push(`${r.params.kind}/${r.params.key ?? ""}/${r.agent}`);
          const rows = r.params.key ? agent.items.filter((i) => i.itemKey === r.params.key) : agent.items;
          await post("answer", agent.error ? { id: r.id, ok: false, error: agent.error } : { id: r.id, ok: true, data: { items: rows } });
        }
        await new Promise((res) => setTimeout(res, 20));
      }
    })();
    try {
      return await work;
    } finally {
      done = true;
      await loop;
    }
  };
  const PHOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`;
  const done = () => {
    ai.useMaterialAi(null);
    mi.useLocateBudget(null);
    hq.useHashStore(null);
  };
  return { p, uid, worker, sent, ctl, agent, whileAgent, PHOTO, glue, done, mi, hq };
};

test("one mail (owner 3.11: 'את המייל יחד עם מק\"ט - ויחד עם רכש אחרון'): the request carries the item and its last purchase; the match locks in the index, so a repeat asks about that item alone, with no AI and no list", async () => {
  const f = await FLOW();
  try {
    asUser(f.worker);
    const first = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    assert.equal(first.sent, true);
    assert.equal(f.sent.length, 1, "one mail, not two");
    const mail = f.sent[0]!.mail!;
    assert.deepEqual(mail.to, MATERIAL_TO);
    assert.match(mail.subject, /דבק × 3 · MIT429 · רכש 14403$/);
    assert.match(mail.text, /מק"ט: MIT429/);
    assert.match(mail.text, /רכש אחרון: 14403 מ־03\/11\/2026/);
    assert.match(mail.text, /ספק: לקוח ז CUSTG/);
    assert.match(mail.text, /כמות ומחיר: 124 × 7\.6 אירו · 4 גלונים של 31 ק"ג/);
    assert.match(mail.text, /תאריך אספקה: 05\/11\/2026/);
    assert.match(mail.text, /לפי: .*4197/);
    assert.match(mail.html ?? "", /MIT429/);
    assert.deepEqual(f.agent.asked, ["purchased//0"], "asked as a whole plant, though a worker sent it");
    assert.equal(f.ctl.picks, 0, "a clear match needs no AI choice");

    const locked = (await raw(`select item_key, source from material_item_index where plant_id = $1`, [f.p.plantId])) as any[];
    assert.deepEqual(locked.map((l) => [l.item_key, l.source]), [["MIT429", "match"]]);

    // העובד לא רואה ספק ומחיר; הבעלים רואה
    assert.equal(first.view.canLocate, false);
    assert.equal(first.view.history[0]!.item, null);
    asUser(f.uid);
    const seen = must(await api.listMaterials("die" as never));
    assert.equal(seen.canLocate, true);
    assert.equal(seen.history[0]!.item?.item?.number, 14403);

    // בקשה חוזרת: רק על הפריט הזה. הרכש מתעדכן, ואין קריאה ובחירה של AI
    f.agent.asked.length = 0;
    f.agent.items = [{ ...f.glue, number: 14500, date: "2026-12-20" }];
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: seen.materials[0]!.id, name: "", photo: "", qty: 2 } as never)));
    assert.deepEqual(f.agent.asked, ["purchased/MIT429/0"], "the locked item only");
    assert.equal(f.ctl.reads, 1, "the label is read once per material");
    assert.equal(f.sent.length, 2);
    assert.match(f.sent[1]!.mail!.text, /רכש אחרון: 14500 מ־20\/12\/2026/);
    assert.doesNotMatch(f.sent[1]!.mail!.text, /חיפוש:/);

    // השרת לא עונה: המק"ט והרכש מהבדיקה הקודמת, ואומרים את זה
    f.agent.error = "SQL down";
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: seen.materials[0]!.id, name: "", photo: "", qty: 1 } as never)));
    assert.match(f.sent[2]!.mail!.text, /מק"ט: MIT429/);
    assert.match(f.sent[2]!.mail!.text, /רכש אחרון: 14500/);
    assert.match(f.sent[2]!.mail!.text, /הרכש האחרון מהבדיקה הקודמת/);
  } finally {
    f.done();
  }
});

const personIn = (plantId: string, owner: string) => async (name: string, what: { machine: string } | { roles: string[] }) => {
  asUser(owner);
  if ("machine" in what) must(await api.createOperator({ name, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "12345678", role: "operator", machineIds: [`${plantId}-${what.machine}`] }));
  else must(await api.createOperator({ name, email: `m${crypto.randomUUID().slice(0, 6)}@t.test`, password: "12345678", role: "manager", roles: what.roles as never }));
  return ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [name, plantId]))[0] as any).user_id as string;
};
const materialTasks = async (plantId: string) => (await raw(`select id, title, description, status, assignee_role, center_id, due_date::text as due_date from tasks where plant_id = $1 and id like 'material-%' order by created_at`, [plantId])) as any[];

test("every machine at the stage (owner 3.11: 'בכל המכונות בשלב הזה - לא רק עבור אביתר'): another machine at the station sees the request with its item and last purchase, without supplier or price; another station doesn't; the managers who get the task see all of it", async () => {
  const f = await FLOW();
  try {
    const person = personIn(f.p.plantId, f.uid);
    const onKba = await person("אביתר ק", { machine: "kba" });
    const onHd = await person("דפס שני", { machine: "hd" });
    const production = await person("מנהל ייצור", { roles: ["production"] });
    const sales = await person("מנהל מכירות", { roles: ["sales"] });

    asUser(onKba);
    const sent = must(await f.whileAgent(api.requestMaterial({ centerId: "print", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    assert.equal(sent.view.history[0]!.order?.itemKey, "MIT429", "the one who asked sees it too");

    asUser(onHd);
    const other = must(await api.listMaterials("print" as never));
    assert.equal(other.history.length, 1, "another machine at the same stage");
    const row = other.history[0]!;
    assert.equal(row.by, "אביתר ק");
    assert.deepEqual(row.order, { itemKey: "MIT429", itemName: f.glue.itemName, number: 14403, date: "2026-11-03", due: "2026-11-05", unsure: false });
    assert.equal(row.item, null);
    assert.equal(other.canLocate, false);
    // לפי שמות השדות ולא לפי הערכים: "7.6" או "21000" יכולים להופיע במקרה בחותמת זמן או במזהה
    for (const secret of ["לקוח ז", "אירו", '"price"', '"accountKey"', '"accountName"', '"currency"']) assert.ok(!JSON.stringify(other).includes(secret), `a worker doesn't get: ${secret}`);

    asUser(f.worker);
    assert.equal((await api.listMaterials("print" as never)).ok, false, "a worker of another station");

    // מחיר רק לאדמיניסטרציה ולבעלים (בעלים 3.11: "לא מנהלים לא רואים מחיר"): גם מנהל ייצור ומנהל מכירות רואים כמו התחנה
    for (const who of [production, sales]) {
      asUser(who);
      const view = must(await api.listMaterials("print" as never));
      assert.equal(view.canLocate, false);
      assert.equal(view.history[0]!.item, null);
      assert.equal(view.history[0]!.order?.number, 14403);
      for (const secret of ["אירו", '"price"']) assert.ok(!JSON.stringify(view).includes(secret), secret);
      const requestId = view.history[0]!.id;
      assert.equal((await api.lockItemForMaterial({ requestId, itemKey: "MIT429" } as never)).ok, false);
      assert.equal((await api.findMaterialItem(requestId as never)).ok, false);
    }
    const admin = await person("מנהלת משרד", { roles: ["admin"] });
    asUser(admin);
    const seen = must(await api.listMaterials("print" as never));
    assert.equal(seen.canLocate, true);
    assert.equal(seen.history[0]!.item?.item?.price, 7.6);
  } finally {
    f.done();
  }
});

test("the request is a task (owner 3.11: 'כמשימה למנהלי אדמיניסטרציה (ולמנהל מפעל)', 'תוסיף גם רכש אחרון'): one task for admin and production with the item and last purchase, seen as theirs and on the bell; not for other managers' 'mine' or for workers; whoever closes it closes it for all", async () => {
  const f = await FLOW();
  try {
    const person = personIn(f.p.plantId, f.uid);
    const admin = await person("מנהלת משרד", { roles: ["admin"] });
    const production = await person("מנהל ייצור", { roles: ["production"] });
    const sales = await person("מנהל מכירות", { roles: ["sales"] });

    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    const [task, ...more] = await materialTasks(f.p.plantId);
    assert.equal(more.length, 0, "one task, not one per role");
    assert.equal(task.status, "todo");
    assert.equal(task.assignee_role, "admin_production");
    assert.equal(task.center_id, "die");
    assert.match(task.title, /^בקשת חומר עזר · שטאנץ · דבק × 3 · MIT429 · רכש 14403$/);
    for (const line of ["תחנה: שטאנץ", "ביקש: אביתר", 'מק"ט: MIT429', "רכש אחרון: 14403 מ־03/11/2026", "ספק: לקוח ז CUSTG", 'כמות ברכש: 124 · 4 גלונים של 31 ק"ג', "תאריך אספקה: 05/11/2026", "חומרי עזר"]) assert.ok(task.description.includes(line), line);
    assert.doesNotMatch(task.description, /7\.6|אירו|מחיר/, "every manager reads the details: no price there");

    // המחיר רק לאדמיניסטרציה ולבעלים
    const noteOf = async (who: string) => {
      asUser(who);
      return must(await api.listTasks({} as never)).rows.find((t) => t.id === task.id)?.adminNote;
    };
    assert.equal(await noteOf(admin), "מחיר ברכש האחרון: 7.6 אירו");
    assert.equal(await noteOf(f.uid), "מחיר ברכש האחרון: 7.6 אירו", "the owner");
    assert.equal(await noteOf(production), "");
    assert.equal(await noteOf(sales), "");

    for (const [who, name] of [[admin, "admin"], [production, "production"]] as const) {
      asUser(who);
      const mine = must(await api.listTasks({ scope: "mine", open: true } as never));
      assert.equal(mine.rows.filter((t) => t.id === task.id).length, 1, name);
      assert.equal(mine.rows.find((t) => t.id === task.id)?.assigneeLabel, "אדמיניסטרציה וייצור");
      // the task is due on the request's working day: asked on a rest day (Saturday) it rings from the next working day (CI red on Saturday 5.12.2026)
      if (isBusinessDay(new Date(`${israelYmd()}T12:00:00`))) assert.ok(must(await api.taskBadge()) >= 1, `${name}: the bell`);
    }
    asUser(sales);
    assert.equal(must(await api.listTasks({ scope: "mine", open: true } as never)).rows.filter((t) => t.id === task.id).length, 0, "not sales' own");
    asUser(f.worker);
    assert.equal(must(await api.listTasks({ scope: "mine" } as never)).rows.filter((t) => t.id === task.id).length, 0, "a worker doesn't get supplier and price this way either");
    assert.equal((await api.setTaskStatus({ id: task.id, status: "done" } as never)).ok, false);

    // מנהל עורך את המשימה: האחראי נשאר ונשמר
    asUser(admin);
    const card = must(await api.saveTask({ id: task.id, title: task.title, description: task.description, assigneeRole: "admin_production", status: "doing" } as never));
    assert.equal(card.assigneeRole, "admin_production");
    assert.equal(card.adminNote, "מחיר ברכש האחרון: 7.6 אירו", "a save keeps it");
    asUser(production);
    assert.equal(must(await api.saveTask({ id: task.id, title: task.title, description: task.description, assigneeRole: "admin_production", status: "doing" } as never)).adminNote, "", "and doesn't hand it over");
    assert.equal(((await raw(`select admin_note from tasks where id = $1`, [task.id]))[0] as any).admin_note, "מחיר ברכש האחרון: 7.6 אירו", "production's save didn't erase it");
    asUser(admin);
    must(await api.setTaskStatus({ id: task.id, status: "done" } as never));
    asUser(production);
    assert.equal(must(await api.listTasks({ scope: "mine", open: true } as never)).rows.filter((t) => t.id === task.id).length, 0, "closed for all");

    // בקשה נוספת: משימה משלה
    asUser(f.worker);
    const materialId = must(await api.listMaterials("die" as never)).materials[0]!.id;
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId, name: "", photo: "", qty: 2 } as never)));
    assert.equal((await materialTasks(f.p.plantId)).length, 2);
  } finally {
    f.done();
  }
});

test("the task follows the lookup: a late result fills the same task, a retry and a person's lock update it and keep its status", async () => {
  const f = await FLOW();
  try {
    f.mi.useLocateBudget(30);
    f.ctl.readWait = 300;
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    let tasks = await materialTasks(f.p.plantId);
    assert.equal(tasks.length, 1, "the late result didn't open a second one");
    assert.match(tasks[0].title, /· MIT429 · רכש 14403$/, "the late result reached the task");
    assert.match(tasks[0].description, /רכש אחרון: 14403/);
    f.mi.useLocateBudget(null);
    f.ctl.readWait = 0;

    // מנהל התחיל לטפל, ואז נעל מק"ט אחר: הפרטים מתעדכנים, הסטטוס נשאר
    asUser(f.uid);
    must(await api.setTaskStatus({ id: tasks[0].id, status: "doing" } as never));
    f.agent.items = [...f.agent.items, item("DBK", "דבק אחר", { number: 14700, accountName: "ספק אחר" })];
    const requestId = ((await raw(`select id from material_requests where plant_id = $1`, [f.p.plantId]))[0] as any).id as string;
    must(await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "DBK" } as never)));
    tasks = await materialTasks(f.p.plantId);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, "doing");
    assert.match(tasks[0].title, /· DBK · רכש 14700$/);
    assert.match(tasks[0].description, /ספק: ספק אחר/);
    assert.equal(((await raw(`select admin_note from tasks where id = $1`, [tasks[0].id]))[0] as any).admin_note, "מחיר ברכש האחרון: 1 ש\"ח", "the price follows the lock");

    must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.equal((await materialTasks(f.p.plantId)).length, 1, "a retry updates, doesn't add");
  } finally {
    f.done();
  }
});

test("the task doesn't depend on the mail or on Hashavshevet: a mail that failed and a plant with no agent still open it, with no item", async () => {
  const uid = `mt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בלי חשבשבת" }));
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent, { fail: () => true });
  const r = must(await api.requestMaterial({ centerId: "die", materialId: "", name: "סרט הדבקה", photo: `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`, qty: 6 } as never));
  assert.equal(r.sent, false);
  const [task] = await materialTasks(p.plantId);
  assert.equal(task.title, "בקשת חומר עזר · שטאנץ · סרט הדבקה × 6");
  assert.match(task.description, /ביקש: בעלים/);
  assert.doesNotMatch(task.description, /מק"ט/);
  assert.equal(r.view.history[0]!.order, null);
});

test("the requests already sent on 3.11 open as tasks too, once: migration 0156 writes the same details, with the item and last purchase, and running it again adds nothing", async () => {
  const f = await FLOW();
  try {
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    await raw(`delete from tasks where plant_id = $1 and id like 'material-%'`, [f.p.plantId]);
    const sql = readFileSync("migrations/0156_material_request_tasks.sql", "utf8");
    await raw(sql);
    await raw(sql);
    const tasks = await materialTasks(f.p.plantId);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].assignee_role, "admin_production");
    assert.equal(tasks[0].center_id, "die");
    assert.equal(tasks[0].status, "todo");
    assert.equal(tasks[0].title, "בקשת חומר עזר · שטאנץ · דבק × 3 · MIT429 · רכש 14403");
    for (const line of ["תחנה: שטאנץ", "ביקש: אביתר", 'מק"ט: MIT429', "רכש אחרון: 14403 מ־03.11.2026", "ספק: לקוח ז CUSTG", "כמות ומחיר: 124 × 7.6 אירו", "תאריך אספקה: 05.11.2026"]) assert.ok(tasks[0].description.includes(line), line);
  } finally {
    f.done();
  }
});

test("migration 0158: tasks already open lose the price, which moves to the admin's field, and the options that carry prices; the stored 'delivery date' that was really the payment date is cleared, on the request, the index and the task", async () => {
  const f = await FLOW();
  try {
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    const id = ((await raw(`select id from tasks where plant_id = $1 and id like 'material-%'`, [f.p.plantId]))[0] as any).id as string;
    const old = 'תחנה: אריזה\nחומר: דבק\nכמות: 3\nמק"ט: MIT429\nרכש אחרון: 14403 מ־03.11.2026\nספק: לקוח ז\nכמות ומחיר: 124 × 7.6 אירו · 4 גלונים של 31 ק"ג\nתאריך אספקה: 05.03.2027\nעוד אפשרויות: X (Y) · 3 × 9 ש"ח\nהצילום: במסך התחנה, חומרי עזר ← היסטוריה.';
    await raw(`update tasks set description = $1, admin_note = '' where id = $2`, [old, id]);
    const migration = readFileSync("migrations/0158_task_admin_note.sql", "utf8");
    await execSql(migration);
    await execSql(migration);
    const row = (await raw(`select description, admin_note from tasks where id = $1`, [id]))[0] as any;
    assert.equal(row.description, 'תחנה: אריזה\nחומר: דבק\nכמות: 3\nמק"ט: MIT429\nרכש אחרון: 14403 מ־03.11.2026\nספק: לקוח ז\nכמות ברכש: 124 · 4 גלונים של 31 ק"ג\nהצילום: במסך התחנה, חומרי עזר ← היסטוריה.');
    assert.equal(row.admin_note, "מחיר ברכש האחרון: 7.6 אירו");
    const request = (await raw(`select hash_item from material_requests where plant_id = $1`, [f.p.plantId]))[0] as any;
    const hashItem = typeof request.hash_item === "string" ? JSON.parse(request.hash_item) : request.hash_item;
    assert.equal(hashItem.item.due, null);
    assert.equal(hashItem.item.number, 14403, "the rest stays");
    const index = (await raw(`select item from material_item_index where plant_id = $1`, [f.p.plantId]))[0] as any;
    assert.equal((typeof index.item === "string" ? JSON.parse(index.item) : index.item).due, null);
  } finally {
    f.done();
  }
});

test("the bell (owner 4.11): the lookup's question rings the agent in its long wait, like any other question", async () => {
  const f = await FLOW();
  const woken: string[] = [];
  f.hq.useWakePublisher((topic) => woken.push(topic));
  try {
    asUser(f.worker);
    const r = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    assert.equal(r.sent, true);
    assert.equal(woken.length, 1, "one ring: from then on the agent calls");
    assert.match(woken[0]!, /^gf-wake-/);
  } finally {
    f.hq.useWakePublisher(null);
    f.done();
  }
});

test("a new material that takes too long: the request goes on time, and the item follows in its own mail; a slow answer never loses the request", async () => {
  const f = await FLOW();
  try {
    f.mi.useLocateBudget(30);
    f.ctl.readWait = 300;
    asUser(f.worker);
    const r = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    assert.equal(r.sent, true);
    assert.equal(f.sent.length, 2);
    assert.match(f.sent[0]!.mail!.subject, /× 3$/, "the request itself, on time, with no item yet");
    assert.match(f.sent[1]!.mail!.subject, /איתור בחשבשבת · דבק · MIT429 · רכש 14403/);
  } finally {
    f.done();
  }
});

test("no sure match: the AI's choice is marked for a check and doesn't lock until a person confirms; a person can lock another key, which beats a match; a key with no purchase is refused; a worker can't", async () => {
  const f = await FLOW();
  try {
    f.agent.items = [item("DBK", "דבק פלסטי לבן", { number: 14600 }), item("MIT429", "דבק חם", { number: 14700 })];
    f.ctl.pick = "DBK";
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    const mail = f.sent[0]!.mail!;
    assert.match(mail.subject, /DBK · רכש 14600 · לבדיקה$/);
    assert.match(mail.text, /לבדוק לפני הזמנה/);
    assert.equal(((await raw(`select count(*)::int as n from material_item_index where plant_id = $1`, [f.p.plantId]))[0] as any).n, 0, "not locked");

    asUser(f.worker);
    const requestId = ((await raw(`select id from material_requests where plant_id = $1`, [f.p.plantId]))[0] as any).id as string;
    assert.equal((await api.lockItemForMaterial({ requestId, itemKey: "MIT429" } as never)).ok, false, "a worker can't");
    assert.equal((await api.findMaterialItem(requestId as never)).ok, false, "a worker can't");

    asUser(f.uid);
    const none = await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "NOPE" } as never));
    assert.equal(none.ok, false);
    if (!none.ok) assert.match(none.error, /NOPE לא נמצא בהזמנות רכש/);

    const done = must(await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "MIT429" } as never)));
    assert.equal(done.view.history[0]!.item?.status, "found");
    assert.equal(done.view.history[0]!.item?.item?.itemKey, "MIT429");
    const row = (await raw(`select item_key, source, locked_by_name from material_item_index where plant_id = $1`, [f.p.plantId]))[0] as any;
    assert.deepEqual([row.item_key, row.source, row.locked_by_name], ["MIT429", "manual", "בעלים"]);

    // ניסיון חוזר מהמסך: מייל נפרד, מהאינדקס
    f.agent.asked.length = 0;
    const again = must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.deepEqual(f.agent.asked, ["purchased/MIT429/0"]);
    assert.equal(again.view.history[0]!.item?.via, "index");
    assert.match(f.sent.at(-1)!.mail!.subject, /^איתור בחשבשבת · דבק · MIT429/);

    // חשבשבת לא עונה, בלי נעילה: נשמר, והמייל אומר למה
    await raw(`delete from material_item_index where plant_id = $1`, [f.p.plantId]);
    f.agent.error = "purchased: no purchase order type in DocumentsDef";
    const failed = must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.equal(failed.view.history[0]!.item?.status, "failed");
    assert.match(failed.view.history[0]!.item?.note ?? "", /no purchase order type/);
    assert.match(f.sent.at(-1)!.mail!.subject, /מק"ט לא נבדק$/);
  } finally {
    f.done();
  }
});

test("what the worker wrote comes first (owner 3.11, 'חצ חום ארוך 615/715': 'להשתמש פחות ופחות ב AI'): the right item with no AI; the next spelling from the local index with no list; no decision means a person, not the AI; each lookup is logged and counted", async () => {
  const f = await FLOW();
  const log = async () => (await raw(`select path, status, item_key, ai_reads, ai_picks, corrected_key from material_lookup_log where plant_id = $1 order by created_at desc limit 1`, [f.p.plantId]))[0] as any;
  const sheet = (itemKey: string, itemName: string, number: number, date: string) => item(itemKey, itemName, { number, date, accountName: "ספק גלי", qty: 9000, price: 0.5 });
  try {
    f.agent.items = [
      sheet("HTS248", 'ח"צ איפלוט חום - במידה: 41.5x81.5 - כיוון: גל ארוך', 14399, "2026-10-29"),
      sheet("HTS222", 'ח"צ איפלוט חום - במידה: 71.5x84.5 - כיוון: ארוך', 14367, "2026-10-15"),
      sheet("HTS258", 'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: ארוך', 14265, "2026-08-26"),
      sheet("HTS263", 'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: קצר', 14186, "2026-07-21"),
    ];
    // צילום של משהו אחר (Lexmark): לא נקרא בכלל, כי מה שכתוב מספיק
    f.ctl.label = { product: "MEI-471C", manufacturer: "Lexmark", codes: ["187251C", "DOT166804"] };
    asUser(f.worker);
    const first = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 615/715 לפקע של בקבוקי זהב שעוד לא נפתחה", photo: f.PHOTO, qty: 10000 } as never)));
    assert.equal(first.sent, true);
    assert.match(f.sent[0]!.mail!.subject, /HTS258 · רכש 14265$/);
    assert.match(f.sent[0]!.mail!.text, /לפי: 615x715, /);
    assert.doesNotMatch(f.sent[0]!.mail!.text, /HTS263|HTS222/, "a sure answer doesn't list other sizes");
    assert.deepEqual([f.ctl.reads, f.ctl.picks], [0, 0], "no AI at all");
    assert.deepEqual(f.agent.asked, ["purchased//0"]);
    assert.deepEqual(await log(), { path: "list", status: "found", item_key: "HTS258", ai_reads: 0, ai_picks: 0, corrected_key: "" });
    assert.equal(((await raw(`select count(*)::int as n from material_items where plant_id = $1`, [f.p.plantId]))[0] as any).n, 4, "the list went into the index");

    // כתיב אחר: מהאינדקס המקומי, ושאלה לסוכן רק על הפריט הזה
    f.agent.asked.length = 0;
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: 'ח"צ 71.5X61.5 ארוך חום', photo: f.PHOTO, qty: 5000 } as never)));
    assert.deepEqual(f.agent.asked, ["purchased/HTS258/0"], "the one item, no list");
    assert.match(f.sent[1]!.mail!.subject, /HTS258 · רכש 14265$/);
    assert.deepEqual(await log(), { path: "index", status: "found", item_key: "HTS258", ai_reads: 0, ai_picks: 0, corrected_key: "" });

    // בלי כיוון: שני פריטים. AI לא יודע ארוך או קצר, אז אדם בוחר, וזה נשמר לכל כתיב
    f.agent.asked.length = 0;
    const open = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום 615/715", photo: f.PHOTO, qty: 1000 } as never)));
    assert.deepEqual([f.ctl.reads, f.ctl.picks], [0, 0], "no AI for this either");
    assert.match(f.sent[2]!.mail!.subject, /מק"ט לא זוהה$/);
    assert.match(f.sent[2]!.mail!.text, /אפשרויות: .*HTS258.*HTS263/);
    assert.match(f.sent[2]!.mail!.text, /צריך לבחור ולנעול/);
    assert.deepEqual([(await log()).path, (await log()).status], ["none", "maybe"]);
    const requestId = open.view.history[0]!.id;
    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "HTS263" } as never)));
    assert.equal((await log()).corrected_key, "HTS263", "what a person decided is on the log");
    f.agent.asked.length = 0;
    must(await f.whileAgent(api.requestMaterial({ centerId: "print", materialId: "", name: "615/715 חום חצ", photo: f.PHOTO, qty: 2000 } as never)));
    assert.deepEqual(f.agent.asked, ["purchased/HTS263/0"], "the lock holds in another spelling and at another station, with no list");
    assert.equal((await log()).path, "lock");

    // מידה שלא הוזמנה: אומרים את זה, ולא שואלים AI
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 999/555", photo: f.PHOTO, qty: 1 } as never)));
    assert.match(f.sent.at(-1)!.mail!.text, /המידה הזו לא הוזמנה בחצי השנה האחרונה/);
    assert.deepEqual([f.ctl.reads, f.ctl.picks], [0, 0]);

    // מידה קרובה: אפשרות לבדיקה, ואומרים שזו לא המידה שנכתבה
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 620/720", photo: f.PHOTO, qty: 1 } as never)));
    assert.match(f.sent.at(-1)!.mail!.subject, /מק"ט לא זוהה$/);
    assert.match(f.sent.at(-1)!.mail!.text, /המידה הזו לא הוזמנה, אלה הקרובות אליה/);
    assert.match(f.sent.at(-1)!.mail!.text, /אפשרויות: .*HTS258/);
    assert.deepEqual([f.ctl.reads, f.ctl.picks], [0, 0]);

    // מילה בלי צילום: אין AI כי אין מה לקרוא; עם צילום: התווית נקראת פעם אחת
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 1 } as never)));
    assert.equal(f.ctl.reads, 1, "only now, when what's written isn't enough");
    // שני מספרים בלי שום מילה של גיליון: אולי לא מידה, אז התווית עוד יכולה לעזור
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "ראקל 30/40", photo: f.PHOTO, qty: 1 } as never)));
    assert.equal(f.ctl.reads, 2, "not a sheet: what's written didn't decide");

    // המספרים לבעלים ולאדמיניסטרציה. אישור של מה שנמצא הוא לא תיקון
    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId: first.view.history.find((h) => h.name.startsWith("חצ חום ארוך 615/715"))!.id, itemKey: "HTS258" } as never)));
    const view = must(await api.listMaterials("die" as never));
    assert.equal(view.lookup!.withAi, 2);
    assert.equal(view.lookup!.corrected, 1, "only the one a person changed");
    assert.equal(view.lookup!.total, view.lookup!.noAi + view.lookup!.withAi);
    asUser(f.worker);
    assert.equal(must(await api.listMaterials("die" as never)).lookup, null, "a worker doesn't get them");
  } finally {
    f.done();
  }
});

const lastLog = async (plantId: string) => (await raw(`select path, status, item_key, ai_reads, ai_picks, corrected_key from material_lookup_log where plant_id = $1 order by created_at desc limit 1`, [plantId]))[0] as any;
const oneRequest = async (plantId: string) => ((await raw(`select id from material_requests where plant_id = $1 order by created_at desc limit 1`, [plantId]))[0] as any).id as string;
const SHEETS = [item("HTS258", 'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: ארוך', { number: 14265, date: "2026-08-26" }), item("HTS263", 'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: קצר', { number: 14186, date: "2026-07-21" })];

test("words alone are a suggestion (red team 3.11: 'בלנקט' is not the only blanket there is): the mail says to check, no AI though there's a photo, and one person's confirmation locks it for good", async () => {
  const f = await FLOW();
  try {
    f.agent.items = [item("MIT1398", "988722212000 דבק למינטור 727", { number: 14500 }), f.glue];
    asUser(f.worker);
    const first = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק למינטור", photo: f.PHOTO, qty: 3 } as never)));
    assert.match(f.sent[0]!.mail!.subject, /MIT1398 · רכש 14500 · לבדיקה$/);
    assert.match(f.sent[0]!.mail!.text, /לפי: .*לבדוק לפני הזמנה/);
    assert.deepEqual([f.ctl.reads, f.ctl.picks], [0, 0], "no AI");
    assert.equal(((await raw(`select count(*)::int as n from material_item_index where plant_id = $1`, [f.p.plantId]))[0] as any).n, 0, "not locked by itself");
    assert.deepEqual([(await lastLog(f.p.plantId)).path, (await lastLog(f.p.plantId)).status, (await lastLog(f.p.plantId)).item_key], ["lead", "maybe", "MIT1398"]);

    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId: await oneRequest(f.p.plantId), itemKey: "MIT1398" } as never)));
    assert.equal(must(await api.listMaterials("die" as never)).lookup!.corrected, 0, "a confirmation isn't a correction");

    f.agent.asked.length = 0;
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: first.view.materials[0]!.id, name: "", photo: "", qty: 1 } as never)));
    assert.deepEqual(f.agent.asked, ["purchased/MIT1398/0"], "the locked item, no list");
    assert.match(f.sent.at(-1)!.mail!.subject, /MIT1398 · רכש 14500$/, "and no longer for a check");
    assert.equal((await lastLog(f.p.plantId)).path, "lock");
  } finally {
    f.done();
  }
});

test("a lock answers for that material only (review 3.11): another material of the same size keeps its own answer; the same wording at another station gets the lock", async () => {
  const f = await FLOW();
  try {
    f.agent.items = [item("RSC1057", "קרטון B מאסטר 510*360*270H חום 458 גר' חום C\\F - עם לוגו", { number: 100 }), item("RSC1075", "קרטון B מאסטר 510*360*270H חום 458 גר' חום C\\F - בלי לוגו", { number: 101 })];
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "קרטון מאסטר 510*360*270", photo: f.PHOTO, qty: 3 } as never)));
    assert.match(f.sent[0]!.mail!.subject, /מק"ט לא זוהה$/);
    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId: await oneRequest(f.p.plantId), itemKey: "RSC1075" } as never)));

    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "קרטון מאסטר 510*360*270 עם לוגו", photo: f.PHOTO, qty: 3 } as never)));
    assert.match(f.sent.at(-1)!.mail!.subject, /RSC1057 · רכש 100 · לבדיקה$/, "the lock on the one without a logo doesn't answer for this one");
    assert.notEqual((await lastLog(f.p.plantId)).path, "lock");

    asUser(f.uid);
    must(await f.whileAgent(api.requestMaterial({ centerId: "print", materialId: "", name: "510*360*270 קרטון מאסטר", photo: f.PHOTO, qty: 1 } as never)));
    assert.match(f.sent.at(-1)!.mail!.subject, /RSC1075 · רכש 101$/, "the same material, another spelling and another station");
    assert.equal((await lastLog(f.p.plantId)).path, "lock");
  } finally {
    f.done();
  }
});

test("a label doesn't outrank what's written (review 3.11): a match that locked by itself waits until after the text; a person's lock doesn't; a lock on a written size leaves the photo's label alone", async () => {
  const f = await FLOW();
  const name = "חצ חום ארוך 615/715";
  const ink = item("INK1", "דיו Lexmark MEI-471C", { number: 9 });
  const lexmark = { product: "MEI-471C", manufacturer: "Lexmark", codes: ["187251C"] };
  try {
    f.agent.items = [...SHEETS, ink];
    asUser(f.worker);
    const first = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name, photo: f.PHOTO, qty: 3 } as never)));
    assert.match(f.sent[0]!.mail!.subject, /HTS258 · רכש 14265$/);
    // מה שהקוד הקודם משאיר: התווית של צילום אחר, והתאמה שננעלה מעצמה
    await raw(`update station_materials set label = $1::jsonb where id = $2`, [JSON.stringify(lexmark), first.view.materials[0]!.id]);
    await raw(`insert into material_item_index (plant_id, label_key, item_key, item, source) values ($1, 'label:MEI 471C', 'INK1', $2::jsonb, 'match')`, [f.p.plantId, JSON.stringify(ink)]);
    asUser(f.uid);
    const requestId = await oneRequest(f.p.plantId);
    f.agent.asked.length = 0;
    const text = must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.equal(text.view.history[0]!.item?.item?.itemKey, "HTS258", "the written size wins");
    assert.ok(!f.agent.asked.includes("purchased/INK1/0"), f.agent.asked.join());

    // גם כשהרשימה ישנה: קוראים אותה, ולא עונים מהתווית. ומידה בלי כיוון הולכת לאדם, לא לתווית
    await raw(`update material_items set listed_at = now() - interval '2 days' where plant_id = $1`, [f.p.plantId]);
    f.agent.asked.length = 0;
    const stale = must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.equal(stale.view.history[0]!.item?.item?.itemKey, "HTS258");
    assert.deepEqual(f.agent.asked.slice(0, 1), ["purchased//0"]);
    asUser(f.worker);
    const open = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום 615/715", photo: f.PHOTO, qty: 1 } as never)));
    await raw(`update station_materials set label = $1::jsonb where id = $2`, [JSON.stringify(lexmark), open.view.materials.find((m) => m.name === "חצ חום 615/715")!.id]);
    asUser(f.uid);
    const noDirection = must(await f.whileAgent(api.findMaterialItem(await oneRequest(f.p.plantId) as never)));
    assert.equal(noDirection.view.history[0]!.item?.item, null, "two directions: a person, not the sticker");
    assert.deepEqual(noDirection.view.history[0]!.item?.candidates.map((c) => c.itemKey).sort(), ["HTS258", "HTS263"]);

    // אדם קבע: הוא גובר
    await raw(`update material_item_index set source = 'manual' where plant_id = $1 and label_key = 'label:MEI 471C'`, [f.p.plantId]);
    const person = must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.equal(person.view.history.find((h) => h.id === requestId)!.item?.item?.itemKey, "INK1");
    assert.equal((await lastLog(f.p.plantId)).path, "lock");
    await raw(`delete from material_item_index where plant_id = $1`, [f.p.plantId]);

    // נעילה על מידה שנכתבה: לא על התווית של הצילום. "טונר" עם אותה מדבקה לא מקבל גיליון
    must(await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "HTS258" } as never)));
    const keys = ((await raw(`select label_key from material_item_index where plant_id = $1`, [f.p.plantId])) as any[]).map((r) => r.label_key as string);
    assert.equal(keys.length, 1);
    assert.match(keys[0]!, /^spec:/);
    f.ctl.label = lexmark;
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "טונר", photo: f.PHOTO, qty: 1 } as never)));
    assert.doesNotMatch(f.sent.at(-1)!.mail!.subject, /HTS258/);
  } finally {
    f.done();
  }
});

test("the local index counts only when the whole list arrived in the last day (review 3.11): one item after a lock is not a list, and an old list is read again; a lock that lost its purchase is asked about once", async () => {
  const f = await FLOW();
  try {
    f.agent.items = SHEETS;
    // יום ההעלאה: בקשה ישנה, ואדם נועל לפני שהרשימה הגיעה אי פעם. נשאר פריט אחד באינדקס
    asUser(f.worker);
    const first = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 1 } as never)));
    await raw(`delete from material_items where plant_id = $1`, [f.p.plantId]);
    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId: first.view.history[0]!.id, itemKey: "HTS258" } as never)));
    assert.equal(((await raw(`select count(*)::int as n from material_items where plant_id = $1`, [f.p.plantId]))[0] as any).n, 1);
    f.agent.asked.length = 0;
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום 615/715", photo: f.PHOTO, qty: 1 } as never)));
    assert.ok(f.agent.asked.includes("purchased//0"), "the list is read");
    assert.match(f.sent.at(-1)!.mail!.subject, /מק"ט לא זוהה$/, "both directions exist: a person chooses, not the one item that happened to be known");

    // הרשימה מלפני יומיים: קוראים שוב. מהיום: לא
    await raw(`update material_items set listed_at = now() - interval '2 days' where plant_id = $1`, [f.p.plantId]);
    f.agent.asked.length = 0;
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום קצר 615/715", photo: f.PHOTO, qty: 1 } as never)));
    assert.ok(f.agent.asked.includes("purchased//0"), f.agent.asked.join());
    f.agent.asked.length = 0;
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 61.5x71.5", photo: f.PHOTO, qty: 1 } as never)));
    assert.deepEqual(f.agent.asked, ["purchased/HTS258/0"], "fresh: the one item only");

    // מק"ט נעול שאין לו יותר הזמנת רכש, על החומר עצמו: שואלים עליו פעם אחת, וההערה פעם אחת
    asUser(f.uid);
    const glueRequest = first.view.history[0]!.id;
    const ownKey = ((await raw(`select label_key from material_item_index where plant_id = $1 and item_key = 'HTS258' and label_key not like 'spec:%'`, [f.p.plantId]))[0] as any)?.label_key as string;
    assert.ok(ownKey, "'דבק' has no size: the lock is on the material itself");
    await raw(`update material_item_index set item_key = 'GONE' where plant_id = $1 and label_key = $2`, [f.p.plantId, ownKey]);
    await raw(`insert into material_items (plant_id, item_key, item_name, last_order, listed_at) values ($1, 'GONE', 'דבק', $2::jsonb, now() - interval '2 days')`, [f.p.plantId, JSON.stringify({ ...SHEETS[0], itemKey: "GONE", itemName: "דבק" })]);
    f.agent.asked.length = 0;
    const again = must(await f.whileAgent(api.findMaterialItem(glueRequest as never)));
    assert.equal(f.agent.asked.filter((a) => a === "purchased/GONE/0").length, 1, f.agent.asked.join());
    const note = again.view.history.find((h) => h.id === glueRequest)!.item?.note ?? "";
    assert.equal(note.split("המק\"ט הנעול GONE").length - 1, 1, note);
    assert.equal(((await raw(`select count(*)::int as n from material_items where plant_id = $1 and item_key = 'GONE'`, [f.p.plantId]))[0] as any).n, 0, "no purchase any more: out of the index");
  } finally {
    f.done();
  }
});

test("the server isn't connected (review 3.11): the mail says so and answers only from what was saved; never 'wasn't ordered'; after an hour of silence the locks and the index still answer, and the request is still counted", async (t) => {
  const f = await FLOW();
  try {
    f.agent.items = SHEETS;
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 615/715", photo: f.PHOTO, qty: 1 } as never)));
    // הסוכן שתק כמה דקות
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 5 * 60_000 });
    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 999/555", photo: f.PHOTO, qty: 1 } as never));
    let mail = f.sent.at(-1)!.mail!;
    assert.match(mail.subject, /מק"ט לא נבדק$/);
    assert.match(mail.text, /השרת של חשבשבת לא מחובר כרגע/);
    assert.doesNotMatch(mail.text, /לא הוזמנה/);
    assert.doesNotMatch(mail.text, /חיפוש:/, "nothing was searched now");

    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום 615/715", photo: f.PHOTO, qty: 1 } as never));
    mail = f.sent.at(-1)!.mail!;
    assert.match(mail.text, /אפשרויות: .*HTS258.*HTS263/);
    assert.match(mail.text, /לפי מה שנשמר מהבדיקה האחרונה/);

    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "ח\"צ 71.5x61.5 ארוך חום", photo: f.PHOTO, qty: 1 } as never));
    mail = f.sent.at(-1)!.mail!;
    assert.match(mail.subject, /HTS258 · רכש 14265$/);
    assert.match(mail.text, /הרכש האחרון מהבדיקה הקודמת/);
    assert.deepEqual(f.agent.asked, ["purchased//0"], "the agent was asked only before it went quiet");

    // הנעילה זוכרת רכש ישן, והרשימה ראתה חדש ממנו: החדש
    await raw(`insert into material_item_index (plant_id, label_key, item_key, item, source) values ($1, 'name:die:נעול ישן', 'HTS258', $2::jsonb, 'manual')`, [f.p.plantId, JSON.stringify({ ...SHEETS[0], number: 100, date: "2020-01-01" })]);
    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "נעול ישן", photo: f.PHOTO, qty: 1 } as never));
    assert.match(f.sent.at(-1)!.mail!.subject, /HTS258 · רכש 14265$/);

    // יותר משעה: הרישום של הסוכן פג. מה שנשמר עדיין עונה, והבקשה נספרת
    f.hq.useHashStore("memory");
    const before = must(await api.listMaterials("die" as never)).lookup;
    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 61.5*71.5", photo: f.PHOTO, qty: 1 } as never));
    assert.match(f.sent.at(-1)!.mail!.subject, /HTS258 · רכש 14265$/);
    // השעון של המסד עצר עם השעון של הבדיקה, אז לפי השם ולא לפי הזמן
    assert.equal(((await raw(`select path from material_lookup_log where plant_id = $1 and name = $2`, [f.p.plantId, "חצ חום ארוך 61.5*71.5"]))[0] as any).path, "index");
    assert.equal(before, null, "a worker doesn't get the numbers");

    // אין אינדקס בכלל, ויש נעילה של אדם: היא עדיין עונה
    await raw(`delete from material_items where plant_id = $1`, [f.p.plantId]);
    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 71.5*61.5", photo: f.PHOTO, qty: 1 } as never));
    assert.match(f.sent.at(-1)!.mail!.subject, /מק"ט לא נבדק$|HTS258/);
    await raw(`insert into material_item_index (plant_id, label_key, item_key, item, source) values ($1, 'name:die:נעול בלבד', 'HTS258', $2::jsonb, 'manual')`, [f.p.plantId, JSON.stringify(SHEETS[0])]);
    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "נעול בלבד", photo: f.PHOTO, qty: 1 } as never));
    assert.match(f.sent.at(-1)!.mail!.subject, /HTS258 · רכש 14265$/);
    assert.equal(((await raw(`select path from material_lookup_log where plant_id = $1 and name = 'נעול בלבד'`, [f.p.plantId]))[0] as any).path, "lock");
  } finally {
    t.mock.timers.reset();
    f.done();
  }
});

test("offline with no list ever read (review 3.11): one item left by a lock is not a list, so it isn't 'found'", async (t) => {
  const f = await FLOW();
  try {
    f.agent.items = SHEETS;
    asUser(f.worker);
    const first = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 1 } as never)));
    await raw(`delete from material_items where plant_id = $1`, [f.p.plantId]);
    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId: first.view.history[0]!.id, itemKey: "HTS258" } as never)));
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 5 * 60_000 });
    asUser(f.worker);
    must(await api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום 615/715", photo: f.PHOTO, qty: 1 } as never));
    const mail = f.sent.at(-1)!.mail!;
    assert.doesNotMatch(mail.subject, /HTS258 · רכש 14265$/, "not as if it were the answer");
    assert.match(mail.text, /השרת של חשבשבת לא מחובר כרגע/);
  } finally {
    t.mock.timers.reset();
    f.done();
  }
});

test("what a person changed is counted (review 3.11): a confirmation and then a change is a correction, and a retry afterwards doesn't lose it", async () => {
  const f = await FLOW();
  try {
    f.agent.items = SHEETS;
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "חצ חום ארוך 615/715", photo: f.PHOTO, qty: 1 } as never)));
    const requestId = await oneRequest(f.p.plantId);
    asUser(f.uid);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "HTS258" } as never)));
    assert.equal(must(await api.listMaterials("die" as never)).lookup!.corrected, 0, "the same item: a confirmation");
    must(await f.whileAgent(api.lockItemForMaterial({ requestId, itemKey: "HTS263" } as never)));
    assert.equal(must(await api.listMaterials("die" as never)).lookup!.corrected, 1, "and then another item");
    assert.equal((await lastLog(f.p.plantId)).corrected_key, "HTS263", "the log keeps what the person decided last");
    must(await f.whileAgent(api.findMaterialItem(requestId as never)));
    assert.equal(must(await api.listMaterials("die" as never)).lookup!.corrected, 1, "a retry after the lock");
  } finally {
    f.done();
  }
});

test("the learning loop (owner 30.11: 'אין לולאת למידה בין התמונה של העובד שאינה מזוהה לפעמים, לבין מה שבפועל אמרתי שצריך'): a person's correction answers the next photo of the same label, read in another spelling, before any AI; an unknown goes to the AI with the closest corrections as hints; another plant learns nothing; the accuracy counts it", async () => {
  const f = await FLOW();
  const eukalin = { product: "Eukalin 4197DD 240", manufacturer: "Eukalin GmbH", codes: ["130 196"] };
  try {
    f.agent.items = [item("DBK", "דבק פלסטי לבן", { number: 14600 }), item("MIT429", "דבק חם", { number: 14700 })];
    f.ctl.pick = "DBK";
    asUser(f.worker);
    // הצילום הראשון: ה־AI ניחש לא נכון, והבעלים תיקן
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    assert.equal(f.ctl.picks, 1);
    asUser(f.uid);
    const first = await oneRequest(f.p.plantId);
    must(await f.whileAgent(api.lockItemForMaterial({ requestId: first, itemKey: "MIT429" } as never)));

    // צילום חדש של אותה תווית, שנקרא אחרת (חומר אחר בתחנה אחרת): הזיכרון עונה, בלי בחירה של AI
    const onKba = await personIn(f.p.plantId, f.uid)("דפס", { machine: "kba" });
    f.ctl.label = eukalin;
    asUser(onKba);
    const second = must(await f.whileAgent(api.requestMaterial({ centerId: "print", materialId: "", name: "דבק", photo: f.PHOTO, qty: 2 } as never)));
    assert.equal(f.ctl.reads, 2, "the new photo is read once");
    assert.equal(f.ctl.picks, 1, "no AI choice: the memory answered");
    assert.equal(second.view.history[0]!.order?.itemKey, "MIT429");
    assert.equal(second.view.history[0]!.order?.unsure, false, "the same label: identified");
    const mail = f.sent.at(-1)!.mail!;
    assert.match(mail.subject, /דבק × 2 · MIT429 · רכש 14700$/);
    assert.match(mail.text, /לפי: אותה תווית · כמו שאדם קבע קודם/);
    assert.equal((await lastLog(f.p.plantId)).path, "memory");
    const index = (await raw(`select item_key, source from material_item_index where plant_id = $1 and label_key = $2`, [f.p.plantId, "label:EUKALIN 4197DD 240"]))[0] as any;
    assert.deepEqual([index?.item_key, index?.source], ["MIT429", "match"], "locked like a sure match, so a repeat asks about that item alone");

    // תווית לא מוכרת: ל־AI, עם התיקון הקרוב כרמז
    f.ctl.label = { product: "EUKALIN 7185 VL 100", manufacturer: "EUKALIN", codes: ["130182"] };
    asUser(f.uid);
    must(await f.whileAgent(api.requestMaterial({ centerId: "glue", materialId: "", name: "דבק", photo: f.PHOTO, qty: 1 } as never)));
    assert.equal(f.ctl.picks, 2);
    assert.deepEqual(f.ctl.hints, ["Label: EUKALIN 4197 DD 240 · EUKALIN · 130196 → a person chose MIT429 (the system had guessed DBK)"]);

    // מספר הדיוק במסך המנהל: 1 מתוך 3 זוהה בלי תיקון
    asUser(f.uid);
    const view = must(await api.listMaterials("die" as never));
    assert.equal(view.lookup?.total, 3, "the whole plant, every station");
    assert.equal(view.lookup?.accurate, 1);
    assert.equal(view.lookup?.corrected, 1);
  } finally {
    f.done();
  }
  // מפעל אחר לא לומד מהתיקון של המפעל הזה
  const g = await FLOW();
  try {
    g.agent.items = [item("DBK", "דבק פלסטי לבן"), item("MIT429", "דבק חם")];
    g.ctl.label = eukalin;
    asUser(g.worker);
    must(await g.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: g.PHOTO, qty: 1 } as never)));
    assert.equal(g.ctl.picks, 1, "another plant: no memory, so the AI is asked");
    assert.deepEqual(g.ctl.hints, [], "and gets no hints from another plant");
    assert.notEqual((await lastLog(g.p.plantId)).path, "memory");
  } finally {
    g.done();
  }
});

test("the worker's repeat order (owner 30.11): each material says when the one looking asked for it, and its item code for search; the history marks his own requests; another person sees them as not his", async () => {
  const f = await FLOW();
  try {
    asUser(f.worker);
    const sent = must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    const m = sent.view.materials[0]!;
    assert.ok(m.mineAt, "he asked for it");
    assert.equal(m.itemKey, "MIT429", "searchable by item code");
    assert.equal(sent.view.history[0]!.mine, true);
    asUser(f.uid);
    const other = must(await api.listMaterials("die" as never));
    assert.equal(other.materials[0]!.mineAt, "", "the owner never asked for it");
    assert.ok(other.materials[0]!.lastAt, "but the station did");
    assert.equal(other.history[0]!.mine, false);
  } finally {
    f.done();
  }
});

// MATERIAL-PICK-2 (the owner 30.11: "הקוד הנכון הוא מהתווית במקרה זה! בחשבשבת טעות הקלדה!"): the label is the truth, Hashavshevet has the typo.
test("a one-digit label match: the label code becomes the item's alias, the next scan is exact, a warning shows on the request and the PO line, and the PO keeps Hashavshevet's own item key", async () => {
  const f = await FLOW();
  try {
    must(await mods.setModule({ id: "purchasing", enabled: true }));
    pu.usePoRates(async (cs) => Object.fromEntries(cs.map((c) => [c, 3.9])));
    const right = item("988722212000", "דבק למינטור 727 (MIT1398)", { alterNum: "MIT1398", accountKey: "21500" });
    f.agent.items = [OTHERS[0]!, right];
    f.ctl.label = { product: "TG-727", manufacturer: "", codes: ["9887222212000"] };
    asUser(f.worker);
    const sentBefore = f.sent.length;
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק", photo: f.PHOTO, qty: 3 } as never)));
    const req1 = ((await raw(`select id, hash_item from material_requests where plant_id = $1 order by created_at limit 1`, [f.p.plantId])) as any[])[0];
    const hi1 = typeof req1.hash_item === "string" ? JSON.parse(req1.hash_item) : req1.hash_item;
    assert.equal(hi1.item.itemKey, "988722212000", "linked to the item, not to the label's code");
    assert.deepEqual(hi1.typo, { labelCode: "9887222212000", itemKey: "988722212000" }, "flagged");
    assert.match(f.sent[sentBefore]!.mail!.text, /הקוד בתווית \(9887222212000\) שונה בספרה אחת מהמק"ט בחשבשבת \(988722212000\)/, "the request mail carries the warning");
    const alias = (await raw(`select item_key, source from material_item_index where plant_id = $1 and label_key = 'code:9887222212000'`, [f.p.plantId])) as any[];
    assert.deepEqual(alias.map((a) => [a.item_key, a.source]), [["988722212000", "manual"]], "the label code is the item's alias");
    assert.equal((await raw(`select 1 from material_item_index where plant_id = $1 and label_key like 'typo:%'`, [f.p.plantId])).length, 1, "one flag per item");

    // the second scan of this label (another material, another product text): exact through the alias, no edit distance, and still warned
    f.ctl.label = { product: "ANOTHER TEXT", manufacturer: "", codes: ["9887222212000"] };
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק שני", photo: f.PHOTO, qty: 1 } as never)));
    const req2 = ((await raw(`select r.id, r.hash_item, (select path from material_lookup_log where request_id = r.id order by created_at desc limit 1) as path from material_requests r where r.plant_id = $1 order by r.created_at desc limit 1`, [f.p.plantId])) as any[])[0];
    assert.notEqual(req2.id, req1.id);
    assert.equal(req2.path, "lock", "exact, from the alias");
    const hi2 = typeof req2.hash_item === "string" ? JSON.parse(req2.hash_item) : req2.hash_item;
    assert.equal(hi2.item.itemKey, "988722212000");
    assert.deepEqual(hi2.typo, { labelCode: "9887222212000", itemKey: "988722212000" });
    assert.equal((await raw(`select 1 from material_item_index where plant_id = $1 and label_key like 'typo:%'`, [f.p.plantId])).length, 1, "still one flag for the item");

    // the PO draft: Hashavshevet's own key, plus the warning
    asUser(f.uid);
    const { id } = must(await pu.purchaseDraft({ requestIds: [req1.id] }));
    const o = must(await pu.purchaseOrder(id));
    assert.equal(o.lines[0]!.itemKey, "988722212000", "the key Hashavshevet knows, not the label's");
    assert.deepEqual(o.lines[0]!.typo, { labelCode: "9887222212000", itemKey: "988722212000" });

    // the manager marks it handled: the warning goes, the item and its alias stay
    const { markTypoHandled } = f.mi;
    await markTypoHandled({ plantId: f.p.plantId, itemKey: "988722212000" });
    assert.equal(must(await pu.purchaseOrder(id)).lines[0]!.typo, undefined);
    f.ctl.label = { product: "THIRD", manufacturer: "", codes: ["9887222212000"] };
    asUser(f.worker);
    must(await f.whileAgent(api.requestMaterial({ centerId: "die", materialId: "", name: "דבק שלישי", photo: f.PHOTO, qty: 1 } as never)));
    const req3 = ((await raw(`select hash_item from material_requests where plant_id = $1 order by created_at desc limit 1`, [f.p.plantId])) as any[])[0];
    const hi3 = typeof req3.hash_item === "string" ? JSON.parse(req3.hash_item) : req3.hash_item;
    assert.equal(hi3.item.itemKey, "988722212000");
    assert.equal(hi3.typo, undefined, "handled: not listed again");
  } finally {
    f.done();
  }
});
