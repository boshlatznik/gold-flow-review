// מקום אספקה חדש בטופס ההזמנה (הבעלים 13.12.2026: "ניתן רק לבחור מהרשימה - נדרשת אפשרות להכנסת מקום חדש").
// "+ מקום אספקה חדש" בבחירת המקום מכרטיס הלקוח: ממלאים את השדות, המקום משמש להזמנה ונשמר בכרטיס הלקוח לפעם הבאה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { he } from "@/lib/i18n/he";
import { en } from "@/lib/i18n/en";
import { hi } from "@/lib/i18n/hi";
import { th } from "@/lib/i18n/th";
import { israelYmd } from "@/lib/mes/rules/dates";
import { shipPlaceToSave, siteMatchesHead } from "@/lib/mes/rules/order-form";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const KEYS = ["place.fromCard", "place.pick", "place.new", "place.newHint", "place.save", "place.noSites"] as const;

test("the new-place texts are in every book, and the order form offers the new place and the save box", () => {
  for (const key of KEYS) {
    assert.ok((he as Record<string, string>)[key], `he ${key}`);
    for (const book of [en, hi, th]) assert.ok((book.ui as Record<string, string>)[key], `ui ${key}`);
  }
  const form = readFileSync("src/routes/_app/order.tsx", "utf8");
  assert.match(form, /<option value="new">\{t\("place\.new"\)\}<\/option>/);
  assert.match(form, /\{t\("place\.save"\)\}/);
  assert.match(form, /savePlace: head\.savePlace && placeSavable/);
});

test("shipPlaceToSave: address with the city, nothing for pickup or with no address", () => {
  assert.deepEqual(
    shipPlaceToSave({ shipAddress: "החרש 5", shipToCity: "חולון", shipToName: "מחסן דרום", shipToContact: "אבי", shipToPhone: "050-1234567", shipHours: "08:00-14:00" }),
    { label: "מחסן דרום", address: "החרש 5, חולון", contactName: "אבי", contactPhone: "050-1234567", hours: "08:00-14:00" },
  );
  assert.equal(shipPlaceToSave({ shipAddress: "החרש 5, חולון", shipToCity: "חולון" })?.address, "החרש 5, חולון");
  assert.equal(shipPlaceToSave({ shipAddress: "  ", shipToCity: "חולון" }), null);
  assert.equal(shipPlaceToSave({ shipAddress: "החרש 5", deliveryMethod: "pickup" }), null);
  const sites = [{ label: "מרלוג", address: "מרלוג לקוח ו, צרעה", contact: "", phone: "", hours: "", needsCoord: false }];
  assert.equal(siteMatchesHead(sites, { deliverAddress: "מרלוג לקוח ו צרעה" }), true);
  assert.equal(siteMatchesHead(sites, { deliverAddress: "דרך ימית 14" }), false);
  assert.equal(siteMatchesHead(sites, { deliverAddress: "" }), false);
});

let seq = 0;
async function plant() {
  const uid = `np-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מקום חדש" })).plantId;
}

async function open(customer: string, spec: Record<string, string>, savePlace?: boolean) {
  return must(
    await api.createPurchaseOrder({
      customer,
      orderNo: `NP-${++seq}`,
      dueDate: israelYmd(),
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec,
      lines: [{ itemCode: `NP-${seq}`, description: "קרטון", qty: 100, unitPrice: "1", due: "", details: "" }],
      ...(savePlace === undefined ? {} : { savePlace }),
    } as never),
  );
}

const places = async (plantId: string, customer: string) =>
  (await raw(
    `select l.label, l.address, l.contact_name, l.contact_phone, l.hours from customer_ship_locations l join customers c on c.id = l.customer_id where c.plant_id = $1 and c.name = $2 order by l.seq`,
    [plantId, customer],
  )) as { label: string; address: string; contact_name: string; contact_phone: string; hours: string }[];

test("an order opened with a new delivery place saves it on the customer card, once", async () => {
  const plantId = await plant();
  const customer = "לקוח מקום חדש";
  const spec = { shipAddress: "דרך ימית 14", shipToCity: "מעלה אדומים", shipToName: "מחסן מזרח", shipToContact: "דנה", shipToPhone: "052-7654321", shipHours: "07:00-13:00" };
  const made = await open(customer, spec, true);
  assert.ok(made.orderCode);
  assert.deepEqual(await places(plantId, customer), [
    { label: "מחסן מזרח", address: "דרך ימית 14, מעלה אדומים", contact_name: "דנה", contact_phone: "052-7654321", hours: "07:00-13:00" },
  ]);
  // אותו מקום שוב (בכתיב אחר) — לא נפתח פעם שנייה
  await open(customer, { ...spec, shipAddress: "דרך ימית 14, מעלה אדומים" }, true);
  assert.equal((await places(plantId, customer)).length, 1);
  // the card lists it for the next order
  const card = must(await api.listCustomers()).find((c: { name: string }) => c.name === customer) as { sites?: { address: string }[] } | undefined;
  assert.deepEqual(card?.sites?.map((s) => s.address), ["דרך ימית 14, מעלה אדומים"]);
});

test("without the save mark, or for a pickup, the card is not changed", async () => {
  const plantId = await plant();
  const customer = "לקוח בלי שמירה";
  await open(customer, { shipAddress: "החרש 5", shipToCity: "חולון", shipToName: "חד פעמי" });
  await open(customer, { shipAddress: "החרש 5", shipToCity: "חולון" }, false);
  await open(customer, { shipAddress: "החרש 7", shipToCity: "חולון", deliveryMethod: "pickup" }, true);
  assert.deepEqual(await places(plantId, customer), []);
});
