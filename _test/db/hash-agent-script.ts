// הסוכן של חשבשבת (public/hashavshevet/hash-sync.ps1) קורא בלבד, חוץ מכתיבה אחת: כרטיסי פריט חדשים ב־dbo.Items (Add-ItemCards, the owner 25.11 10:17).
// הכתיבה הזו מסומנת בקובץ בין "# >>> item cards" ל־"# <<< item cards". הבדיקות שמוודאות שהסוכן לא כותב ל־SQL בודקות את כל השאר.
const OPEN = /^[ \t]*# >>> item cards.*$/m;
const CLOSE = /^[ \t]*# <<< item cards.*$/m;

/** הסקריפט בלי הקטעים שכותבים כרטיסי פריט */
export function withoutItemCards(script: string): string {
  let out = script;
  for (;;) {
    const open = OPEN.exec(out);
    if (!open) return out;
    const rest = out.slice(open.index);
    const close = CLOSE.exec(rest);
    if (!close) throw new Error("an item cards block with no end marker");
    out = out.slice(0, open.index) + rest.slice(close.index + close[0].length);
  }
}

/** רק הקטעים שכותבים כרטיסי פריט */
export function itemCardBlocks(script: string): string[] {
  const blocks: string[] = [];
  let rest = script;
  for (;;) {
    const open = OPEN.exec(rest);
    if (!open) return blocks;
    rest = rest.slice(open.index);
    const close = CLOSE.exec(rest)!;
    blocks.push(rest.slice(0, close.index));
    rest = rest.slice(close.index + close[0].length);
  }
}
