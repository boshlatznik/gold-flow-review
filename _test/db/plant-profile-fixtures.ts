/**
 * Fixed inputs for the plant-profile snapshot test (plant-profile.test.ts) and the generator that wrote the golden files
 * (plant-profile.golden.ts, run once on main before the documents read the plant's profile). Every value is fixed: no "now",
 * no random number, so the same input renders the same bytes on any day.
 */
import { readFileSync } from "node:fs";
import { emptyCoc, type CocData } from "@/lib/mes/rules/coc";
import type { QuoteDoc } from "@/lib/mes/rules/quote-doc";
import type { TechSheet } from "@/lib/mes/rules/tech-sheet";

export const GOLDEN_DIR = "_test/golden/plant-profile";

/** A real issued note (issued in PGlite by the generator, dates frozen) */
export function deliveryDoc(): Record<string, unknown> {
  return JSON.parse(readFileSync(`${GOLDEN_DIR}/delivery-doc.json`, "utf8")) as Record<string, unknown>;
}

export function signSlip(lang: "he" | "en", shipping: boolean): Record<string, unknown> {
  return {
    id: "fixture-pallet",
    palletNo: "190500/2",
    qty: 4500,
    copies: 1,
    withLogo: true,
    woNo: "190500",
    destWoNo: "",
    customer: "לקוח לדוגמה",
    orderNo: "PO-7788",
    itemCode: "BOX-1",
    description: "קופסה 20x10x5",
    fromCenter: "הדפסה",
    toCenter: shipping ? "ממתין למשלוח" : "שטאנץ",
    machineName: "היידלברג",
    operatorName: "דני",
    printerName: "office",
    createdAt: "2026-12-01T08:30:00.000Z",
    remain: 0,
    kind: "pallet",
    printError: "",
    lot: "LOT 5",
    fromCenterId: shipping ? "pack" : "print",
    perCarton: 100,
    destMachine: "",
    lang,
    cartons: shipping ? { total: 4500, perCarton: 100, cartons: 45, last: 0 } : null,
  };
}

export function quoteDoc(): QuoteDoc {
  return {
    quoteNo: "Q-26-0042",
    date: "2026-12-01T08:30:00.000Z",
    version: 1,
    to: { name: "לקוח לדוגמה", address: "הרצל 1", city: "חיפה", phone: "04-0000000", contact: "רונית" },
    product: { title: "קופסה מתקפלת", spec: "בריסטול 300 גרם · 4 צבעים", finishes: "למינציה מט", dims: "200×100×50", blank: "420×310", svg: "", image: "" },
    rows: [
      { qty: 1000, unit: 1.69, total: 1690 },
      { qty: 5000, unit: 0.835, total: 4175 },
    ],
    vatRate: 18,
    notes: ["המחירים אינם כוללים מע״מ", "תוקף ההצעה 30 יום"],
    seller: "רונית",
  };
}

export function cocData(): CocData {
  return {
    ...emptyCoc(),
    date: "2026-12-01",
    customer: "לקוח לדוגמה",
    itemCode: "BOX-1",
    description: "קופסה 20x10x5",
    po: "PO-7788",
    job: "190500",
    qty: 4500,
    docNo: "M00123/26",
    process: ["הדפסה", "חיתוך בשטאנץ", "הדבקה"],
    pack: { perCarton: 100, cartons: 45, pallets: 1, grossKg: 320, labels: true, glued: true, note: "" },
  };
}

export function techSheet(): TechSheet {
  return {
    no: "190500",
    tag: "",
    name: "קופסה 20x10x5",
    who: ["לקוח לדוגמה", "PO-7788"],
    keys: [{ k: "כמות", v: "4,500" }],
    route: ["הדפסה", "שטאנץ"],
    rows: [],
    notes: [],
    missing: 0,
    by: "דני",
  };
}
