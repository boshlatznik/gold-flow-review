/** סינון השלמות בזמן הקלדה. קובץ נפרד: כל שדה בכל מסך צריך אותו, ואת טבלאות המחיר של suggest.ts רק מסכים בודדים */
export type SuggestOption = {
  value: string;
  hint?: string;
  group: string;
  rank: number;
  id?: string;
  extra?: string;
  /** הסדר בתוך אותו ניקוד. בלעדיו: לפי הא"ב */
  order?: number;
};

function fold(value: string) {
  return value
    .toLowerCase()
    .replace(/[״"'`׳\-־]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** רק אותיות וספרות: "pac16002 d2", "PAC16002-D2" ו־"IM#255016/524509" נמצאים גם כשהכתיב אחר */
function tight(value: string) {
  return value.replace(/[^\p{L}\p{N}]/gu, "");
}

export function filterSuggestions(query: string, options: SuggestOption[], limit = 8): SuggestOption[] {
  const q = fold(query);
  const qTight = tight(q);
  const scored = options
    .map((opt) => {
      const name = fold(opt.value);
      const hint = fold(opt.hint ?? "");
      let score = 99;
      if (!q) score = opt.rank === 0 ? 1 : 8;
      // מה שהוקלד במלואו קודם לכל, ואז Enter לא מחליף אותו בדומה לו
      else if (name === q || (qTight && tight(name) === qTight)) score = -1;
      else if (name.startsWith(q)) score = opt.rank;
      else if (name.includes(q) || (qTight.length >= 2 && tight(name).includes(qTight))) score = opt.rank + 2;
      else if (q.length >= 2 && hint.includes(q)) score = opt.rank + 3;
      return { opt, score };
    })
    .filter((row) => (q ? row.score < 90 : row.opt.rank === 0));
  scored.sort((a, b) => a.score - b.score || (a.opt.order ?? Number.MAX_SAFE_INTEGER) - (b.opt.order ?? Number.MAX_SAFE_INTEGER) || a.opt.value.localeCompare(b.opt.value, "he"));
  const seen = new Set<string>();
  const out: SuggestOption[] = [];
  for (const row of scored) {
    const key = `${row.opt.group}:${row.opt.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row.opt);
    if (out.length >= limit) break;
  }
  return out;
}
