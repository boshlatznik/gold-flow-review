/**
 * דוחות חשבשבת — הדף (ניהול ← חשבשבת, ובטלפון של הסוכן). בעלים 1.11.2026: "הסוכן יוכל לראות את רשימת הלקוחות שלו, את
 * רשימת ההזמנות שבוצעו (גם כל ההזמנות לפריט) חיפוש מלא ... PDF ולהדפיס - גם לראות תעודות משלוח וחשבוניות"; "דף הסוכן
 * צריך להיראות טוב במסך הטלפון"; הזמנה חוזרת מסימון שורות.
 *
 * כל מסך שולח בקשה אחת לחשבשבת (api/hash-query) ומחכה לתשובה — אין עותק ב־GOLD FLOW. המצב בכתובת (?v=…), כך שחזרה
 * וקישור עובדים. PDF: הדפים מצולמים בדפדפן (page-raster) ונעטפים כ־PDF; הדפסה — חלון ההדפסה של הדפדפן, רק הדפים.
 */
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ArrowLeft, ArrowRight, ChevronLeft, FileDown, Printer, Receipt, Search, Users, CalendarRange, Wallet, ClipboardList, RefreshCw, Send, ShoppingCart, Sparkles, X, Mic, Square, PackageCheck } from "lucide-react";
import { useHashAwake } from "@/components/hash-awake";
import { hashAgentNames, hashAsk, hashAskLog, hashCustomerNames, hashInfo, hashInterpret, hashLearnedShapes, hashLogAsk, hashRepeat, hashWait, type AskVia, type HashAskRow, type HashInfo, type HashInterpretResult, type HashLearnedShape } from "@/lib/mes/api";
import { intentTarget, type IntentTab } from "@/lib/mes/rules/hash-intent";
import { agentGazetteer, buildGazetteer, matchAgents, namesAgent, quickAnswer, type Gazetteer } from "@/lib/mes/rules/hash-intent-index";
import { howText, type BalanceJob, type SupplyRow } from "@/lib/mes/rules/hash-balance";
import { SUPPLY_FLAGS, SUPPLY_SHEET, sheetPages, type SupplyFlagCode, type SupplyReportRow } from "@/lib/mes/rules/hash-supply";
import { DOC_GROUPS, REPORT_GROUPS, SHEKEL, agentTies, agentTiesText, groupOf, isOpenDoc, lineCurrency, moneyText as money, priceCell, priceText, sumByCurrency, sumsText, type DocGroup, type DocWithState, type HashAnswers, type HashDoc, type HashKind, type Tone } from "@/lib/mes/rules/hash-query";
import { fmtDate, fmtDateTime, fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { centerName, heNum } from "@/lib/mes/catalog";
import { useProfile } from "@/components/mes-ui";
import { canOpen } from "@/lib/mes/rules/roles";
import { showToast } from "@/components/toast";
import { PairCard } from "@/components/hash-connection-panel";
import { sheetsToJpeg } from "@/lib/mes/page-raster";
import { jpegsToPdf } from "@/lib/mes/jpeg-pdf";
import { printAfterPaint } from "@/lib/next-paint";
import { safeLocal } from "@/lib/safe-storage";
import { safeCall } from "@/lib/safe-call";
import { HashCombobox } from "@/components/hash-combobox";
import { customerSuggestion, filterItems, itemSuggestion, resolveCustomer, runListLoad, suggestCustomers, suggestItems } from "@/lib/mes/rules/hash-suggest";
import { useT } from "@/lib/i18n";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine, quoteWebLine } from "@/lib/mes/rules/plant-profile";
import { DateInput } from "@/components/date-input";

export type HashView = "home" | "ask" | "search" | "customers" | "customer" | "doc" | "item" | "balance" | "supply" | "reports" | "debts" | "agentSales";
/** agent: מספר הסוכן בחשבשבת. name: הסוכן כמו שנאמר בבקשה חופשית, והמסך מוצא אותו ברשימה */
export type HashSearch = { v?: HashView; q?: string; key?: string; id?: string; item?: string; group?: DocGroup; from?: string; to?: string; tab?: string; all?: string; open?: string; agent?: string; name?: string };

// ───────────── בקשה לחשבשבת ─────────────

/** at: התשובה מהשמירה הקצרה — מתי חשבשבת ענתה. reload תמיד שואל את חשבשבת מחדש */
type Ask<K extends HashKind> = { data: HashAnswers[K] | null; at: number | null; error: string; waiting: boolean; slow: boolean; reload: () => void };

/** הקריאה לאתר עצמה נפלה (טלפון שננעל, Wi-Fi שנפל). בלי זה המסך נשאר על "מביא…" לנצח: settle בשרת לא רואה את זה */
const NO_LINE = "אין קשר לאתר. בדקו את החיבור ונסו שוב";

/** שולח בקשה ומחכה לתשובה (צלצול שאבד: עד דקה וחצי — ממשיך לחכות ב־hashWait עד 3 דקות) */
function useHash<K extends HashKind>(kind: K | null, params: Record<string, unknown>): Ask<K> {
  const [data, setData] = useState<HashAnswers[K] | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const fresh = useRef(false);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [slow, setSlow] = useState(false);
  const [n, setN] = useState(0);
  const key = JSON.stringify([kind, params, n]);
  useEffect(() => {
    if (!kind) return;
    let live = true;
    setWaiting(true);
    setError("");
    setSlow(false);
    setData(null);
    setAt(null);
    const asFresh = fresh.current;
    fresh.current = false;
    const slowTimer = window.setTimeout(() => live && setSlow(true), 6000);
    void (async () => {
      const started = Date.now();
      const ask = async () => {
        let got = await hashAsk({ data: { kind, params, fresh: asFresh } });
        while (live && got.ok && !got.data.done && Date.now() - started < 180_000) {
          got = await hashWait({ data: got.data.id });
        }
        return got;
      };
      const res = await ask().catch(() => ({ ok: false as const, error: NO_LINE }));
      if (!live) return;
      window.clearTimeout(slowTimer);
      setWaiting(false);
      if (!res.ok) return setError(res.error);
      if (!res.data.done) return setError("חשבשבת לא ענתה. ייתכן שהשרת כבוי או שהסוכן בשרת לא רץ. נסו שוב בעוד כמה דקות");
      setData(res.data.data as HashAnswers[K]);
      setAt(res.data.at ?? null);
    })();
    return () => {
      live = false;
      window.clearTimeout(slowTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return {
    data,
    at,
    error,
    waiting,
    slow,
    reload: () => {
      fresh.current = true;
      setN((x) => x + 1);
    },
  };
}

/** צלצול שאבד נראה כמו המתנה ארוכה, לא כמו תקלה: אחרי כמה שניות אומרים את זה במילים */
const WAKING = "השרת מתעורר — לפעמים זה לוקח עד דקה וחצי";

function useSlow(busy: boolean, ms: number): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), ms);
    return () => window.clearTimeout(timer);
  }, [busy, ms]);
  return slow;
}

function Waiting({ slow }: { slow: boolean }) {
  return (
    <div className="grid justify-items-center gap-2 rounded-xl border border-dashed border-action bg-card p-5 text-center" role="status">
      <div className="flex gap-1.5" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className="size-2 animate-pulse rounded-full bg-action" style={{ animationDelay: `${i * 0.2}s` }} />
        ))}
      </div>
      <p className="font-semibold text-title">מביא מחשבשבת…</p>
      <p className="text-xs text-muted">{slow ? WAKING : "בדרך כלל כמה שניות"}</p>
    </div>
  );
}

function Failed({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="grid gap-2 rounded-xl border border-hold-ink/30 bg-hold p-4 text-sm" role="alert">
      <p className="font-semibold text-hold-ink">{error}</p>
      <button type="button" onClick={retry} className="inline-flex h-11 w-fit items-center gap-2 rounded-lg border border-line bg-card px-4 font-semibold">
        <RefreshCw className="size-4" /> נסה שוב
      </button>
    </div>
  );
}

function Loaded<K extends HashKind>({ q, children }: { q: Ask<K>; children: (data: HashAnswers[K]) => ReactNode }) {
  if (q.waiting) return <Waiting slow={q.slow} />;
  if (q.error) return <Failed error={q.error} retry={q.reload} />;
  if (!q.data) return null;
  return (
    <>
      {q.at ? <CachedNote at={q.at} reload={q.reload} /> : null}
      {children(q.data)}
    </>
  );
}

/** התשובה מהשמירה הקצרה: מאיזו שעה, ורענון שהולך ישר לחשבשבת */
function CachedNote({ at, reload }: { at: number; reload: () => void }) {
  const { t } = useT();
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted" role="status">
      <span>{t("hash.cached.at", { time: fmtTime(new Date(at)) })}</span>
      <button type="button" onClick={reload} className="rounded-full border border-line bg-card px-2.5 py-0.5 font-semibold text-action-ink">
        {t("hash.cached.refresh")}
      </button>
    </p>
  );
}

// ───────────── עזרים לתצוגה ─────────────

const qty = (n: number) => heNum(Math.round(n * 100) / 100);
const TONE: Record<Tone, string> = { open: "bg-setup text-action-ink", partial: "bg-hold text-hold-ink", done: "bg-run text-run-ink", muted: "bg-wait text-ink" };

function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${TONE[tone]}`}>{children}</span>;
}

function TypeTag({ doc }: { doc: HashDoc }) {
  const g = groupOf(doc.type);
  return <span className="max-w-full shrink-0 justify-self-start truncate rounded-md bg-wait px-1.5 text-[11px] font-bold text-ink">{doc.typeName || (g ? DOC_GROUPS[g].one : "מסמך")}</span>;
}

function Num({ children }: { children: ReactNode }) {
  return (
    <bdi dir="ltr" className="tabular-nums">
      {children}
    </bdi>
  );
}

function Group({ title, end, children }: { title: string; end?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <div className="flex items-center gap-2 text-xs font-bold text-muted">
        <span>{title}</span>
        {end ? <span className="ms-auto">{end}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Row({ onClick, children, sel }: { onClick?: () => void; children: ReactNode; sel?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={`grid w-full min-w-0 gap-0.5 rounded-xl border px-3 py-2.5 text-start ${sel ? "border-action bg-action-tint" : "border-line bg-card hover:border-muted/50"}`}>
      {children}
    </button>
  );
}

/**
 * רשימת מסמכים בעמודות (בעלים 1.11: "תאריכים יהיו כעמודות צריך להיראות יותר מסודר"). אותה רשימה בדוח לפי תאריכים, בכרטיס לקוח
 * ובחיפוש, כך שבקשה חופשית ודוח שנבחר ביד נראים אותו דבר. בטלפון: מספר, תאריך ומצב בשורה הראשונה, והשאר מתחת.
 */
const DOC_COLS = "grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 lg:grid-cols-[6.5rem_4.5rem_5.5rem_minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_5rem_6.5rem_6rem] lg:gap-x-3";

function DocList({ docs, go }: { docs: DocWithState[]; go: Go }) {
  return (
    <div className="grid gap-1.5">
      <div className={`${DOC_COLS} px-3 text-xs font-bold text-muted max-lg:hidden`}>
        {["סוג", "מספר", "תאריך", "לקוח", "הזמנת לקוח", "מק״ט", "כמות", "סכום", "מצב"].map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      {docs.map((x) => (
        <DocRow key={x.id} d={x} go={go} />
      ))}
    </div>
  );
}

function DocRow({ d, go }: { d: DocWithState; go: Go }) {
  const priced = groupOf(d.type) === "invoices" || groupOf(d.type) === "credits";
  return (
    <Row onClick={() => go({ v: "doc", id: String(d.id) })}>
      <span className={DOC_COLS}>
        <TypeTag doc={d} />
        <b className="text-title">
          <Num>{d.number}</Num>
        </b>
        <span className="text-xs tabular-nums text-muted lg:text-sm lg:text-ink">{fmtDate(d.date)}</span>
        <span className="truncate text-ink max-lg:col-span-4 max-lg:row-start-2">{d.accountName}</span>
        <span className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted max-lg:col-span-4 max-lg:row-start-3 lg:contents lg:text-sm lg:text-ink">
          <span className="truncate">
            {d.customerPo ? <span className="lg:hidden">הזמנת לקוח: </span> : null}
            {d.customerPo}
          </span>
          <span className="truncate">{d.firstItem}</span>
          <span className="tabular-nums">{d.qty ? `${qty(d.qty)} יח׳` : ""}</span>
          <span className="tabular-nums">{priced ? <Num>{money(d.total, d.currency)}</Num> : null}</span>
        </span>
        <span className="max-lg:col-start-4 max-lg:row-start-1">{d.state ? <Pill tone={d.state.tone}>{d.state.label}</Pill> : null}</span>
      </span>
    </Row>
  );
}

/** דפי ההדפסה של רשימת מסמכים: אותה טבלה בדוח לפי תאריכים ובכרטיס לקוח */
function docSheet(docs: DocWithState[], priced: boolean) {
  const live = docs.filter((x) => !x.cancelled);
  const sums = sumByCurrency(live);
  const count = `${docs.length} מסמכים`;
  return priced
    ? {
        head: ["תאריך", "מספר", "לקוח", "הזמנת לקוח", "לפני מע״מ", "כולל מע״מ"],
        rows: docs.map((x) => [fmtDate(x.date), String(x.number), x.accountName, x.customerPo, money(x.net, x.currency), money(x.total, x.currency)]),
        foot: ["", "", count, "", sumsText(sums, "net"), sumsText(sums, "total")],
      }
    : {
        head: ["תאריך", "מספר", "לקוח", "הזמנת לקוח", "מק״ט", "כמות", "מצב"],
        rows: docs.map((x) => [fmtDate(x.date), String(x.number), x.accountName, x.customerPo, x.firstItem, qty(x.qty), x.state?.label ?? ""]),
        foot: ["", "", count, "", "", qty(live.reduce((s, x) => s + x.qty, 0)), ""],
      };
}

type Go = (s: HashSearch) => void;

/**
 * חצים בין הפעולות במסך (בעלים 2.11.2026: "אפשרות חזרה פעולה אחורה וחזרה קדימה"). כל פעולה כבר נמצאת בכתובת, אז החצים הם
 * ההיסטוריה של הדפדפן — רק בתוך המסך הזה: אחורה עד הפעולה הראשונה מאז שנכנסו, קדימה עד האחרונה. פעולה חדשה מוחקת את מה שהיה קדימה.
 */
function useActionTrail() {
  const history = useRouter().history;
  const [trail, setTrail] = useState(() => {
    const at = history.location.state.__TSR_index;
    return { first: at, at, last: at };
  });
  useEffect(
    () =>
      history.subscribe(({ location, action }) => {
        const at = location.state.__TSR_index;
        setTrail((t) => ({ ...t, at, last: action.type === "PUSH" ? at : t.last }));
      }),
    [history],
  );
  return { canBack: trail.at > trail.first, canForward: trail.at < trail.last, back: () => history.back(), forward: () => history.forward() };
}

const ARROW = "grid size-[52px] shrink-0 place-items-center rounded-xl border border-line bg-card text-title hover:bg-paper disabled:text-muted/40 disabled:hover:bg-card";

// ───────────── הדף ─────────────

export function HashReports({ search }: { search: HashSearch }) {
  const navigate = useNavigate();
  const trail = useActionTrail();
  const go: Go = (s) => void navigate({ to: "/hash", search: s as never });
  const [info, setInfo] = useState<HashInfo | null>(null);
  const [infoError, setInfoError] = useState("");
  useEffect(() => {
    void safeCall(() => hashInfo(), { label: "hashInfo" }).then((res) => (res.ok ? setInfo(res.data) : res.error ? setInfoError(res.error) : undefined));
  }, []);
  useHashAwake(info?.awakeToken);
  const v: HashView = search.v ?? "home";
  const [text, setText] = useState(search.q ?? "");
  useEffect(() => setText(search.q ?? ""), [search.q]);
  const sel = useSelection();

  if (infoError) return <Failed error={infoError} retry={() => window.location.reload()} />;
  return (
    <div className="grid min-w-0 gap-3 p-3 pb-28">
      <div className="flex flex-wrap items-center gap-2">
        <Status info={info} />
        {info?.scope === "agent" && info.agentNo ? <span className="text-xs text-muted">רק הלקוחות שלך (סוכן {info.agentNo} בחשבשבת)</span> : null}
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
      <button type="button" onClick={trail.back} disabled={!trail.canBack} aria-label="פעולה אחורה" title="פעולה אחורה" className={ARROW}>
        <ArrowRight className="size-5" />
      </button>
      <button type="button" onClick={trail.forward} disabled={!trail.canForward} aria-label="פעולה קדימה" title="פעולה קדימה" className={ARROW}>
        <ArrowLeft className="size-5" />
      </button>
      <form
        className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border-2 border-action bg-card px-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length >= 2) go({ v: "search", q: text.trim() });
        }}
      >
        <Search className="size-5 shrink-0 text-muted" aria-hidden />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="לקוח, הזמנה, הזמנת לקוח, ת. משלוח, חשבונית, מק״ט, מבלט…"
          aria-label="חיפוש בחשבשבת"
          className="h-12 min-w-0 flex-1 bg-transparent font-semibold text-title outline-none placeholder:font-normal placeholder:text-muted"
          enterKeyHint="search"
        />
        {text ? (
          <button type="button" aria-label="ניקוי" onClick={() => setText("")} className="grid size-9 place-items-center rounded-lg text-muted">
            <X className="size-4" />
          </button>
        ) : null}
      </form>
      </div>
      <nav className="hash-chips flex gap-1.5 overflow-x-auto pb-1" aria-label="דוחות חשבשבת">
        {(
          [
            ["home", "בית"],
            ["ask", "✨ בקשה חופשית"],
            ["customers", info?.scope === "agent" ? "הלקוחות שלי" : "לקוחות"],
            ["reports", "דוח לפי תאריכים"],
            ["supply", "הוזמן מול סופק"],
            ["debts", info?.scope === "agent" ? "החוב של הלקוחות שלי" : "יתרות חוב"],
            ...(info?.canAgentSales ? ([["agentSales", "דוח לפי סוכן"]] as const) : []),
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => go({ v: id })}
            aria-pressed={v === id}
            className={`h-9 shrink-0 rounded-full border px-3 text-sm ${v === id ? "border-action bg-action-tint font-bold text-action-ink" : "border-line bg-card text-ink"}`}
          >
            {label}
          </button>
        ))}
      </nav>
      {v === "home" ? <Home info={info} go={go} onInfo={setInfo} /> : null}
      {v === "ask" ? <AskBox go={go} /> : null}
      {v === "search" && search.q ? <SearchView q={search.q} all={search.all === "1"} go={go} /> : null}
      {v === "customers" ? <CustomersView go={go} /> : null}
      {v === "customer" && search.key ? <CustomerView accountKey={search.key} tab={search.tab ?? "orders"} go={go} sel={sel} /> : null}
      {v === "doc" && search.id ? <DocView id={Number(search.id)} go={go} sel={sel} /> : null}
      {v === "item" && search.item ? <ItemView itemKey={search.item} go={go} sel={sel} /> : null}
      {v === "balance" && search.item ? <BalanceView itemKey={search.item} accountKey={search.key ?? ""} go={go} /> : null}
      {v === "supply" ? (search.key ? <SupplyView accountKey={search.key} go={go} /> : <SupplyPick go={go} />) : null}
      {v === "reports" ? <ReportsView search={search} go={go} /> : null}
      {v === "debts" ? <DebtsView go={go} all={info?.scope === "all"} /> : null}
      {v === "agentSales" && info ? info.canAgentSales ? <AgentSalesView search={search} go={go} /> : <p className="p-4 text-center text-sm text-muted">דוח לפי סוכן פתוח לבעלים בלבד</p> : null}
      <RepeatBar sel={sel} info={info} />
    </div>
  );
}

function Status({ info }: { info: HashInfo | null }) {
  // key: הסימן נולד כרכיב חדש. רכיב מהבהב שהופך לסימן נספר כקפיצה של כל רוחב המסך (CLS 0.4–0.6 באתר החי, 2.11). אותו גובה: השורות מתחת לא זזות
  if (!info) return <span key="waiting" className="h-5 w-32 animate-pulse rounded-full bg-wait" />;
  if (info.online) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-run px-2.5 py-0.5 text-xs font-semibold text-run-ink" title={info.seenAt ? `פנה לאחרונה: ${fmtDateTime(info.seenAt)}` : ""}>
        <span className="size-1.5 rounded-full bg-run-ink" /> מחובר לחשבשבת
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-hold px-2.5 py-0.5 text-xs font-semibold text-hold-ink" title={info.seenAt ? `פנה לאחרונה: ${fmtDateTime(info.seenAt)}` : "עוד לא פנה"}>
      <span className="size-1.5 rounded-full bg-hold-ink" /> {info.seenAt ? "חשבשבת לא זמינה כרגע" : "הסוכן בשרת חשבשבת עוד לא הותקן"}
    </span>
  );
}

// ───────────── בית ─────────────

function Home({ info, go, onInfo }: { info: HashInfo | null; go: Go; onInfo: (i: HashInfo) => void }) {
  const profile = useProfile();
  const agent = info?.scope === "agent";
  const tiles: { icon: ReactNode; title: string; sub: string; onClick?: () => void; to?: string }[] = [
    { icon: <Users className="size-5" />, title: agent ? "הלקוחות שלי" : "לקוחות", sub: "כרטיס, הזמנות, תעודות, חשבוניות, פריטים", onClick: () => go({ v: "customers" }) },
    { icon: <CalendarRange className="size-5" />, title: "דוח לפי תאריכים", sub: "ת. משלוח · חשבוניות · הזמנות", onClick: () => go({ v: "reports" }) },
    { icon: <PackageCheck className="size-5" />, title: "הוזמן מול סופק", sub: "ללקוח: יתרה לאספקה, תאריכים, פקעות, תקינות", onClick: () => go({ v: "supply" }) },
    { icon: <Wallet className="size-5" />, title: agent ? "חוב הלקוחות שלי" : "יתרות חוב", sub: "יתרה, בפיגור, חשבוניות פתוחות", onClick: () => go({ v: "debts" }) },
    ...(info?.canAgentSales ? [{ icon: <Receipt className="size-5" />, title: "דוח לפי סוכן", sub: "המכירות של סוכן בתקופה · לבעלים בלבד", onClick: () => go({ v: "agentSales" }) }] : []),
    { icon: <ClipboardList className="size-5" />, title: "שאילתא לפקע", sub: "איפה העבודה ברצפה", to: "/lookup" },
  ];
  return (
    <div className="grid gap-4">
      {profile.roles.includes("owner") && info && !info.online ? <PairCard onConnected={() => void safeCall(() => hashInfo(), { label: "hashInfo" }).then((r) => r.ok && onInfo(r.data))} /> : null}
      <AskBox go={go} compact />
      <p className="text-sm text-muted">שלום {profile.displayName}. מקלידים למעלה כל מספר או שם — או בוחרים:</p>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {/* שאילתא לפקע — למי שהמסך פתוח לו (עובד שסומן סוכן — לא) */}
        {tiles.filter((t) => !t.to || canOpen(profile, t.to)).map((t) =>
          t.to ? (
            <Link key={t.title} to={t.to} className="grid gap-1 rounded-xl border border-line bg-card p-3 hover:border-action">
              <span className="text-action-ink">{t.icon}</span>
              <span className="font-bold text-title">{t.title}</span>
              <span className="text-xs text-muted">{t.sub}</span>
            </Link>
          ) : (
            <button key={t.title} type="button" onClick={t.onClick} className="grid gap-1 rounded-xl border border-line bg-card p-3 text-start hover:border-action">
              <span className="text-action-ink">{t.icon}</span>
              <span className="font-bold text-title">{t.title}</span>
              <span className="text-xs text-muted">{t.sub}</span>
            </button>
          ),
        )}
      </div>
      <Recent go={go} />
      {info && !info.online && info.scope === "all" ? <InstallHint info={info} /> : null}
      {profile.roles.includes("owner") ? <AskLog /> : null}
      {profile.roles.includes("owner") ? <LearnedShapes /> : null}
    </div>
  );
}

const TAB_LABEL: Record<IntentTab, string> = { orders: "הזמנות", notes: "תעודות משלוח", invoices: "חשבוניות", items: "פריטים ומחירים", debt: "חוב" };

const VIA_LABEL: Record<AskVia, string> = { browser: "כללים בדפדפן", rules: "כללים", template: "ניסוח שנלמד", ai: "AI", "no-ai": "AI לא ענה", refused: "הודעה קבועה" };
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} שנ׳`;

/** כל הבקשות שנשאלו, לקריאה בלבד: מה נאמר, באיזה מסלול עבר ומה קרה */
function AskLog() {
  const [rows, setRows] = useState<HashAskRow[] | null>(null);
  const [error, setError] = useState("");
  const [onlyMissed, setOnlyMissed] = useState(false);
  const shown = rows?.filter((r) => !onlyMissed || r.outcome === "message" || r.outcome === "error");
  return (
    <details
      className="rounded-xl border border-line bg-card p-3 text-sm"
      onToggle={(e) => {
        if (!e.currentTarget.open || rows) return;
        void safeCall(() => hashAskLog(), { label: "hashAskLog" }).then((r) => (r.ok ? setRows(r.data) : r.error ? setError(r.error) : undefined));
      }}
    >
      <summary className="cursor-pointer font-semibold text-title">כל הבקשות</summary>
      {error ? <p className="mt-2 text-hold-ink">{error}</p> : null}
      {rows && !rows.length ? <p className="mt-2 text-muted">עדיין לא נשאלה בקשה.</p> : null}
      {rows?.length ? (
        <label className="mt-2 flex items-center gap-1 text-xs text-muted">
          <input type="checkbox" checked={onlyMissed} onChange={(e) => setOnlyMissed(e.target.checked)} />
          רק בקשות שלא נפתח להן דוח
        </label>
      ) : null}
      {shown?.length ? (
        <ul className="mt-2 grid gap-1">
          {shown.map((r) => (
            <li key={r.id} className="grid gap-0.5 border-t border-line pt-1">
              <span className="min-w-0 text-title">{r.text}</span>
              <span className="text-xs text-muted">
                {fmtDateTime(r.at)} · {r.who} · {VIA_LABEL[r.via] ?? r.via}
                {r.source === "spoken" ? " · בדיבור" : ""}
                {r.ms ? ` · ${seconds(r.ms)}` : ""}
                {r.aiMs != null ? ` · AI ${seconds(r.aiMs)}` : ""}
                {r.gatewayMs != null ? ` · Gateway ${seconds(r.gatewayMs)}` : ""}
                {r.backupMs != null ? ` · Grok ${seconds(r.backupMs)}` : ""}
              </span>
              <span className={`text-xs ${r.outcome === "message" || r.outcome === "error" ? "text-hold-ink" : "text-muted"}`}>{r.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}

/** מה שהמערכת למדה מתשובות AI, לקריאה בלבד: כל ניסוח כאן נפתח בלי לשאול שוב */
function LearnedShapes() {
  const [rows, setRows] = useState<HashLearnedShape[] | null>(null);
  const [error, setError] = useState("");
  return (
    <details
      className="rounded-xl border border-line bg-card p-3 text-sm"
      onToggle={(e) => {
        if (!e.currentTarget.open || rows) return;
        void safeCall(() => hashLearnedShapes(), { label: "hashLearnedShapes" }).then((r) => (r.ok ? setRows(r.data) : r.error ? setError(r.error) : undefined));
      }}
    >
      <summary className="cursor-pointer font-semibold text-title">ניסוחים שהמערכת למדה</summary>
      {error ? <p className="mt-2 text-hold-ink">{error}</p> : null}
      {rows && !rows.length ? <p className="mt-2 text-muted">עדיין לא נלמד ניסוח.</p> : null}
      {rows?.length ? (
        <ul className="mt-2 grid gap-1">
          {rows.map((r) => (
            <li key={r.template} className="flex flex-wrap justify-between gap-x-3 border-t border-line pt-1">
              <span className="min-w-0 text-title">{r.template.replaceAll("{customer}", "[לקוח]").replaceAll("{period}", "[תקופה]").replaceAll("{item}", "[קוד]").replaceAll("{num}", "[מספר]").replaceAll("{query}", "[טקסט]")}</span>
              <span className="text-xs text-muted">
                {r.report === "docs" && r.group ? DOC_GROUPS[r.group].label : r.report === "customer" ? `כרטיס לקוח · ${TAB_LABEL[r.tab ?? "orders"]}` : r.report === "item" ? "פריט" : r.report === "search" ? "חיפוש" : r.report === "debts" ? "חובות" : "לקוחות"} · <Num>{r.hits}</Num> פעמים
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}

function InstallHint({ info }: { info: HashInfo }) {
  return (
    <div className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
      <p className="font-bold text-title">חיבור לחשבשבת</p>
      <p className="text-muted">
        {info.seenAt ? `הסוכן בשרת חשבשבת פנה לאחרונה ב־${fmtDateTime(info.seenAt)}${info.computer ? ` (${info.computer})` : ""}. בדקו שהשרת דולק.` : "בשרת חשבשבת (MAIN_SERVER) מריצים פעם אחת, כמנהל:"}
      </p>
      {!info.seenAt ? (
        <a href="/hashavshevet/install-hash-query.cmd" className="w-fit font-semibold text-action-ink underline">
          install-hash-query.cmd
        </a>
      ) : null}
      <p className="text-xs text-muted">צריך את מפתח החיבור מתעודות משלוח ← חשבשבת ← קליטה אוטומטית. הוא יוצר משתמש קריאה בלבד בחשבשבת.</p>
    </div>
  );
}

// ───────────── בקשה חופשית (כללים, ורק צורה חדשה ב־AI) ─────────────

const ASK_EXAMPLES = ["כל תעודות המשלוח של החודש", "כמה חייב מאפיית הכרמל", "חשבוניות של החודש שעבר", "כל ההזמנות של BOX1640", "יתרה לאספקה BOX1640", "הזמנות של אריזות הגליל השנה", "לקוחות בפיגור"];

/** רשימת הלקוחות נשמרת עשר דקות: בלעדיה כל חזרה לדף הבית הורידה אותה מחדש ופנתה למסד. לכל משתמש שלו, כי סוכן רואה רק את הלקוחות שלו */
const CUSTOMER_LIST_MS = 10 * 60 * 1000;
let customerList: { userId: string; at: number; gaz: Gazetteer } | null = null;
function freshCustomerList(userId: string): Gazetteer | null {
  return customerList && customerList.userId === userId && Date.now() - customerList.at < CUSTOMER_LIST_MS ? customerList.gaz : null;
}
let customerListLoading: { userId: string; list: Promise<Gazetteer | null> } | null = null;
function loadCustomerList(userId: string): Promise<Gazetteer | null> {
  if (customerListLoading?.userId === userId) return customerListLoading.list;
  const list = hashCustomerNames()
    .then((r) => {
      if (!r.ok) return null;
      const gaz = buildGazetteer(r.data);
      // רשימה ריקה לא נשמרת: ניסיון חוזר ("נסו שוב") צריך לשאול מחדש, לא לקבל עשר דקות את אותה רשימה ריקה
      if (gaz.accounts.length) customerList = { userId, at: Date.now(), gaz };
      return gaz;
    })
    .finally(() => {
      customerListLoading = null;
    });
  customerListLoading = { userId, list };
  return list;
}

/**
 * בעלים 1.11: "בקשות בכתיבה חופשית (יתחבר לסוכן של קלוד) - יבין איזה דוח מבוקש ויבצע - מתוך המידע שמאופשר וחשוף בלבד".
 * דוח מוכר נפתח בלי AI (rules/hash-intent-index.ts). רק צורה חדשה נשלחת ל־AI, והטקסט בלבד, כדי לבחור דוח; הדוח עצמו רץ כמו כל דוח בדף, בהיקף של המשתמש.
 */
/** הבקשה האחרונה: חוזרים אחורה מהדוח ורואים מה נכתב. בזיכרון בלבד — יציאה מהמשתמש טוענת דף חדש ומוחקת */
let lastAsk = "";

/** שמות הסוכנים, לבעלים בלבד: בקשה שנוגעת בסוכן נשלחת לשרת, ושם שהוא גם לקוח נשאל שם ולא נפתח כלקוח בדפדפן */
let agentNames: { userId: string; gaz: Gazetteer | null } | null = null;

function AskBox({ go, compact }: { go: Go; compact?: boolean }) {
  const profile = useProfile();
  const userId = profile.userId;
  const owner = profile.roles.includes("owner");
  const [agents, setAgents] = useState<Gazetteer | null>(() => (agentNames?.userId === userId ? agentNames.gaz : null));
  useEffect(() => {
    if (!owner || agentNames?.userId === userId) return;
    let live = true;
    void hashAgentNames()
      .then((r) => {
        const gaz = r.ok && r.data.length ? agentGazetteer(r.data) : null;
        // רשימה ריקה לא נשמרת: בכניסה הבאה למסך מבקשים שוב (הדוח לפי סוכן ממלא אותה)
        if (gaz) agentNames = { userId, gaz };
        if (live) setAgents(gaz);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [owner, userId]);
  const [text, setText] = useState(compact ? "" : lastAsk);
  const [busy, setBusy] = useState(false);
  // אחרי התקרה של ה־AI (6 שניות) רק חשבשבת יכולה לעכב
  const slow = useSlow(busy, 8000);
  const [message, setMessage] = useState("");
  const [choose, setChoose] = useState<Extract<HashInterpretResult, { kind: "choose" }> | null>(null);
  const [options, setOptions] = useState<Extract<HashInterpretResult, { kind: "options" }> | null>(null);
  const [gaz, setGaz] = useState<Gazetteer | null>(() => freshCustomerList(userId));
  useEffect(() => {
    if (gaz) return;
    let live = true;
    void loadCustomerList(userId).then((list) => {
      if (live && list) setGaz(list);
    });
    return () => {
      live = false;
    };
  }, [gaz, userId]);
  const voice = useVoice((spoken) => {
    setText(spoken);
    void run(spoken, "spoken");
  }, setText, setMessage);
  async function run(t: string, source: "typed" | "spoken" | "example" = "typed") {
    const q = t.trim();
    if (q.length < 3 || busy) return;
    lastAsk = q;
    setMessage("");
    setChoose(null);
    setOptions(null);
    // דוח מוכר: נפתח מיד, בלי לחכות לשרת ובלי AI. גם עם לקוח, כשהוא ברשימה של המשתמש. ברקע רק שורה ביומן הבקשות
    const quick = owner && namesAgent(q, agents) ? null : quickAnswer(q, israelYmd(), gaz);
    const logged = (outcome: "open" | "choose", detail: string) => {
      if (source !== "example") void hashLogAsk({ data: { text: q, source, outcome, detail } }).catch(() => undefined);
    };
    if (quick?.kind === "choose") {
      logged("choose", quick.choices.map((c) => c.name).join(" · "));
      return setChoose(quick);
    }
    if (quick) {
      logged("open", quick.explanation);
      showToast(quick.explanation);
      return go(quick.target as HashSearch);
    }
    setBusy(true);
    const res = await hashInterpret({ data: { text: q, source } }).catch(() => ({ ok: false as const, error: NO_LINE }));
    setBusy(false);
    if (!res.ok) return setMessage(res.error);
    const r = res.data;
    if (r.kind === "message") return setMessage(r.message);
    if (r.kind === "choose") return setChoose(r);
    if (r.kind === "options") return setOptions(r);
    if (r.explanation) showToast(r.explanation);
    go(r.target as HashSearch);
  }
  return (
    <div className="grid gap-2 rounded-xl border border-action/50 bg-action-tint/60 p-3">
      <div className="flex flex-wrap items-center gap-x-2 text-sm font-bold text-title">
        <Sparkles className="size-4 text-action-ink" aria-hidden /> בקשה חופשית
        <span className="text-xs font-normal text-muted">מבין איזה דוח צריך ופותח אותו</span>
      </div>
      <form
        className="flex min-w-0 gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(text);
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void run(text);
            }
          }}
          rows={compact ? 1 : 2}
          placeholder={compact ? "כתבו או אמרו מה צריך…" : "למשל: כל תעודות המשלוח של מאפיית הכרמל באוקטובר"}
          aria-label="בקשה חופשית"
          className={`min-h-11 min-w-0 flex-1 resize-none rounded-lg border border-line bg-card px-3 py-2.5 text-sm text-title outline-none focus:border-action ${compact ? "overflow-hidden" : ""}`}
        />
        {voice.supported ? (
          <button
            type="button"
            onClick={voice.listening ? voice.stop : voice.start}
            disabled={busy}
            aria-label={voice.listening ? "סיום הקלטה" : "הקלטה — לומר את הבקשה"}
            aria-pressed={voice.listening}
            className={`relative grid size-11 shrink-0 place-items-center rounded-full border transition-colors disabled:opacity-50 ${voice.listening ? "border-hold-ink bg-hold-ink text-card" : "border-line bg-card text-title hover:border-action"}`}
          >
            {voice.listening ? <span className="absolute inset-0 animate-ping rounded-full bg-hold-ink/30 motion-reduce:hidden" aria-hidden /> : null}
            {voice.listening ? <Square className="relative size-4 fill-current" /> : <Mic className="size-5" />}
          </button>
        ) : null}
        <button type="submit" disabled={busy || text.trim().length < 3} className="h-11 shrink-0 rounded-lg bg-action px-4 text-sm font-bold text-title disabled:opacity-50">
          {busy ? "מבין…" : "בצע"}
        </button>
      </form>
      {slow ? (
        <p className="text-xs text-muted" role="status">
          {WAKING}
        </p>
      ) : null}
      {voice.listening ? (
        <p className="flex items-center gap-2 text-xs font-semibold text-hold-ink" role="status">
          <span className="flex h-3 items-end gap-0.5" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className="w-0.5 animate-pulse rounded-full bg-hold-ink" style={{ height: `${6 + (i % 2) * 6}px`, animationDelay: `${i * 0.15}s` }} />
            ))}
          </span>
          מקשיב… אמרו מה צריך, ולחצו שוב לסיום
        </p>
      ) : null}
      {!compact || !text ? (
        <div className="hash-chips flex gap-1.5 overflow-x-auto pb-0.5">
          {ASK_EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              disabled={busy}
              onClick={() => {
                setText(ex);
                void run(ex, "example");
              }}
              className="h-8 shrink-0 rounded-full border border-line bg-card px-3 text-xs text-ink"
            >
              {ex}
            </button>
          ))}
        </div>
      ) : null}
      {busy ? (
        <p className="text-xs text-muted" role="status">
          קורא את הבקשה…
        </p>
      ) : null}
      {message ? (
        <p className="rounded-lg bg-card px-3 py-2 text-sm text-ink" role="status">
          {message}
        </p>
      ) : null}
      {choose ? (
        <div className="grid gap-1.5" role="group" aria-label="איזה לקוח">
          <p className="text-xs font-bold text-muted">יש כמה לקוחות מתאימים — איזה מהם?</p>
          {choose.choices.map((c) => (
            <Row
              key={c.key}
              onClick={() => {
                const t = intentTarget(choose.intent, choose.today, c.key);
                if ("message" in t) return setMessage(t.message);
                setChoose(null);
                go(t.search as HashSearch);
              }}
            >
              <span className="truncate font-semibold text-title">{c.name}</span>
              <span className="text-xs text-muted">
                <Num>{c.key}</Num>
                {c.city ? ` · ${c.city}` : ""}
              </span>
            </Row>
          ))}
        </div>
      ) : null}
      {options ? (
        <div className="grid gap-1.5" role="group" aria-label={options.message}>
          <p className="text-xs font-bold text-muted">{options.message}</p>
          {options.options.map((o) => (
            <Row
              key={o.label}
              onClick={() => {
                setOptions(null);
                showToast(o.explanation);
                go(o.target as HashSearch);
              }}
            >
              <span className="truncate font-semibold text-title">{o.label}</span>
              <span className="text-xs text-muted">{o.explanation}</span>
            </Row>
          ))}
        </div>
      ) : null}
      {!compact ? (
        <p className="text-[11px] text-muted">
          בקשה שהכללים לא הבינו נשלחת לשירות AI רק כדי לבחור דוח. הנתונים מחשבשבת לא נשלחים אליו, והדוח מציג רק מה שמותר לך לראות.
          {voice.supported ? " בהקלטה — הדיבור מתומלל בדפדפן (בכרום: שירות זיהוי הדיבור של גוגל)." : ""}
        </p>
      ) : null}
    </div>
  );
}

// ───────────── הקלטה (בעלים 1.11: "לקלוט דיבור חופשי ... כפתור הקלטה סגנון קלוד") ─────────────

/** Web Speech API — מה שהדפדפן נותן (כרום באנדרואיד ובמחשב, ספארי). בלי הקלטה בשרת ובלי שירות נוסף */
type SpeechResultList = { length: number; [i: number]: { isFinal: boolean; 0: { transcript: string } } };
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { resultIndex: number; results: SpeechResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const VOICE_ERRORS: Record<string, string> = {
  "not-allowed": "אין הרשאה למיקרופון. אפשרו אותה בהגדרות הדפדפן לאתר הזה ונסו שוב",
  "service-not-allowed": "אין הרשאה למיקרופון. אפשרו אותה בהגדרות הדפדפן לאתר הזה ונסו שוב",
  "no-speech": "לא נשמע דיבור. לחצו על המיקרופון ודברו",
  "audio-capture": "לא נמצא מיקרופון במכשיר",
  network: "זיהוי הדיבור צריך חיבור לאינטרנט",
  "language-not-supported": "הדפדפן לא מזהה דיבור בעברית — נסו בכרום",
};

/** לוחצים — מקשיב בעברית ומציג את מה שנאמר תוך כדי; כשמפסיקים לדבר (או לוחצים שוב) — הבקשה יוצאת */
function useVoice(onDone: (text: string) => void, onPartial: (text: string) => void, onError: (msg: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const heard = useRef("");
  useEffect(() => setSupported(Boolean(recognitionCtor())), []);
  useEffect(() => () => rec.current?.abort(), []);
  function start() {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    onError("");
    heard.current = "";
    const r = new Ctor();
    r.lang = "he-IL";
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      let final = "";
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) final += res[0].transcript;
        else interim += res[0].transcript;
      }
      heard.current = (final + interim).trim();
      onPartial(heard.current);
    };
    r.onerror = (e) => {
      if (e.error !== "aborted") onError(VOICE_ERRORS[e.error] ?? "ההקלטה נכשלה. נסו שוב או הקלידו");
    };
    r.onend = () => {
      setListening(false);
      rec.current = null;
      if (heard.current.length >= 3) onDone(heard.current);
    };
    rec.current = r;
    try {
      r.start();
      setListening(true);
    } catch {
      onError("ההקלטה לא התחילה. נסו שוב");
    }
  }
  function stop() {
    rec.current?.stop();
  }
  return { supported, listening, start, stop };
}

// ───────────── חיבור שרת חשבשבת (בעלים): PairCard — components/hash-connection-panel.tsx (גם בהגדרות ← חשבשבת) ─────────────

/** אחרונים שנפתחו — בדפדפן הזה בלבד */
type RecentItem = { label: string; sub: string; s: HashSearch };
const RECENT_KEY = "gold-hash-recent";
function readRecent(): RecentItem[] {
  try {
    return JSON.parse(safeLocal.getItem(RECENT_KEY) ?? "[]") as RecentItem[];
  } catch {
    return [];
  }
}
function remember(item: RecentItem) {
  try {
    const list = [item, ...readRecent().filter((r) => JSON.stringify(r.s) !== JSON.stringify(item.s))].slice(0, 6);
    safeLocal.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* אחסון חסום — בלי אחרונים */
  }
}
function Recent({ go }: { go: Go }) {
  // כבר בציור הראשון: לא נדחף אחרי שהמסך צויר
  const [list] = useState<RecentItem[]>(readRecent);
  if (!list.length) return null;
  return (
    <Group title="אחרונים שפתחתי">
      {list.map((r, i) => (
        <Row key={i} onClick={() => go(r.s)}>
          <span className="truncate font-semibold text-title">{r.label}</span>
          <span className="truncate text-xs text-muted">{r.sub}</span>
        </Row>
      ))}
    </Group>
  );
}

// ───────────── חיפוש ─────────────

function SearchView({ q, all, go }: { q: string; all: boolean; go: Go }) {
  const ask = useHash("search", { q, all });
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  return (
    <Loaded q={ask}>
      {(d) => (
        <div className="grid gap-4">
          {!d.accounts.length && !d.docs.length && !d.items.length ? <p className="rounded-xl border border-line bg-card p-4 text-center text-muted">לא נמצא דבר עבור "{q}"{all ? "" : " בשנה האחרונה"}</p> : null}
          {d.accounts.length || d.docs.length || d.items.length ? (
            <span className="justify-self-end">
              <PdfButtons pages={pages} name={`חיפוש-${q}`} prepare={sheets.prepare} />
            </span>
          ) : null}
          <div ref={pages} className="hidden">
            {sheets.on ? (
              <>
                {d.items.length ? <Printable title={`חיפוש "${q}" · פריטים`} sub={`${d.items.length} פריטים`} head={["מק״ט", "שם פריט", "מבלט", "הזמנות", "אחרונה"]} rows={d.items.map((it) => [it.itemKey, it.itemName, it.alterNum, String(it.orders), it.lastDate ? fmtDate(it.lastDate) : ""])} /> : null}
                {d.docs.length ? (
                  <Printable
                    title={`חיפוש "${q}" · מסמכים`}
                    sub={`${d.docs.length} מסמכים`}
                    head={["תאריך", "סוג", "מספר", "לקוח", "הזמנת לקוח", "מק״ט", "כמות", "סכום", "מצב"]}
                    rows={d.docs.map((x) => [fmtDate(x.date), x.typeName, String(x.number), x.accountName, x.customerPo, x.firstItem, qty(x.qty), groupOf(x.type) === "invoices" || groupOf(x.type) === "credits" ? money(x.total, x.currency) : "", x.state?.label ?? ""])}
                  />
                ) : null}
                {d.accounts.length ? <Printable title={`חיפוש "${q}" · לקוחות`} sub={`${d.accounts.length} לקוחות`} head={["לקוח", "מפתח", "עיר", "סוכן"]} rows={d.accounts.map((a) => [a.name, a.key, a.city, a.agentName])} /> : null}
              </>
            ) : null}
          </div>
          {d.items.length ? (
            <Group title={`פריטים · ${d.items.length}`}>
              {d.items.map((it) => (
                <Row key={it.itemKey} onClick={() => go({ v: "item", item: it.itemKey })}>
                  <span className="flex items-center gap-2 font-semibold text-title">
                    <Num>{it.itemKey}</Num>
                    <span className="ms-auto text-xs font-normal text-muted">{it.orders} הזמנות</span>
                  </span>
                  <span className="truncate text-xs text-muted">
                    {it.itemName}
                    {it.alterNum ? ` · מבלט ${it.alterNum}` : ""}
                    {it.lastDate ? ` · אחרונה ${fmtDate(it.lastDate)}` : ""}
                  </span>
                </Row>
              ))}
            </Group>
          ) : null}
          {d.docs.length ? (
            <Group title={`מסמכים · ${d.docs.length}`}>
              <DocList docs={d.docs} go={go} />
            </Group>
          ) : null}
          {d.accounts.length ? (
            <Group title={`לקוחות · ${d.accounts.length}`}>
              {d.accounts.map((a) => (
                <Row key={a.key} onClick={() => go({ v: "customer", key: a.key })}>
                  <span className="truncate font-semibold text-title">{a.name}</span>
                  <span className="truncate text-xs text-muted">
                    מפתח <Num>{a.key}</Num>
                    {a.city ? ` · ${a.city}` : ""}
                    {a.agentName ? ` · סוכן: ${a.agentName}` : ""}
                  </span>
                </Row>
              ))}
            </Group>
          ) : null}
          {!all ? (
            <button type="button" onClick={() => go({ v: "search", q, all: "1" })} className="h-11 rounded-lg border border-line bg-card font-semibold text-action-ink">
              חיפוש בכל השנים (מ־2020)
            </button>
          ) : null}
        </div>
      )}
    </Loaded>
  );
}

// ───────────── לקוחות ─────────────

function CustomersView({ go }: { go: Go }) {
  const ask = useHash("customers", { q: "" });
  const [filter, setFilter] = useState("");
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  return (
    <Loaded q={ask}>
      {(d) => {
        const f = filter.trim();
        const list = f ? d.accounts.filter((a) => a.name.includes(f) || a.key.includes(f) || a.city.includes(f)) : d.accounts;
        return (
          <div className="grid gap-2">
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="סינון לפי שם / עיר / מפתח" aria-label="סינון לקוחות" className="h-11 rounded-lg border border-line bg-card px-3" />
            <span className="justify-self-end">
              <PdfButtons pages={pages} name="לקוחות" prepare={sheets.prepare} />
            </span>
            <div ref={pages} className="hidden">
              {sheets.on ? <Printable title="לקוחות" sub={`${list.length} לקוחות · לפי פעילות אחרונה`} head={["לקוח", "מפתח", "עיר", "סוכן", "יתרה", "פעילות אחרונה"]} rows={list.map((a) => [a.name, a.key, a.city, a.agentName, a.balance ? money(a.balance) : "", a.lastDate ? fmtDate(a.lastDate) : ""])} /> : null}
            </div>
            <Group title={`${list.length} לקוחות · לפי פעילות אחרונה`}>
              {list.map((a) => (
                <Row key={a.key} onClick={() => go({ v: "customer", key: a.key })}>
                  <span className="flex min-w-0 items-center gap-2 font-semibold text-title">
                    <span className="truncate">{a.name}</span>
                    <span className="ms-auto shrink-0 text-xs font-normal text-muted">{a.lastDate ? fmtDate(a.lastDate) : "—"}</span>
                  </span>
                  <span className="truncate text-xs text-muted">
                    <Num>{a.key}</Num>
                    {a.city ? ` · ${a.city}` : ""}
                    {a.balance ? ` · יתרה ${money(a.balance, a.currency)}` : ""}
                    {a.agentName ? ` · ${a.agentName}` : ""}
                  </span>
                </Row>
              ))}
            </Group>
          </div>
        );
      }}
    </Loaded>
  );
}

// ───────────── כרטיס לקוח ─────────────

const CUSTOMER_TABS = [
  ["orders", "הזמנות"],
  ["notes", "ת. משלוח"],
  ["invoices", "חשבוניות"],
  ["items", "פריטים"],
  ["debt", "חוב"],
] as const;

function CustomerView({ accountKey, tab, go, sel }: { accountKey: string; tab: string; go: Go; sel: Selection }) {
  const ask = useHash("customer", { key: accountKey });
  useEffect(() => {
    if (ask.data?.account) remember({ label: ask.data.account.name, sub: `לקוח · ${accountKey}`, s: { v: "customer", key: accountKey } });
  }, [ask.data, accountKey]);
  return (
    <Loaded q={ask}>
      {(d) => {
        if (!d.account) return <p className="rounded-xl border border-line bg-card p-4 text-center text-muted">הלקוח לא נמצא, או שאינו מהלקוחות שלך</p>;
        const a = d.account;
        const year = israelYmd().slice(0, 4);
        const ordersYear = d.docs.filter((x) => groupOf(x.type) === "orders" && x.date.startsWith(year) && !x.cancelled).length;
        const invoicedYear = sumByCurrency(d.docs.filter((x) => groupOf(x.type) === "invoices" && x.date.startsWith(year) && !x.cancelled));
        const tabs = CUSTOMER_TABS.filter(([id]) => id !== "debt" || d.full);
        return (
          <div className="grid gap-3">
            <div className="grid gap-2 rounded-xl bg-header p-3 text-card">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-card">{a.name}</h2>
                <button type="button" onClick={() => go({ v: "supply", key: a.key })} className="ms-auto inline-flex h-9 items-center gap-1.5 rounded-lg bg-action px-3 text-sm font-bold text-title">
                  <PackageCheck className="size-4" /> הוזמן מול סופק
                </button>
              </div>
              <p className="text-xs opacity-80">
                מפתח <Num>{a.key}</Num>
                {a.taxId ? (
                  <>
                    {" "}
                    · ח.פ. <Num>{a.taxId}</Num>
                  </>
                ) : null}
                {a.city ? ` · ${a.city}` : ""}
                {a.terms ? ` · ${a.terms}` : ""}
                {a.agentName ? ` · סוכן: ${a.agentName}` : ""}
              </p>
              {a.phone ? (
                <a href={`tel:${a.phone}`} className="w-fit text-xs underline opacity-90">
                  <Num>{a.phone}</Num>
                </a>
              ) : null}
              <div className="grid grid-cols-3 gap-1.5">
                <Kpi label={`הזמנות ${year}`} value={String(ordersYear)} />
                <Kpi label="פתוחות" value={String(d.openOrders)} />
                {d.full ? <Kpi label="יתרה" value={money(a.balance, a.currency)} /> : <Kpi label={`חויב ${year}`} value={sumsText(invoicedYear, "net")} />}
              </div>
              {!d.full ? <p className="text-[11px] opacity-80">הלקוח רשום בכרטיס על סוכן אחר — מוצגים רק המסמכים שאתה רשום עליהם.</p> : null}
            </div>
            <div className="flex gap-1 overflow-x-auto border-b border-line">
              {tabs.map(([id, label]) => (
                <button key={id} type="button" onClick={() => go({ v: "customer", key: accountKey, tab: id })} className={`shrink-0 border-b-2 px-3 py-2 text-sm ${tab === id ? "border-action font-bold text-title" : "border-transparent text-muted"}`}>
                  {label}
                </button>
              ))}
            </div>
            {tab === "items" ? (
              <ItemsTab d={d} go={go} sel={sel} />
            ) : tab === "debt" ? (
              <DebtTab accountKey={accountKey} />
            ) : (
              <CustomerDocs key={tab} group={tab as DocGroup} accountKey={a.key} accountName={a.name} docs={d.docs} go={go} />
            )}
          </div>
        );
      }}
    </Loaded>
  );
}

function CustomerDocs({ group, accountKey, accountName, docs, go }: { group: DocGroup; accountKey: string; accountName: string; docs: DocWithState[]; go: Go }) {
  const [onlyOpen, setOnlyOpen] = useState(false);
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const list = docs.filter((x) => groupOf(x.type) === group && (!onlyOpen || isOpenDoc(x)));
  const label = DOC_GROUPS[group].label;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        {group === "orders" ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> רק פתוחות
          </label>
        ) : null}
        {list.length ? (
          <span className="ms-auto">
            <PdfButtons pages={pages} name={`${label}-${accountKey}`} prepare={sheets.prepare} />
          </span>
        ) : null}
      </div>
      {list.length ? <DocList docs={list} go={go} /> : <p className="p-4 text-center text-sm text-muted">אין מסמכים מ־2020</p>}
      <div ref={pages} className="hidden">
        {sheets.on ? <Printable title={`${onlyOpen ? `${label} פתוחות` : label} · ${accountName}`} sub={`מפתח ${accountKey}`} {...docSheet(list, group === "invoices" || group === "credits")} /> : null}
      </div>
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-card/10 px-2 py-1.5">
      <b className="block text-sm">
        <Num>{value}</Num>
      </b>
      <span className="text-[11px] opacity-80">{label}</span>
    </div>
  );
}

const ITEM_COLS = "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_5.5rem_4.5rem_6rem_6rem_4rem] lg:gap-x-3";

function ItemsTab({ d, go, sel }: { d: HashAnswers["customer"]; go: Go; sel: Selection }) {
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const { t } = useT();
  // חיפוש פריט בכרטיס הלקוח (23.11): כל חלק מהשם (מכיל), או המק״ט / המבלט. אותו רכיב השלמה כמו בדוח לפי תאריכים; ההקלדה גם מסננת את הרשימה
  const [find, setFind] = useState("");
  const shown = useMemo(() => filterItems(d.items, find), [d.items, find]);
  if (!d.items.length) return <p className="p-4 text-center text-sm text-muted">אין הזמנות מ־2020</p>;
  const acc = d.account!;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-xs text-muted">סמנו פריטים להזמנה חוזרת — נכנסת הכמות והמחיר מההזמנה האחרונה, והכל ניתן לעריכה.</p>
        <span className="ms-auto">
          <PdfButtons pages={pages} name={`פריטים-${acc.key}`} prepare={sheets.prepare} />
        </span>
      </div>
      <div ref={pages} className="hidden">
        {sheets.on ? (
          <Printable
            title={`פריטים · ${acc.name}`}
            sub={`מפתח ${acc.key}`}
            head={["מק״ט", "שם פריט", "מבלט", "הזמנה אחרונה", "תאריך", "כמות", "מחיר", "הזמנות"]}
            rows={d.items.map((it) => [it.itemKey, it.itemName, it.alterNum, String(it.lastDocNumber), fmtDate(it.lastDate), qty(it.lastQty), priceCell(it.lastPrice, it.lastCurrency), String(it.orders)])}
          />
        ) : null}
      </div>
      <HashCombobox
        label={t("hash.cb.itemLabel")}
        placeholder={t("hash.cb.itemPh")}
        value={find}
        onChange={setFind}
        suggest={(q) => suggestItems(d.items, q).map(itemSuggestion)}
        listVersion={d.items.length}
        onPick={(s) => setFind(s.id)}
      />
      {find.trim() && !shown.length ? (
        <p role="status" className="rounded-lg bg-hold px-3 py-2 text-sm font-semibold text-hold-ink">
          {t("hash.cb.noItems")}
        </p>
      ) : null}
      <div className="flex gap-2 px-3 text-xs font-bold text-muted max-lg:hidden">
        <span className="size-5 shrink-0" />
        <span className={`${ITEM_COLS} flex-1`}>
          {["מק״ט", "שם פריט", "תאריך", "הזמנה", "כמות", "מחיר", "הזמנות"].map((h) => (
            <span key={h}>{h}</span>
          ))}
        </span>
      </div>
      {shown.map((it) => {
        const on = sel.has(it.lastLineId);
        const other = sel.account !== "" && sel.account !== acc.key;
        return (
          <div key={it.itemKey} className={`flex min-w-0 items-start gap-2 rounded-xl border px-3 py-2.5 ${on ? "border-action bg-action-tint" : "border-line bg-card"}`}>
            <input
              type="checkbox"
              className="mt-1 size-5 shrink-0"
              aria-label={`הזמנה חוזרת: ${it.itemKey}`}
              checked={on}
              disabled={other}
              onChange={() => sel.toggle(it.lastLineId, acc.key, acc.name, `${it.itemKey} · ${qty(it.lastQty)} יח׳`)}
            />
            <button type="button" onClick={() => go({ v: "item", item: it.itemKey })} className={`${ITEM_COLS} flex-1 text-start`}>
              <b className="truncate text-title">
                <Num>{it.itemKey}</Num>
              </b>
              <span className="truncate text-xs text-muted max-lg:col-span-2 max-lg:row-start-2 lg:text-sm lg:text-ink">
                {it.itemName}
                {it.alterNum ? ` · מבלט ${it.alterNum}` : ""}
              </span>
              <span className="flex flex-wrap gap-x-2 text-xs text-muted max-lg:col-span-2 max-lg:row-start-3 lg:contents lg:text-sm lg:text-ink">
                <span className="tabular-nums">{fmtDate(it.lastDate)}</span>
                <span>
                  <span className="lg:hidden">הזמנה </span>
                  <Num>{it.lastDocNumber}</Num>
                </span>
                <span className="tabular-nums">{qty(it.lastQty)} יח׳</span>
              </span>
              <span className="font-semibold max-lg:col-start-2 max-lg:row-start-1 max-lg:text-end">
                <Num>{priceText(it.lastPrice, it.lastCurrency)}</Num>
              </span>
              <span className="text-xs text-muted max-lg:hidden lg:text-sm">{it.orders}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function DebtTab({ accountKey }: { accountKey: string }) {
  const ask = useHash("ledger", { key: accountKey });
  const [full, setFull] = useState(false);
  const pages = useRef<HTMLDivElement>(null);
  const openPages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  return (
    <Loaded q={ask}>
      {(d) => {
        // הלקוח במטבע שלו (בעלים 2.11: "CUSTR מוגדר כלקוח דולרי"); היתרה בספרים בשקלים נשארת לידה
        const cur = d.account?.currency ?? SHEKEL;
        const inCur = (n: number) => money(n, cur);
        const foreign = cur !== SHEKEL;
        return (
        <div className="grid gap-3">
          <span className="justify-self-end">
            <PdfButtons pages={openPages} name={`חוב-${accountKey}`} prepare={sheets.prepare} />
          </span>
          <div ref={openPages} className="hidden">
            {sheets.on ? (
              <Printable
                title={`חשבוניות פתוחות · ${d.account?.name ?? accountKey}`}
                sub={`מפתח ${accountKey} · יתרה ${inCur(d.account?.balance ?? 0)} · בפיגור ${inCur(d.overdue)}`}
                head={["פרטים", "תאריך", "פירעון", "סכום", "מצב"]}
                rows={d.open.map((o) => [o.details || o.ref || "תנועה", fmtDate(o.date), fmtDate(o.due ?? o.date), inCur(o.amount), o.overdueDays > 0 ? `פיגור ${o.overdueDays} יום` : "לפירעון"])}
                foot={[`${d.open.length} חשבוניות`, "", "", inCur(d.open.reduce((s, o) => s + o.amount, 0)), ""]}
              />
            ) : null}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-line bg-card p-3">
              <p className="text-xs text-muted">יתרה</p>
              <p className="text-lg font-bold text-title">
                <Num>{inCur(d.account?.balance ?? 0)}</Num>
              </p>
              {foreign && d.account?.bookBalance !== undefined ? (
                <p className="text-xs text-muted">
                  בספרים בשקלים: <Num>{money(d.account.bookBalance)}</Num>
                </p>
              ) : null}
            </div>
            <div className={`rounded-xl border p-3 ${d.overdue > 0 ? "border-hold-ink/30 bg-hold" : "border-line bg-card"}`}>
              <p className="text-xs text-muted">בפיגור</p>
              <p className={`text-lg font-bold ${d.overdue > 0 ? "text-hold-ink" : "text-title"}`}>
                <Num>{inCur(d.overdue)}</Num>
              </p>
            </div>
          </div>
          {d.shekelOnlyOpen > 0 ? (
            <p className="text-xs text-muted">
              בנוסף <Num>{money(d.shekelOnlyOpen)}</Num> בתנועות פתוחות בשקלים בלי סכום ב־{cur} (למשל הפרשי שער). לא נספרות בחוב למעלה.
            </p>
          ) : null}
          <Group title={`חשבוניות פתוחות · ${d.open.length}`} end={<span className="font-normal">לפי ההתאמות בחשבשבת</span>}>
            {d.open.length ? (
              <div className="overflow-x-auto rounded-xl border border-line bg-card">
                <table className="w-full border-collapse text-xs md:text-sm">
                  <thead className="text-muted">
                    <tr className="border-b border-line text-start">
                      {["פרטים", "תאריך", "פירעון", "סכום", "מצב"].map((h) => (
                        <th key={h} className="px-1.5 py-2 text-start font-bold md:px-3">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.open.map((o, i) => (
                      <tr key={i} className="border-b border-line last:border-b-0">
                        <td className="px-1.5 py-2 font-semibold text-title md:px-3">{o.details || o.ref || "תנועה"}</td>
                        <td className="whitespace-nowrap px-1.5 py-2 tabular-nums md:px-3">{fmtDate(o.date)}</td>
                        <td className="whitespace-nowrap px-1.5 py-2 tabular-nums md:px-3">{fmtDate(o.due ?? o.date)}</td>
                        <td className="whitespace-nowrap px-1.5 py-2 font-bold md:px-3">
                          <Num>{inCur(o.amount)}</Num>
                        </td>
                        <td className="px-1.5 py-2 md:px-3">{o.overdueDays > 0 ? <Pill tone="partial">פיגור {o.overdueDays} יום</Pill> : <Pill tone="open">לפירעון</Pill>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted">אין חשבוניות פתוחות</p>
            )}
          </Group>
          <button type="button" onClick={() => setFull((x) => !x)} className="h-11 rounded-lg border border-line bg-card font-semibold">
            {full ? "הסתרת הכרטסת" : "כרטסת מלאה מ־2020"}
          </button>
          {full ? (
            <>
              <PdfButtons pages={pages} name={`כרטסת-${accountKey}`} />
              <div ref={pages}>
                <Printable
                  title={`כרטסת · ${d.account?.name ?? accountKey}`}
                  sub={`מפתח ${accountKey} · יתרת פתיחה 1.1.2020: ${inCur(d.opening)}`}
                  head={foreign ? ["תאריך", "פרטים", "אסמכתא", "חובה", "זכות", "יתרה", "בספרים בשקלים"] : ["תאריך", "פרטים", "אסמכתא", "חובה", "זכות", "יתרה"]}
                  rows={d.rows.map((r) => {
                    const row = [fmtDate(r.date), r.details, r.ref, r.debit ? inCur(r.debit) : "", r.credit ? inCur(r.credit) : "", inCur(r.balance)];
                    return foreign ? [...row, money(r.shekel ?? 0)] : row;
                  })}
                />
              </div>
            </>
          ) : null}
        </div>
        );
      }}
    </Loaded>
  );
}

// ───────────── מסמך ─────────────

function DocView({ id, go, sel }: { id: number; go: Go; sel: Selection }) {
  const ask = useHash("doc", { id });
  const pages = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const doc = ask.data?.doc;
    if (doc) remember({ label: `${doc.typeName} ${doc.number}`, sub: doc.accountName, s: { v: "doc", id: String(id) } });
  }, [ask.data, id]);
  return (
    <Loaded q={ask}>
      {(d) => {
        if (!d.doc) return <p className="rounded-xl border border-line bg-card p-4 text-center text-muted">המסמך לא נמצא, או שאינו של הלקוחות שלך</p>;
        const doc = d.doc;
        const isOrder = groupOf(doc.type) === "orders";
        const showMoney = groupOf(doc.type) !== "notes";
        return (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {d.parents.map((p) => (
                <Fragment key={p.id}>
                  <button type="button" onClick={() => go({ v: "doc", id: String(p.id) })} className="rounded-lg border border-line bg-card px-2 py-1">
                    {p.typeName} <Num>{p.number}</Num>
                  </button>
                  <ChevronLeft className="size-3 text-muted" />
                </Fragment>
              ))}
              <span className="rounded-lg border border-action bg-action-tint px-2 py-1 font-bold text-action-ink">
                {doc.typeName} <Num>{doc.number}</Num>
              </span>
              {d.children.map((c) => (
                <Fragment key={c.id}>
                  <ChevronLeft className="size-3 text-muted" />
                  <button type="button" onClick={() => go({ v: "doc", id: String(c.id) })} className="rounded-lg border border-line bg-card px-2 py-1">
                    {c.typeName} <Num>{c.number}</Num>
                  </button>
                </Fragment>
              ))}
              {doc.state ? <Pill tone={doc.state.tone}>{doc.state.label}</Pill> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => go({ v: "customer", key: doc.accountKey })} className="text-sm font-semibold text-action-ink">
                {doc.accountName} ←
              </button>
              <span className="ms-auto">
                <PdfButtons pages={pages} name={`${doc.typeName}-${doc.number}`} />
              </span>
            </div>
            {isOrder ? (
              <div className="grid gap-1.5 md:hidden">
                {d.lines.map((l) => (
                  <label key={l.id} className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${sel.has(l.id) ? "border-action bg-action-tint" : "border-line bg-card"}`}>
                    <input type="checkbox" className="mt-1 size-5" checked={sel.has(l.id)} disabled={sel.account !== "" && sel.account !== doc.accountKey} onChange={() => sel.toggle(l.id, doc.accountKey, doc.accountName, `${l.itemKey} · ${qty(l.qty)} יח׳`)} />
                    <span className="grid min-w-0 gap-0.5">
                      <span className="flex items-center gap-2 font-semibold text-title">
                        <Num>{l.itemKey}</Num>
                        {l.state ? <Pill tone={l.state.tone}>{l.state.label}</Pill> : null}
                      </span>
                      <span className="truncate text-xs text-muted">{l.itemName}</span>
                      <span className="text-xs text-muted">
                        <Num>{qty(l.qty)}</Num> יח׳ · <Num>{priceText(l.price, lineCurrency(l, doc))}</Num> · סופק <Num>{qty(l.supplied ?? 0)}</Num>
                      </span>
                    </span>
                  </label>
                ))}
                <p className="text-xs text-muted">סמנו שורות להזמנה חוזרת.</p>
              </div>
            ) : null}
            <div ref={pages} className={isOrder ? "max-md:hidden" : ""}>
              <DocSheet d={d} showMoney={showMoney} sel={isOrder ? sel : null} />
            </div>
          </div>
        );
      }}
    </Loaded>
  );
}

/** עמוד A4 בעיצוב GOLD FLOW, עם "העתק מחשבשבת" ברקע */
function DocSheet({ d, showMoney, sel }: { d: HashAnswers["doc"]; showMoney: boolean; sel: Selection | null }) {
  const doc = d.doc!;
  const at = useMemo(() => new Date().toISOString(), []);
  return (
    <div className="hash-sheet relative mx-auto grid w-full max-w-[210mm] content-start gap-3 overflow-hidden bg-white p-[8mm] pb-[16mm] text-[12px] text-[#1d2433] shadow-md" style={{ aspectRatio: "210 / 297" }}>
      <Letterhead />
      <div className="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden>
        <span className="-rotate-[18deg] text-[52px] font-extrabold text-[#d9ad4b]/15">העתק מחשבשבת</span>
      </div>
      <div className="flex justify-between gap-3 border-b-2 border-[#d9ad4b] pb-2">
        <div>
          <b className="text-[17px]">
            {doc.typeName} <Num>{doc.number}</Num>
          </b>
          {doc.cancelled ? <span className="ms-2 font-bold text-[#b4372b]">מבוטל</span> : null}
        </div>
        <div className="text-start">
          <div>תאריך: {fmtDate(doc.date)}</div>
          {doc.due ? <div>לתשלום / אספקה: {fmtDate(doc.due)}</div> : null}
        </div>
      </div>
      <div className="grid gap-0.5">
        <div>
          לכבוד: <b>{doc.accountName}</b> · מפתח <Num>{doc.accountKey}</Num>
        </div>
        {doc.address || doc.city ? (
          <div>
            {doc.address} {doc.city}
          </div>
        ) : null}
        {doc.customerPo ? <div>הזמנת לקוח: {doc.customerPo}</div> : null}
        {doc.reference ? (
          <div>
            אסמכתא: <Num>{doc.reference}</Num>
          </div>
        ) : null}
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="bg-[#f1f3f7] text-[#667085]">
            {sel ? <th className="w-6 border border-[#e9ecf1] p-1" /> : null}
            <th className="border border-[#e9ecf1] p-1 text-start">מק״ט</th>
            <th className="border border-[#e9ecf1] p-1 text-start">תיאור</th>
            <th className="border border-[#e9ecf1] p-1 text-start">כמות</th>
            {showMoney ? <th className="border border-[#e9ecf1] p-1 text-start">מחיר</th> : null}
            {showMoney ? <th className="border border-[#e9ecf1] p-1 text-start">סה״כ</th> : null}
            {sel ? <th className="border border-[#e9ecf1] p-1 text-start">סופק</th> : null}
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id}>
              {sel ? (
                <td className="border border-[#e9ecf1] p-1 text-center" data-noprint>
                  <input type="checkbox" aria-label={`הזמנה חוזרת: ${l.itemKey}`} checked={sel.has(l.id)} disabled={sel.account !== "" && sel.account !== doc.accountKey} onChange={() => sel.toggle(l.id, doc.accountKey, doc.accountName, `${l.itemKey} · ${qty(l.qty)} יח׳`)} />
                </td>
              ) : null}
              <td className="border border-[#e9ecf1] p-1">
                <Num>{l.itemKey}</Num>
              </td>
              <td className="border border-[#e9ecf1] p-1">
                {l.itemName}
                {l.details ? <div className="text-[10px] text-[#667085]">{l.details}</div> : null}
              </td>
              <td className="border border-[#e9ecf1] p-1">
                <Num>{qty(l.qty)}</Num>
              </td>
              {showMoney ? (
                <td className="border border-[#e9ecf1] p-1">
                  <Num>{priceCell(l.price, lineCurrency(l, doc))}</Num>
                </td>
              ) : null}
              {showMoney ? (
                <td className="border border-[#e9ecf1] p-1">
                  <Num>{money(l.total, lineCurrency(l, doc))}</Num>
                </td>
              ) : null}
              {sel ? (
                <td className="border border-[#e9ecf1] p-1">
                  <Num>{qty(l.supplied ?? 0)}</Num>
                  {l.state ? <div className="text-[10px]">{l.state.label}</div> : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      {showMoney ? (
        <div className="justify-self-end text-start">
          <div>
            סה״כ לפני מע״מ: <Num>{money(doc.net, doc.currency)}</Num>
          </div>
          <b>
            סה״כ כולל מע״מ: <Num>{money(doc.total, doc.currency)}</Num>
          </b>
        </div>
      ) : null}
      {doc.remarks ? <div className="whitespace-pre-line">הערות: {doc.remarks}</div> : null}
      {doc.weight ? <div>{doc.weight}</div> : null}
      <div className="absolute inset-x-[8mm] bottom-[6mm] flex justify-between border-t border-[#e9ecf1] pt-1 text-[10px] text-[#667085]">
        <span>הופק מ־GOLD FLOW · נתוני חשבשבת מ־{fmtDateTime(at)}</span>
        <span>העתק — המקור בחשבשבת</span>
      </div>
    </div>
  );
}

// ───────────── כל ההזמנות לפריט ─────────────

const ITEM_ORDER_COLS = "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 lg:grid-cols-[4.5rem_5.5rem_minmax(0,1.6fr)_minmax(0,1fr)_6rem_6rem_5rem_6rem] lg:gap-x-3";

function ItemView({ itemKey, go, sel }: { itemKey: string; go: Go; sel: Selection }) {
  const ask = useHash("item", { key: itemKey });
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  useEffect(() => {
    if (ask.data) remember({ label: itemKey, sub: `פריט · ${ask.data.itemName}`, s: { v: "item", item: itemKey } });
  }, [ask.data, itemKey]);
  return (
    <Loaded q={ask}>
      {(d) => (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="text-lg font-bold text-title">
              <Num>{itemKey}</Num>
            </h2>
            <span className="text-sm text-muted">{d.itemName}</span>
            <button type="button" onClick={() => go({ v: "balance", item: itemKey })} className="h-9 rounded-full border border-line bg-card px-3 text-sm text-ink">
              יתרה לאספקה
            </button>
            <span className="ms-auto">
              <PdfButtons pages={pages} name={`הזמנות-${itemKey}`} prepare={sheets.prepare} />
            </span>
          </div>
          <div className="flex flex-wrap gap-3 text-sm text-muted">
            <span>
              הזמנות: <b className="text-title">{d.rows.length}</b>
            </span>
            <span>
              הוזמן: <b className="text-title">{qty(d.ordered)}</b>
            </span>
            <span>
              סופק: <b className="text-title">{qty(d.supplied)}</b>
            </span>
          </div>
          <div className="grid gap-1.5">
            <div className="flex gap-2 px-3 text-xs font-bold text-muted max-lg:hidden">
              <span className="size-5 shrink-0" />
              <span className={`${ITEM_ORDER_COLS} flex-1`}>
                {["הזמנה", "תאריך", "לקוח", "הזמנת לקוח", "הוזמן", "מחיר", "סופק", "מצב"].map((h) => (
                  <span key={h}>{h}</span>
                ))}
              </span>
            </div>
            {d.rows.map(({ line, doc, state }) => (
              <div key={line.id} className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${sel.has(line.id) ? "border-action bg-action-tint" : "border-line bg-card"}`}>
                <input type="checkbox" className="mt-1 size-5 shrink-0" aria-label={`הזמנה חוזרת: הזמנה ${doc.number}`} checked={sel.has(line.id)} disabled={sel.account !== "" && sel.account !== doc.accountKey} onChange={() => sel.toggle(line.id, doc.accountKey, doc.accountName, `${line.itemKey} · ${qty(line.qty)} יח׳`)} />
                <button type="button" onClick={() => go({ v: "doc", id: String(doc.id) })} className={`${ITEM_ORDER_COLS} flex-1 text-start`}>
                  <b className="text-title">
                    <Num>{doc.number}</Num>
                  </b>
                  <span className="text-xs tabular-nums text-muted lg:text-sm lg:text-ink">{fmtDate(doc.date)}</span>
                  <span className="truncate text-title max-lg:col-span-3 max-lg:row-start-2">{doc.accountName}</span>
                  <span className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted max-lg:col-span-3 max-lg:row-start-3 lg:contents lg:text-sm lg:text-ink">
                    <span className="truncate">{doc.customerPo}</span>
                    <span className="tabular-nums">{qty(line.qty)} יח׳</span>
                    <span>
                      <Num>{priceText(line.price, lineCurrency(line, doc))}</Num>
                    </span>
                    <span className="tabular-nums">
                      <span className="lg:hidden">סופק </span>
                      {qty(line.supplied ?? 0)}
                    </span>
                  </span>
                  <span className="max-lg:col-start-3 max-lg:row-start-1 max-lg:justify-self-end">
                    <Pill tone={state.tone}>{state.label}</Pill>
                  </span>
                </button>
              </div>
            ))}
          </div>
          <div ref={pages} className="hidden">
            {sheets.on ? <Printable
              title={`כל ההזמנות לפריט ${itemKey}`}
              sub={d.itemName}
              head={["תאריך", "הזמנה", "לקוח", "הזמנת לקוח", "הוזמן", "סופק", "מחיר", "מצב"]}
              rows={d.rows.map(({ line, doc, state }) => [fmtDate(doc.date), String(doc.number), doc.accountName, doc.customerPo, qty(line.qty), qty(line.supplied ?? 0), priceCell(line.price, lineCurrency(line, doc)), state.label])}
            /> : null}
          </div>
        </div>
      )}
    </Loaded>
  );
}

// ───────────── יתרה לאספקה ─────────────

const SUPPLY_SOURCE: Record<SupplyRow["source"], string> = { hash: "חשבשבת", gold: "GOLD FLOW, עוד לא בחשבשבת", both: "GOLD FLOW, נקלטה בחשבשבת" };
const BALANCE_COLS = "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 lg:grid-cols-[9rem_5.5rem_minmax(0,1fr)_6rem] lg:gap-x-3";
const EARLIER_COLS = "grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 lg:grid-cols-[6rem_5.5rem_minmax(0,1fr)_6rem_6rem_6rem] lg:gap-x-3";

function jobPlace(j: BalanceJob): string {
  if (j.status === "done") return "הסתיימה";
  if (j.status === "draft") return "טיוטה";
  if (j.status === "held") return "ממתינה";
  return j.stations.map(centerName).join(" · ") || "ברצפה";
}

/** בעלים 2.11: "שיזהה את ההזמנה האחרונה ... ויתן לי יתרה לאספקה (הכמות שיוצרה פחות הכמות שסופקה בתעודות)". החשבון: rules/hash-balance.ts */
function BalanceView({ itemKey, accountKey, go }: { itemKey: string; accountKey: string; go: Go }) {
  const ask = useHash("balance", { key: itemKey, ...(accountKey ? { account: accountKey } : {}) });
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const mayLook = canOpen(useProfile(), "/lookup");
  const report = ask.data?.report;
  useEffect(() => {
    if (report?.last) remember({ label: report.itemKey, sub: `יתרה לאספקה · ${report.itemName}`, s: { v: "balance", item: itemKey } });
  }, [report, itemKey]);
  return (
    <Loaded q={ask}>
      {() => {
        if (!report) return null;
        if (report.choices.length) {
          return (
            <Group title="כמה פריטים מתאימים. איזה מהם?">
              {report.choices.map((c) => (
                <Row key={c.itemKey} onClick={() => go({ v: "balance", item: c.itemKey, ...(accountKey ? { key: accountKey } : {}) })}>
                  <b className="text-title">
                    <Num>{c.itemKey}</Num>
                  </b>
                  <span className="text-xs text-muted">
                    {c.itemName} · {c.orders} הזמנות{c.lastDate ? ` · אחרונה ${fmtDate(c.lastDate)}` : ""}
                  </span>
                </Row>
              ))}
            </Group>
          );
        }
        const o = report.last;
        if (!o) return <p className="rounded-xl border border-line bg-card p-4 text-center text-muted">לא נמצאה הזמנה לפריט {itemKey}, או שאינה מהלקוחות שלך</p>;
        const open = o.jobs.filter((j) => !j.output.finished);
        const where = [...new Set(open.flatMap((j) => j.stations))].filter((c) => c !== "ship").map(centerName).join(" · ");
        return (
          <div className="grid gap-3">
            <div className="grid gap-2 rounded-xl bg-header p-3 text-card">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h2 className="text-lg font-bold text-card">
                  יתרה לאספקה · <Num>{report.itemKey}</Num>
                </h2>
                <span className="text-sm opacity-80">{report.itemName}</span>
                <span className="ms-auto text-title">
                  <PdfButtons pages={pages} name={`יתרה-לאספקה-${report.itemKey}`} prepare={sheets.prepare} />
                </span>
              </div>
              <p className="text-xs opacity-80">
                ההזמנה האחרונה: <Num>{o.number}</Num>
                {o.source === "gold" ? " (ב־GOLD FLOW, לא נמצאה בחשבשבת)" : ""} · {fmtDate(o.date)} · {o.customer}
                {o.customerPo ? ` · הזמנת לקוח: ${o.customerPo}` : ""}
                {o.source === "gold" && o.ordered ? ` · הוזמן ${qty(o.ordered)}` : ""}
              </p>
              <div className="grid grid-cols-3 gap-1.5">
                <Kpi label="יוצר" value={o.produced === null ? "לא ידוע" : qty(o.produced)} />
                <Kpi label="סופק בתעודות" value={qty(o.supplied)} />
                <Kpi label="יתרה לאספקה" value={o.balance === null ? "לא ידוע" : qty(o.balance)} />
              </div>
            </div>
            {o.produced === null ? <p className="rounded-lg bg-hold px-3 py-2 text-sm text-hold-ink">אין להזמנה הזו פקע ב־GOLD FLOW, ולכן אי אפשר לדעת כמה יוצר.</p> : null}
            {o.over > 0 ? (
              <p className="rounded-lg bg-hold px-3 py-2 text-sm text-hold-ink">
                סופקו {qty(o.over)} יח׳ יותר ממה ש{open.length ? "הגיע למשלוח: הדיווח בתחנות מאחר" : "דווח כיוצר: דיווח חסר, או אספקה ממלאי קודם"}.
              </p>
            ) : null}
            {o.inProcess > 0 ? (
              <p className="rounded-lg bg-setup px-3 py-2 text-sm text-action-ink">
                עוד בייצור{where ? ` (${where})` : ""}: כ־{qty(o.inProcess)} יח׳, לפי מה שדווח עד עכשיו. הם לא נספרים ביתרה עד שיגיעו למשלוח.
              </p>
            ) : null}
            {o.jobs.length ? (
              <Group title="ייצור">
                {o.jobs.map((j) => (
                  <div key={j.woId} className="grid gap-0.5 rounded-xl border border-line bg-card px-3 py-2.5">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <b className="text-title">
                        פקע{" "}
                        {mayLook ? (
                          <Link to="/lookup" search={{ q: j.woNo } as never} className="underline">
                            <Num>{j.woNo}</Num>
                          </Link>
                        ) : (
                          <Num>{j.woNo}</Num>
                        )}
                      </b>
                      <span className="text-xs text-muted">{jobPlace(j)}</span>
                      <b className="ms-auto tabular-nums text-title">{qty(j.output.produced)} יח׳</b>
                    </span>
                    <span className="text-xs text-muted">{howText(j)}</span>
                  </div>
                ))}
              </Group>
            ) : null}
            <Group title="תעודות" end={o.supply.length ? <span className="tabular-nums">סה״כ {qty(o.supplied)} יח׳</span> : null}>
              {o.supply.length ? (
                <div className="grid gap-1.5">
                  <div className={`${BALANCE_COLS} px-3 text-xs font-bold text-muted max-lg:hidden`}>
                    {["תעודה", "תאריך", "מקור", "כמות"].map((h) => (
                      <span key={h}>{h}</span>
                    ))}
                  </div>
                  {o.supply.map((s) => (
                    <Row key={s.key} onClick={s.docId ? () => go({ v: "doc", id: String(s.docId) }) : undefined}>
                      <span className={BALANCE_COLS}>
                        <b className="text-title">
                          <Num>{s.label}</Num>
                          {s.hashNumber ? (
                            <span className="ms-1 text-xs font-normal text-muted">
                              <Num>{s.hashNumber}</Num>
                            </span>
                          ) : null}
                        </b>
                        <span className="text-xs tabular-nums text-muted max-lg:col-start-1 max-lg:row-start-2 lg:text-sm lg:text-ink">{fmtDate(s.date)}</span>
                        <span className="truncate text-xs text-muted max-lg:col-span-2 max-lg:col-start-2 max-lg:row-start-2 lg:text-sm lg:text-ink">
                          {SUPPLY_SOURCE[s.source]}
                          {s.unlinked ? " · לא מקושרת להזמנה" : ""}
                          {s.returned ? ` · ${qty(s.qty)} פחות החזרה ${qty(s.returned)}` : ""}
                        </span>
                        <b className="tabular-nums text-title max-lg:col-start-3 max-lg:row-start-1 max-lg:justify-self-end">{qty(s.net)}</b>
                      </span>
                    </Row>
                  ))}
                </div>
              ) : (
                <p className="rounded-xl border border-line bg-card p-3 text-sm text-muted">עוד לא יצאו תעודות להזמנה הזו.</p>
              )}
            </Group>
            {o.lines.length ? (
              <Group title="שורות ההזמנה">
                {o.lines.map((l) => (
                  <Row key={l.id} onClick={() => go({ v: "doc", id: String(l.docId) })}>
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <b className="tabular-nums text-title">{qty(l.qty)} יח׳</b>
                      {l.details ? <span className="text-xs text-muted">{l.details}</span> : null}
                      <span className="ms-auto text-xs text-muted">{l.jobNo ? `פקע ${l.jobNo}` : "בלי פקע משלה"}</span>
                    </span>
                  </Row>
                ))}
              </Group>
            ) : null}
            {report.earlier.length ? (
              <Group title="הזמנות קודמות של הפריט">
                <div className="grid gap-1.5">
                  <div className={`${EARLIER_COLS} px-3 text-xs font-bold text-muted max-lg:hidden`}>
                    {["הזמנה", "תאריך", "לקוח", "יוצר", "סופק", "יתרה"].map((h) => (
                      <span key={h}>{h}</span>
                    ))}
                  </div>
                  {report.earlier.map((e) => (
                    <Row key={`${e.source}${e.number}${e.date}`} onClick={e.docIds.length ? () => go({ v: "doc", id: String(e.docIds[e.docIds.length - 1]) }) : undefined}>
                      <span className={EARLIER_COLS}>
                        <b className="text-title">
                          <Num>{e.number}</Num>
                        </b>
                        <span className="text-xs tabular-nums text-muted lg:text-sm lg:text-ink">{fmtDate(e.date)}</span>
                        <span className="truncate text-ink max-lg:col-span-3 max-lg:row-start-2">{e.customer}</span>
                        <span className="flex flex-wrap gap-x-2 text-xs text-muted max-lg:col-span-3 max-lg:row-start-3 lg:contents lg:text-sm lg:text-ink">
                          <span className="tabular-nums">
                            <span className="lg:hidden">יוצר </span>
                            {e.produced === null ? "לא ידוע" : qty(e.produced)}
                          </span>
                          <span className="tabular-nums">
                            <span className="lg:hidden">סופק </span>
                            {qty(e.supplied)}
                          </span>
                          <b className="tabular-nums text-title">
                            <span className="font-normal text-muted lg:hidden">יתרה </span>
                            {e.balance === null ? "לא ידוע" : qty(e.balance)}
                          </b>
                        </span>
                      </span>
                    </Row>
                  ))}
                </div>
              </Group>
            ) : null}
            <div ref={pages} className="hidden">
              {sheets.on ? (
                <Printable
                  title={`יתרה לאספקה · ${report.itemKey}`}
                  sub={report.itemName}
                  head={["", "מספר", "תאריך", "פירוט", "כמות"]}
                  rows={[
                    ["הזמנה אחרונה", o.number, fmtDate(o.date), [o.customer, o.customerPo].filter(Boolean).join(" · "), ""],
                    ...o.lines.map((l) => ["שורת הזמנה", l.jobNo ? `פקע ${l.jobNo}` : "", "", l.details, qty(l.qty)]),
                    ...o.jobs.map((j) => ["יוצר", j.woNo, "", `${jobPlace(j)} · ${howText(j)}`, qty(j.output.produced)]),
                    ...o.supply.map((s) => [
                      "תעודה",
                      s.hashNumber ? `${s.label} (${s.hashNumber})` : s.label,
                      fmtDate(s.date),
                      [SUPPLY_SOURCE[s.source], s.unlinked ? "לא מקושרת להזמנה" : "", s.returned ? `${qty(s.qty)} פחות החזרה ${qty(s.returned)}` : ""].filter(Boolean).join(" · "),
                      qty(s.net),
                    ]),
                    ...report.earlier.map((e) => ["הזמנה קודמת", e.number, fmtDate(e.date), `${e.customer} · יוצר ${e.produced === null ? "לא ידוע" : qty(e.produced)} · סופק ${qty(e.supplied)}`, e.balance === null ? "לא ידוע" : qty(e.balance)]),
                  ]}
                  foot={["", "", "", `יוצר ${o.produced === null ? "לא ידוע" : qty(o.produced)} · סופק ${qty(o.supplied)} · יתרה לאספקה`, o.balance === null ? "לא ידוע" : qty(o.balance)]}
                />
              ) : null}
            </div>
          </div>
        );
      }}
    </Loaded>
  );
}

// ───────────── הוזמן מול סופק ─────────────

/** בוחרים לקוח. אותה רשימה כמו במסך הלקוחות */
function SupplyPick({ go }: { go: Go }) {
  const ask = useHash("customers", { q: "" });
  const [filter, setFilter] = useState("");
  return (
    <Loaded q={ask}>
      {(d) => {
        const f = filter.trim();
        const list = f ? d.accounts.filter((a) => a.name.includes(f) || a.key.includes(f) || a.city.includes(f)) : d.accounts;
        return (
          <div className="grid gap-2">
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="סינון לפי שם / עיר / מפתח" aria-label="סינון לקוחות" className="h-11 rounded-lg border border-line bg-card px-3" />
            <Group title="הוזמן מול סופק · לאיזה לקוח?">
              {list.slice(0, REPORT_ROWS).map((a) => (
                <Row key={a.key} onClick={() => go({ v: "supply", key: a.key })}>
                  <span className="flex min-w-0 items-center gap-2 font-semibold text-title">
                    <span className="truncate">{a.name}</span>
                    <span className="ms-auto shrink-0 text-xs font-normal text-muted">{a.lastDate ? fmtDate(a.lastDate) : "—"}</span>
                  </span>
                  <span className="truncate text-xs text-muted">
                    <Num>{a.key}</Num>
                    {a.city ? ` · ${a.city}` : ""}
                  </span>
                </Row>
              ))}
            </Group>
          </div>
        );
      }}
    </Loaded>
  );
}

const SUPPLY_COLS = "grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto_auto] items-baseline gap-x-3 gap-y-0.5 lg:grid-cols-[minmax(0,1fr)_7rem_6rem_6rem_6rem_6rem] lg:items-center";
const SOURCE_LABEL: Record<SupplyReportRow["source"], string> = { both: "חשבשבת + GOLD FLOW", hash: "רק בחשבשבת", gold: "רק ב־GOLD FLOW" };

/** הנראה בשורה: "ממתין ללא תאריך" של GOLD FLOW, או התאריך */
const deliverText = (r: SupplyReportRow) => (r.waiting ? "ממתין ללא תאריך" : r.deliver ? fmtDate(r.deliver) : "—");

/**
 * בעלים 5.11: "כמות שהוזמנה (ללקוח) מול כמות שסופקה ויתרה לאספקה - הדוח יראה גם את תאריכי האספקה בהזמנה - מספרי פקע וכו ... צריך לוודא את הימצאות כל ההזמנות - ותקינותן ...
 * כמובן שפר ניראות". החשבון: rules/hash-supply.ts. על המסך לפי הזמנה; בהדפסה טבלה אחת כמו הדוח הישן, עם כל העמודות שלו.
 */
function SupplyView({ accountKey, go }: { accountKey: string; go: Go }) {
  const ask = useHash("supply", { key: accountKey });
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const mayLook = canOpen(useProfile(), "/lookup");
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [only, setOnly] = useState<SupplyFlagCode | null>(null);
  const report = ask.data?.report;
  const today = israelYmd();
  useEffect(() => {
    if (report?.account) remember({ label: report.account.name, sub: "הוזמן מול סופק", s: { v: "supply", key: accountKey } });
  }, [report, accountKey]);
  return (
    <Loaded q={ask}>
      {() => {
        if (!report) return null;
        if (!report.account) return <p className="rounded-xl border border-line bg-card p-4 text-center text-muted">הלקוח לא נמצא, או שאינו מהלקוחות שלך</p>;
        const a = report.account;
        const shown = report.rows.filter((r) => (only ? r.flags.some((f) => f.code === only) : !onlyOpen || r.balance > 0));
        const sum = (f: (r: SupplyReportRow) => number) => shown.reduce((n, r) => n + f(r), 0);
        const orders: { key: string; rows: SupplyReportRow[] }[] = [];
        for (const r of shown) {
          const key = `${r.source === "gold" ? "g" : "h"}${r.number}`;
          const last = orders[orders.length - 1];
          if (last?.key === key) last.rows.push(r);
          else orders.push({ key, rows: [r] });
        }
        const warnings = report.flags.filter((f) => SUPPLY_FLAGS[f.code].level === "warn");
        const notes = report.flags.filter((f) => SUPPLY_FLAGS[f.code].level === "info");
        const flagChip = (f: { code: SupplyFlagCode; count: number }) => (
          <button
            key={f.code}
            type="button"
            aria-pressed={only === f.code}
            onClick={() => setOnly(only === f.code ? null : f.code)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm ${only === f.code ? "border-action bg-action-tint font-bold text-action-ink" : "border-line bg-card text-ink"}`}
          >
            {SUPPLY_FLAGS[f.code].label} <b className="tabular-nums">{f.count}</b>
          </button>
        );
        return (
          <div className="grid gap-3">
            <div className="grid gap-2 rounded-xl bg-header p-3 text-card">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <h2 className="text-lg font-bold text-card">הוזמן מול סופק · {a.name}</h2>
                <span className="text-sm opacity-80">
                  <Num>{a.key}</Num>
                  {a.agentName ? ` · סוכן: ${a.agentName}` : ""}
                </span>
                <span className="ms-auto text-title">
                  <PdfButtons pages={pages} name={`הוזמן-מול-סופק-${a.name}`} prepare={sheets.prepare} landscape />
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <Kpi label="הוזמן" value={qty(sum((r) => r.ordered))} />
                <Kpi label="סופק" value={qty(sum((r) => r.supplied))} />
                <Kpi label="יתרה לאספקה" value={qty(sum((r) => r.balance))} />
              </div>
              <p className="text-xs opacity-80">
                {shown.length} שורות ב־{orders.length} הזמנות · נתוני חשבשבת מעכשיו, פקעות ותעודות מ־GOLD FLOW
              </p>
              {!report.full ? <p className="text-[11px] opacity-80">הלקוח רשום בכרטיס על סוכן אחר: מוצגים רק המסמכים שאתה רשום עליהם, בלי הזמנות שרק ב־GOLD FLOW.</p> : null}
            </div>
            {report.capped ? <p className="rounded-lg bg-hold px-3 py-2 text-sm text-hold-ink">ללקוח יש יותר מסמכים ממה שנכנס בדוח אחד: אולי לא הכל כאן.</p> : null}
            <section className="grid gap-2 rounded-xl border border-line bg-card p-3" aria-label="בדיקת תקינות">
              <div className="flex flex-wrap items-center gap-x-2">
                <h3 className="font-bold text-title">בדיקת תקינות</h3>
                <span className="text-xs text-muted">{warnings.length ? "לחיצה מציגה את השורות" : "אין פערים בין המערכות"}</span>
              </div>
              {warnings.length ? <div className="flex flex-wrap gap-1.5">{warnings.map(flagChip)}</div> : null}
              {notes.length ? <div className="flex flex-wrap gap-1.5">{notes.map(flagChip)}</div> : null}
              {report.versions.length ? (
                <p className="text-xs text-muted">
                  {report.versions.length} הזמנות עודכנו בחשבשבת כמסמך נוסף באותו מספר (<Num>{report.versions.slice(0, 12).map((v) => v.number).join(", ")}</Num>
                  {report.versions.length > 12 ? "…" : ""}). נספר המסמך האחרון של כל הזמנה.
                </p>
              ) : null}
            </section>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" aria-pressed={onlyOpen && !only} onClick={() => { setOnlyOpen(true); setOnly(null); }} className={`h-9 rounded-full border px-3 text-sm ${onlyOpen && !only ? "border-action bg-action-tint font-bold text-action-ink" : "border-line bg-card text-ink"}`}>
                עם יתרה לאספקה
              </button>
              <button type="button" aria-pressed={!onlyOpen && !only} onClick={() => { setOnlyOpen(false); setOnly(null); }} className={`h-9 rounded-full border px-3 text-sm ${!onlyOpen && !only ? "border-action bg-action-tint font-bold text-action-ink" : "border-line bg-card text-ink"}`}>
                כל השורות ({report.rows.length})
              </button>
            </div>
            {!shown.length ? <p className="rounded-xl border border-line bg-card p-4 text-center text-muted">{report.rows.length ? "אין שורות עם יתרה לאספקה." : "ללקוח אין הזמנות בחשבשבת או ב־GOLD FLOW."}</p> : null}
            {orders.slice(0, REPORT_ROWS).map((o) => {
              const h = o.rows[0]!;
              return (
                <section key={o.key} className="overflow-hidden rounded-xl border border-line bg-card">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 bg-paper px-3 py-2">
                    {h.docId ? (
                      <button type="button" onClick={() => go({ v: "doc", id: String(h.docId) })} className="font-bold text-title underline">
                        {h.typeName || "הזמנה"} <Num>{h.number}</Num>
                      </button>
                    ) : (
                      <b className="text-title">
                        {h.typeName} <Num>{h.number}</Num>
                      </b>
                    )}
                    <span className="text-sm tabular-nums text-ink">{fmtDate(h.date)}</span>
                    {h.customerPo ? (
                      <span className="text-sm text-ink">
                        הזמנת לקוח: <Num>{h.customerPo}</Num>
                      </span>
                    ) : null}
                  </div>
                  <div className={`${SUPPLY_COLS} border-b border-line px-3 py-1 text-xs font-bold text-muted max-lg:hidden`}>
                    {["פריט", "פקע", "ת. אספקה", "הוזמן", "סופק", "יתרה"].map((c) => (
                      <span key={c}>{c}</span>
                    ))}
                  </div>
                  <div className="divide-y divide-line">
                    {o.rows.map((r) => {
                      const late = r.balance > 0 && r.deliver !== null && r.deliver < today;
                      return (
                        <div key={r.key} className="grid gap-1 px-3 py-2">
                          <div className={SUPPLY_COLS}>
                            <span className="grid min-w-0 gap-0.5 max-lg:col-span-4">
                              <b className="text-sm text-title">
                                <Num>{r.itemKey}</Num>
                              </b>
                              <span className="text-xs text-muted">
                                <bdi>{r.itemName}</bdi>
                                {r.details ? (
                                  <>
                                    {" · "}
                                    <bdi>{r.details}</bdi>
                                  </>
                                ) : null}
                              </span>
                            </span>
                            <span className="flex flex-wrap gap-x-1.5 text-sm text-ink max-lg:col-span-4 max-lg:text-xs">
                              <span className="text-muted lg:hidden">פקע</span>
                              {r.jobs.length ? (
                                r.jobs.map((j) =>
                                  mayLook ? (
                                    <Link key={j.no} to="/lookup" search={{ q: j.no } as never} className="underline">
                                      <Num>{j.no}</Num>
                                    </Link>
                                  ) : (
                                    <Num key={j.no}>{j.no}</Num>
                                  ),
                                )
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </span>
                            <span className={`text-sm tabular-nums ${late ? "font-bold text-hold-ink" : "text-ink"}`}>
                              <span className="block text-[11px] font-normal text-muted lg:hidden">ת. אספקה</span>
                              {deliverText(r)}
                            </span>
                            <span className="text-sm tabular-nums text-ink">
                              <span className="block text-[11px] text-muted lg:hidden">הוזמן</span>
                              {qty(r.ordered)}
                            </span>
                            <span className="text-sm tabular-nums text-ink">
                              <span className="block text-[11px] text-muted lg:hidden">סופק</span>
                              {qty(r.supplied)}
                            </span>
                            <b className="text-sm tabular-nums text-title">
                              <span className="block text-[11px] font-normal text-muted lg:hidden">יתרה</span>
                              {qty(r.balance)}
                            </b>
                          </div>
                          <div className="flex flex-wrap items-center gap-1 text-xs text-muted">
                            {r.source !== "both" ? <Pill tone={r.source === "gold" ? "open" : "muted"}>{SOURCE_LABEL[r.source]}</Pill> : null}
                            {r.flags.filter((f) => f.code !== "gold-only").map((f) => (
                              <Pill key={f.code} tone={SUPPLY_FLAGS[f.code].level === "warn" ? "partial" : "muted"}>
                                {f.text}
                              </Pill>
                            ))}
                            {r.closed ? <span>נסגרו ידנית {qty(r.closed)}</span> : null}
                            {r.notes.length ? (
                              <span>
                                תעודות: <Num>{r.notes.slice(0, 6).join(", ")}</Num>
                                {r.notes.length > 6 ? "…" : ""}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
            {orders.length > REPORT_ROWS ? <p className="text-center text-sm text-muted">מוצגות {REPORT_ROWS} הזמנות מתוך {orders.length}. בהדפסה וב־PDF הכל.</p> : null}
            <div ref={pages} className="hidden">
              {sheets.on ? (
                <Printable
                  title="הוזמן מול סופק"
                  sub={`${a.name} · ${shown.length} שורות${only ? ` · ${SUPPLY_FLAGS[only].label}` : onlyOpen ? " · עם יתרה לאספקה" : ""}`}
                  widths={SUPPLY_SHEET.widths}
                  head={SUPPLY_SHEET.head}
                  rows={shown.map((r) => [
                    r.typeName,
                    r.number,
                    fmtDate(r.date),
                    r.customerPo,
                    r.itemKey,
                    r.itemName,
                    r.details,
                    r.jobs.map((j) => j.no).join(", "),
                    deliverText(r),
                    qty(r.ordered),
                    qty(r.supplied),
                    qty(r.balance),
                    [r.source === "both" ? "" : SOURCE_LABEL[r.source], ...r.flags.filter((f) => f.code !== "gold-only").map((f) => f.text)].filter(Boolean).join(" · "),
                  ])}
                  foot={["", "", "", "", "", `סה״כ ${shown.length} שורות`, "", "", "", qty(sum((r) => r.ordered)), qty(sum((r) => r.supplied)), qty(sum((r) => r.balance)), ""]}
                />
              ) : null}
            </div>
          </div>
        );
      }}
    </Loaded>
  );
}

// ───────────── דוח לפי תאריכים ─────────────

function monthStart(ymd: string, back = 0) {
  const [y, m] = ymd.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}
function monthEnd(ymd: string) {
  const [y, m] = ymd.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m, 0));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function GroupPicker({ group, onPick }: { group: DocGroup; onPick: (g: DocGroup) => void }) {
  return (
    <div className="grid grid-cols-3 overflow-hidden rounded-xl border border-line bg-card md:grid-cols-5">
      {REPORT_GROUPS.map((g) => (
        <button key={g} type="button" onClick={() => onPick(g)} aria-pressed={group === g} className={`h-10 border-s border-line text-sm first:border-s-0 ${group === g ? "bg-action-tint font-bold text-action-ink" : ""}`}>
          {DOC_GROUPS[g].label}
        </button>
      ))}
    </div>
  );
}

function PeriodPresets({ from, to, onPick }: { from: string; to: string; onPick: (from: string, to: string) => void }) {
  const today = israelYmd();
  const presets: [string, string, string][] = [
    ["החודש", monthStart(today), today],
    ["החודש שעבר", monthStart(today, 1), monthEnd(monthStart(today, 1))],
    ["השנה", `${today.slice(0, 4)}-01-01`, today],
  ];
  return (
    <div className="flex flex-wrap gap-1.5">
      {presets.map(([label, f, t]) => (
        <button key={label} type="button" onClick={() => onPick(f, t)} className={`h-9 rounded-full border px-3 text-sm ${from === f && to === t ? "border-action bg-action-tint font-bold text-action-ink" : "border-line bg-card"}`}>
          {label}
        </button>
      ))}
    </div>
  );
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="grid gap-1 text-xs text-muted">
      {label}
      <DateInput value={value} min="2020-01-01" onChange={(e) => onChange(e.target.value)} className="h-11 rounded-lg border border-line bg-card px-2 text-sm text-title" />
    </label>
  );
}

function ReportsView({ search, go }: { search: HashSearch; go: Go }) {
  const today = israelYmd();
  const [group, setGroup] = useState<DocGroup>(search.group ?? "notes");
  const [from, setFrom] = useState(search.from ?? monthStart(today));
  const [to, setTo] = useState(search.to ?? today);
  const { t } = useT();
  const userId = useProfile().userId;
  // רשימת הלקוחות (באותו מטמון של עשר דקות, בהיקף המשתמש): ממנה ההשלמה, ובה השם שהוקלד נפתר למפתח
  const [gaz, setGaz] = useState<Gazetteer | null>(() => freshCustomerList(userId));
  // הטעינה נכשלה או חזרה ריקה: הודעה נפרדת וניסיון חוזר, לא "בחרו לקוח מהרשימה" (אין ממה לבחור)
  const [listFailed, setListFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // תלוי רק ב־userId וב־attempt: רשימה ריקה / שגיאה לא מפעילה טעינה חוזרת, ו"נסו שוב" הוא הדרך היחידה לשאול שוב
  useEffect(
    () =>
      runListLoad({
        fresh: () => freshCustomerList(userId),
        load: () => loadCustomerList(userId),
        onList: (list) => (setGaz(list), setListFailed(false)),
        onFail: () => setListFailed(true),
      }),
    [userId, attempt],
  );
  const accounts = gaz?.accounts.length ? gaz.accounts : null;
  const [text, setText] = useState(search.key ?? "");
  const [selected, setSelected] = useState(search.key ?? "");
  const [error, setError] = useState("");
  // חזרה לדוח עם מפתח בכתובת: ברגע שהרשימה מגיעה מציגים "שם · מפתח"
  useEffect(() => {
    const a = search.key && text === search.key ? accounts?.find((x) => x.key === search.key) : undefined;
    if (a) setText(`${a.name} · ${a.key}`);
  }, [accounts, search.key, text]);
  const run = search.group && search.from && search.to;
  const submit = () => {
    const r = resolveCustomer(accounts, text, selected);
    // שם שלא נפתר ללקוח אחד: לא שואלים את חשבשבת (היה חוזר "0 מסמכים" בלי הסבר)
    if (!r.ok) return setError(t(r.reason === "pick" ? "hash.cb.pick" : "hash.cb.noList"));
    setError("");
    go({ v: "reports", group, from, to, ...(r.key ? { key: r.key } : {}) });
  };
  return (
    <div className="grid gap-3">
      <GroupPicker group={group} onPick={setGroup} />
      <PeriodPresets from={from} to={to} onPick={(f, t) => (setFrom(f), setTo(t))} />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <DateField label="מתאריך" value={from} onChange={setFrom} />
        <DateField label="עד תאריך" value={to} onChange={setTo} />
        <HashCombobox
          className="col-span-2"
          label={t("hash.cb.customerLabel")}
          placeholder={t("hash.cb.customerPh")}
          value={text}
          error={error}
          onChange={(v) => (setText(v), setError(""))}
          suggest={(q) => suggestCustomers(accounts ?? [], q).map(customerSuggestion)}
          listVersion={accounts?.length ?? -1}
          onPick={(s) => (setText(`${s.label} · ${s.id}`), setSelected(s.id), setError(""))}
        />
      </div>
      {listFailed && !accounts ? (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-hold px-3 py-2 text-sm font-semibold text-hold-ink">
          <span>{t("hash.cb.noList")}</span>
          <button
            type="button"
            onClick={() => (setGaz(null), setListFailed(false), setAttempt((n) => n + 1))}
            className="min-h-11 rounded-lg border border-line bg-card px-3 font-bold text-title"
          >
            {t("hash.cb.retry")}
          </button>
        </div>
      ) : null}
      <button type="button" onClick={submit} className="h-12 rounded-xl bg-action font-bold text-title">
        הפק דוח
      </button>
      {run ? <ReportResult group={search.group!} from={search.from!} to={search.to!} accountKey={search.key ?? ""} go={go} onlyOpen={search.open === "1"} onShowAll={() => go({ ...search, open: undefined })} /> : null}
    </div>
  );
}

/**
 * דוח מכירות לפי סוכן (בעלים 5.11.2026: "תייצר דוח מכירות לסוכן ... תאפשר את זה בהרשאת הבעלים"). אותו דוח תאריכים, עם מספר הסוכן: מה שהוא היה רואה בעצמו.
 * בקשה חופשית מגיעה עם השם כמו שנאמר: סוכן אחד מתאים — הדוח נפתח; כמה, או אף אחד — בוחרים מהרשימה, ולא דוח של מישהו אחר.
 * ברשימה כל הסוכנים: שדה הפעיל חזר כבוי אצל כולם, גם אצל מי שיש לו חשבוניות השנה (נבדק 5.11), ולכן הוא לא מסנן.
 */
function AgentSalesView({ search, go }: { search: HashSearch; go: Go }) {
  const today = israelYmd();
  const agents = useHash("agents", {});
  const list = agents.data?.agents ?? [];
  const [group, setGroup] = useState<DocGroup>(search.group ?? "invoices");
  const [from, setFrom] = useState(search.from ?? `${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(search.to ?? today);
  const [picked, setPicked] = useState("");
  const said = !search.agent && search.name ? matchAgents(search.name, list) : [];
  const running = search.agent ?? (said.length === 1 ? String(said[0]!.no) : "");
  const value = picked || running;
  const agent = list.find((a) => String(a.no) === running);
  const run = agent && search.group && search.from && search.to;
  const options = said.length > 1 ? said : list;
  return (
    <div className="grid gap-3">
      {/* כשהדוח כבר מוצג, מסמך אחר נפתח בלחיצה אחת: "דוח חשבוניות + דוח הזמנות" */}
      <GroupPicker group={group} onPick={(g) => (setGroup(g), run ? go({ v: "agentSales", agent: running, group: g, from: search.from, to: search.to }) : undefined)} />
      <PeriodPresets from={from} to={to} onPick={(f, t) => (setFrom(f), setTo(t))} />
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <DateField label="מתאריך" value={from} onChange={setFrom} />
        <DateField label="עד תאריך" value={to} onChange={setTo} />
        <label className="col-span-2 grid gap-1 text-xs text-muted">
          סוכן
          <select value={value} disabled={!list.length} onChange={(e) => setPicked(e.target.value)} className="h-11 min-w-0 max-w-full rounded-lg border border-line bg-card px-2 text-sm text-title">
            <option value="">{agents.waiting ? "טוען מחשבשבת…" : "בחרו סוכן"}</option>
            {options.map((a) => (
              <option key={a.no} value={a.no}>
                {a.name} · {a.no}
              </option>
            ))}
          </select>
        </label>
      </div>
      {agents.error ? <Failed error={agents.error} retry={agents.reload} /> : null}
      {search.name && !search.agent && list.length && said.length !== 1 ? (
        <p role="status" className="rounded-lg bg-hold px-3 py-2 text-sm font-semibold text-hold-ink">
          {said.length ? `יש כמה סוכנים בשם "${search.name}". בחרו אחד.` : `לא מצאתי סוכן בשם "${search.name}". בחרו מהרשימה.`}
        </p>
      ) : null}
      <button type="button" disabled={!value} onClick={() => go({ v: "agentSales", agent: value, group, from, to })} className="h-12 rounded-xl bg-action font-bold text-title disabled:opacity-50">
        הפק דוח
      </button>
      {run ? <ReportResult group={search.group!} from={search.from!} to={search.to!} accountKey="" go={go} onlyOpen={false} onShowAll={() => undefined} agent={agent} /> : null}
    </div>
  );
}

function ReportResult({ group, from, to, accountKey, go, onlyOpen, onShowAll, agent }: { group: DocGroup; from: string; to: string; accountKey: string; go: Go; onlyOpen: boolean; onShowAll: () => void; agent?: { no: number; name: string } }) {
  const ask = useHash("docs", { group, from, to, key: accountKey, ...(agent ? { agent: agent.no } : {}) });
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const [shown, setShown] = useState(REPORT_ROWS);
  useEffect(() => setShown(REPORT_ROWS), [group, from, to, accountKey, onlyOpen, agent?.no]);
  const money1 = group === "invoices" || group === "credits";
  return (
    <Loaded q={ask}>
      {(all) => {
        const d = onlyOpen ? { ...all, docs: all.docs.filter(isOpenDoc), qty: all.docs.filter(isOpenDoc).reduce((s, x) => s + x.qty, 0) } : all;
        const ties = agent ? agentTiesText(agentTies(d.docs, agent.no)) : "";
        return (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted">
            <span>
              {onlyOpen ? "פתוחות" : DOC_GROUPS[group].label}: <b className="text-title">{d.docs.length}</b>
            </span>
            {onlyOpen ? (
              <button type="button" onClick={onShowAll} className="font-semibold text-action-ink underline">
                הצגת הכל
              </button>
            ) : null}
            {money1 ? (
              <span>
                סה״כ לפני מע״מ: <b className="text-title">{sumsText(d.sums, "net")}</b>
              </span>
            ) : (
              <span>
                כמות: <b className="text-title">{qty(d.qty)}</b>
              </span>
            )}
            <span className="ms-auto">
              <PdfButtons pages={pages} name={`${DOC_GROUPS[group].label}-${agent ? `${agent.name}-` : ""}${from}-${to}`} prepare={sheets.prepare} />
            </span>
          </div>
          {ties ? <p className="text-xs text-muted">{group === "invoices" ? "חשבוניות בלבד, בלי זיכויים · " : ""}{ties}</p> : null}
          {d.capped ? (
            <p role="status" className="rounded-lg bg-hold px-3 py-2 text-sm font-semibold text-hold-ink">
              הדוח מוגבל למסמכים האחרונים, ולא הכל מוצג{onlyOpen ? ": ייתכן שיש עוד הזמנות פתוחות" : ""}. אפשר לצמצם את התאריכים.
            </p>
          ) : null}
          {d.docs.length ? <DocList docs={d.docs.slice(0, shown)} go={go} /> : <p className="p-4 text-center text-sm text-muted">{onlyOpen ? "אין הזמנות פתוחות בתאריכים האלה" : "אין מסמכים בתאריכים האלה"}</p>}
          {d.docs.length > shown ? (
            <div className="flex flex-wrap items-center justify-center gap-3 p-2 text-sm text-muted">
              <span>
                מוצגים {shown} מתוך {d.docs.length} (ההדפסה וה־PDF כוללים הכל)
              </span>
              <button type="button" onClick={() => setShown((n) => n + REPORT_ROWS)} className="h-10 rounded-lg border border-line bg-card px-3 font-semibold text-title">
                עוד {Math.min(REPORT_ROWS, d.docs.length - shown)}
              </button>
              <button type="button" onClick={() => setShown(d.docs.length)} className="h-10 rounded-lg border border-line bg-card px-3 font-semibold text-title">
                הכל
              </button>
            </div>
          ) : null}
          <div ref={pages} className="hidden">
            {sheets.on ? <Printable
              title={`${DOC_GROUPS[group].label} · ${fmtDate(from)}–${fmtDate(to)}`}
              sub={agent ? `סוכן: ${agent.name} · ${agent.no}${ties ? ` · ${ties}` : ""}` : accountKey ? `לקוח ${accountKey}` : "כל הלקוחות"}
              {...docSheet(d.docs, money1)}
            /> : null}
          </div>
        </div>
        );
      }}
    </Loaded>
  );
}

// ───────────── יתרות חוב ─────────────

function DebtsView({ go, all }: { go: Go; all: boolean }) {
  const ask = useHash("debts", {});
  const pages = useRef<HTMLDivElement>(null);
  const sheets = useSheets();
  const [onlyLate, setOnlyLate] = useState(true);
  return (
    <Loaded q={ask}>
      {(d) => {
        const rows = onlyLate ? d.rows.filter((r) => r.overdue > 0) : d.rows;
        // לא מחברים דולרים לשקלים
        const sums = sumByCurrency(rows.map((r) => ({ currency: r.currency, net: r.balance, total: r.overdue })));
        const total = sumsText(sums, "net");
        const late = sumsText(sums, "total");
        return (
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" className="size-4" checked={onlyLate} onChange={(e) => setOnlyLate(e.target.checked)} /> רק בפיגור
              </label>
              <span className="text-muted">
                יתרה <b className="text-title">{total}</b> · בפיגור <b className="text-hold-ink">{late}</b>
              </span>
              <span className="ms-auto">
                <PdfButtons pages={pages} name="יתרות-חוב" prepare={sheets.prepare} />
              </span>
            </div>
            {rows.map((r) => (
              <Row key={r.key} onClick={() => go({ v: "customer", key: r.key, tab: "debt" })}>
                <span className="flex min-w-0 items-center gap-2 font-semibold text-title">
                  <span className="truncate">{r.name}</span>
                  <span className="ms-auto shrink-0">
                    <Num>{money(r.balance, r.currency)}</Num>
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  {all && r.agentName ? <span>{r.agentName}</span> : null}
                  {r.terms ? <span>{r.terms}</span> : null}
                  {r.overdue > 0 ? (
                    <Pill tone="partial">
                      בפיגור {money(r.overdue, r.currency)} · {r.oldestDays} יום
                    </Pill>
                  ) : null}
                </span>
              </Row>
            ))}
            {!rows.length ? <p className="p-4 text-center text-sm text-muted">אין לקוחות {onlyLate ? "בפיגור" : "עם יתרה"}</p> : null}
            <div ref={pages} className="hidden">
              {sheets.on ? <Printable
                title={all ? "יתרות חוב — כל הלקוחות" : "יתרות חוב — הלקוחות שלי"}
                sub={onlyLate ? "רק בפיגור · לפי ההתאמות בחשבשבת" : "לפי ההתאמות בחשבשבת"}
                head={all ? ["לקוח", "סוכן", "תנאי תשלום", "יתרה", "בפיגור", "ימי פיגור"] : ["לקוח", "תנאי תשלום", "יתרה", "בפיגור", "ימי פיגור"]}
                rows={rows.map((r) => (all ? [r.name, r.agentName, r.terms, money(r.balance, r.currency), money(r.overdue, r.currency), String(r.oldestDays || "")] : [r.name, r.terms, money(r.balance, r.currency), money(r.overdue, r.currency), String(r.oldestDays || "")]))}
                foot={all ? [`${rows.length} לקוחות`, "", "", total, late, ""] : [`${rows.length} לקוחות`, "", total, late, ""]}
              /> : null}
            </div>
          </div>
        );
      }}
    </Loaded>
  );
}

// ───────────── PDF והדפסה ─────────────

const ROWS_PER_PAGE = 30;

/** כותרת המכתב כמו במכתב הצעת המחיר (quote-doc) — השם, הכתובת, האתר והמייל של המפעל (plant_profile) */
export function Letterhead() {
  const p = usePlantProfile();
  return (
    <div className="grid gap-0.5 text-center">
      <b className="text-[15px]">{p.nameHe}</b>
      <span className="border-y border-[#1f2328] py-0.5 text-[9px]">{docLine(p, "quote.address")}</span>
      <span className="text-[9px] text-[#667085]" dir="ltr">
        {quoteWebLine(p)}
      </span>
    </div>
  );
}

/** כמה פיקסלים נשארים לטבלה בדף לרוחב, כולל שורת הכותרת שלה, אחרי השוליים, הכותרת והתחתית: בדף הראשון גם נייר המכתבים */
const WIDE_ROOM = { first: 605, rest: 675 };
const WIDE_CELL = "border border-[#e9ecf1] px-1.5 py-1 text-right";

/** הדפים נבנים בתוך מיכל מוסתר, ושם אין גבהים: הטבלה נמדדת רגע אחד מחוץ למסך, באותו רוחב ובאותו גופן. טקסט נשבר במילים, ולכן ספירת תווים טעתה (דף שגלש על התחתית) */
function measureWide(head: string[], rows: string[][], foot: string[] | undefined, widths: number[]) {
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-100000px;top:0;width:${widths.reduce((n, w) => n + w, 0)}mm;visibility:hidden`;
  box.className = "text-[11px]";
  const table = document.createElement("table");
  table.className = "w-full table-fixed border-collapse";
  const colgroup = document.createElement("colgroup");
  for (const w of widths) colgroup.appendChild(document.createElement("col")).style.width = `${w}mm`;
  table.appendChild(colgroup);
  const addRow = (cells: string[]) => {
    const tr = table.insertRow();
    for (const c of cells) {
      const td = tr.insertCell();
      td.className = WIDE_CELL;
      td.style.cssText = "unicode-bidi:plaintext;overflow-wrap:anywhere";
      td.textContent = c;
    }
    return tr;
  };
  const headRow = addRow(head);
  const trs = rows.map(addRow);
  const footRow = foot ? addRow(foot) : null;
  box.appendChild(table);
  document.body.appendChild(box);
  const px = (tr: HTMLTableRowElement) => tr.getBoundingClientRect().height;
  const out = { head: px(headRow), rows: trs.map(px), foot: footRow ? px(footRow) : 0 };
  box.remove();
  return out;
}

/** טבלה בדפי A4 (30 שורות לדף), עם נייר המכתבים בדף הראשון. widths: דף לרוחב, בעמודות קבועות (במ״מ), וכמה שורות בדף לפי הגובה שלהן */
function Printable({ title, sub, head, rows, foot, widths }: { title: string; sub: string; head: string[]; rows: string[][]; foot?: string[]; widths?: number[] }) {
  const at = useMemo(() => new Date().toISOString(), []);
  const [split, setSplit] = useState<number[][] | null>(null);
  const measureKey = widths ? JSON.stringify([rows, foot]) : "";
  // בתוך flushSync של prepare: כשההדפסה וה־PDF מגיעים לדפים, הם כבר מחולקים
  useLayoutEffect(() => {
    if (!widths) return;
    const m = measureWide(head, rows, foot, widths);
    setSplit(sheetPages(m.rows, WIDE_ROOM.first - m.head, WIDE_ROOM.rest - m.head, m.foot));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureKey]);
  const chunks: string[][][] = [];
  if (widths) for (const page of split ?? [rows.map((_, i) => i)]) chunks.push(page.flatMap((i) => (rows[i] ? [rows[i]] : [])));
  else for (let i = 0; i < Math.max(1, rows.length); i += ROWS_PER_PAGE) chunks.push(rows.slice(i, i + ROWS_PER_PAGE));
  const cell = widths ? WIDE_CELL : "border border-[#e9ecf1] p-1";
  return (
    <>
      {chunks.map((chunk, p) => (
        <div
          key={p}
          className={`hash-sheet relative mx-auto mb-3 grid w-full content-start gap-2 overflow-hidden bg-white p-[8mm] text-[11px] text-[#1d2433] shadow-md ${widths ? "hash-sheet-wide max-w-[297mm]" : "max-w-[210mm]"}`}
          style={{ aspectRatio: widths ? "297 / 210" : "210 / 297" }}
        >
          {p === 0 ? <Letterhead /> : null}
          <div className="flex items-end justify-between border-b-2 border-[#d9ad4b] pb-1">
            <b className="text-[15px]">{title}</b>
            <span className="text-[#667085]">{sub}</span>
          </div>
          <table className={`w-full border-collapse ${widths ? "table-fixed" : ""}`}>
            {widths ? (
              <colgroup>
                {widths.map((w, i) => (
                  <col key={i} style={{ width: `${w}mm` }} />
                ))}
              </colgroup>
            ) : null}
            <thead>
              <tr className="bg-[#f1f3f7] text-[#667085]">
                {head.map((h) => (
                  <th key={h} className={`${cell} font-semibold ${widths ? "" : "text-start"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {chunk.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className={cell} style={{ unicodeBidi: "plaintext", ...(widths ? { overflowWrap: "anywhere" as const } : {}) }}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
              {foot && p === chunks.length - 1 ? (
                <tr className="bg-[#f1f3f7] font-bold">
                  {foot.map((c, j) => (
                    <td key={j} className={cell}>
                      {c}
                    </td>
                  ))}
                </tr>
              ) : null}
            </tbody>
          </table>
          <div className="absolute inset-x-[8mm] bottom-[6mm] flex justify-between border-t border-[#e9ecf1] pt-1 text-[10px] text-[#667085]">
            <span>הופק מ־GOLD FLOW · נתוני חשבשבת מ־{fmtDateTime(at)}</span>
            <span>
              עמוד {p + 1}/{chunks.length}
            </span>
          </div>
        </div>
      ))}
    </>
  );
}

/** כמה שורות דוח נבנות מיד. דוח של 1,500 מסמכים בנה הכל ועוד דפי הדפסה: 25,000 אלמנטים וכארבע שניות המתנה אחרי שהנתונים כבר הגיעו */
const REPORT_ROWS = 200;

/** דפי ההדפסה נבנים רק כשמבקשים הדפסה או PDF */
function useSheets() {
  const [on, setOn] = useState(false);
  return { on, prepare: () => flushSync(() => setOn(true)) };
}

function PdfButtons({ pages, name, prepare, landscape }: { pages: RefObject<HTMLDivElement | null>; name: string; prepare?: () => void; landscape?: boolean }) {
  const [busy, setBusy] = useState(false);
  async function pdf() {
    if (!pages.current) return;
    setBusy(true);
    // לתת לכפתור להראות "מכין…" לפני בניית הדפים
    await new Promise((r) => window.setTimeout(r, 30));
    prepare?.();
    try {
      const bytes = landscape ? jpegsToPdf(await sheetsToJpeg(pages.current, ".hash-sheet", 150, 297), { landscape: true }) : jpegsToPdf(await sheetsToJpeg(pages.current, ".hash-sheet"));
      const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${name.replace(/[\\/:*?"<>|]+/g, "-")}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "ה־PDF לא נוצר", "error");
    } finally {
      setBusy(false);
    }
  }
  function print() {
    if (!pages.current) return;
    prepare?.();
    // מדפיסים רק את הדפים: עותק שלהם בשורש הדף, ו־CSS ההדפסה מסתיר את כל השאר (styles.css .hash-print)
    const copy = document.createElement("div");
    copy.className = "hash-print";
    copy.innerHTML = Array.from(pages.current.querySelectorAll(".hash-sheet"))
      .map((n) => n.outerHTML)
      .join("");
    copy.querySelectorAll("[data-noprint]").forEach((n) => n.remove());
    document.body.appendChild(copy);
    document.body.classList.add("hash-printing");
    const done = () => {
      document.body.classList.remove("hash-printing");
      copy.remove();
      window.removeEventListener("afterprint", done);
    };
    window.addEventListener("afterprint", done);
    window.setTimeout(printAfterPaint, 50);
  }
  return (
    <span className="inline-flex gap-1.5">
      <button type="button" onClick={print} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold">
        <Printer className="size-4" /> הדפסה
      </button>
      <button type="button" disabled={busy} onClick={() => void pdf()} className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-action px-3 text-sm font-bold text-title disabled:opacity-60">
        <FileDown className="size-4" /> {busy ? "מכין…" : "PDF"}
      </button>
    </span>
  );
}

// ───────────── הזמנה חוזרת ─────────────

type Selection = {
  ids: Map<number, string>;
  account: string;
  accountName: string;
  has: (id: number) => boolean;
  toggle: (id: number, accountKey: string, accountName: string, label: string) => void;
  clear: () => void;
};

/** שורות שסומנו להזמנה חוזרת — של לקוח אחד בלבד (שורה של לקוח אחר נעולה) */
function useSelection(): Selection {
  const [ids, setIds] = useState<Map<number, string>>(new Map());
  const [account, setAccount] = useState("");
  const [accountName, setAccountName] = useState("");
  return {
    ids,
    account,
    accountName,
    has: (id) => ids.has(id),
    toggle: (id, key, name, label) => {
      const next = new Map(ids);
      if (next.has(id)) next.delete(id);
      else next.set(id, label);
      setIds(next);
      setAccount(next.size ? key : "");
      setAccountName(next.size ? name : "");
    },
    clear: () => {
      setIds(new Map());
      setAccount("");
      setAccountName("");
    },
  };
}

function RepeatBar({ sel, info }: { sel: Selection; info: HashInfo | null }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<"" | "open" | "send">("");
  const slow = useSlow(Boolean(busy), 6000);
  const [note, setNote] = useState("");
  if (!sel.ids.size) return null;
  async function run(mode: "open" | "send") {
    setBusy(mode);
    // הריצה הראשונה ממשיכה בשרת: לשלוח שוב בטוח, אותה בקשה תוך 5 דקות לא נפתחת פעמיים
    const res = await hashRepeat({ data: { ids: [...sel.ids.keys()], mode, note } }).catch(() => ({ ok: false as const, error: "הקשר לאתר נותק. אפשר לשלוח שוב: הזמנה שכבר נקלטה לא תיפתח פעמיים" }));
    setBusy("");
    if (!res.ok) return showToast(res.error, "error");
    sel.clear();
    setNote("");
    if (mode === "open") {
      void navigate({ to: "/order", search: { draft: res.data.draftId } as never });
    } else {
      showToast(`נשלח לאדמיניסטרציה: הזמנה חוזרת ל${res.data.customer} (${res.data.lines} שורות) מחכה בטיוטות`);
    }
  }
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-header p-3 text-card" style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}>
      <div className="mx-auto grid max-w-3xl gap-2">
        <div className="flex items-center gap-2 text-sm">
          <ShoppingCart className="size-4" />
          <b>הזמנה חוזרת</b>
          <span className="truncate opacity-80">
            {sel.accountName} · {sel.ids.size} שורות
          </span>
          <button type="button" onClick={sel.clear} className="ms-auto text-xs underline opacity-80">
            ביטול
          </button>
        </div>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="הערה (לא חובה)" aria-label="הערה להזמנה החוזרת" className="h-10 rounded-lg border-0 bg-card/10 px-3 text-sm text-card placeholder:text-card/60" />
        <div className="flex gap-2">
          {info?.canOpenOrder ? (
            <button type="button" disabled={Boolean(busy)} onClick={() => void run("open")} className="h-11 flex-1 rounded-lg bg-action font-bold text-title disabled:opacity-60">
              {busy === "open" ? "פותח…" : "פתיחת הזמנה ←"}
            </button>
          ) : null}
          <button type="button" disabled={Boolean(busy)} onClick={() => void run("send")} className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-card/30 font-semibold disabled:opacity-60">
            <Send className="size-4" /> {busy === "send" ? "שולח…" : "שליחה לאדמיניסטרציה"}
          </button>
        </div>
        {slow ? (
          <p className="text-xs opacity-80" role="status">
            {WAKING}
          </p>
        ) : null}
      </div>
    </div>
  );
}
