/**
 * סוכנים מחשבשבת (בעלים 29.10.2026: "התאמת הסוכנים מהחשבשבת לתוך GOLD FLOW - תשייך כל לקוח לסוכן שלו").
 * הקובץ gold-flow-hash-agents.csv נכתב בשרת חשבשבת בקריאה בלבד (public/hashavshevet/hash-agents.ps1): לכל כרטיס לקוח
 * (קוד מיון 1xx) — מפתח, שם, ח.פ., עיר, מספר הסוכן שבכרטיס, שם הסוכן (AgentWarehouseNames, Sort=1), האם פעיל, המסמך האחרון.
 */
import { normName, type IndexAccount } from "./hash-index";

export type AgentAccount = IndexAccount & {
  /** הסוכן בכרטיס בחשבשבת; 0 = בלי סוכן */
  agentNo: number;
  agentName: string;
  /** בחשבשבת הסוכן מסומן לא פעיל (עזב) */
  agentActive: boolean;
  lastDoc: string | null;
};

/** CSV כמו ש־Export-Csv של PowerShell כותב: מרכאות סביב כל שדה, "" בתוך מרכאות, שורות CRLF, אולי BOM בהתחלה */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function parseHashAgentsCsv(text: string): AgentAccount[] {
  const rows = parseCsv(text);
  const head = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => head.indexOf(name.toLowerCase());
  const [key, name, tax, city, agent, agentName, agentActive, lastDoc] = ["AccountKey", "FullName", "TaxFileNum", "City", "Agent", "AgentName", "AgentActive", "LastDoc"].map(col);
  if (key! < 0 || agent! < 0) throw new Error("זה לא קובץ הסוכנים מחשבשבת: חסרות בו העמודות AccountKey ו־Agent");
  const at = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
  return rows
    .slice(1)
    .filter((r) => at(r, key!))
    .map((r) => ({
      key: at(r, key!),
      name: at(r, name!),
      sort: "100",
      city: at(r, city!),
      address: "",
      taxId: at(r, tax!),
      phone: "",
      agentNo: Number(at(r, agent!)) || 0,
      agentName: at(r, agentName!),
      agentActive: at(r, agentActive!) !== "0",
      lastDoc: at(r, lastDoc!) || null,
    }));
}

/**
 * הסוכן ב־GOLD FLOW שמתאים לשם בחשבשבת: כל המילים בשם שלו מופיעות בשם בחשבשבת ("סוכנת ב" ← "סוכנת ב").
 * רק כשיש התאמה אחת; אחרת — "" (בוחרים ביד).
 */
export function suggestAgentUser(hashName: string, users: { userId: string; name: string }[]): string {
  const words = (s: string) => s.split(/\s+/).map(normName).filter(Boolean);
  const target = new Set(words(hashName));
  const hits = users.filter((u) => {
    const w = words(u.name);
    return w.length > 0 && w.every((x) => target.has(x));
  });
  return hits.length === 1 ? hits[0]!.userId : "";
}
