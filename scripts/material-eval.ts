// סבב של פרוטוקול האיתור (docs/gold-app/material-lookup-protocol.md): רשימת הפריטים האמיתית מול מה שאנשים כותבים, בלי AI. השמות נשארים מחוץ לריפו.
// node --import ./_test/db/register.mjs scripts/material-eval.ts <corpus.txt> [blind.json]
// corpus: שורה לפריט, "מק"ט | שם | קוד חלופי | ספק | הזמנה | תאריך | הזמנות". blind: [{ text, keys: [...], clear }] שנכתב בלי לראות את הכללים. keys ריק: לא ברשימה.
import { readFileSync } from "node:fs";
import { matchText, readSpec, sameProduct } from "@/lib/mes/rules/material-spec";
import type { PurchasedItem } from "@/lib/mes/rules/material-match";

const [corpus, blindFile] = process.argv.slice(2);
if (!corpus) throw new Error("חסר קובץ הרשימה");
const items: PurchasedItem[] = readFileSync(corpus, "utf8")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => {
    const cols = line.split("|").map((s) => s.trim());
    if (cols.length !== 7) throw new Error(`שורה בלי 7 עמודות: ${line}`);
    const [itemKey = "", itemName = "", alterNum = "", accountName = "", number = "0", date = "", orders = "0"] = cols;
    return { itemKey, itemName, alterNum, accountName, number: Number(number), date, orders: Number(orders), details: "", docId: 0, due: null, accountKey: "", qty: 0, price: 0, currency: "" };
  });
const nameOf = new Map(items.map((i) => [i.itemKey, i.itemName]));

/** sure: נענה "בטוח" ונכון · lead: הצעה נכונה לבדיקה, בלי AI · person: נשאר לאדם, והנכון באפשרויות · none: הנכון לא הוצע · wrong: "בטוח" ושגוי · wrongLead: הצעה שגויה לבדיקה */
type Kind = "sure" | "lead" | "person" | "none" | "wrong" | "wrongLead";
type Tally = { n: number; examples: string[] } & Record<Kind, number>;
const LABEL: Record<Kind, string> = { sure: "בטוח ונכון", lead: "הצעה נכונה", person: "לאדם", none: "לא הוצע", wrong: "טעות בטוחה", wrongLead: "הצעה שגויה" };
const tally = (by: Record<string, Tally>, how: string, kind: Kind, example: string) => {
  const t = (by[how] ??= { n: 0, sure: 0, lead: 0, person: 0, none: 0, wrong: 0, wrongLead: 0, examples: [] });
  t.n++;
  t[kind]++;
  if (kind !== "sure" && kind !== "lead" && t.examples.length < 12) t.examples.push(`${LABEL[kind]}: ${example}`);
};
const report = (title: string, by: Record<string, Tally>) => {
  console.log(`\n=== ${title} ===`);
  const total = { n: 0, sure: 0, lead: 0, wrong: 0 };
  for (const [how, t] of Object.entries(by)) {
    total.n += t.n;
    total.sure += t.sure;
    total.lead += t.lead;
    total.wrong += t.wrong;
    console.log(`${how}: ${t.n} · ${(Object.keys(LABEL) as Kind[]).filter((k) => t[k]).map((k) => `${t[k]} ${LABEL[k]}`).join(" · ")}`);
    for (const e of t.examples) console.log(`   ${e}`);
  }
  console.log(`סה"כ ${total.n}: ${total.sure} בטוח ונכון · ${total.lead} הצעה נכונה · טעויות בטוחות ${total.wrong}`);
};

/** איך אדם כותב פריט. לכל פריט לפי מה שיש בשמו. "חצ" רק למה שהוא באמת ח"צ */
function wordings(it: PurchasedItem): { how: string; text: string }[] {
  const out = [
    { how: "השם המלא", text: it.itemName },
    { how: 'המק"ט', text: it.itemKey },
  ];
  const s = readSpec(it.itemName);
  const size = s.sizes[0];
  if (size?.length === 2 && s.family) {
    const [a, b] = size as [number, number];
    const kind = s.family === "לוח" ? `לוח ${s.flute === "B" ? "ביפלוט" : "איפלוט"}` : s.flute === "B" ? "חצ B" : "חצ";
    const color = s.colors.join(" ");
    out.push({ how: 'מ"מ עם קו', text: `${kind} ${color} ${s.direction} ${a}/${b}` });
    out.push({ how: 'ס"מ עם x', text: `${kind} ${color} ${a / 10}x${b / 10} ${s.direction}` });
    out.push({ how: "הפוך", text: `${b}/${a} ${s.direction} ${kind} ${color}` });
    out.push({ how: "עם סיפור", text: `${kind} ${color} ${s.direction} ${a}/${b} לפקע שעוד לא נפתחה` });
    out.push({ how: "בלי סימן", text: `${kind} ${color} ${s.direction} ${a} ${b}` });
    out.push({ how: "על", text: `${kind} ${color} ${a} על ${b} גל ${s.direction}` });
  }
  const code = it.itemName.split(/[\s:]+/).find((t) => t.length >= 5 && /\d/.test(t) && !/[x*]/i.test(t));
  if (code) out.push({ how: "קוד מהשם", text: code });
  return out;
}

/** twins: גם מק"ט אחר של אותו מוצר נחשב נכון. רק בסבב מול עצמה, שם אני כתבתי את הכתיבים. בסט עיוור הכותב מונה את כל המק"טים שמתקבלים, כדי שפונקציה שנמדדת לא תהיה גם השופטת */
const judge = (text: string, keys: string[], twins = false): { kind: Kind; example: string } => {
  const m = matchText(text, items);
  const wanted = new Set(twins ? keys.map((k) => sameProduct(nameOf.get(k) ?? k)) : []);
  const right = Boolean(m.best) && (keys.includes(m.best!.item.itemKey) || wanted.has(sameProduct(m.best!.item.itemName)));
  const among = m.candidates.some((x) => keys.includes(x.item.itemKey) || wanted.has(sameProduct(x.item.itemName)));
  const kind: Kind = m.sure ? (right ? "sure" : "wrong") : m.lead ? (right ? "lead" : "wrongLead") : among ? "person" : "none";
  return { kind, example: `«${text}» רצוי ${keys.slice(0, 3).join(",") || "לא ברשימה"} → ${m.best?.item.itemKey ?? "-"} [${m.candidates.slice(0, 3).map((x) => `${x.item.itemKey}:${x.score}`).join(" ")}]` };
};

const round: Record<string, Tally> = {};
for (const it of items) {
  for (const w of wordings(it)) {
    const { kind, example } = judge(w.text, [it.itemKey], true);
    tally(round, w.how, kind, example);
  }
}
report("הרשימה מול עצמה", round);

const bare = items.filter((i) => {
  const s = readSpec(i.itemName);
  return !s.sizes.length && !s.widths.length && !s.codes.length;
});
console.log(`\nפריטים בלי מידה, רוחב או קוד בשם: ${bare.length}/${items.length} (לכל היותר הצעה, עד שאדם נועל)`);

if (blindFile) {
  const blind = JSON.parse(readFileSync(blindFile, "utf8")) as { text: string; keys: string[]; clear?: boolean }[];
  const by: Record<string, Tally> = {};
  const absent = { n: 0, refused: 0, sure: 0, lead: 0, examples: [] as string[] };
  for (const c of blind) {
    // מה שלא ברשימה: התשובה הנכונה היא לא לענות "בטוח". הצעה לבדיקה פחות טובה, אבל היא לא טעות שיוצאת בלי שמישהו מסתכל
    if (!c.keys.length) {
      const m = matchText(c.text, items);
      absent.n++;
      if (m.sure) {
        absent.sure++;
        absent.examples.push(`טעות בטוחה: «${c.text}» → ${m.best?.item.itemKey}`);
      } else if (m.lead) absent.lead++;
      else absent.refused++;
      continue;
    }
    const { kind, example } = judge(c.text, c.keys);
    tally(by, c.clear === false ? "לא חד־משמעי" : "חד־משמעי", kind, example);
  }
  report("סבב עיוור", by);
  console.log(`לא ברשימה: ${absent.n} · ${absent.refused} בלי תשובה · ${absent.lead} הצעה לבדיקה · ${absent.sure} טעות בטוחה`);
  for (const e of absent.examples) console.log(`   ${e}`);
}
