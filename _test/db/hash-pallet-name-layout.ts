// the owner 8.12.2026: בתעודת יצוא (מסמך 135) שם השורה (שורה 28, "שם פריט" בתנועה, 100 תווים) נושא את פירוט המשטחים כמו שמודפס ב־Packing List
// ("<item> Pallet #2 2*3000 + 1*500", כמו בחשבונית 10353). withItemNames לוקח קובץ כמו שנבנה לפני השינוי ומחליף בו רק את שורה 28 — כל שדה אחר
// נשאר באותם בתים — כדי שהבדיקות יראו שלא זז שום דבר אחר. ה־golden (_test/golden/hash-export-pallets.json) נשאר כמו שנבנה לפני השינוי.

type File = { doc: string; prm: string };

/** names: שם השורה של כל רשומה, כמו שהוא נכתב (עד 100 תווים, מרופד ברווחים) */
export function withItemNames(file: File, names: string[]): File {
  const prm = file.prm.split("\r\n");
  const [from, to] = prm[27]!.trim().split(/\s+/).map(Number) as [number, number];
  if (!from || to - from + 1 !== 100) throw new Error(`row 28 is not a 100-character field: ${prm[27]}`);
  const records = file.doc.split("\r\n");
  if (records[records.length - 1] === "") records.pop();
  if (names.length !== records.length) throw new Error(`${names.length} names for ${records.length} records`);
  const doc = records.map((record, i) => {
    if (names[i]!.length > 100) throw new Error(`name ${i} is longer than row 28: ${names[i]}`);
    return `${record.slice(0, from - 1)}${names[i]!.padEnd(100, " ")}${record.slice(to)}`;
  });
  return { doc: `${doc.join("\r\n")}\r\n`, prm: file.prm };
}

/** "Quant. per box" sent blank (the owner 8.12 via the CTO, option b): row 82 (13 wide) of every record becomes spaces, nothing else moves */
export function withBlankPerBox(file: File): File {
  const prm = file.prm.split("\r\n");
  const [from, to] = prm[81]!.trim().split(/\s+/).map(Number) as [number, number];
  if (!from || to - from + 1 !== 13) throw new Error(`row 82 is not a 13-character field: ${prm[81]}`);
  const records = file.doc.split("\r\n");
  if (records[records.length - 1] === "") records.pop();
  const doc = records.map((record) => `${record.slice(0, from - 1)}${" ".repeat(13)}${record.slice(to)}`);
  return { doc: `${doc.join("\r\n")}\r\n`, prm: file.prm };
}
