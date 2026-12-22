/**
 * ייבוא נתוני התקנה (/setup/import, the owner 8.12): לקוחות, פריטים ומבלטים מקובץ CSV / Excel או מהדבקה.
 * שלבים בכל לשונית: קובץ ← התאמת עמודות (נשמרת למפעל, בדפדפן) ← בדיקה של 50 השורות הראשונות מול הנתונים הקיימים ← ייבוא בחבילות
 * ← סיכום וקובץ שגיאות. הקובץ נקרא בדפדפן; לשרת נשלחות שורות ממופות בלבד (api/data-import.ts), בעסקה לכל חבילה.
 * כל הלשוניות נשארות פתוחות (מוסתרות), כדי שמעבר לשונית באמצע לא יאבד קובץ שנטען.
 *
 * לא עושה: לא כותב למסד בעצמו, ולא כותב לחשבשבת.
 */
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { BarButton, Note, usePlantState } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";
import { importBatch } from "@/lib/mes/api";
import { looksRight, ParseError, parseFile, parsePasted, type ParsedTable, type TextEncoding } from "@/lib/mes/import-parse";
import {
  autoMap,
  BATCH,
  cleanRecord,
  errorsCsv,
  fileChecks,
  FIELDS,
  HASHAVSHEVET_MAPPING,
  IMPORT_KINDS,
  MAX_ROWS,
  PREVIEW_ROWS,
  rememberable,
  recordOf,
  templateCsv,
  unmappedRequired,
  type FieldSpec,
  type ImportSource,
  type ImportKind,
  type Mapping,
  type RowOutcome,
  type RowProblem,
} from "@/lib/mes/rules/data-import";
import { safeCall } from "@/lib/safe-call";
import { safeLocal } from "@/lib/safe-storage";

const TAB_KEY: Record<ImportKind, MessageKey> = { customers: "imp.tab.customers", items: "imp.tab.items", dies: "imp.tab.dies", wip: "imp.tab.wip" };
const MATCH_KEY: Record<ImportKind, MessageKey> = { customers: "imp.opt.matchCustomers", items: "imp.opt.matchItems", dies: "imp.opt.matchDies", wip: "imp.opt.matchWip" };

type Stage = "pick" | "map" | "preview" | "running" | "done";
/** שורות שכבר נמשכו מחוץ לדפדפן (חשבשבת) — נכנסות לאותה התאמה, בדיקה וקליטה כמו קובץ */
export type IncomingRows = { source: ImportSource; tables: Partial<Record<ImportKind, ParsedTable>> };
type Summary = { source: ImportSource; sourceName: string; added: number; updated: number; skipped: number; reasons: Map<string, number>; errors: { n: number; cells: string[]; reason: string }[]; stoppedAt: number | null; failure: string };

/** שמירת ההתאמה במפעל: בדפדפן, לפי המפעל והלשונית (אין הגדרת JSON למפעל במסד, וכאן אין מיגרציה) */
const memoryKey = (plantId: string, kind: ImportKind) => `gf-import-map:${plantId}:${kind}`;
function readMemory(plantId: string, kind: ImportKind): Record<string, string> {
  try {
    const raw = JSON.parse(safeLocal.getItem(memoryKey(plantId, kind)) ?? "{}") as unknown;
    return raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** plantId: in /start (step 7) the plant was just opened and the signed-in profile may not be loaded yet, so the wizard passes it (13.12: "profile missing") */
export function SetupImportPage({ plantId, incoming, onSkip, onDone }: { plantId?: string; incoming?: IncomingRows; onSkip?: () => void; onDone?: (kind: ImportKind) => void } = {}) {
  const { t } = useT();
  const profilePlant = usePlantState().profile?.plantId;
  const plant = plantId ?? profilePlant ?? "";
  const [kind, setKind] = useState<ImportKind>("customers");
  const [running, setRunning] = useState(false);
  return (
    <div className="grid min-w-0 gap-4" data-testid="setup-import">
      <div role="tablist" className="flex flex-wrap gap-2">
        {IMPORT_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kind === k}
            disabled={running && kind !== k}
            onClick={() => setKind(k)}
            data-testid={`import-tab-${k}`}
            className={`min-h-11 rounded-lg border px-4 text-sm font-semibold disabled:opacity-50 ${kind === k ? "border-action bg-action text-title" : "border-line bg-card text-ink hover:bg-paper"}`}
          >
            {t(TAB_KEY[k])}
          </button>
        ))}
      </div>
      {IMPORT_KINDS.map((k) => (
        <div key={k} hidden={k !== kind}>
          <KindPanel kind={k} plantId={plant} onRunning={setRunning} incoming={incoming} onDone={onDone} />
        </div>
      ))}
      {onSkip && (
        <div>
          <BarButton tone="ghost" disabled={running} onClick={onSkip}>
            <span data-testid="import-skip">{t("imp.skip")}</span>
          </BarButton>
        </div>
      )}
    </div>
  );
}

function KindPanel({ kind, plantId, onRunning, incoming, onDone }: { kind: ImportKind; plantId: string; onRunning: (running: boolean) => void; incoming?: IncomingRows; onDone?: (kind: ImportKind) => void }) {
  const T = useT();
  const { t, server } = T;
  const [stage, setStage] = useState<Stage>("pick");
  const [table, setTable] = useState<ParsedTable | null>(null);
  const [source, setSource] = useState("");
  const [src, setSrc] = useState<ImportSource>("file");
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [pasted, setPasted] = useState("");
  const [mapping, setMapping] = useState<Mapping>({});
  const [update, setUpdate] = useState(false);
  const [terms, setTerms] = useState("");
  const [checked, setChecked] = useState<Record<number, RowOutcome> | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [summary, setSummary] = useState<Summary | null>(null);
  const stop = useRef(false);
  const fields = FIELDS[kind];
  const label = (f: FieldSpec) => t(f.label);

  const records = useMemo(() => (table && stage !== "pick" && stage !== "map" ? table.rows.map((c) => cleanRecord(kind, recordOf(kind, c, mapping))) : []), [table, stage, mapping, kind]);
  const first = table?.firstRow ?? 2;
  const checks = useMemo(() => fileChecks(kind, records, first), [kind, records, first]);
  const counts = useMemo(() => {
    const bad = checks.filter((c) => c && c.code !== "dup").length;
    const dup = checks.filter((c) => c?.code === "dup").length;
    return { bad, dup, ok: records.length - bad - dup };
  }, [checks, records]);

  function problemText(p: RowProblem): string {
    const field = p.field ? label(fields.find((f) => f.key === p.field)!) : "";
    if (p.code === "missing") return t("imp.pr.missing", { field });
    if (p.code === "number") return t("imp.pr.number", { field });
    if (p.code === "date") return t("imp.pr.date", { field });
    if (p.code === "yesno") return t("imp.pr.yesno", { field });
    if (p.code === "value") return t("imp.pr.value", { field });
    return t(p.by === "no" ? "imp.pr.dupNo" : p.by === "tax" ? "imp.pr.dupTax" : p.by === "name" ? "imp.pr.dupName" : "imp.pr.dup", { n: p.of ?? 0 });
  }
  const outcomeText = (o: RowOutcome): string => (o.similarTo ? t("imp.st.similar", { name: o.similarTo }) : o.exists ? `${t("imp.pr.exists")}${o.reason?.includes(": ") ? `: ${o.reason.split(": ").slice(1).join(": ")}` : ""}` : server(o.reason ?? ""));

  /** המצב של שורה בבדיקה: בעיה בקובץ, או מה שהשרת ענה (חדש / יעודכן / קיים / נדחה ולמה) */
  function rowStatus(i: number): { text: string; tone: string } {
    const own = checks[i];
    if (own) return { text: problemText(own), tone: "text-danger" };
    const o = checked?.[first + i];
    if (!o) return { text: t("imp.prev.checking"), tone: "text-muted" };
    if (o.status === "added") return { text: t("imp.st.new"), tone: "text-ok" };
    if (o.status === "updated") return { text: t("imp.st.update"), tone: "text-ok" };
    return { text: outcomeText(o), tone: o.exists ? "text-muted" : "text-danger" };
  }
  function loaded(parsed: ParsedTable, name: string, from: ImportSource = "file") {
    setTable(parsed);
    setSource(name);
    setSrc(from);
    const m = autoMap(kind, parsed.headers, from === "hashavshevet" ? HASHAVSHEVET_MAPPING[kind] : readMemory(plantId, kind));
    setMapping(m);
    setStage("map");
  }
  function failText(e: unknown): string {
    if (e instanceof ParseError) return t(`imp.fail.${e.code}` as MessageKey, { max: MAX_ROWS });
    return t("imp.fail.read");
  }
  const inTable = incoming?.tables[kind];
  useEffect(() => {
    if (inTable && incoming) loaded(inTable, t(`imp.src.${incoming.source}` as MessageKey, { name: "" }).trim(), incoming.source);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inTable]);
  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setReading(0);
    try {
      loaded(await parseFile(file, undefined, setReading, { kind }), file.name);
      setFile(file);
    } catch (err) {
      setError(failText(err));
    } finally {
      setReading(null);
      e.target.value = "";
    }
  }
  /** חוברת עם כמה גיליונות: בוחרים גיליון, והקובץ נקרא מחדש ממנו */
  async function onSheet(sheet: string) {
    if (!file) return;
    setError("");
    setReading(0);
    try {
      loaded(await parseFile(file, sheet, setReading, { kind }), file.name);
    } catch (err) {
      setError(failText(err));
    } finally {
      setReading(null);
    }
  }
  /** "העברית נראית נכון?" — לא: הקובץ נקרא מחדש בקידוד השני (UTF-8 ↔ Windows-1255) */
  async function onEncoding(enc: TextEncoding) {
    if (!file) return;
    setError("");
    setReading(0);
    try {
      loaded(await parseFile(file, undefined, setReading, { kind, encoding: enc }), file.name);
    } catch (err) {
      setError(failText(err));
    } finally {
      setReading(null);
    }
  }
  async function onPaste() {
    setError("");
    setReading(0);
    try {
      loaded(await parsePasted(pasted, setReading, { kind }), t("imp.pick.pasted"));
    } catch (err) {
      setError(failText(err));
    } finally {
      setReading(null);
    }
  }

  // בדיקה מקדימה: אותה ריצה כמו הייבוא, שמתבטלת בסוף — 50 השורות הראשונות, מה חדש, מה יתעדכן, מה יידחה ולמה
  useEffect(() => {
    if (stage !== "preview") return;
    let live = true;
    setChecked(null);
    const rows = records.slice(0, PREVIEW_ROWS).flatMap((rec, i) => (checks[i] ? [] : [{ n: first + i, rec }]));
    if (!rows.length) {
      setChecked({});
      return;
    }
    void safeCall(() => importBatch({ data: { kind, update, dryRun: true, paymentTerms: terms, rows } }), { label: "importCheck" }).then((res) => {
      if (!live) return;
      if (!res.ok) {
        setError(res.error ? server(res.error) : t("imp.fail.read"));
        setChecked({});
        return;
      }
      setChecked(Object.fromEntries(res.data.outcomes.map((o) => [o.n, o])));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, records, checks, update, terms, kind, first]);

  function chooseMapping(field: string, at: number) {
    setMapping((m) => ({ ...m, [field]: at }));
  }
  function toPreview() {
    if (!table) return;
    safeLocal.setItem(memoryKey(plantId, kind), JSON.stringify(rememberable(kind, table.headers, mapping)));
    setError("");
    setStage("preview");
  }

  async function run() {
    if (!table) return;
    const errors: Summary["errors"] = [];
    const reasons = new Map<string, number>();
    const skip = (n: number, cells: string[], reason: string) => {
      errors.push({ n, cells, reason });
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    };
    const todo: { n: number; i: number }[] = [];
    records.forEach((_, i) => {
      const bad = checks[i];
      if (bad) skip(first + i, table.rows[i]!, problemText(bad));
      else todo.push({ n: first + i, i });
    });
    const sum: Summary = { source: src, sourceName: source, added: 0, updated: 0, skipped: errors.length, reasons, errors, stoppedAt: null, failure: "" };
    stop.current = false;
    setProgress({ done: 0, total: todo.length });
    setStage("running");
    onRunning(true);
    onbeforeunload(true);
    let done = 0;
    for (let from = 0; from < todo.length; from += BATCH) {
      if (stop.current) {
        sum.stoppedAt = done;
        break;
      }
      const slice = todo.slice(from, from + BATCH);
      const res = await safeCall(() => importBatch({ data: { kind, update, dryRun: false, paymentTerms: terms, rows: slice.map((r) => ({ n: r.n, rec: records[r.i]! })) } }), { label: "importBatch" });
      if (!res.ok) {
        // החבילה הזו התבטלה כולה (עסקה אחת); מה שקדם לה נשמר. עוצרים ומדווחים
        sum.failure = res.error ? server(res.error) : t("imp.fail.read");
        sum.stoppedAt = done;
        break;
      }
      for (const o of res.data.outcomes) {
        if (o.status === "added") sum.added += 1;
        else if (o.status === "updated") sum.updated += 1;
        else {
          sum.skipped += 1;
          const why = outcomeText(o);
          const reason = o.exists ? t("imp.pr.exists") : why;
          reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
          errors.push({ n: o.n, cells: table.rows[o.n - first] ?? [], reason: why });
        }
      }
      done += slice.length;
      setProgress({ done, total: todo.length });
    }
    onbeforeunload(false);
    onRunning(false);
    errors.sort((a, b) => a.n - b.n);
    setSummary(sum);
    setStage("done");
    onDone?.(kind);
  }
  function reset() {
    setTable(null);
    setFile(null);
    setSummary(null);
    setChecked(null);
    setError("");
    setPasted("");
    setUpdate(false);
    setStage("pick");
  }

  /** שורות הקובץ שנדחו כבר בבדיקה (שדה חסר, ערך שגוי, כפילות בקובץ) — לקובץ שגיאות לפני הייבוא */
  function fileErrors(): Summary["errors"] {
    if (!table) return [];
    return checks.flatMap((c, i) => (c ? [{ n: first + i, cells: table.rows[i] ?? [], reason: problemText(c) }] : []));
  }
  const missing = unmappedRequired(kind, mapping);
  const importable = records.length - counts.bad - counts.dup;

  return (
    <section className="grid min-w-0 gap-4 rounded-lg border border-line bg-card p-3" aria-label={t(TAB_KEY[kind])} data-testid={`import-panel-${kind}`}>
      {error && <Note text={error} />}

      {stage === "pick" && (
        <div className="grid gap-3">
          <h2 className="text-lg font-bold">{t("imp.pick.title")}</h2>
          <p className="text-sm text-muted">{t("imp.pick.limits", { max: MAX_ROWS.toLocaleString("en"), batch: BATCH })}</p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-action bg-action px-4 font-semibold text-white">
              <Upload className="size-4" aria-hidden />
              {t("imp.pick.file")}
              <input type="file" accept=".xlsx,.csv,.tsv,.txt,text/csv" className="sr-only" data-testid={`import-file-${kind}`} onChange={(e) => void onFile(e)} />
            </label>
            <BarButton tone="ghost" onClick={() => download(`${kind}-template.csv`, templateCsv(kind, (k) => t(k)))}>
              <Download className="size-4" aria-hidden />
              {t("imp.pick.template")}
            </BarButton>
            {reading !== null && <span className="text-sm text-muted">{t("imp.pick.reading", { n: reading })}</span>}
          </div>
          <label className="grid gap-1 text-sm font-semibold">
            {t("imp.pick.paste")}
            <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={4} dir="auto" className="rounded-lg border border-line bg-card p-2 font-normal" data-testid={`import-paste-${kind}`} />
          </label>
          <div>
            <BarButton tone="ghost" disabled={!pasted.trim() || reading !== null} onClick={() => void onPaste()}>
              {t("imp.pick.pasteGo")}
            </BarButton>
          </div>
        </div>
      )}

      {stage === "map" && table && (
        <div className="grid gap-3">
          <h2 className="text-lg font-bold">{t("imp.map.title")}</h2>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
            <FileSpreadsheet className="size-4" aria-hidden />
            {t("imp.pick.loaded", { name: source, rows: table.rows.length })}
          </p>
          {first > 2 && <p className="text-sm text-muted">{t("imp.hdr.found", { n: first - 1 })}</p>}
          {table.encoding && table.sample && (
            <div className="grid gap-2 rounded-lg border border-line p-3" data-testid={`import-encoding-${kind}`}>
              <p className="text-sm font-semibold">
                {t("imp.enc.title")} · {t("imp.enc.used", { enc: table.encoding })}
              </p>
              <div className="min-w-0 overflow-x-auto" dir="auto">
                <table className="text-start text-xs" data-testid={`import-sample-${kind}`}>
                  <tbody>
                    {table.sample.map((r, i) => (
                      <tr key={i} className="border-t border-line first:border-t-0">
                        {r.map((c, j) => (
                          <td key={j} className="max-w-40 truncate px-2 py-0.5" dir="auto">
                            {c}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={`text-sm font-semibold ${looksRight(table.sample.flat().join(" ")) ? "" : "text-danger"}`} data-testid={`import-enc-ask-${kind}`}>
                {t("imp.enc.ask")}
              </p>
              <div className="flex flex-wrap gap-2">
                <BarButton tone="ghost" onClick={() => void onEncoding(table.encoding === "windows-1255" ? "utf-8" : "windows-1255")}>
                  <span data-testid={`import-enc-no-${kind}`}>{t("imp.enc.no")}</span>
                </BarButton>
              </div>
            </div>
          )}
          {table.sheets.length > 1 && (
            <label className="grid gap-1 text-sm font-semibold sm:max-w-xs">
              {t("imp.pick.sheet")}
              <select value={table.sheet} onChange={(e) => void onSheet(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-2 font-normal" data-testid={`import-sheet-${kind}`}>
                {table.sheets.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="text-sm text-muted">{t("imp.map.hint")}</p>
          <div className="grid gap-2 md:grid-cols-2" data-testid={`import-map-${kind}`}>
            {fields.map((f) => {
              const at = mapping[f.key] ?? -1;
              const sample = at >= 0 ? table.rows.find((r) => r[at])?.[at] : "";
              return (
                <label key={f.key} className="grid min-w-0 gap-1 text-sm font-semibold">
                  <span>
                    {label(f)}
                    {f.required && <span className="ms-1 text-xs font-normal text-danger">· {t("imp.map.required")}</span>}
                  </span>
                  <select value={at} onChange={(e) => chooseMapping(f.key, Number(e.target.value))} className="h-11 rounded-lg border border-line bg-card px-2 font-normal" data-testid={`import-map-${kind}-${f.key}`}>
                    <option value={-1}>{t("imp.map.none")}</option>
                    {table.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `#${i + 1}`}
                      </option>
                    ))}
                  </select>
                  {sample ? <span className="truncate text-xs font-normal text-muted">{t("imp.map.sample", { v: sample })}</span> : null}
                </label>
              );
            })}
          </div>
          {missing.length > 0 && <Note text={t("imp.map.missing", { fields: missing.map(label).join(", ") })} />}
          <div className="flex flex-wrap gap-2">
            <BarButton tone="ghost" onClick={reset}>
              {t("imp.back")}
            </BarButton>
            <BarButton disabled={missing.length > 0} onClick={toPreview}>
              {t("imp.map.next")}
            </BarButton>
          </div>
        </div>
      )}

      {stage === "preview" && table && (
        <div className="grid gap-3">
          <h2 className="text-lg font-bold">{t("imp.prev.title", { n: Math.min(PREVIEW_ROWS, table.rows.length) })}</h2>
          <p className="text-sm text-muted" data-testid={`import-file-counts-${kind}`}>
            {t("imp.prev.file", { rows: records.length, ok: counts.ok, bad: counts.bad, dup: counts.dup })}
          </p>
          <div className="grid gap-2 rounded-lg border border-line p-3">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} className="size-5" data-testid={`import-update-${kind}`} />
              {t("imp.opt.update")}
            </label>
            <p className="text-xs text-muted">
              {t(MATCH_KEY[kind])}. {t("imp.opt.updateHint")}
            </p>
            {kind === "wip" && <p className="text-xs text-muted">{t("imp.wip.hint")}</p>}
            {kind === "customers" && (
              <label className="grid gap-1 text-sm font-semibold sm:max-w-sm">
                {t("imp.opt.terms")}
                <input value={terms} onChange={(e) => setTerms(e.target.value)} maxLength={60} className="h-11 rounded-lg border border-line bg-card px-3 font-normal" data-testid="import-terms" />
                <span className="text-xs font-normal text-muted">{t("imp.opt.termsHint")}</span>
              </label>
            )}
          </div>
          {/* טלפון (עד 760px): כרטיס לכל שורה, עם התווית של כל ערך; בלי כותרות טבלה */}
          <ul className="grid gap-2 md:hidden" data-testid={`import-cards-${kind}`}>
            {records.slice(0, PREVIEW_ROWS).map((rec, i) => {
              const st = rowStatus(i);
              return (
                <li key={i} className="grid min-w-0 gap-1 rounded-lg border border-line p-2 text-sm">
                  <p className={`font-semibold ${st.tone}`}>
                    <span className="tabular-nums">{first + i}</span> · {st.text}
                  </p>
                  <dl className="grid gap-0.5">
                    {fields
                      .filter((f) => rec[f.key])
                      .map((f) => (
                        <div key={f.key} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
                          <dt className="text-xs text-muted">{label(f)}</dt>
                          <dd className="min-w-0 break-words" dir="auto">
                            {rec[f.key]}
                          </dd>
                        </div>
                      ))}
                  </dl>
                </li>
              );
            })}
          </ul>
          <div className="hidden min-w-0 overflow-x-auto rounded-lg border border-line md:block">
            <table className="w-full min-w-max text-start text-sm" data-testid={`import-preview-${kind}`}>
              <thead className="bg-paper text-xs text-muted">
                <tr>
                  <th className="px-2 py-1 text-start">{t("imp.prev.row")}</th>
                  <th className="px-2 py-1 text-start">{t("imp.prev.status")}</th>
                  {fields.map((f) => (
                    <th key={f.key} className="px-2 py-1 text-start">
                      {label(f)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {records.slice(0, PREVIEW_ROWS).map((rec, i) => {
                  const st = rowStatus(i);
                  return (
                    <tr key={i} className="border-t border-line" data-testid={`import-row-${first + i}`}>
                      <td className="px-2 py-1 tabular-nums">{first + i}</td>
                      <td className={`px-2 py-1 font-semibold ${st.tone}`}>{st.text}</td>
                      {fields.map((f) => (
                        <td key={f.key} className="max-w-56 truncate px-2 py-1" dir="auto">
                          {rec[f.key]}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <BarButton tone="ghost" onClick={() => setStage("map")}>
              {t("imp.back")}
            </BarButton>
            {counts.bad + counts.dup > 0 && (
              <BarButton tone="ghost" onClick={() => download(`${kind}-errors.csv`, errorsCsv(table.headers, fileErrors(), { row: t("imp.res.rowOf"), reason: t("imp.res.reason") }))}>
                <Download className="size-4" aria-hidden />
                <span data-testid={`import-file-errors-${kind}`}>{t("imp.prev.errors", { n: counts.bad + counts.dup })}</span>
              </BarButton>
            )}
            <BarButton disabled={importable <= 0} onClick={() => void run()}>
              <span data-testid={`import-go-${kind}`}>{importable > 0 ? t(counts.bad + counts.dup > 0 ? "imp.go.valid" : "imp.go", { n: importable }) : t("imp.go.none")}</span>
            </BarButton>
          </div>
        </div>
      )}

      {stage === "running" && (
        <div className="grid gap-3" data-testid={`import-running-${kind}`}>
          <p className="font-semibold">{t("imp.go.running", { done: progress.done, total: progress.total })}</p>
          <progress className="h-3 w-full" max={Math.max(1, progress.total)} value={progress.done} />
          <div>
            <BarButton tone="ghost" onClick={() => (stop.current = true)}>
              {t("imp.go.cancel")}
            </BarButton>
          </div>
        </div>
      )}

      {stage === "done" && summary && table && (
        <div className="grid gap-3" data-testid={`import-done-${kind}`}>
          <h2 className="text-lg font-bold">{t("imp.res.title")}</h2>
          <p className="text-sm text-muted" data-testid={`import-source-${kind}`}>
            {t("imp.res.source", { source: summary.source === "file" ? t("imp.src.file", { name: summary.sourceName }) : t("imp.src.hashavshevet", { name: "" }) })}
          </p>
          {summary.stoppedAt !== null && <Note text={t("imp.go.stopped", { done: summary.stoppedAt })} />}
          {summary.failure && <Note text={t("imp.go.batchFail", { error: summary.failure })} />}
          {(summary.failure || summary.stoppedAt !== null) && <Note text={t("imp.res.rerun")} />}
          <dl className="grid grid-cols-3 gap-2 text-center">
            {(
              [
                ["imp.res.added", summary.added, "added"],
                ["imp.res.updated", summary.updated, "updated"],
                ["imp.res.skipped", summary.skipped, "skipped"],
              ] as const
            ).map(([k, n, id]) => (
              <div key={id} className="rounded-lg border border-line p-3">
                <dt className="text-sm text-muted">{t(k)}</dt>
                <dd className="text-2xl font-bold tabular-nums" data-testid={`import-sum-${id}`}>
                  {n}
                </dd>
              </div>
            ))}
          </dl>
          {summary.reasons.size > 0 && (
            <div className="grid gap-1">
              <h3 className="font-semibold">{t("imp.res.reasons")}</h3>
              <ul className="grid gap-1 text-sm" data-testid={`import-reasons-${kind}`}>
                {[...summary.reasons.entries()]
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 12)
                  .map(([reason, n]) => (
                    <li key={reason} className="flex justify-between gap-3 border-b border-line py-1">
                      <span dir="auto">{reason}</span>
                      <span className="tabular-nums text-muted">{t("imp.res.count", { n })}</span>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {summary.errors.length > 0 && (
              <BarButton tone="ghost" onClick={() => download(`${kind}-errors.csv`, errorsCsv(table.headers, summary.errors, { row: t("imp.res.rowOf"), reason: t("imp.res.reason") }))}>
                <Download className="size-4" aria-hidden />
                {t("imp.res.errors")}
              </BarButton>
            )}
            <BarButton onClick={reset}>{t("imp.res.again")}</BarButton>
          </div>
        </div>
      )}
    </section>
  );
}

/** באמצע ייבוא — הדפדפן שואל לפני שסוגרים את הלשונית */
function onbeforeunload(on: boolean) {
  window.onbeforeunload = on ? () => "" : null;
}
