// לקוח עם הרבה כתובות (הבעלים 30.11): "נדרשת בחירת כתובת". בשיבוץ משלוח ובסריקת משטח קודם בוחרים כתובת מוכרת (או חדשה, עם עיר), ורק אז ממשיכים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import { readAddressPick, resolvePick } from "@/lib/mes/api/address-pick";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { loadPallets } from "@/lib/mes/driver-load.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();

async function plant() {
  const uid = `ap-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל מחסן", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל כתובות" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}
let seq = 0;
async function job(customer: string, qty = 100) {
  const jobNo = String(710000 + Math.floor(Math.random() * 50000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "ITEM-1", description: "קופסה", qty, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const pallet = must(await createPallet({ woId, qty, print: false } as never)).destWoNo as string;
  return { orderId, woId, pallet, qty };
}
async function card(plantId: string, customer: string, flag: boolean) {
  const id = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, address, city, address_pick_required) values ($1, $2, $3, 'התעשייה 1', 'חיפה', $4)`, [id, plantId, customer, flag]);
  return id;
}
const places = async (plantId: string, customer: string) =>
  (await raw(`select l.id, l.address from customer_ship_locations l join customers c on c.id = l.customer_id where c.plant_id = $1 and c.name = $2 order by l.seq`, [plantId, customer])) as { id: string; address: string }[];
const addLoc = async (cardId: string, plantId: string, address: string) => {
  const id = crypto.randomUUID();
  await raw(`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc) values ($1, $2, $3, 1, '', $4, 'רונית', '052-1111111', '', false, null, false)`, [id, plantId, cardId, address]);
  return id;
};
const scan = (code: string, pick?: object) => api.scanPallet({ code, samePlace: false, ...(pick ? { pick } : {}) } as never) as Promise<R<api.ScanReply>>;
const fresh = (over: object = {}) => ({ street: "הנגב 5", city: "אשדוד", contact: "דני", phone: "050-1234567", note: "שער אחורי", ...over });

test("card flag: saved and read back on the customer card; the known address list is the card's list", async () => {
  const plantId = await plant();
  const cardId = await card(plantId, "לקוח דגל", false);
  assert.equal(must(await api.customerSites({ id: cardId, name: "" } as never))!.addressPick, false);
  const cur = must(await api.customerSites({ id: cardId, name: "" } as never))!;
  must(await api.saveCustomerSites({ ...cur, customerId: cardId, addressPick: true } as never));
  assert.equal(must(await api.customerSites({ id: cardId, name: "" } as never))!.addressPick, true);
  // an old tab that does not send the flag leaves it as it is
  must(await api.saveCustomerSites({ ...cur, customerId: cardId, addressPick: undefined } as never));
  assert.equal(must(await api.customerSites({ id: cardId, name: "" } as never))!.addressPick, true);
});

test("scan: a flagged customer is asked for an address first, the pallet is not added; a known address is chosen and goes on the draft note", async () => {
  const plantId = await plant();
  const cardId = await card(plantId, "לקוח סריקה", true);
  const loc = await addLoc(cardId, plantId, "הנגב 5, אשדוד");
  const j = await job("לקוח סריקה");
  const first = must(await scan(j.pallet));
  assert.equal(first.kind, "addressPick");
  assert.equal((first as { places: unknown[] }).places.length, 1);
  assert.equal(must(await api.getScanDrafts()).length, 0, "nothing was added before the address was chosen");
  const done = must(await scan(j.pallet, { locationId: loc }));
  assert.equal(done.kind, "added");
  const doc = (await raw(`select ship_address, ship_location_id, ship_contact, ship_phone from deliveries where id = $1`, [(done as { draft: { docId: string } }).draft.docId]))[0] as any;
  assert.equal(doc.ship_address, "הנגב 5, אשדוד");
  assert.equal(doc.ship_location_id, loc);
  assert.equal(doc.ship_contact, "רונית");
  // another order opens its own draft, so it is asked again; the same pallet scanned again stays in its draft without a question
  const j2 = await job("לקוח סריקה");
  assert.equal(must(await scan(j2.pallet)).kind, "addressPick");
});

test("scan: a new address needs a city; saved to the customer once (same street and city on the next draft: no duplicate)", async () => {
  const plantId = await plant();
  await card(plantId, "לקוח חדש", true);
  const a = await job("לקוח חדש");
  const bad = await scan(a.pallet, fresh({ city: "" }));
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /עיר/);
  assert.equal((await places(plantId, "לקוח חדש")).length, 0);
  assert.equal(must(await scan(a.pallet, fresh())).kind, "added");
  assert.deepEqual((await places(plantId, "לקוח חדש")).map((p) => p.address), ["הנגב 5, אשדוד"]);
  const row = (await raw(`select d.ship_address, d.ship_contact, d.ship_phone, d.ship_info from deliveries d join ship_scans s on s.delivery_id = d.id where s.plant_id = $1`, [plantId]))[0] as any;
  assert.equal(row.ship_address, "הנגב 5, אשדוד");
  assert.equal(row.ship_contact, "דני");
  // another order (another draft): the same address in other spelling is one place
  const b = await job("לקוח חדש");
  assert.equal(must(await scan(b.pallet, fresh({ street: " הנגב  5", city: "אשדוד " }))).kind, "added");
  assert.equal((await places(plantId, "לקוח חדש")).length, 1);
});

test("scan: a customer without the flag is not asked", async () => {
  const plantId = await plant();
  await card(plantId, "לקוח רגיל", false);
  const j = await job("לקוח רגיל");
  assert.equal(must(await scan(j.pallet)).kind, "added");
});

test("driver phone: the same picker contract, needPick, then the chosen address is applied", async () => {
  const plantId = await plant();
  const cardId = await card(plantId, "לקוח נהג", true);
  const loc = await addLoc(cardId, plantId, "הנגב 5, אשדוד");
  const j = await job("לקוח נהג");
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית כתובות" } as never));
  void pairCode;
  const device = (await raw(`select * from driver_devices where plant_id = $1 and name = 'משאית כתובות'`, [plantId]))[0] as any;
  const first = await loadPallets(device, [j.pallet]);
  assert.equal(first.added.length, 0);
  assert.equal(first.needPick.length, 1);
  assert.equal(first.needPick[0]!.customer, "לקוח נהג");
  assert.equal(first.needPick[0]!.places[0]!.id, loc);
  const second = await loadPallets(device, [j.pallet], { "לקוח נהג": { locationId: loc } });
  assert.equal(second.added.length, 1);
  assert.equal(second.needPick.length, 0);
});

test("assign: a flagged customer's note is not scheduled until an address is chosen; unflagged and removal are not blocked", async () => {
  const plantId = await plant();
  const cardId = await card(plantId, "לקוח שיבוץ", true);
  const loc = await addLoc(cardId, plantId, "הנגב 5, אשדוד");
  await card(plantId, "לקוח שיבוץ חופשי", false);
  const noteOf = async (customer: string) => {
    const j = await job(customer);
    const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: j.qty }], shipAddress: "הרצל 1" } as never)).id as string;
    must(await api.issueDelivery(id as never));
    return id;
  };
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית 1" } as never));
  void pairCode;
  const deviceId = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === "משאית 1")!.id;
  const flagged = await noteOf("לקוח שיבוץ");
  const free = await noteOf("לקוח שיבוץ חופשי");
  assert.deepEqual(must(await api.addressPickNeeds({ ids: [flagged, free] } as never)).map((n) => n.key), [flagged]);
  const refused = await api.assignTrucks({ day: DAY, ids: [flagged], deviceId } as never);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /נדרשת בחירת כתובת/);
  must(await api.assignTrucks({ day: DAY, ids: [free], deviceId } as never));
  // choose a known address with the same path as "another place", then it can be scheduled
  must(await api.setDeliveryPlace({ day: DAY, key: flagged, locationId: loc, address: "" } as never));
  assert.equal(must(await api.addressPickNeeds({ ids: [flagged] } as never)).length, 0);
  must(await api.assignTrucks({ day: DAY, ids: [flagged], deviceId } as never));
  // taking it off the truck is always allowed
  must(await api.assignTrucks({ day: DAY, ids: [flagged], deviceId: "" } as never));
});

test("tenant isolation: another plant's flag and places do not apply", async () => {
  const a = await plant();
  const cardA = await card(a, "לקוח בידוד", true);
  const locA = await addLoc(cardA, a, "הנגב 5, אשדוד");
  const b = await plant();
  await card(b, "לקוח בידוד", false);
  const j = await job("לקוח בידוד");
  assert.equal(must(await scan(j.pallet)).kind, "added", "plant B's customer has no flag, plant A's flag does not leak");
  const steal = await scan((await job("לקוח בידוד")).pallet, { locationId: locA });
  assert.equal(steal.ok && steal.data.kind, "added", "unflagged: a foreign place id is ignored, not applied");
  assert.equal((await places(b, "לקוח בידוד")).length, 0);
});

// ---- הטלפון של הנהג (LOGIX, public/driver-app/home.html): תחנה בלי כתובת שנבחרה לא נחתמת ולא נמסרת חלקית ----
import { handleDriverApp } from "@/lib/mes/driver-app.server";

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);
const PNG = "iVBORw0KGgo=";

async function driverStop(customer: string, flagged: boolean) {
  const plantId = await plant();
  const cardId = await card(plantId, customer, flagged);
  const loc = await addLoc(cardId, plantId, "הנגב 5, אשדוד");
  const j = await job(customer);
  const noteId = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: j.qty }], shipAddress: "הרצל 1" } as never)).id as string;
  must(await api.issueDelivery(noteId as never));
  const code = must(await api.getDelivery(noteId as never)).signCode as string;
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית נהג" } as never));
  const token = ((await (await call("pair", { code: pairCode })).json()) as { token: string }).token;
  const dev = (await raw(`select id from driver_devices where plant_id = $1 and name = 'משאית נהג'`, [plantId]))[0] as { id: string };
  await raw(`insert into truck_assignments (plant_id, day, device_id, delivery_id) values ($1, $2::date, $3, $4)`, [plantId, DAY, dev.id, noteId]);
  const stop = { key: noteId, noteIds: [noteId], docNos: ["1"], customer, address: "הרצל 1", lat: 32.3, lng: 34.8, hours: "", windows: null, minutes: 10, warnings: [], blocked: false, skipped: false, eta: "", margin: null, estimated: true, pallets: 1 };
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, approved_at) values ($1, $2, $3::date, 'approved', $4::jsonb, now())`, [plantId, dev.id, DAY, JSON.stringify([stop])]);
  return { plantId, token, noteId, code, loc };
}
const planOf = async (token: string) => ((await (await call("plan", {}, token)).json()) as { stops: { pick?: { customer: string; ids: string[]; places: { id: string; address: string }[] }; codes: string[] }[] }).stops[0]!;

test("driver app: a flagged stop carries the picker, signing and partial delivery are refused until an address is chosen, then it signs", async () => {
  const s = await driverStop("לקוח נהג דגל", true);
  const stop = await planOf(s.token);
  assert.equal(stop.pick?.customer, "לקוח נהג דגל");
  assert.deepEqual(stop.pick?.ids, [s.noteId]);
  assert.equal(stop.pick?.places[0]?.id, s.loc);
  const refused = await call("sign", { query: s.code, signer: "ישראל", png: PNG, at: new Date().toISOString(), method: "plan" }, s.token);
  assert.equal(refused.status, 409);
  assert.equal(((await refused.json()) as { error: string }).error, "address_pick_required");
  assert.equal((await call("partial", { query: s.code }, s.token)).status, 409);
  const picked = await call("pick-stop", { ids: [s.noteId], pick: { locationId: s.loc } }, s.token);
  assert.equal(picked.status, 200);
  const note = (await raw(`select ship_address, ship_location_id from deliveries where id = $1`, [s.noteId]))[0] as any;
  assert.equal(note.ship_address, "הנגב 5, אשדוד");
  assert.equal(note.ship_location_id, s.loc);
  assert.equal((await planOf(s.token)).pick, undefined, "no picker once chosen");
  assert.notEqual((await call("sign", { query: s.code, signer: "ישראל", png: PNG, at: new Date().toISOString(), method: "plan" }, s.token)).status, 409, "no longer stopped by the address rule");
});

test("driver app: a new address needs a city, is saved to the customer once, contact goes on the note; an unflagged stop has no picker", async () => {
  const s = await driverStop("לקוח נהג חדש", true);
  const noCity = await call("pick-stop", { ids: [s.noteId], pick: fresh({ city: "" }) }, s.token);
  assert.equal(noCity.status, 409);
  assert.match(((await noCity.json()) as { message: string }).message, /עיר/);
  assert.equal((await places(s.plantId, "לקוח נהג חדש")).length, 1, "only the card's own place, nothing saved");
  assert.equal((await call("pick-stop", { ids: [s.noteId], pick: fresh({ street: "הרצל 9" }) }, s.token)).status, 200);
  assert.equal((await places(s.plantId, "לקוח נהג חדש")).length, 2);
  const row = (await raw(`select ship_address, ship_contact, ship_phone, ship_info from deliveries where id = $1`, [s.noteId]))[0] as any;
  assert.deepEqual([row.ship_address, row.ship_contact, row.ship_phone, row.ship_info], ["הרצל 9, אשדוד", "דני", "050-1234567", "שער אחורי"]);
  const free = await driverStop("לקוח נהג חופשי", false);
  assert.equal((await planOf(free.token)).pick, undefined);
  assert.notEqual((await call("sign", { query: free.code, signer: "ישראל", png: PNG, at: new Date().toISOString(), method: "plan" }, free.token)).status, 409);
});

test("driver app: a phone cannot choose an address for another truck's or another plant's note", async () => {
  const a = await driverStop("לקוח נהג בידוד", true);
  const b = await driverStop("לקוח נהג בידוד", true);
  const res = await call("pick-stop", { ids: [a.noteId], pick: { locationId: b.loc } }, b.token);
  assert.equal(res.status, 409);
  assert.equal(((await raw(`select ship_location_id from deliveries where id = $1`, [a.noteId]))[0] as any).ship_location_id, null);
});

// חיפוש מקום (הבעלים 3.12): מקום שנבחר מהחיפוש נשמר עם שם ומיקום, דרך אותו מסלול; "אל תשמור ברשימה" רק במסמך
test("place search: a picked place is saved to the customer with its name and coordinates, once; a bad coordinate is dropped", async () => {
  const plantId = await plant();
  await card(plantId, "ספק בלי כתובת", false);
  const sql = await getSql();
  const pick = readAddressPick({ street: "רעי 5", city: "קדומים", label: "ג.ר אריזות", lat: 32.2, lng: 35.15 })!;
  assert.deepEqual(pick, { street: "רעי 5", city: "קדומים", contact: "", phone: "", note: "", label: "ג.ר אריזות", lat: 32.2, lng: 35.15 });
  const placed = await resolvePick(sql, plantId, "ספק בלי כתובת", pick);
  assert.equal(placed.address, "רעי 5, קדומים");
  assert.deepEqual([placed.lat, placed.lng], [32.2, 35.15]);
  const row = (await raw(`select label, lat, lng from customer_ship_locations where id = $1`, [placed.locationId]))[0] as any;
  assert.equal(row.label, "ג.ר אריזות");
  assert.deepEqual([Number(row.lat), Number(row.lng)], [32.2, 35.15]);
  // the same place again: no duplicate
  const again = await resolvePick(sql, plantId, "ספק בלי כתובת", pick);
  assert.equal(again.locationId, placed.locationId);
  assert.equal((await places(plantId, "ספק בלי כתובת")).length, 1);
  // a coordinate outside Israel is not kept
  const far = readAddressPick({ street: "x", city: "y", lat: 48.8, lng: 2.3 })!;
  assert.equal("lat" in far, false);
});

test("place search: 'do not save to the list' keeps the place on the document only, and needs no city", async () => {
  const plantId = await plant();
  await card(plantId, "לקוח בלי רשימה", false);
  const sql = await getSql();
  const pick = readAddressPick({ street: "מפעל הצפון", city: "", label: "מפעל", lat: 32.9, lng: 35.3, keep: false })!;
  const placed = await resolvePick(sql, plantId, "לקוח בלי רשימה", pick);
  assert.equal(placed.address, "מפעל הצפון");
  assert.equal(placed.locationId, "");
  assert.deepEqual([placed.lat, placed.lng], [32.9, 35.3]);
  assert.equal((await places(plantId, "לקוח בלי רשימה")).length, 0);
  // with the list on (the default), a city is still required
  await assert.rejects(resolvePick(sql, plantId, "לקוח בלי רשימה", readAddressPick({ street: "מפעל הצפון", city: "" })!), /עיר/);
});

test("place search: the customer card keeps the coordinates of a picked place, and drops them when the address is typed over", async () => {
  const plantId = await plant();
  const cardId = await card(plantId, "כרטיס עם מקום", false);
  const cur = must(await api.customerSites({ id: cardId, name: "" } as never))!;
  const loc = (address: string, over: object = {}) => ({ id: "", label: "ג.ר", address, contactName: "", contactPhone: "", hours: "", needsCoord: false, coordHours: 0, customerDoc: false, ...over });
  must(await api.saveCustomerSites({ ...cur, customerId: cardId, locations: [loc("רעי 5, קדומים", { lat: 32.2, lng: 35.15 })] } as never));
  const id = ((await raw(`select id, lat, lng from customer_ship_locations where customer_id = $1`, [cardId])) as any[])[0];
  assert.deepEqual([Number(id.lat), Number(id.lng)], [32.2, 35.15]);
  // saved again as it is (the tab sends no coordinates): they stay
  must(await api.saveCustomerSites({ ...cur, customerId: cardId, locations: [loc("רעי 5, קדומים", { id: id.id })] } as never));
  assert.equal(Number(((await raw(`select lat from customer_ship_locations where id = $1`, [id.id])) as any[])[0].lat), 32.2);
  // the address typed over: the old coordinates go
  must(await api.saveCustomerSites({ ...cur, customerId: cardId, locations: [loc("רעי 6, קדומים", { id: id.id })] } as never));
  assert.equal(((await raw(`select lat from customer_ship_locations where id = $1`, [id.id])) as any[])[0].lat, null);
});
