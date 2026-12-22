/**
 * "ייבוא מספרים מעדכנית" on the workers screen (the owner 8.12 via the CTO). the owner exports employees.csv from Adkanit / Lumen on the plant PC; it
 * holds personal details too (ID numbers, addresses, phones). It is parsed IN THE BROWSER, and only five fields of a row are kept and ever
 * sent: name, EmpNum, CardNum, status, department. The rows are matched to the plant's members (EmpNum already set, else the name, Hebrew
 * normalised; several → the admin picks); only the rows the admin ticks are saved. No worker is created from it. Pure.
 */

export type ImportRow = { name: string; empNo: number; cardNo: number | null; status: string; department: string };
/** the only keys that leave the browser (with the member it is saved to) */
export const IMPORT_KEYS = ["name", "empNo", "cardNo", "status", "department"] as const;

/** one CSV line → cells (quotes, doubled quotes, the delimiter inside quotes) */
function cells(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

const key = (h: string) => h.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s_-]+/g, "");
const NAME = ["name", "fullname", "empname", "employeename", "workername", "שם", "שםעובד", "שםמלא", "שםהעובד"];
const FIRST = ["firstname", "privatename", "שםפרטי"];
const LAST = ["lastname", "familyname", "surname", "שםמשפחה"];
const STATUS = ["status", "active", "empstatus", "סטטוס", "מצב", "פעיל"];
const DEPT = ["department", "dept", "depname", "departmentname", "מחלקה"];

const num = (v: string | undefined): number | null => {
  const t = (v ?? "").trim();
  if (!/^\d{1,7}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 ? n : null;
};

export type ParseResult = { ok: true; rows: ImportRow[]; skipped: number } | { ok: false; error: "noColumns" | "empty" };

function fromRecords(records: Record<string, string>[]): ParseResult {
  if (!records.length) return { ok: false, error: "empty" };
  const heads = Object.keys(records[0]!);
  const find = (names: string[]) => heads.find((h) => names.includes(key(h)));
  const emp = find(["empnum", "empno", "employeenumber"]);
  const card = find(["cardnum", "cardno", "cardnumber"]);
  const name = find(NAME);
  const first = find(FIRST);
  const last = find(LAST);
  if (!emp || !card || (!name && !(first && last))) return { ok: false, error: "noColumns" };
  const status = find(STATUS);
  const dept = find(DEPT);
  const rows: ImportRow[] = [];
  let skipped = 0;
  for (const r of records) {
    const empNo = num(r[emp]);
    const full = (name ? r[name] : `${r[first!] ?? ""} ${r[last!] ?? ""}`)?.replace(/\s+/g, " ").trim() ?? "";
    if (!empNo || !full) {
      skipped++;
      continue;
    }
    // exactly these five keys: nothing else of the record is copied
    rows.push({ name: full.slice(0, 80), empNo, cardNo: num(r[card]), status: (status ? r[status] : "")?.slice(0, 30) ?? "", department: (dept ? r[dept] : "")?.slice(0, 60) ?? "" });
  }
  return { ok: true, rows, skipped };
}

/** employees.csv (comma, semicolon or tab) */
export function parseEmployeesCsv(text: string): ParseResult {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/).filter((l) => l.trim());
  if (lines.length < 2) return { ok: false, error: "empty" };
  const first = lines[0]!;
  const sep = [",", ";", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0]!;
  const head = cells(first, sep);
  return fromRecords(lines.slice(1).map((l) => Object.fromEntries(cells(l, sep).map((v, i) => [head[i] ?? `c${i}`, v]))));
}

/** goldflow-import.json: an array of records (or { employees: [...] }) */
export function parseEmployeesJson(text: string): ParseResult {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "noColumns" };
  }
  const list = Array.isArray(v) ? v : Array.isArray((v as { employees?: unknown })?.employees) ? (v as { employees: unknown[] }).employees : null;
  if (!list) return { ok: false, error: "noColumns" };
  return fromRecords(list.filter((x) => x && typeof x === "object").map((x) => Object.fromEntries(Object.entries(x as object).map(([k, val]) => [k, val === null || val === undefined ? "" : String(val)]))));
}

/** Adkanit status: active unless it says otherwise */
export const isInactive = (status: string) => /^(0|false|no|inactive|not ?active|לא|לא ?פעיל|עזב|הפסיק|left)/i.test(status.trim());

const FINALS: Record<string, string> = { ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" };
/** a name for comparing: no niqqud, quotes or punctuation, final letters as regular, words sorted (Adkanit writes "family first") */
export function nameKey(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[֑-ׇ]/g, "")
    .replace(/[׳״'"`.,\-()]/g, " ")
    .replace(/[ךםןףץ]/g, (c) => FINALS[c]!)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

export type MemberRef = { userId: string; name: string; empNo: number | null; cardNo: number | null };
export type Match = { row: ImportRow; by: "emp" | "name" | "ambiguous" | "none"; candidates: string[] };

export function matchRows(rows: readonly ImportRow[], members: readonly MemberRef[]): Match[] {
  return rows.map((row) => {
    const byEmp = members.filter((m) => m.empNo === row.empNo);
    if (byEmp.length === 1) return { row, by: "emp", candidates: [byEmp[0]!.userId] };
    const k = nameKey(row.name);
    const byName = members.filter((m) => m.empNo === null && nameKey(m.name) === k);
    if (byName.length === 1) return { row, by: "name", candidates: [byName[0]!.userId] };
    if (byName.length > 1) return { row, by: "ambiguous", candidates: byName.map((m) => m.userId) };
    return { row, by: "none", candidates: [] };
  });
}

export type ImportPick = { userId: string } & ImportRow;

/** the request body of the save: the member and the five kept fields, nothing else */
export function importPayload(picks: readonly ImportPick[]): ImportPick[] {
  return picks.map((p) => ({ userId: p.userId, name: p.name, empNo: p.empNo, cardNo: p.cardNo, status: p.status, department: p.department }));
}
