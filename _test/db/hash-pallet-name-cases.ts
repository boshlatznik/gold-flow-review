// שלוש תעודות יצוא מומצאות (the owner 8.12.2026, פירוט המשטחים בשם השורה): פריט אחד על שני משטחים, כמה פריטים, וכמה כמויות שונות בקרטון.
// lines — שורות הקובץ כמו שנבנו לפני השינוי (שם השורה = תיאור הפריט); pack — מה שה־Packing List מדפיס מתחת לכל פריט (rules/packing-list).
// ה־golden (_test/golden/hash-export-pallets.json) נבנה מ־lines; בלי פריט, לקוח או מספר אמיתיים.
import type { HashLine } from "../../src/lib/mes/hashavshevet.ts";
import { noteFooter, type PackingLineIn } from "../../src/lib/mes/rules/packing-list.ts";

const ISO = "2026-12-10";
const head: Omit<HashLine, "itemCode" | "itemName" | "qty" | "jobNo" | "lineNo" | "altKey"> = {
  customerKey: "19001", customerName: "Example Labels Inc", address: "1 Sample Road", city: "Testville", phone: "", email: "", contact: "",
  docNo: 26100901, orderRef: 7001, customerOrder: "7001", date: ISO, details: "תעודת משלוח 26/P00901", price: 0, foreign: true, currency: "USD", rate: 3.5,
  weight: "420", incoterms: "EXW",
};
const pack = (qty: number, perCarton: number, over: Partial<PackingLineIn> = {}): PackingLineIn => ({
  qty, perCarton, cartons: Math.ceil(qty / perCarton), pallets: 0, palletNo: "", packSplit: "", packByLine: true, palletRows: [], ...over,
});
const rows = (...qtys: [number, number][]) => qtys.map(([qty, cartons], i) => ({ woNo: `900001/1/1/${i + 1}`, qty, cartons }));

function note(docNo: number, items: { code: string; name: string; job: string; pack: PackingLineIn }[]) {
  const footer = noteFooter(items.map((i) => i.pack));
  return {
    iso: ISO,
    pack: items.map((i) => i.pack),
    lines: items.map((i, n): HashLine => ({ ...head, docNo, itemCode: i.code, altKey: "", itemName: i.name, qty: i.pack.qty, jobNo: i.job, lineNo: n + 1, footer })),
  };
}

export const CASES = {
  /** one item on two pallets: "Pallet #1 1*3000 + 1*2000, Pallet #2 1*3000 + 1*500" */
  oneItem: note(26100901, [
    { code: "DEMO-100", name: "Sample label 50x30 white", job: "900001", pack: pack(8500, 3000, { cartons: 4, pallets: 2, palletRows: rows([5000, 2], [3500, 2]) }) },
  ]),
  /** two items, the same units per box: one per box in the footer */
  severalItems: note(26100902, [
    { code: "DEMO-200", name: "Sample sleeve 120x80", job: "900002", pack: pack(10000, 2000, { pallets: 2, palletRows: rows([6000, 3], [4000, 2]) }) },
    { code: "DEMO-201", name: "Sample sleeve 120x80 back", job: "900003", pack: pack(3000, 2000, { pallets: 1, palletRows: rows([3000, 2]) }) },
  ]),
  /** different units per box (footer per box 0, "Quant. per box: 0" on the invoice); a line with no scanned pallets keeps its typed breakdown and number; a long name */
  severalQtys: note(26100903, [
    {
      code: "DEMO-300",
      name: "Sample folding carton 210x148x40 with window, matt varnish, two colours, glued side seam, flat",
      job: "900004",
      pack: pack(6500, 3000, { cartons: 3, pallets: 1, palletRows: rows([6500, 3]) }),
    },
    { code: "DEMO-301", name: "Sample insert card", job: "900005", pack: pack(10000, 2500, { pallets: 1, palletNo: "2", packSplit: "1 X 4*2500" }) },
  ]),
};
