/**
 * ניהול → מערכת ישנה: מצב הסנכרון מ־Gold-server, דוח ההרצה היבשה, ומה שנעצר לשאלה.
 * תצוגה ופעולות בלבד — החישובים בשרת (src/modules/legacy/api.ts, server/sync.server.ts).
 */
import { Fragment, useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { checkLegacyUnits, fixLegacyCombos, fixLegacyOpenPallets, fixLegacyOpens, fixLegacyUnits, revertLegacyDoubles, type LegacyComboFix, type LegacyOpenFix, type LegacyOpenPallet, type LegacyUnitDouble, type LegacyUnitFix } from "@/modules/legacy/api";
import { backToOldIds, reconciledRefs } from "@/modules/legacy/rules/compare";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { deleteLegacyPrepress, previewLegacyPrepress, type PrepressPreview } from "@/modules/legacy/api-prepress";
import { createLegacyToken, decideLegacyIssue, decideLegacyIssuesBulk, getLegacySync, legacyCopyAudit, legacyDiagnose, legacyReconcile, legacyScreenCompare, legacySheetCheck, revertToLegacy, setLegacyMode, type LegacyIssue, type LegacySyncView } from "@/modules/legacy/api";
import { previewTrialWipe, runTrialWipe, type WipePreview } from "@/lib/mes/api/trial-wipe";
import { previewLegacyReset, runLegacyReset } from "@/modules/legacy/api-reset";
import { heDate, heNum } from "@/lib/mes/catalog";
import { fmtDateTime } from "@/lib/mes/rules/dates";

const MODE: Record<string, string> = { dry: "הרצה יבשה (לא כותב)", live: "כתיבה פעילה", off: "עצור", [LEGACY_STANDALONE]: "עצמאית: הישנה לא כותבת לכאן" };
const KIND: Record<string, string> = { user: "משתמש", item: "מק״ט", status: "סטטוס", parent: "פקע אב", station: "תחנה", machine: "מכונה", combo: "גיליון" };

export function LegacySyncPanel() {
  const [view, setView] = useState<LegacySyncView | null>(null);
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  /** keepMessage: אחרי שהשרת סירב. תקלה בטעינה לא מחליפה את הסיבה לסירוב */
  async function load(keepMessage = false) {
    const res = await getLegacySync().catch(() => null);
    if (res?.ok) setView(res.data);
    else if (!keepMessage) setError(res?.error ?? "לא הצלחתי לטעון");
  }
  useEffect(() => {
    void load();
  }, []);

  async function run<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, done: string) {
    setBusy(true);
    setError("");
    const res = await fn();
    setBusy(false);
    if (!res.ok) setError(res.error);
    else setInfo(done);
    // גם כשהשרת סירב: טאב שנפתח לפני שינוי עובר למצב האמיתי (בעלים 3.11, טאב מאתמול: "לחצתי עצירה - לא הגיב")
    await load(!res.ok);
    return res;
  }

  if (!view) return <Note text={error || "טוען…"} />;
  const r = view.report;
  const itemCount = view.issues.filter((i) => i.kind === "item").length;
  const standalone = view.mode === LEGACY_STANDALONE;
  return (
    <div className="grid gap-3">
      <Note text={error || info} />
      <section className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm">
        <h2 className="text-lg font-bold">סנכרון מהמערכת הישנה</h2>
        {standalone ? (
          <p className="text-muted">המערכת עצמאית מ־3.11.2026 והזמנות נפתחות רק כאן: קובץ הזמנה בתיקייה של הישנה לא נכנס. הסוכן ב־Gold-server פונה בערך כל רבע שעה בשעות העבודה ובערך כל שעה מחוץ להן, ומשיכת המיילים נשענת עליו. מהישנה נכנסת רק פקע שמבקשים כאן במפורש כשיש פער לבדוק, והבקשה מעירה אותו, בדרך כלל תוך 2 דקות. שום דבר אחר לא נדרס.</p>
        ) : (
          <p className="text-muted">בכיוון אחד: ישן → חדש, כל דקה, מסוכן שרץ ב־Gold-server. פקע שנערכה כאן כבר לא מתעדכנת מהישנה.</p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-muted">מצב</dt>
          <dd className="font-semibold">{view.configured ? MODE[view.mode] ?? view.mode : "לא הוגדר"}</dd>
          <dt className="text-muted">הסוכן</dt>
          <dd>
            {view.lastSeen ? `${view.computer || "מחשב"} · נראה לאחרונה ${fmtDateTime(view.lastSeen)}` : "עוד לא התחבר"}
            {view.agentOverdue ? <span className="font-semibold text-hold-ink"> · לא פנה בזמן. בדקו ש־Gold-server דולק: בלעדיו המיילים לא נמשכים</span> : null}
          </dd>
          {view.bellTrouble.length ? (
            <>
              <dt className="text-muted">הפעמון</dt>
              <dd className="text-hold-ink">
                {view.bellTrouble.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </dd>
            </>
          ) : null}
          {view.lastError ? (
            <>
              <dt className="text-muted">שגיאה אחרונה</dt>
              <dd className="text-hold-ink">{view.lastError}</dd>
            </>
          ) : null}
        </dl>
        <div className="flex flex-wrap gap-2">
          <BarButton
            tone="ghost"
            disabled={busy}
            onClick={() => {
              // גם משיכת המיילים מ־Gmail תלויה בסוכן
              if (view.configured && !window.confirm("מפתח חדש מפסיק את הסוכן ב־Gold-server, וגם את משיכת המיילים, עד שמתקינים אותו שם. להמשיך?")) return;
              void run(async () => {
                const res = await createLegacyToken();
                if (res.ok) setToken(res.data.token);
                return res;
              }, "נוצר מפתח חדש. המפתח הקודם (אם היה) כבר לא עובד");
            }}
          >
            {view.configured ? "מפתח חדש לסוכן" : "יצירת מפתח לסוכן"}
          </BarButton>
          {view.configured && view.mode !== "off" && !standalone ? (
            <BarButton tone="ghost" disabled={busy} onClick={() => void run(() => setLegacyMode({ data: { mode: "off" } }), "הסנכרון נעצר")}>
              עצירה
            </BarButton>
          ) : null}
          {view.configured && view.mode === "off" ? (
            <BarButton tone="ghost" disabled={busy} onClick={() => void run(() => setLegacyMode({ data: { mode: "dry" } }), "חזרה להרצה יבשה")}>
              הרצה יבשה
            </BarButton>
          ) : null}
          {view.configured && view.mode !== "live" && !standalone ? (
            <BarButton
              disabled={busy || view.pendingMapping.length > 0 || view.issues.length > 0}
              onClick={() => {
                if (window.confirm("לעבור לכתיבה? מעכשיו הסוכן יכתוב פקעות, פריטים, לקוחות ועובדים מהמערכת הישנה לכאן.")) {
                  void run(() => setLegacyMode({ data: { mode: "live" } }), "הסנכרון כותב");
                }
              }}
            >
              אישור ומעבר לכתיבה
            </BarButton>
          ) : null}
        </div>
        {token ? (
          <div className="grid gap-1 rounded-lg bg-setup/40 p-2">
            <p className="font-semibold">המפתח לסוכן — מוצג פעם אחת בלבד. העתיקו אותו להתקנה ב־Gold-server:</p>
            <code dir="ltr" className="select-all break-all rounded bg-card p-2 font-mono text-xs">{token}</code>
          </div>
        ) : null}
      </section>

      {view.pendingMapping.length ? (
        <section className="rounded-xl border border-line bg-card p-3 text-sm">
          <h3 className="font-semibold">מיפוי שעוד לא אושר ({view.pendingMapping.length}) — עד שיאושר אין מעבר לכתיבה</h3>
          <ul className="list-disc ps-5 text-muted">
            {view.pendingMapping.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {r ? (
        <section className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
          <h3 className="font-semibold">
            ההרצה האחרונה ({MODE[r.mode] ?? r.mode}) · {fmtDateTime(r.startedAt)}
            {r.finishedAt ? "" : " · עדיין רצה"}
          </h3>
          <p>
            פקעות: {heNum(r.workOrders.received)} התקבלו · {heNum(r.workOrders.new)} ייכנסו · {heNum(r.workOrders.updated)} יתעדכנו ·{" "}
            <span className="font-semibold">{heNum(r.workOrders.stopped)} נעצרו לשאלה</span> · {heNum(r.workOrders.skipped)} לא ייובאו ·{" "}
            {heNum(r.workOrders.detached)} נערכו כאן ולא יתעדכנו
            {r.workOrders.closedNotShown ? ` · ${heNum(r.workOrders.closedNotShown)} נסגרו כי כבר לא מוצגות באף מסך בישנה` : ""}
          </p>
          <p>
            עובדים: {heNum(r.users.members)} עובדים · {heNum(r.users.past)} משתמשי עבר · {heNum(r.users.waiting)} מחכים להחלטה · פריטים חדשים:{" "}
            {heNum(r.items.new)} · לקוחות חדשים: {heNum(r.customers.new)}
          </p>
          {r.steps ? (
            <p>
              ניתוב: {heNum(r.steps.routes)} פקעות · {heNum(r.steps.runs)} דיווחי תחנה · {heNum(r.steps.moves)} תנועות היסטוריה · {heNum(r.steps.machines)} מכונות נוצרו
            </p>
          ) : null}
          {r.pending && !standalone ? (
            <p>
              מסך פתיחת הפקע: {heNum(r.pending.files)} קבצי הזמנה בישנה{r.pending.opened ? ` (${heNum(r.pending.opened)} מהם כבר נפתחה להם פקע)` : ""} · {heNum(r.pending.new)} חדשות · {heNum(r.pending.updated)} עודכנו · {heNum(r.pending.removed)} ירדו (נפתחה להן פקע או שנמחקו)
            </p>
          ) : null}
          {r.cutoff && !standalone ? (
            <p className="font-semibold">
              יובאו פקעות שנפתחו מ־{heDate(r.cutoff)} ואילך, ועוד כל פקע שמוצגת היום בתחנה או במסך השחרור בישנה. מה שלפני — יושלם כשתבקשו.
            </p>
          ) : null}
          <SheetCheck />
          <PrepressDelete />
          <SheetCheck title="הפקעות המיובאות כמקור להעתקה — לפי סוג פקע בישנה: מה מוצע להעתקה, ומה מוצע ונראה לא שייך" run={legacyCopyAudit} />
          <ScreenCompareView standalone={standalone} />
          {r.fullScreens && Object.keys(r.fullScreens.screens).length ? (
            <div>
              <p className="font-semibold">מסך מול מסך (ישנה ← חדשה) · ריצה מלאה {heDate(r.fullScreens.at)}</p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted">
                    <th className="text-start">מסך</th>
                    <th className="text-start">בישנה</th>
                    <th className="text-start">בחדשה</th>
                    <th className="text-start">פער</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(r.fullScreens.screens)
                    .sort((x, y) => y[1].old - x[1].old)
                    .map(([name, v]) => (
                      <tr key={name} className={v.missing.length || v.extra.length ? "text-hold-ink" : ""}>
                        <td>{name}</td>
                        <td>{heNum(v.old)}</td>
                        <td>{heNum(v.new)}</td>
                        <td>
                          {v.missing.length ? `חסרות: ${v.missing.join(", ")}` : ""}
                          {v.missing.length && v.extra.length ? " · " : ""}
                          {v.extra.length ? `עודפות: ${v.extra.join(", ")}` : ""}
                          {!v.missing.length && !v.extra.length ? "תואם" : ""}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <p className="text-muted">
            לפי סטטוס:{" "}
            {Object.entries(r.workOrders.byStatus)
              .map(([s, n]) => `${s} ${heNum(n)}`)
              .join(" · ")}
          </p>
        </section>
      ) : null}

      <section className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm">
        <h3 className="font-semibold">נעצר לשאלה ({view.issues.length})</h3>
        {view.issues.length === 0 ? <p className="text-muted">אין קשרים חסרים.</p> : null}
        {itemCount > 1 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-paper p-2">
            <span className="font-semibold">כל {heNum(itemCount)} המק״טים החסרים:</span>
            <BarButton
              tone="ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`ליצור ${itemCount} פריטים עם המק״ט בלבד (בלי תיאור), כדי שהפקעות שלהם ייובאו?`)) {
                  void run(() => decideLegacyIssuesBulk({ data: { kind: "item", decision: "create" } }), `${itemCount} מק״טים: ייווצרו כפריטים`);
                }
              }}
            >
              ליצור את כולם
            </BarButton>
            <BarButton
              tone="ghost"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`לא לייבא את הפקעות של ${itemCount} המק״טים החסרים?`)) {
                  void run(() => decideLegacyIssuesBulk({ data: { kind: "item", decision: "skip" } }), `${itemCount} מק״טים: הפקעות שלהם לא ייובאו`);
                }
              }}
            >
              לא לייבא את הפקעות שלהם
            </BarButton>
          </div>
        ) : null}
        <ul className="grid gap-2">
          {view.issues.map((i) => (
            <IssueRow key={`${i.kind}:${i.oldValue}`} issue={i} members={view.members} stages={view.stages} machines={view.machines} busy={busy} onDecide={(decision, newValue) => void run(() => decideLegacyIssue({ data: { kind: i.kind, oldValue: i.oldValue, decision, newValue } }), `${KIND[i.kind] ?? i.kind} ${i.oldValue}: נקבע`)} />
          ))}
        </ul>
      </section>
      <UnitsCheck />
      {standalone ? null : <LegacyReset />}
      {standalone ? null : <TrialWipe />}
    </div>
  );
}

/**
 * כמויות שלא הוכפלו (בעלים 29.10.2026, 245365 — ישנה 191589: 3,600 גיליונות × 6 נשארו 3,600 בהדבקה): פקעות מהישנה שהשטאנץ
 * או החיתוך שלהן נסגרו שם והכמות עוד בגיליונות. רואים מה ישתנה (גם המשטחים), ומתקנים — כל תיקון נרשם בתנועות הפקע.
 */
function UnitsCheck() {
  const [rows, setRows] = useState<LegacyUnitFix[] | null>(null);
  const [doubles, setDoubles] = useState<LegacyUnitDouble[]>([]);
  const [combos, setCombos] = useState<LegacyComboFix[]>([]);
  const [opens, setOpens] = useState<LegacyOpenFix[]>([]);
  const [openPallets, setOpenPallets] = useState<LegacyOpenPallet[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function look() {
    setBusy(true);
    const res = await checkLegacyUnits();
    setBusy(false);
    if (res.ok) {
      setRows(res.data.fixes);
      setDoubles(res.data.doubles);
      setCombos(res.data.combos);
      setOpens(res.data.opens);
      setOpenPallets(res.data.openPallets);
    } else setMsg(res.error);
  }
  useEffect(() => {
    void look();
  }, []);
  async function revert() {
    setBusy(true);
    const res = await revertLegacyDoubles();
    setBusy(false);
    setMsg(res.ok ? `הוחזרו ${heNum(res.data)} פקעות לכמות שלפני התיקון הכפול` : res.error);
    await look();
  }
  async function fix(woIds: string[]) {
    setBusy(true);
    const res = await fixLegacyUnits({ data: { woIds } });
    setBusy(false);
    setMsg(res.ok ? `תוקנו ${heNum(res.data.jobs)} פקעות ו־${heNum(res.data.pallets)} משטחים. כל תיקון נרשם בתנועות הפקע` : res.error);
    await look();
  }
  async function fixOpens(woIds: string[]) {
    setBusy(true);
    const res = await fixLegacyOpens({ data: { woIds } });
    setBusy(false);
    setMsg(res.ok ? `שוחזרו ${heNum(res.data)} פקעות. כל שחזור נרשם בתנועות הפקע` : res.error);
    await look();
  }
  async function fixPallets(woIds: string[]) {
    setBusy(true);
    const res = await fixLegacyOpenPallets({ data: { woIds } });
    setBusy(false);
    setMsg(res.ok ? `${heNum(res.data)} משטחים חזרו להיספר בגיליונות. כל תיקון נרשם בתנועות המשטח` : res.error);
    await look();
  }
  async function fixCombos(woIds: string[]) {
    setBusy(true);
    const res = await fixLegacyCombos({ data: { woIds } });
    setBusy(false);
    setMsg(res.ok ? `תוקנו ${heNum(res.data)} פקעות לפי הגיליון. כל תיקון נרשם בתנועות הפקע` : res.error);
    await look();
  }
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm" aria-label="כמויות שלא הוכפלו">
      <h3 className="font-semibold">כמויות שלא הוכפלו ביציאה מהשטאנץ / מהחיתוך {rows ? `(${heNum(rows.length)})` : ""}</h3>
      <p className="text-muted">
        פקעות מהמערכת הישנה שהשטאנץ (או החיתוך) נסגר בהן שם — הכמות נשארה בגיליונות. בתיקון: גיליונות × יח׳ במבלט (ובחיתוך × פ.גיליון),
        כמו ביציאה מהתחנה במערכת. גם המשטחים שנפתחו מהן.
      </p>
      <Note text={msg} />
      {opens.length ? (
        <div className="grid gap-1 rounded-lg border border-late-ink/40 p-2" aria-label="פקעות שהעדכון מהישנה דרס">
          <b>פקעות שנפתחו כאן והעדכון מהישנה דרס את המאפיינים שלהן ({heNum(opens.length)})</b>
          <span className="text-xs text-muted">השחזור: מה שהועתק מהפקע המקושרת, ואחריו השינויים שנעשו כאן לפי התנועות. התהליך ומה שדווח לא משתנים.</span>
          <ul className="grid gap-1">
            {opens.map((o) => (
              <li key={o.woId} className="rounded-lg border border-line px-2 py-1">
                <b>{o.woNo}</b> · {o.customer} · {o.itemCode}
                {o.station ? ` · ${o.station}` : ""}
                <span className="block text-xs text-muted">
                  מאפיינים <bdi dir="ltr">{heNum(o.filled)} → {heNum(o.newFilled)}</bdi>
                  {o.source ? ` מפקע ${o.source}` : " מהתנועות"}
                  {o.edits ? ` · ${heNum(o.edits)} שינויים שנעשו כאן` : ""}
                  {o.perSheet !== o.newPerSheet ? <> · יח׳ במבלט <bdi dir="ltr">{heNum(o.perSheet)} → {heNum(o.newPerSheet)}</bdi></> : null}
                </span>
                {o.warning ? <span className="block text-xs font-semibold text-late-ink">{o.warning}</span> : null}
                <button type="button" disabled={busy} className="mt-1 rounded border border-line bg-card px-2 py-0.5 text-xs font-semibold text-action-ink" onClick={() => void fixOpens([o.woId])}>
                  לשחזר רק אותה
                </button>
              </li>
            ))}
          </ul>
          <div>
            <BarButton disabled={busy} onClick={() => void fixOpens(opens.map((o) => o.woId))}>
              שחזור {heNum(opens.length)} פקעות
            </BarButton>
          </div>
        </div>
      ) : null}
      {openPallets.length ? (
        <div className="grid gap-1 rounded-lg border border-late-ink/40 p-2" aria-label="משטחים של פקע משוחזרת שנספרים ביחידות">
          <b>משטחים של פקע משוחזרת שנספרים ביחידות ({heNum(openPallets.length)})</b>
          <span className="text-xs text-muted">נפתחו כשהפקע הייתה דרוסה. הכמות שלהם לא משתנה עכשיו: החיתוך והשטאנץ יכפילו אותה כשיגיעו אליהם.</span>
          <ul className="grid gap-1">
            {openPallets.map((p) => (
              <li key={p.woId}>
                <b>{p.woNo}</b>
                {p.station ? ` · ${p.station}` : ""} · {heNum(p.qty)} גיליונות · {heNum(p.perSheet)} יח׳ במבלט
              </li>
            ))}
          </ul>
          <div>
            <BarButton disabled={busy} onClick={() => void fixPallets(openPallets.map((p) => p.woId))}>
              תיקון {heNum(openPallets.length)} משטחים
            </BarButton>
          </div>
        </div>
      ) : null}
      {doubles.length ? (
        <div className="grid gap-1 rounded-lg border border-late-ink/40 p-2" aria-label="הוכפלו פעמיים">
          <b>הוכפלו פעמיים — הכמות כבר תוקנה לפני התיקון ({heNum(doubles.length)})</b>
          <ul className="grid gap-1">
            {doubles.map((d) => (
              <li key={d.woId}>
                <b>{d.woNo}</b> · <bdi dir="ltr">{heNum(d.qty)} → {heNum(d.backTo)}</bdi>
              </li>
            ))}
          </ul>
          <div>
            <BarButton disabled={busy} onClick={() => void revert()}>
              החזרה לכמות שלפני התיקון ({heNum(doubles.length)})
            </BarButton>
          </div>
        </div>
      ) : null}
      {combos.length ? (
        <div className="grid gap-1 rounded-lg border border-late-ink/40 p-2" aria-label="בנים של גיליון עם כמות גדולה מהגיליון">
          <b>בנים של גיליון עם כמות שלא יכולה לצאת מהגיליון ({heNum(combos.length)})</b>
          <ul className="grid gap-1">
            {combos.map((c) => (
              <li key={c.woId} className="rounded-lg border border-line px-2 py-1">
                <b>{c.woNo}</b> · {c.customer} · {c.itemCode}
                {c.station ? ` · ${c.station}` : ""} · <bdi dir="ltr">{heNum(c.qty)} → {heNum(c.newQty)}</bdi>
                <span className="block text-xs text-muted">{c.why}</span>
                <button type="button" disabled={busy} className="mt-1 rounded border border-line bg-card px-2 py-0.5 text-xs font-semibold text-action-ink" onClick={() => void fixCombos([c.woId])}>
                  לתקן רק אותה
                </button>
              </li>
            ))}
          </ul>
          <div>
            <BarButton disabled={busy} onClick={() => void fixCombos(combos.map((c) => c.woId))}>
              תיקון {heNum(combos.length)} פקעות לפי הגיליון
            </BarButton>
          </div>
        </div>
      ) : null}
      {rows === null ? (
        <p className="text-muted">בודק…</p>
      ) : rows.length === 0 ? (
        <p className="text-muted">אין פקעות לתיקון.</p>
      ) : (
        <>
          <ul className="grid gap-1">
            {rows.map((r) => (
              <li key={r.woId} className="rounded-lg border border-line px-2 py-1">
                <b>{r.woNo}</b> <span className="text-muted">(ישנה {r.legacyNo})</span> · {r.customer} · {r.itemCode}
                {r.station ? ` · ${r.station}` : ""} · <bdi dir="ltr">{heNum(r.qty)} → {heNum(r.newQty)}</bdi>
                <span className="block text-xs text-muted">
                  {r.why}
                  {r.pallets.length ? ` · משטחים: ${r.pallets.map((p) => `${p.woNo} ${heNum(p.qty)} → ${heNum(p.newQty)}`).join(", ")}` : ""}
                </span>
                <button type="button" disabled={busy} className="mt-1 rounded border border-line bg-card px-2 py-0.5 text-xs font-semibold text-action-ink" onClick={() => void fix([r.woId])}>
                  לתקן רק אותה
                </button>
              </li>
            ))}
          </ul>
          <div>
            <BarButton disabled={busy} onClick={() => void fix((rows ?? []).map((r) => r.woId))}>
              תיקון {heNum(rows.length)} פקעות
            </BarButton>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * מחיקה לפני הייבוא המלא מהישנה (בעלים 31.10.2026, יום לפני המעבר): כל נתוני הייצור, הצעות המחיר והפריטים שנוצרו כאן.
 * קודם רואים בדיוק מה יימחק, ומוחקים רק אחרי הקלדת מספר הפקעות. בעלים בלבד (השרת בודק)
 */
function LegacyReset() {
  const [preview, setPreview] = useState<WipePreview | null>(null);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  async function look() {
    setBusy(true);
    setError("");
    const res = await previewLegacyReset();
    setBusy(false);
    if (!res.ok) setError(res.error);
    else setPreview(res.data);
  }
  async function wipe() {
    setBusy(true);
    setError("");
    const res = await runLegacyReset({ data: { confirm: Number(confirm) } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPreview(res.data);
    setConfirm("");
    setInfo('נמחק. הסנכרון כבוי. עכשיו ב־GOLD-SERVER: לחיצה כפולה על reimport-2022.cmd, ואז "כתיבה" כאן — הריצה המלאה מייבאת הכל מ־1.1.2022.');
  }
  const jobs = preview?.[0]?.count ?? 0;
  return (
    <section className="grid gap-2 rounded-xl border border-late-ink/40 bg-card p-3 text-sm">
      <h3 className="font-bold">מחיקה וייבוא מחדש מהמערכת הישנה</h3>
      <p className="text-muted">
        נמחקים כל ההזמנות והפקעות (גם מה שנפתח כאן) עם כל מה שתלוי בהן — ניתוב, דיווחים, תנועות, משטחים, תעודות משלוח, גאנט — ובנוסף הצעות המחיר והפריטים שנוצרו
        כאן. נשארים: משתמשים, הרשאות, הגדרות, תחנות, מכונות, לקוחות וספקים, מבלטים, פנטונים, פריטים מהישנה והמפתחות של הסוכנים. מספרי הפקע יהיו כמו בישנה;
        מספור התעודות וההזמנות ממשיך. הסנכרון נעצר עד שמחזירים ל"כתיבה". אין דרך לשחזר מכאן — רק מהגיבוי.
      </p>
      <Note text={error || info} />
      <div>
        <BarButton tone="ghost" disabled={busy} onClick={() => void look()}>
          מה יימחק?
        </BarButton>
      </div>
      {preview ? (
        <>
          <ul className="grid gap-0.5 sm:grid-cols-3">
            {preview.map((row) => (
              <li key={row.label}>
                {row.label}: <b>{heNum(row.count)}</b>
              </li>
            ))}
          </ul>
          {jobs > 0 ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1">
                לאישור, הקלידו את מספר הפקעות שיימחקו ({heNum(jobs)})
                <input value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ""))} inputMode="numeric" className="h-10 w-40 rounded-lg border border-line px-2" />
              </label>
              <button
                type="button"
                disabled={busy || Number(confirm) !== jobs}
                onClick={() => void wipe()}
                className="h-10 rounded-lg bg-late-ink px-4 font-semibold text-card disabled:opacity-40"
              >
                מחיקה סופית
              </button>
            </div>
          ) : (
            <p className="text-muted">אין פקעות למחיקה.</p>
          )}
        </>
      ) : null}
    </section>
  );
}

/** ניקוי מערכת הניסוי: קודם רואים בדיוק מה יימחק, ומוחקים רק אחרי הקלדת מספר ההזמנות */
function TrialWipe() {
  const [preview, setPreview] = useState<WipePreview | null>(null);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  async function look() {
    setBusy(true);
    setError("");
    const res = await previewTrialWipe();
    setBusy(false);
    if (!res.ok) setError(res.error);
    else setPreview(res.data);
  }
  async function wipe() {
    setBusy(true);
    setError("");
    const res = await runTrialWipe({ data: { confirm: Number(confirm) } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPreview(res.data);
    setConfirm("");
    setInfo("נתוני הניסוי נמחקו. לקוחות, פריטים, עובדים, מכונות והגדרות נשארו.");
  }
  const orders = preview?.[0]?.count ?? 0;
  return (
    <section className="grid gap-2 rounded-xl border border-late-ink/40 bg-card p-3 text-sm">
      <h3 className="font-bold">ניקוי מערכת הניסוי לפני הייבוא</h3>
      <p className="text-muted">
        נמחקות ההזמנות והפקעות שנפתחו בניסוי, עם כל מה שתלוי בהן (ניתוב, דיווחים, תנועות, משטחים, תעודות משלוח שלהן). נשארים: לקוחות, פריטים, עובדים,
        מכונות, תחנות, הצעות מחיר והגדרות, וכל מה שיובא מהמערכת הישנה. המספור לא מתאפס. אין דרך לשחזר.
      </p>
      <Note text={error || info} />
      <div>
        <BarButton tone="ghost" disabled={busy} onClick={() => void look()}>
          מה יימחק?
        </BarButton>
      </div>
      {preview ? (
        <>
          <ul className="grid gap-0.5 sm:grid-cols-3">
            {preview.map((row) => (
              <li key={row.label}>
                {row.label}: <b>{heNum(row.count)}</b>
              </li>
            ))}
          </ul>
          {orders > 0 ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1">
                לאישור, הקלידו את מספר ההזמנות שיימחקו ({heNum(orders)})
                <input value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ""))} inputMode="numeric" className="h-10 w-40 rounded-lg border border-line px-2" />
              </label>
              <button
                type="button"
                disabled={busy || Number(confirm) !== orders}
                onClick={() => void wipe()}
                className="h-10 rounded-lg bg-late-ink px-4 font-semibold text-card disabled:opacity-40"
              >
                מחיקה סופית
              </button>
            </div>
          ) : (
            <p className="text-muted">אין נתוני ניסוי למחיקה.</p>
          )}
        </>
      ) : null}
    </section>
  );
}

function IssueRow({
  issue,
  members,
  stages,
  machines,
  busy,
  onDecide,
}: {
  issue: LegacyIssue;
  members: { userId: string; name: string }[];
  stages: { id: string; name: string }[];
  machines: { id: string; name: string; centerId: string }[];
  busy: boolean;
  onDecide: (decision: string, newValue: string) => void;
}) {
  const [link, setLink] = useState("");
  return (
    <li className="grid gap-1 rounded-lg border border-line p-2">
      <p>
        <span className="rounded bg-paper px-1.5 py-0.5 text-xs ring-1 ring-line">{KIND[issue.kind] ?? issue.kind}</span>{" "}
        <bdi dir="ltr" className="font-semibold">{issue.oldValue}</bdi> · {issue.detail}
        {issue.example ? <span className="text-muted"> · למשל {issue.example}</span> : null}
        {issue.waiting ? <span className="text-muted"> · {heNum(issue.waiting)} רשומות מחכות</span> : null}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {issue.kind === "user" ? (
          <>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("member", "")}>עובד נוכחי</BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("past", "")}>משתמש עבר</BarButton>
            <select value={link} onChange={(e) => setLink(e.target.value)} className="h-10 rounded-lg border border-line bg-card px-2" aria-label="חיבור לעובד קיים">
              <option value="">חיבור לעובד קיים…</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>{m.name}</option>
              ))}
            </select>
            <BarButton tone="ghost" disabled={busy || !link} onClick={() => onDecide("link", link)}>חיבור</BarButton>
          </>
        ) : issue.kind === "parent" ? (
          <>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("nolink", "")}>לייבא בלי הקישור לאב</BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("skip", "")}>לא לייבא את הפקעות האלה</BarButton>
          </>
        ) : issue.kind === "station" ? (
          <>
            <select value={link} onChange={(e) => setLink(e.target.value)} className="h-10 rounded-lg border border-line bg-card px-2" aria-label="תחנה בחדשה">
              <option value="">לאיזו תחנה בחדשה…</option>
              {stages.map((st) => (
                <option key={st.id} value={st.id}>{st.name}</option>
              ))}
            </select>
            <BarButton tone="ghost" disabled={busy || !link} onClick={() => onDecide("link", link)}>חיבור</BarButton>
          </>
        ) : issue.kind === "machine" ? (
          <>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("create", "")}>ליצור מכונה בשם הזה</BarButton>
            <select value={link} onChange={(e) => setLink(e.target.value)} className="h-10 rounded-lg border border-line bg-card px-2" aria-label="מכונה קיימת">
              <option value="">חיבור למכונה קיימת…</option>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
            <BarButton tone="ghost" disabled={busy || !link} onClick={() => onDecide("link", link)}>חיבור</BarButton>
          </>
        ) : issue.kind === "combo" ? (
          <>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("nolink", "")}>לייבא את הגיליון בלי קישור לחלקים</BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("skip", "")}>לא לייבא את הגיליון</BarButton>
          </>
        ) : issue.kind === "item" ? (
          <>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("create", "")}>ליצור פריט עם המק״ט</BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => onDecide("skip", "")}>לא לייבא את הפקעות האלה</BarButton>
          </>
        ) : (
          (["draft", "released", "done", "cancelled"] as const).map((s) => (
            <BarButton key={s} tone="ghost" disabled={busy} onClick={() => onDecide(s, "")}>
              {{ draft: "טיוטה", released: "ברצפה", done: "הסתיימה", cancelled: "בוטלה" }[s]}
            </BarButton>
          ))
        )}
      </div>
    </li>
  );
}

/**
 * יח׳ במבלט וחיתוך מול הישנה, מתוך מה שהסנכרון כבר הביא: כל פקע פתוחה שנפתחה בחדשה ושורה במסך הפתיחה
 * מול הפקע האחרונה מהישנה עם אותו מק״ט (245415: 1 בגיליון, בישנה 24). קורא בלבד.
 */
function SheetCheck({ title, run = legacySheetCheck }: { title?: string; run?: typeof legacySheetCheck }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function check() {
    setBusy(true);
    setError("");
    try {
      const res = await run();
      if (res.ok) setLines(res.data);
      else setError(res.error);
    } catch {
      setError("הבדיקה לא נטענה — נסו שוב");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="grid gap-2 rounded-lg border border-line p-3" aria-label={title ?? "יח׳ במבלט וחיתוך מול הישנה"}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 font-semibold">{title ?? "יח׳ במבלט וחיתוך מול הישנה — פקעות פתוחות ומסך הפתיחה מול הפקע הישנה האחרונה עם אותו מק״ט"}</p>
        <BarButton tone="ghost" disabled={busy} onClick={() => void check()}>
          {busy ? "בודק…" : lines ? "בדיקה שוב" : "בדיקה"}
        </BarButton>
      </div>
      <Note text={error} />
      {lines ? (
        <ul className="grid gap-1 text-sm">
          {lines.map((l, i) => (
            <li key={i} className={l.startsWith("!!") ? "rounded bg-hold/50 px-2 py-1" : "text-muted"}>
              {l.replace(/^(==|!!)\s*/, "")}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** מחיקת פקעות קדם ייצור מהישנה (api-prepress.ts): קודם רואים כמה ואילו, ומאשרים בהקלדת המספר. בעלים בלבד */
function PrepressDelete() {
  const [preview, setPreview] = useState<PrepressPreview | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  async function look() {
    setBusy(true);
    setError("");
    const res = await previewLegacyPrepress();
    setBusy(false);
    if (res.ok) setPreview(res.data);
    else setError(res.error);
  }
  async function remove() {
    if (!preview) return;
    const count = preview.deletable;
    setBusy(true);
    setError("");
    const res = await deleteLegacyPrepress({ data: { confirm: Number(typed) } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setPreview(res.data);
    setTyped("");
    setDone(`נמחקו ${count} פקעות קדם ייצור`);
  }
  return (
    <section className="grid gap-2 rounded-lg border border-line p-3" aria-label="מחיקת פקעות קדם ייצור">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 font-semibold">פקעות קדם ייצור מהישנה — בלי תחנת ייצור בניתוב. נמחקת רק פקע שנסגרה, בלי דיווחים, משטחים ואספקה</p>
        <BarButton tone="ghost" disabled={busy} onClick={() => void look()}>
          {busy ? "בודק…" : "כמה יש?"}
        </BarButton>
      </div>
      <Note text={error} />
      {done ? <p className="text-sm font-semibold text-emerald-700">{done}</p> : null}
      {preview ? (
        <div className="grid gap-2 text-sm">
          <p>
            למחיקה: <b>{preview.deletable}</b>
            {preview.sample.length ? <span className="text-muted"> · {preview.sample.join(", ")}</span> : null}
          </p>
          <p className="text-muted">
            נשארות: {preview.open} עוד פתוחות בתחנה · {preview.withWork} עם דיווחים, משטחים או אספקה
          </p>
          {preview.deletable ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                inputMode="numeric"
                aria-label="לאישור: מספר הפקעות למחיקה"
                placeholder={`לאישור הקלידו ${preview.deletable}`}
                className="h-10 w-44 rounded-md border border-line bg-card px-2 text-sm"
              />
              <BarButton disabled={busy || Number(typed) !== preview.deletable} onClick={() => void remove()}>
                מחיקה
              </BarButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * מסך פתיחת הפקע ומסך השחרור — שורה מול שורה, ישנה מול חדשה: מה תואם, ומה לא (נפתח כאן, אוחד ל־COMB / דו צדדי,
 * או בישנה במקום אחר). קורא בלבד.
 */
function ScreenCompareView({ standalone }: { standalone: boolean }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof legacyScreenCompare>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [onlyGaps, setOnlyGaps] = useState(true);
  /** השורה שמחכה לאישור "להחזיר כמו בישנה" */
  const [asking, setAsking] = useState("");
  const [done, setDone] = useState("");
  /** השורה שפתוחה לבדיקה (ישנה מול חדשה לפקע) */
  const [openRow, setOpenRow] = useState("");
  async function revert(fix: { kind: "reopen" | "resync" | "reimport"; woId: string }) {
    setBusy(true);
    setDone("");
    try {
      const res =
        fix.kind === "reimport"
          ? await legacyReconcile({ data: { kind: "reimport", woId: "", orderId: "", poids: [fix.woId], note: "" } })
          : await revertToLegacy({ data: { kind: fix.kind, woId: fix.woId } });
      setAsking("");
      if (!res.ok) setDone(res.error);
      else {
        setDone(res.data.text);
        setData(await legacyScreenCompare());
      }
    } catch {
      setDone("לא הצלחתי — נסו שוב");
    } finally {
      setBusy(false);
    }
  }
  async function load() {
    setBusy(true);
    try {
      setData(await legacyScreenCompare());
    } catch {
      setData({ ok: false, error: "ההשוואה לא נטענה — נסו שוב" });
    } finally {
      setBusy(false);
    }
  }
  const view = data?.ok ? data.data : null;
  /** כל הפקעות מהישנה שנערכו כאן (מכל המסכים והתחנות), פעם אחת */
  const detachedAll = (v: NonNullable<typeof view>) => backToOldIds([...v.open, ...v.release, ...v.stations.flatMap((s) => s.rows)]);
  /** הפקעות שהותאמו מול חשבשבת ועוד מוצגות כפער */
  const reconciledAll = (v: NonNullable<typeof view>) => reconciledRefs(v.stations.flatMap((s) => s.rows));
  async function keepReconciled(list: { woId: string; poids: string[] }[]) {
    setBusy(true);
    let ok = 0;
    for (const job of list) {
      const res = await legacyReconcile({ data: { kind: "keep", woId: job.woId, orderId: "", poids: job.poids, note: "הותאמה מול חשבשבת" } }).catch(() => null);
      if (res?.ok) ok += 1;
    }
    setAsking("");
    setBusy(false);
    setDone(`${heNum(ok)} מתוך ${heNum(list.length)} נשארו כמו בחדשה`);
    void load();
  }
  async function followAll(ids: string[]) {
    setBusy(true);
    let ok = 0;
    for (const woId of ids) {
      const res = await legacyReconcile({ data: { kind: "follow_old", woId, orderId: "", poids: [], note: "" } }).catch(() => null);
      if (res?.ok) ok += 1;
    }
    setAsking("");
    setBusy(false);
    setDone(`${heNum(ok)} מתוך ${heNum(ids.length)} יחזרו להיות כמו בישנה — בריצת הסנכרון הבאה`);
    void load();
  }
  return (
    <section className="grid gap-2 rounded-lg border border-line p-3" aria-label="מסך פתיחת הפקע ומסך השחרור — ישנה מול חדשה">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 font-semibold">מסך פתיחת הפקע, מסך השחרור וכל התחנות — שורה מול שורה (כולל איחוד ודו צדדי)</p>
        {view ? (
          <label className="flex items-center gap-1 text-sm">
            <input type="checkbox" checked={onlyGaps} onChange={(e) => setOnlyGaps(e.target.checked)} />
            רק פערים
          </label>
        ) : null}
        <BarButton tone="ghost" disabled={busy} onClick={() => void load()}>
          {busy ? "משווה…" : view ? "השוואה שוב" : "השוואה"}
        </BarButton>
      </div>
      {data && !data.ok ? <Note text={data.error} /> : null}
      <Note text={done} />
      {standalone && view ? <p className="text-sm text-muted">העמודה של הישנה נכונה למה שהסוכן שלח עד שהמערכת נהייתה עצמאית (3.11.2026). פקע שהתקדמה כאן תיראה כפער, וזו לא תקלה. "בדיקה" בשורה מראה מה קרה בה, ופקע שלא עבדו עליה כאן אפשר לבקש מהישנה.</p> : null}
      {view && reconciledAll(view).length ? (
        <div className="flex flex-wrap items-center gap-2 rounded border border-line p-2 text-sm">
          <span className="flex-1">{heNum(reconciledAll(view).length)} פקעות הותאמו מול חשבשבת, ובישנה הן עוד כמו לפני ההתאמה. אפשר להשאיר אותן כמו בחדשה, וכל אחת עדיין נפתחת ב"בדיקה".</span>
          {asking === "reconciled" ? (
            <>
              <span className="text-xs font-semibold">להשאיר את כל {heNum(reconciledAll(view).length)} כמו בחדשה?</span>
              <button type="button" disabled={busy} className="rounded bg-action px-2 py-0.5 text-xs font-bold text-title" onClick={() => void keepReconciled(reconciledAll(view))}>
                כן, להשאיר
              </button>
              <button type="button" disabled={busy} className="rounded border border-line px-2 py-0.5 text-xs" onClick={() => setAsking("")}>
                לא
              </button>
            </>
          ) : (
            <BarButton tone="ghost" disabled={busy} onClick={() => setAsking("reconciled")}>
              להשאיר את כולן כמו בחדשה
            </BarButton>
          )}
        </div>
      ) : null}
      {view && detachedAll(view).length ? (
        <div className="flex flex-wrap items-center gap-2 rounded border border-line p-2 text-sm">
          <span className="flex-1">
            {heNum(detachedAll(view).length)} פקעות מהישנה נערכו בחדשה ולא מתעדכנות משם (מקור רוב הפערים). לבדוק כל אחת — "בדיקה" בשורה.
          </span>
          {asking === "all" ? (
            <>
              <span className="text-xs font-semibold">כל {heNum(detachedAll(view).length)} יחזרו להיות כמו בישנה (מה שנעשה בהן בחדשה יוחלף)?</span>
              <button type="button" disabled={busy} className="rounded bg-action px-2 py-0.5 text-xs font-bold text-title" onClick={() => void followAll(detachedAll(view))}>
                כן, לכולן
              </button>
              <button type="button" disabled={busy} className="rounded border border-line px-2 py-0.5 text-xs" onClick={() => setAsking("")}>
                לא
              </button>
            </>
          ) : standalone ? null : (
            <BarButton tone="ghost" disabled={busy} onClick={() => setAsking("all")}>
              להחזיר את כולן להיות כמו בישנה
            </BarButton>
          )}
        </div>
      ) : null}
      {view ? (
        <>
          {(
            [
              ["פתיחת פקע", view.open, view.oldOpen, view.newOpen],
              ["שחרור", view.release, view.oldRelease, view.newRelease],
              // תחנה מול תחנה: מה שהישנה מציגה בתחנה מול התור בחדשה (הכי הרבה פערים — ראשונה)
              ...view.stations.map((st) => [`תחנה · ${st.station}`, st.rows, st.old, st.new] as const),
            ] as const
          ).map(([title, rows, oldN, newN]) => (
            <div key={title} className="grid gap-1">
              <p className="text-sm font-semibold">
                {title}: בישנה {heNum(oldN)} · בחדשה {heNum(newN)} · תואמות {heNum(rows.filter((r) => r.match).length)} · פערים {heNum(rows.filter((r) => !r.match).length)}
                {rows.some((r) => "reconciled" in r && r.reconciled) ? ` (מהם ${heNum(rows.filter((r) => "reconciled" in r && r.reconciled).length)} הותאמו מול חשבשבת)` : ""}
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted">
                    <th className="text-start">בישנה</th>
                    <th className="text-start">בחדשה</th>
                    <th className="text-start">איחוד / דו צדדי</th>
                    <th className="text-start">מצב</th>
                  </tr>
                </thead>
                <tbody>
                  {rows
                    .filter((r) => !onlyGaps || !r.match)
                    .map((r, i) => (
                      <Fragment key={i}>
                      <tr className={r.match ? "" : "bg-hold/40"}>
                        <td>
                          <bdi dir="ltr">{r.oldNo || "—"}</bdi>
                          {r.oldKind ? <span className="ms-1 text-xs text-muted">{r.oldKind}</span> : null}
                        </td>
                        <td>
                          <bdi dir="ltr">{r.newNo || "—"}</bdi>
                        </td>
                        <td>{r.combo || ""}</td>
                        <td>
                          {r.match ? r.why || "תואם" : r.why}
                          {r.fix ? (
                            asking === r.fix.woId ? (
                              <span className="ms-2 inline-flex flex-wrap items-center gap-1">
                                <span className="text-xs font-semibold">{r.fix.label}?</span>
                                <button type="button" disabled={busy} className="rounded bg-action px-2 py-0.5 text-xs font-bold text-title" onClick={() => void revert(r.fix!)}>
                                  כן, להחזיר
                                </button>
                                <button type="button" disabled={busy} className="rounded border border-line px-2 py-0.5 text-xs" onClick={() => setAsking("")}>
                                  לא
                                </button>
                              </span>
                            ) : (
                              <button type="button" disabled={busy} className="ms-2 rounded border border-line bg-card px-2 py-0.5 text-xs font-semibold text-action-ink" onClick={() => setAsking(r.fix!.woId)}>
                                {r.fix.kind === "reimport" ? r.fix.label : "reconciled" in r && r.reconciled ? "להחזיר" : "להחזיר כמו בישנה"}
                              </button>
                            )
                          ) : null}
                          {(!r.match || r.kept) && r.ref ? (
                            <button type="button" className="ms-2 rounded border border-line bg-card px-2 py-0.5 text-xs font-semibold" onClick={() => setOpenRow(openRow === `${title}:${i}` ? "" : `${title}:${i}`)}>
                              {openRow === `${title}:${i}` ? "סגירה" : "בדיקה"}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                      {openRow === `${title}:${i}` && r.ref ? (
                        <tr>
                          <td colSpan={4} className="p-2">
                            <JobCheck refTo={r.ref} standalone={standalone} onDone={(text) => { setDone(text); setOpenRow(""); void load(); }} />
                          </td>
                        </tr>
                      ) : null}
                      </Fragment>
                    ))}
                </tbody>
              </table>
            </div>
          ))}
          {view.releaseSince && !standalone ? <p className="text-xs text-muted">מסך השחרור בישנה מתעדכן מכל ריצה של הסנכרון (מלא — בריצה הלילית).</p> : null}
          {!view.stations.some((st) => st.old) && !standalone ? <p className="text-xs text-muted">התחנות בישנה נאספות מהסנכרון מעכשיו: פקע שהשתנתה — בכל ריצה; כל הפקעות — בריצה המלאה הלילית. עד אז בישנה מוצג 0.</p> : null}
        </>
      ) : null}
    </section>
  );
}

type Diagnosis = Awaited<ReturnType<typeof legacyDiagnose>> extends { ok: true; data: infer D } | { ok: false; error: string } ? D : never;

/** פקע אחת: איפה היא בישנה ואיפה בחדשה, מה קרה לה בחדשה, ומה לעשות כדי שיהיו זהות — כל פעולה אחרי אישור */
function JobCheck({ refTo, standalone, onDone }: { refTo: { poids: string[]; woId?: string; orderId?: string }; standalone: boolean; onDone: (text: string) => void }) {
  const [d, setD] = useState<Diagnosis | null>(null);
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(-1);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void legacyDiagnose({ data: { poids: refTo.poids, woId: refTo.woId ?? "", orderId: refTo.orderId ?? "" } }).then((res) => (res.ok ? setD(res.data) : setError(res.error)));
  }, [refTo.poids.join("+"), refTo.woId, refTo.orderId]);
  async function act(i: number) {
    const a = d!.actions[i]!;
    setBusy(true);
    const res = await legacyReconcile({ data: { kind: a.kind, woId: a.woId ?? "", orderId: a.orderId ?? "", poids: a.poids, note: "" } }).catch(() => null);
    setBusy(false);
    setAsking(-1);
    if (res?.ok) onDone(res.data.text);
    else setError(res?.error ?? "לא הצלחתי — נסו שוב");
  }
  if (error) return <Note text={error} />;
  if (!d) return <p className="text-sm text-muted">בודק…</p>;
  return (
    <div className="grid gap-2 rounded-lg border border-line bg-card p-3 text-sm" aria-label={`בדיקה · ${d.title}`}>
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <p className="font-semibold">בישנה</p>
          {d.old.length ? (
            d.old.map((o) => (
              <p key={o.poid}>
                <bdi dir="ltr">{o.poid}</bdi> · {o.where.join(", ")}
                {o.qty !== null ? ` · ${heNum(o.qty)}` : ""}
              </p>
            ))
          ) : (
            <p className="text-muted">אין לה מקבילה בישנה</p>
          )}
        </div>
        <div>
          <p className="font-semibold">בחדשה</p>
          {d.now ? (
            <p>
              <bdi dir="ltr">{d.now.woNo}</bdi> · {d.now.status}
              {d.now.where.length ? ` · ${d.now.where.join(", ")}` : ""}
              {d.now.qty ? ` · ${d.now.qty}` : ""}
              {d.now.combo ? ` · ${d.now.combo}` : ""}
              {d.now.synced === false ? <span className="ms-1 font-semibold text-hold-ink">· נערכה בחדשה — לא מתעדכנת מהישנה</span> : d.now.synced && !standalone ? <span className="ms-1 text-muted">· מתעדכנת מהישנה</span> : null}
            </p>
          ) : (
            <p className="text-muted">לא נמצאה בחדשה</p>
          )}
        </div>
      </div>
      {d.kept ? <p className="text-muted">{d.kept}</p> : null}
      <div>
        <p className="font-semibold">מה קרה לה בחדשה ({heNum(d.history.length)})</p>
        {d.history.length ? (
          <ul className="max-h-48 overflow-y-auto">
            {d.history.map((h, i) => (
              <li key={i} className={h.undone ? "text-muted line-through" : ""}>
                <span className="text-muted">{fmtDateTime(h.at)}</span> · {h.who} · {h.summary}
              </li>
            ))}
          </ul>
        ) : d.now?.row ? (
          <p className="text-muted">שורת הזמנה בלי פקע: אין לה תנועות</p>
        ) : (
          <p className="text-muted">לא נעשה עליה כלום בחדשה</p>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {d.actions.map((a, i) =>
          asking === i ? (
            <span key={i} className="inline-flex flex-wrap items-center gap-1 rounded border border-line p-1">
              <span className="text-xs">
                <b>{a.label}?</b> {a.effect}
              </span>
              <button type="button" disabled={busy} className="rounded bg-action px-2 py-0.5 text-xs font-bold text-title" onClick={() => void act(i)}>
                כן, לבצע
              </button>
              <button type="button" disabled={busy} className="rounded border border-line px-2 py-0.5 text-xs" onClick={() => setAsking(-1)}>
                לא
              </button>
            </span>
          ) : (
            <button key={i} type="button" className="rounded border border-line bg-card px-2 py-0.5 text-xs font-semibold text-action-ink" title={a.effect} onClick={() => setAsking(i)}>
              {a.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
