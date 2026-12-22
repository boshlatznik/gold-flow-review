/**
 * תעודות משלוח: מסך העבודה.
 *
 * שתי לשוניות:
 *   • תעודות: חיפוש וסינון (נשמרים בכתובת, אפשר לשתף ולחזור אחורה), מיון, עימוד, פעולות מרובות,
 *     ומגירת פירוט לכל תעודה: שורות מול הזמנה, השפעה על המלאי, היסטוריה, הערת פנים, ביטול.
 *   • ממתינות למשלוח: מה שהגיע למחסן ועוד לא יצא בתעודה. כאן מפיקים תעודה חדשה (הזרימה הקיימת).
 *
 * הדפסה ומסמך מלא: ship.$id. הדפסת כמה תעודות יחד: ship.print.
 */
import { createFileRoute, Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { BLANK_PLACE, PackFields, ShipPlaceFields, type PackEdit, type PlaceValue } from "@/components/delivery-details";
import { customerSites, extSummary, setSupplyMode, stockCounts, supplierPending, type CustomerSites, type SupplierPending } from "@/lib/mes/api";
import { inNoted, inReady } from "@/lib/mes/rules/supply-mode";
import { showToast } from "@/components/toast";
import { Camera, ChevronDown, ChevronUp, Download, FileText, FileUp, Mail, MessageCircle, Plus, Printer, ScanLine, Search, X, XCircle } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CancelDialog } from "@/components/delivery-cancel";
import { HashExportPanel } from "@/components/hash-export-panel";
import { StockPanel } from "@/components/stock-panel";
import { NoteMail } from "@/components/note-mail";
import { NotesMailDialog } from "@/components/notes-mail";
import { WaSignSendDialog } from "@/components/wa-sign-send";
import { SignedNoteDialog } from "@/components/signed-note";
import { BarButton, DataTable, Note, Shell, SuggestInput, TextInput, useProfile } from "@/components/mes-ui";
import { hasRole } from "@/lib/mes/rules/roles";
import {
  createDelivery,
  deliveryFacets,
  exportDeliveries,
  getDeliveryDesk,
  listCustomers,
  listShipCandidates,
  orderPallets,
  searchDeliveries,
  setDeliveryNote,
  type DeliveryDesk,
  type DeliveryRow,
  type DeliverySearch,
  type OrderPallet,
  type ShipCandidate,
} from "@/lib/mes/api";
import { heNum, type CustomerCard } from "@/lib/mes/catalog";
import { docLabel, heDate, heDateTime, heDay, NOTE_VIEWS, VIEW_HINT, VIEW_LABEL, VIEW_TONE, type NoteView } from "@/lib/mes/rules/delivery-status";
import { csvFileName, deliveriesCsv } from "@/lib/mes/rules/csv";
import { DocDateEditor, DocDatePicker } from "@/components/delivery-date";
import { DueText } from "@/components/due-date-dialog";
import { PriceMissingChip } from "@/components/price-missing";
import { usePhone } from "@/lib/use-phone";
import { useT } from "@/lib/i18n";
import { ExtSectionPanel } from "@/components/ext-section";
import { asOptions, CITIES, SHIP_NOTES } from "@/lib/mes/suggest";
import { addressOneLine, noteName, packedLine, packTotals, shipInfoLine, type DeliveryLang } from "@/lib/mes/rules/delivery-pack";
import { customerLang } from "@/lib/mes/rules/doc-lang";
import { startPolling } from "@/lib/poll";
import { DateInput } from "@/components/date-input";

// קליטת תעודות חתומות מ־PDF (הבעלים 7.12): נטען רק בפתיחת החלון — pdf.js ו־pdf-lib לא נכנסים למסך עצמו
const SignedPdfImport = lazy(() => import("@/components/signed-pdf-import").then((m) => ({ default: m.SignedPdfImport })));

/* ───────────── חיפוש בכתובת ───────────── */

type ShipSearch = {
  view: "" | "new" | "hash" | "stock" | "ext";
  q: string;
  from: string;
  to: string;
  status: string;
  customer: string;
  item: string;
  order: string;
  user: string;
  over: "" | "1";
  min: string;
  max: string;
  sort: "" | "no" | "customer" | "status";
  dir: "" | "asc" | "desc";
  page: number;
  doc: string;
  /** בעלים 11.11: ריק = לא חתומות (הרשימה הרגילה), archive = ארכיון חתומות, all = הכל */
  signed: "" | "archive" | "all";
};

const text = (v: unknown, max = 120) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");

export const Route = createFileRoute("/_app/ship")({
  validateSearch: (s: Record<string, unknown>): Partial<ShipSearch> =>
    compact({
    view: s.view === "new" ? "new" : s.view === "hash" ? "hash" : s.view === "stock" ? "stock" : s.view === "ext" ? "ext" : "",
    q: text(s.q, 80),
    from: /^\d{4}-\d{2}-\d{2}$/.test(text(s.from)) ? text(s.from) : "",
    to: /^\d{4}-\d{2}-\d{2}$/.test(text(s.to)) ? text(s.to) : "",
    status: text(s.status, 60),
    customer: text(s.customer),
    item: text(s.item, 80),
    order: text(s.order, 80),
    user: text(s.user),
    over: s.over === "1" || s.over === 1 ? "1" : "",
    min: /^\d+$/.test(text(s.min)) ? text(s.min) : "",
    max: /^\d+$/.test(text(s.max)) ? text(s.max) : "",
    sort: s.sort === "no" || s.sort === "customer" || s.sort === "status" ? s.sort : "",
    dir: s.dir === "asc" || s.dir === "desc" ? s.dir : "",
    page: Math.max(1, Math.floor(Number(s.page) || 1)),
    doc: text(s.doc, 80),
    signed: s.signed === "archive" ? "archive" : s.signed === "all" ? "all" : "",
  }),
  component: ShipPage,
});

const EMPTY: ShipSearch = {
  view: "",
  q: "",
  from: "",
  to: "",
  status: "",
  customer: "",
  item: "",
  order: "",
  user: "",
  over: "",
  min: "",
  max: "",
  sort: "",
  dir: "",
  page: 1,
  doc: "",
  signed: "",
};

/** רק מה שלא ריק נכנס לכתובת, כדי שקישור משותף יהיה קצר וקריא */
function compact(s: ShipSearch): Partial<ShipSearch> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "page" ? v !== 1 : v !== "") out[k] = v;
  }
  return out as Partial<ShipSearch>;
}

function filtersOf(s: ShipSearch) {
  return {
    q: s.q,
    from: s.from,
    to: s.to,
    status: s.status,
    customer: s.customer,
    item: s.item,
    order: s.order,
    user: s.user,
    over: s.over,
    minQty: s.min,
    maxQty: s.max,
    sort: s.sort || "date",
    dir: s.dir || (s.sort === "customer" || s.sort === "status" ? "asc" : "desc"),
    page: s.page,
    signed: s.signed === "archive" ? ("yes" as const) : s.signed === "all" ? ("" as const) : ("no" as const),
  };
}

function ShipPage() {
  const onDocument = useRouterState({ select: (state) => /^\/ship\/.+/.test(state.location.pathname) });
  if (onDocument) return <Outlet />;
  return <ShipDesk />;
}

/* ───────────── המסך ───────────── */

/** תעודות שספק חיצוני סרק ושלח, ומחכות לאישור (בעלים 10.11). באישור — מקור + העתק יוצאים במדפסת של הספק */
function SupplierWaiting() {
  const [rows, setRows] = useState<SupplierPending[]>([]);
  useEffect(() => {
    let live = true;
    // startPolling: רק כשהלשונית מוצגת, וטעינה מיד כשחוזרים אליה (מפרט 03a)
    const stop = startPolling(() => void supplierPending().then((res) => live && res.ok && setRows(res.data)), 60_000);
    return () => {
      live = false;
      stop();
    };
  }, []);
  if (!rows.length) return null;
  return (
    <section className="rounded-xl border-2 border-action bg-card p-3" aria-label="ממתינות לאישור מספקים">
      <h2 className="mb-2 font-bold">ממתינות לאישור מספקים · {rows.length}</h2>
      <ul className="grid gap-2">
        {rows.map((r) => (
          <li key={r.deliveryId}>
            <Link to="/ship/$id" params={{ id: r.deliveryId }} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 hover:bg-paper">
              <span className="font-semibold">
                {r.partner} · {r.customer} · <bdi dir="ltr">{r.docNo}</bdi>
              </span>
              <span className={`text-sm ${r.late ? "font-bold text-[#b42318]" : "text-muted"}`}>
                {r.pallets} משטחים · נשלחה {heDateTime(r.sentAt)}
                {r.late ? " · מחכה יותר מחצי שעה" : ""}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ShipDesk() {
  const { t } = useT();
  const search: ShipSearch = { ...EMPTY, ...Route.useSearch() };
  const navigate = useNavigate();
  const [candidates, setCandidates] = useState<ShipCandidate[]>([]);

  const go = useCallback(
    (patch: Partial<ShipSearch>, replace = false) => {
      void navigate({
        to: "/ship",
        search: (prev: ShipSearch) => compact({ ...EMPTY, ...prev, page: 1, ...patch }) as ShipSearch,
        replace,
      } as never);
    },
    [navigate],
  );

  const loadCandidates = useCallback(() => {
    void listShipCandidates().then((res) => {
      if (res.ok) setCandidates(res.data);
    });
  }, []);
  useEffect(loadCandidates, [loadCandidates]);
  // מחסן סופרמרקט: מספר לקוח+מק״ט (ותג להצעות ממתינות) ללשונית. מנהל בלבד; למי שאין לו הרשאה אין לשונית
  const [stockN, setStockN] = useState<{ rows: number; suggestions: number; hashOn: boolean } | null>(null);
  const loadStockCounts = useCallback(() => {
    void stockCounts().then((res) => setStockN(res.ok ? res.data : null));
  }, []);
  useEffect(loadStockCounts, [loadStockCounts]);

  // ממתינות למשלוח = הופקה ∪ לא הופקה (שורות). מחסן סופרמרקט נספר בנפרד ולא כאן (rules/supply-mode.ts)
  const waiting = candidates.filter((c) => c.bucket !== "stock").length;
  // ספק חיצוני (בעלים 23.11): הלשונית מופיעה רק במפעל שיש בו שלב כזה
  const [ext, setExt] = useState({ enabled: false, pending: 0, routed: 0 });
  const loadExt = useCallback(() => {
    void extSummary().then((res) => res.ok && setExt(res.data));
  }, []);
  useEffect(loadExt, [loadExt]);
  // אדמיניסטרציה והבעלים (גם בשרת: api/signed-import requireRole admin)
  const profile = useProfile();
  const canImport = hasRole(profile, "admin");
  const [importing, setImporting] = useState(false);
  const [importRun, setImportRun] = useState(0);

  return (
    <Shell
      title="תעודות משלוח"
      backTo="/floor"
      hint="כאן מוצאים כל תעודה: חיפוש לפי מספר, לקוח, מק״ט, הזמנה או פקע. לחיצה על שורה פותחת את הפירוט. ביטול מחזיר את הכמות למחסן ונשמר בלוג. בלשונית 'ממתינות למשלוח' מפיקים תעודה חדשה."
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* הלשוניות, סריקת משטחים ותעודה חדשה — שלושתם בגובה 44 (בעלים 25.10: "כל דבר בגובה שונה"): 36 + ריפוד 3 + מסגרת 1 */}
          <nav className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-line bg-card p-[3px]" aria-label="תצוגה">
            <TabButton active={search.view === ""} onClick={() => go({ view: "", doc: "" })}>
              תעודות
            </TabButton>
            <TabButton active={search.view === "new"} onClick={() => go({ view: "new", doc: "" })}>
              ממתינות למשלוח
              {waiting ? <span className="rounded-full bg-setup px-2 text-xs text-ink">{waiting}</span> : null}
            </TabButton>
            {stockN ? (
              <TabButton active={search.view === "stock"} onClick={() => go({ view: "stock", doc: "" })}>
                {t("stock.tab")}
                <span className="rounded-full bg-paper px-2 text-xs text-ink">{stockN.rows}</span>
                {stockN.suggestions ? <span className="rounded-full bg-setup px-2 text-xs text-ink" title={t("stock.suggestions", { n: stockN.suggestions })}>+{stockN.suggestions}</span> : null}
              </TabButton>
            ) : null}
            {/* ספק חיצוני (בעלים 23.11): עבודות בשלב outsource — מנתבים לספק או למפעל */}
            {ext.enabled ? (
              <TabButton active={search.view === "ext"} onClick={() => go({ view: "ext", doc: "" })}>
                {t("ext.tab")}
                {ext.pending ? <span className="rounded-full bg-setup px-2 text-xs text-ink">{ext.pending}</span> : null}
              </TabButton>
            ) : null}
            {/* תעודות לחשבשבת (בעלים 29.10.2026): קובץ אחד לכמה תעודות, וסימון מה שכבר נשלח */}
            {/* מפעל שלא עובד עם חשבשבת (ליבה בלבד, הבעלים 9.12.2026) — בלי הלשונית; הכתובת עצמה נשארת */}
            {stockN?.hashOn || search.view === "hash" ? (
              <TabButton active={search.view === "hash"} onClick={() => go({ view: "hash", doc: "" })}>
                חשבשבת
              </TabButton>
            ) : null}
          </nav>
          {/* סריקת משטחים במחסן (משתמש, 19.10.2026): מהטלפון — כל סריקה לטיוטה של ההזמנה שלה (בעלים 9.11) */}
          <Link to="/ship-scan" className="inline-flex h-11 items-center gap-2 rounded-lg bg-header px-4 font-semibold text-card">
            <ScanLine className="size-4" aria-hidden />
            סריקת משטחים
          </Link>
          {canImport ? (
            <BarButton tone="ghost" onClick={() => setImporting(true)}>
              <FileUp className="size-4" />
              {t("sip.button")}
            </BarButton>
          ) : null}
          {search.view === "" ? (
            // הפקת תעודה — גם מהטלפון: המחסנאי בשטח (משתמש, 19.10)
            <BarButton onClick={() => go({ view: "new", doc: "" })}>
              <Plus className="size-4" />
              הפקת תעודה חדשה
            </BarButton>
          ) : null}
        </div>
        <SupplierWaiting />
        {search.view === "new" ? (
          <NewDeliveryPanel candidates={candidates} reload={loadCandidates} />
        ) : search.view === "stock" ? (
          <StockPanel
            onChanged={() => {
              loadCandidates();
              loadStockCounts();
            }}
          />
        ) : search.view === "ext" ? (
          <ExtSectionPanel onChanged={loadExt} />
        ) : search.view === "hash" ? (
          <HashExportPanel />
        ) : (
          <DeliveriesList key={importRun} search={search} go={go} onChanged={loadCandidates} />
        )}
      </div>
      {importing ? (
        <Suspense fallback={null}>
          <SignedPdfImport onClose={() => setImporting(false)} onDone={() => setImportRun((n) => n + 1)} />
        </Suspense>
      ) : null}
    </Shell>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-4 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-action ${
        active ? "bg-header text-card" : "text-ink hover:bg-paper"
      }`}
    >
      {children}
    </button>
  );
}

/** המצב שמוצג (rules/delivery-status noteView). טיוטה שבוטלה לפני הנפקה: "טיוטה מבוטלת" (בעלים 16.11) */
function StatusTag({ status, cancelledDraft = false }: { status: NoteView; cancelledDraft?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ${cancelledDraft ? VIEW_TONE.cancelled : VIEW_TONE[status]}`} title={VIEW_HINT[status]}>
      {status === "cancelled" || cancelledDraft ? <XCircle className="size-3.5" aria-hidden /> : null}
      {cancelledDraft ? "טיוטה מבוטלת" : VIEW_LABEL[status]}
    </span>
  );
}

/* ───────────── רשימת התעודות ───────────── */

function DeliveriesList({ search, go, onChanged }: { search: ShipSearch; go: (patch: Partial<ShipSearch>, replace?: boolean) => void; onChanged: () => void }) {
  const navigate = useNavigate();
  const [data, setData] = useState<DeliverySearch | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [facets, setFacets] = useState<{ customers: string[]; users: string[] }>({ customers: [], users: [] });
  const [selected, setSelected] = useState<Record<string, DeliveryRow>>({});
  const [cancelIds, setCancelIds] = useState<string[] | null>(null);
  const [mailIds, setMailIds] = useState<string[] | null>(null);
  // חתימה בוואטסאפ (הבעלים 2.12): שליחה לחתימה לתעודות שסומנו
  const [waIds, setWaIds] = useState<string[] | null>(null);
  const { t: tr } = useT();
  // קליטת תעודה חתומה (מהכרטיס או מהמגירה)
  const [podFor, setPodFor] = useState<{ id: string; label: string; customer: string } | null>(null);
  const [more, setMore] = useState(Boolean(search.item || search.order || search.user || search.min || search.max || search.over));
  const [exporting, setExporting] = useState(false);
  const [q, setQ] = useState(search.q);
  const openOnSingle = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const filters = useMemo(() => filtersOf(search), [search]);
  const key = JSON.stringify(filters);

  const load = useCallback(() => {
    setLoading(true);
    void searchDeliveries({ data: filters }).then((res) => {
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError("");
      setData(res.data);
      // סריקת ברקוד / הקלדת מספר מלא + Enter: אם יש תעודה אחת בדיוק, נפתחת מיד
      if (openOnSingle.current) {
        openOnSingle.current = false;
        const typed = filters.q.trim();
        const exact = res.data.rows.find((r) => r.docNo === typed || docLabel(r.docNo) === typed);
        const only = res.data.rows.length === 1 ? res.data.rows[0] : undefined;
        const hit = exact ?? only;
        if (hit) go({ doc: hit.id }, true);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(load, [load]);
  useEffect(() => setQ(search.q), [search.q]);
  useEffect(() => {
    void deliveryFacets().then((res) => {
      if (res.ok) setFacets(res.data);
    });
  }, []);

  // "/" מקפיץ לחיפוש, כמו במערכות תפעוליות
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key === "/" && !/input|textarea|select/i.test(target?.tagName ?? "")) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function runSearch() {
    openOnSingle.current = Boolean(q.trim());
    if (q === search.q) load();
    else go({ q: q.trim(), doc: "" });
  }

  const statuses = search.status ? (search.status.split(",") as NoteView[]) : [];
  const toggleStatus = (st: NoteView) => {
    const next = statuses.includes(st) ? statuses.filter((x) => x !== st) : [...statuses, st];
    go({ status: next.join(","), doc: "" });
  };

  const chips: { label: string; value?: string; clear: Partial<ShipSearch> }[] = [];
  if (search.q) chips.push({ label: "חיפוש", value: search.q, clear: { q: "" } });
  if (search.from || search.to)
    chips.push({ label: `תאריך: ${search.from ? heDate(search.from) : "…"} – ${search.to ? heDate(search.to) : "…"}`, clear: { from: "", to: "" } });
  for (const st of statuses) chips.push({ label: `סטטוס: ${VIEW_LABEL[st] ?? st}`, clear: { status: statuses.filter((x) => x !== st).join(",") } });
  if (search.customer) chips.push({ label: `לקוח: ${search.customer}`, clear: { customer: "" } });
  if (search.item) chips.push({ label: "מק״ט/פריט", value: search.item, clear: { item: "" } });
  if (search.order) chips.push({ label: "הזמנה/פקע", value: search.order, clear: { order: "" } });
  if (search.user) chips.push({ label: `הפיק: ${search.user}`, clear: { user: "" } });
  if (search.min || search.max) chips.push({ label: `כמות: ${search.min || "0"}–${search.max || "∞"}`, clear: { min: "", max: "" } });
  if (search.over) chips.push({ label: "רק עם חריגה מההזמנה", clear: { over: "" } });
  const filtered = chips.length > 0;
  const clearAll = () => {
    setQ("");
    go({ ...EMPTY, sort: search.sort, dir: search.dir });
  };

  const rows = data?.rows ?? [];
  const pickedRows = Object.values(selected);
  const allOnPage = rows.length > 0 && rows.every((r) => selected[r.id]);

  function togglePick(row: DeliveryRow) {
    setSelected((cur) => {
      const next = { ...cur };
      if (next[row.id]) delete next[row.id];
      else next[row.id] = row;
      return next;
    });
  }
  function togglePage() {
    setSelected((cur) => {
      const next = { ...cur };
      if (allOnPage) for (const r of rows) delete next[r.id];
      else for (const r of rows) next[r.id] = r;
      return next;
    });
  }

  async function doExport() {
    setExporting(true);
    const res = await exportDeliveries({ data: filters });
    setExporting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data.length === 0) {
      setInfo("אין שורות לייצוא לפי המסננים");
      return;
    }
    const csv = deliveriesCsv(res.data);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = csvFileName("תעודות-משלוח");
    link.click();
    URL.revokeObjectURL(url);
    setInfo(`יוצאו ${res.data.length.toLocaleString("he-IL")} שורות`);
  }

  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? 50;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (search.page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, search.page * pageSize);

  const cancelBlockOf = (r: DeliveryRow) =>
    r.status === "cancelled"
      ? "התעודה כבר מבוטלת"
      : r.status === "shipped"
        ? "נשלחה ונחתמה — החזרה נרשמת בתעודה חדשה"
        : r.hasPod
          ? "כבר נקלטה תעודה חתומה מהלקוח"
          : "";
  const bulkBlocked = pickedRows.filter((r) => cancelBlockOf(r));

  return (
    <section className="grid gap-3">
      {/* חיפוש */}
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-action"
          onSubmit={(e) => {
            e.preventDefault();
            runSearch();
          }}
        >
          <Search className="size-5 shrink-0 text-muted" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="חיפוש: תעודה, לקוח, מק״ט, הזמנה…"
            title="מספר תעודה, לקוח, מק״ט, תיאור, הזמנה, פקע, או סריקת ברקוד"
            dir="auto"
            aria-label="חיפוש תעודות לפי מספר, לקוח, מק״ט, תיאור, הזמנה, פקע או ברקוד"
            // 42 + מסגרת = 44, כמו כפתור הייצוא שלידו
            className="h-[42px] min-w-0 flex-1 bg-transparent text-right text-base outline-none placeholder:text-right"
          />
          {q ? (
            <button type="button" aria-label="ניקוי החיפוש" className="grid size-9 place-items-center rounded-lg hover:bg-paper" onClick={() => { setQ(""); go({ q: "" }); }}>
              <X className="size-4" />
            </button>
          ) : null}
          <button type="submit" className="hidden h-9 rounded-lg bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep sm:block">
            חיפוש
          </button>
        </form>
        <span className="max-md:hidden">
          <BarButton tone="ghost" disabled={exporting || !total} onClick={() => void doExport()}>
            <Download className="size-4" />
            {exporting ? "מייצא…" : "ייצוא ל־Excel"}
          </BarButton>
        </span>
      </div>

      {/* מסננים */}
      <div className="grid gap-2 rounded-xl border border-line bg-card p-3">
        {/* חתומות (בעלים 11.11): תעודה שנקלטה חתומה מהלקוח יוצאת מהרשימה הרגילה לארכיון החתומות */}
        <div className="flex flex-wrap gap-1" role="group" aria-label="חתימת לקוח">
          {(
            [
              ["", "לא חתומות", data?.signedCounts.no],
              ["archive", "ארכיון חתומות", data?.signedCounts.yes],
              ["all", "הכל", data?.signedCounts.all],
            ] as const
          ).map(([value, label, n]) => {
            const on = search.signed === value;
            return (
              <button
                key={value || "no"}
                type="button"
                aria-pressed={on}
                onClick={() => go({ signed: value, doc: "", page: 1 })}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-action ${
                  on ? "border-ink bg-ink font-semibold text-card" : "border-line hover:bg-paper"
                }`}
              >
                {label}
                <span className={`text-xs ${on ? "text-card/80" : "text-muted"}`}>{n === undefined ? "" : heNum(n)}</span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-wrap gap-1" role="group" aria-label="סטטוס">
            {NOTE_VIEWS.map((st) => {
              const on = statuses.includes(st);
              return (
                <button
                  key={st}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleStatus(st)}
                  className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-action ${
                    on ? "border-action bg-action/10 font-semibold" : "border-line hover:bg-paper"
                  }`}
                >
                  <span className={`size-2.5 rounded-full ${VIEW_TONE[st].split(" ")[0]} ring-1 ring-ink/20`} aria-hidden />
                  {VIEW_LABEL[st]}
                  <span className="text-xs text-muted">{data ? heNum(data.counts[st] ?? 0) : ""}</span>
                </button>
              );
            })}
          </div>
          <label className="grid gap-0.5 text-xs text-muted">
            מתאריך
            <DateInput value={search.from} max={search.to || undefined} onChange={(e) => go({ from: e.target.value, doc: "" })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm text-ink" />
          </label>
          <label className="grid gap-0.5 text-xs text-muted">
            עד תאריך
            <DateInput value={search.to} min={search.from || undefined} onChange={(e) => go({ to: e.target.value, doc: "" })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm text-ink" />
          </label>
          <label className="grid min-w-40 flex-1 gap-0.5 text-xs text-muted sm:flex-none">
            לקוח
            <select value={search.customer} onChange={(e) => go({ customer: e.target.value, doc: "" })} className="h-10 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm text-ink">
              <option value="">כל הלקוחות</option>
              {facets.customers.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="inline-flex h-10 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-action-ink hover:bg-paper">
            {more ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            עוד מסננים
          </button>
        </div>
        {more ? (
          <div className="flex flex-wrap items-end gap-2 border-t border-line pt-2">
            <TextFilter label="מק״ט / פריט" value={search.item} onApply={(v) => go({ item: v, doc: "" })} />
            <TextFilter label="הזמנה / פקע" value={search.order} onApply={(v) => go({ order: v, doc: "" })} dir="ltr" />
            <label className="grid gap-0.5 text-xs text-muted">
              הפיק
              <select value={search.user} onChange={(e) => go({ user: e.target.value, doc: "" })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm text-ink">
                <option value="">כל המשתמשים</option>
                {facets.users.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </label>
            <TextFilter label="כמות מ־" value={search.min} onApply={(v) => go({ min: v.replace(/\D/g, ""), doc: "" })} narrow numeric />
            <TextFilter label="עד" value={search.max} onApply={(v) => go({ max: v.replace(/\D/g, ""), doc: "" })} narrow numeric />
            <label className="inline-flex h-10 items-center gap-2 rounded-lg border border-line px-3 text-sm">
              <input type="checkbox" className="size-4" checked={search.over === "1"} onChange={(e) => go({ over: e.target.checked ? "1" : "", doc: "" })} />
              סופק יותר מההזמנה
            </label>
          </div>
        ) : null}
        {filtered ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => (
              <button
                key={chip.label + (chip.value ?? "")}
                type="button"
                onClick={() => {
                  if ("q" in chip.clear) setQ("");
                  go({ ...chip.clear, doc: "" });
                }}
                className="inline-flex items-center gap-1 rounded-full bg-wait px-3 py-1 text-xs hover:bg-line"
                aria-label={`הסרת מסנן ${chip.label}${chip.value ? ` ${chip.value}` : ""}`}
              >
                {chip.label}
                {chip.value ? (
                  <>
                    :{" "}
                    <bdi dir="auto">{chip.value}</bdi>
                  </>
                ) : null}
                <X className="size-3" aria-hidden />
              </button>
            ))}
            <button type="button" onClick={clearAll} className="px-2 text-xs font-semibold text-action-ink hover:underline">
              ניקוי הכל
            </button>
          </div>
        ) : null}
      </div>

      <Note text={info} />
      {error ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="alert">
          <span className="flex-1">{error}</span>
          <BarButton tone="ghost" onClick={load}>
            נסו שוב
          </BarButton>
        </div>
      ) : null}

      {/* פעולות מרובות */}
      {pickedRows.length > 0 ? (
        <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-action bg-card px-3 py-2 shadow-sm">
          <span className="text-sm font-semibold">{pickedRows.length} נבחרו</span>
          <BarButton tone="ghost" onClick={() => void navigate({ to: "/ship/print", search: { ids: pickedRows.map((r) => r.id).join(",") } })}>
            <Printer className="size-4" />
            הדפסת המסומנות
          </BarButton>
          {/* בעלים 12.11: גם בסימון של תעודה אחת */}
          <BarButton tone="ghost" onClick={() => setMailIds(pickedRows.map((r) => r.id))}>
            <Mail className="size-4" />
            שליחה במייל
          </BarButton>
          <BarButton tone="ghost" onClick={() => setWaIds(pickedRows.map((r) => r.id))}>
            <MessageCircle className="size-4" />
            {tr("ws.send.title")}
          </BarButton>
          <BarButton tone="ghost" onClick={() => setCancelIds(pickedRows.map((r) => r.id))}>
            <XCircle className="size-4" />
            ביטול המסומנות
          </BarButton>
          {bulkBlocked.length ? (
            <span className="text-xs text-muted">
              {bulkBlocked.length} מהן לא ניתנות לביטול ({bulkBlocked.map((r) => docLabel(r.docNo)).join(", ")}). הביטול ייחסם עם הסבר.
            </span>
          ) : null}
          <button type="button" className="ms-auto text-sm text-action-ink hover:underline" onClick={() => setSelected({})}>
            ניקוי בחירה
          </button>
        </div>
      ) : null}

      {/* מיון ובחירת עמוד */}
      {rows.length ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="inline-flex min-h-10 items-center gap-2">
            <input type="checkbox" className="size-5" checked={allOnPage} onChange={togglePage} />
            בחירת כל העמוד
          </label>
          <label className="ms-auto inline-flex items-center gap-1 text-muted">
            מיון
            <select
              value={search.sort}
              onChange={(e) => {
                const col = e.target.value as ShipSearch["sort"];
                go({ sort: col, dir: "" }, true);
              }}
              className="h-10 rounded-lg border border-line bg-card px-2 text-ink"
            >
              <option value="">תאריך</option>
              <option value="no">מס׳ תעודה</option>
              <option value="customer">לקוח</option>
              <option value="status">סטטוס</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => go({ dir: filters.dir === "asc" ? "desc" : "asc" }, true)}
            aria-label={filters.dir === "asc" ? "סדר עולה. לחיצה להפוך" : "סדר יורד. לחיצה להפוך"}
            className="inline-flex h-10 items-center gap-1 rounded-lg border border-line bg-card px-2"
          >
            {filters.dir === "asc" ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            {search.sort === "customer" || search.sort === "status" ? (filters.dir === "asc" ? "א–ת" : "ת–א") : filters.dir === "asc" ? "מהישן" : "מהחדש"}
          </button>
        </div>
      ) : null}

      {/* כרטיסים: גם בטלפון וגם במחשב */}
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {loading && !data
          ? Array.from({ length: 6 }, (_, i) => <li key={i} className="h-36 animate-pulse rounded-xl bg-wait" />)
          : rows.map((row) => {
              const off = row.status === "cancelled";
              const block = cancelBlockOf(row);
              const firstJob = row.jobs.split(",")[0]?.trim() ?? "";
              return (
                <li
                  key={row.id}
                  className={`flex min-w-0 flex-col rounded-xl border bg-card ${search.doc === row.id ? "border-action ring-1 ring-action" : selected[row.id] ? "border-action" : "border-line"} ${off ? "bg-paper" : ""}`}
                >
                  <div className="flex items-start gap-2 p-3 pb-2">
                    <input
                      type="checkbox"
                      className="mt-1 size-5 shrink-0"
                      aria-label={`בחירת תעודה ${docLabel(row.docNo)}`}
                      checked={Boolean(selected[row.id])}
                      onChange={() => togglePick(row)}
                    />
                    <button type="button" className="grid min-w-0 flex-1 gap-1 text-right outline-none focus-visible:ring-2 focus-visible:ring-action" onClick={() => go({ doc: row.id })}>
                      <span className="flex items-center justify-between gap-2">
                        <bdi dir="ltr" className={`text-base font-bold ${off ? "text-muted line-through" : ""}`}>
                          {docLabel(row.docNo)}
                        </bdi>
                        <span className="flex items-center gap-1">
                          {row.scanning ? <span className="rounded-full bg-action-tint px-2 py-0.5 text-xs font-semibold text-action-ink">בסריקה · {row.scanning}</span> : null}
                          <StatusTag status={row.view} cancelledDraft={row.cancelledDraft} />
                        </span>
                      </span>
                      <span className={`truncate font-semibold ${off ? "text-muted" : ""}`}>{row.customer}</span>
                      <span className="text-xs text-muted">
                        {heDay(row.docDate)} · {row.lines} שורות · <span className="font-semibold text-ink">{heNum(row.qty)}</span> יח׳ סופקו
                        {row.createdBy ? ` · ${row.createdBy}` : ""}
                      </span>
                      {off && row.cancelReason ? <span className="truncate text-xs text-muted">בוטלה: {row.cancelReason}</span> : null}
                      {row.internalNote ? <span className="truncate text-xs text-muted">✎ {row.internalNote}</span> : null}
                    </button>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center gap-1 border-t border-line px-3 py-2">
                    {firstJob ? (
                      <Link
                        to="/lookup"
                        search={{ q: firstJob }}
                        className="me-auto min-w-0 truncate text-xs font-semibold text-action-ink hover:underline"
                        title={`הזמנה ${row.orders} · פקע ${row.jobs}`}
                      >
                        הזמנה <bdi dir="ltr">{row.orders}</bdi> · פקע <bdi dir="ltr">{row.jobs}</bdi>
                      </Link>
                    ) : (
                      <span className="me-auto" />
                    )}
                    {row.over ? (
                      <span className="rounded-md bg-hold px-1.5 py-0.5 text-xs" title="באחת השורות סופק יותר ממה שהוזמן">
                        חריגה
                      </span>
                    ) : null}
                    {row.status === "issued" ? (
                      <button
                        type="button"
                        onClick={() => setPodFor({ id: row.id, label: docLabel(row.docNo), customer: row.customer })}
                        className="inline-flex h-9 items-center gap-1 rounded-lg bg-action px-2.5 text-xs font-semibold text-title hover:bg-action-deep"
                      >
                        <Camera className="size-4" />
                        קליטת חתומה
                      </button>
                    ) : null}
                    <IconAction label="פתיחה" onClick={() => go({ doc: row.id })}>
                      <FileText className="size-4" />
                    </IconAction>
                    <Link
                      to="/ship/$id"
                      params={{ id: row.id }}
                      search={{ print: "1" }}
                      aria-label={`הדפסת תעודה ${docLabel(row.docNo)}`}
                      title="הדפסה / PDF"
                      className="grid size-9 place-items-center rounded-lg border border-line hover:bg-paper"
                    >
                      <Printer className="size-4" />
                    </Link>
                    <IconAction label={block ? `לא ניתן לבטל: ${block}` : "ביטול"} disabled={Boolean(block)} onClick={() => setCancelIds([row.id])}>
                      <XCircle className="size-4" />
                    </IconAction>
                  </div>
                </li>
              );
            })}
      </ul>

      {/* מצבי ריק */}
      {!loading && !error && data && rows.length === 0 ? (
        <div className="grid place-items-center gap-2 rounded-xl border border-dashed border-line bg-card px-4 py-10 text-center">
          {filtered || search.signed !== "" || data.signedCounts.yes > 0 ? (
            <>
              <p className="font-semibold">אין תעודות שעונות לחיפוש</p>
              {search.signed === "" && data.signedCounts.yes > 0 ? (
                <BarButton onClick={() => go({ signed: "archive", doc: "", page: 1 })}>
                  {data.signedCounts.yes === 1 ? "נמצאה תעודה אחת בארכיון החתומות" : `נמצאו ${heNum(data.signedCounts.yes)} תעודות בארכיון החתומות`}
                </BarButton>
              ) : null}
              <p className="text-sm text-muted">נסו מילה אחרת או הסירו חלק מהמסננים.</p>
              <BarButton tone="ghost" onClick={clearAll}>
                ניקוי מסננים
              </BarButton>
            </>
          ) : (
            <>
              <p className="font-semibold">עדיין אין תעודות משלוח</p>
              <p className="text-sm text-muted">עבודה שהגיעה למחסן מופיעה ב׳ממתינות למשלוח׳, ומשם מפיקים תעודה.</p>
              <BarButton onClick={() => go({ view: "new" })}>הפקת תעודה ראשונה</BarButton>
            </>
          )}
        </div>
      ) : null}

      {/* עימוד */}
      {total > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted">
            {heNum(from)}–{heNum(to)} מתוך {heNum(total)} תעודות{loading ? " · מעדכן…" : ""}
          </span>
          {pages > 1 ? (
            <div className="flex items-center gap-1">
              <BarButton tone="ghost" disabled={search.page <= 1} onClick={() => go({ page: search.page - 1, doc: "" })}>
                הקודם
              </BarButton>
              <span className="px-2">
                עמוד {search.page} מתוך {pages}
              </span>
              <BarButton tone="ghost" disabled={search.page >= pages} onClick={() => go({ page: search.page + 1, doc: "" })}>
                הבא
              </BarButton>
            </div>
          ) : null}
        </div>
      ) : null}

      {search.doc ? (
        <DeliveryDrawer
          id={search.doc}
          onClose={() => go({ doc: "" }, true)}
          onCancel={(id) => setCancelIds([id])}
          onSigned={(d) => setPodFor(d)}
          onCustomer={(name) => go({ customer: name, doc: "" })}
          refreshKey={info}
        />
      ) : null}

      {podFor ? (
        <SignedNoteDialog
          id={podFor.id}
          label={podFor.label}
          customer={podFor.customer}
          onClose={() => setPodFor(null)}
          onDone={(summary) => {
            setPodFor(null);
            setInfo(summary);
            load();
            onChanged();
          }}
        />
      ) : null}

      {waIds ? (
        <WaSignSendDialog
          ids={waIds}
          onClose={() => {
            setWaIds(null);
            load();
          }}
          onDone={(summary) => {
            setInfo(summary);
            load();
          }}
        />
      ) : null}
      {mailIds ? (
        <NotesMailDialog
          ids={mailIds}
          onClose={() => {
            setMailIds(null);
            load();
          }}
          onDone={(summary) => {
            setMailIds(null);
            setSelected({});
            setInfo(summary);
            load();
          }}
        />
      ) : null}

      {cancelIds ? (
        <CancelDialog
          ids={cancelIds}
          onClose={() => setCancelIds(null)}
          onDone={(summary) => {
            setCancelIds(null);
            setSelected({});
            setInfo(summary);
            load();
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}

function IconAction({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-9 place-items-center rounded-lg border border-line hover:bg-paper disabled:cursor-not-allowed disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/** שדה טקסט במסננים: מוחל ב־Enter או ביציאה מהשדה */
function TextFilter({ label, value, onApply, narrow, numeric, dir }: { label: string; value: string; onApply: (v: string) => void; narrow?: boolean; numeric?: boolean; dir?: "ltr" }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const apply = () => {
    if (draft.trim() !== value) onApply(draft.trim());
  };
  return (
    <label className="grid gap-0.5 text-xs text-muted">
      {label}
      <input
        value={draft}
        dir={dir}
        inputMode={numeric ? "numeric" : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
        }}
        className={`h-10 rounded-lg border border-line bg-card px-2 text-sm text-ink outline-none focus:border-action ${narrow ? "w-24" : "w-40"}`}
      />
    </label>
  );
}

/* ───────────── מגירת פירוט ───────────── */

function DeliveryDrawer({
  id,
  onClose,
  onCancel,
  onSigned,
  onCustomer,
  refreshKey,
}: {
  id: string;
  onClose: () => void;
  onCancel: (id: string) => void;
  onSigned: (doc: { id: string; label: string; customer: string }) => void;
  onCustomer: (name: string) => void;
  refreshKey: string;
}) {
  const { t } = useT();
  const [desk, setDesk] = useState<DeliveryDesk | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [noteInfo, setNoteInfo] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);

  /** keepNote: רענון בלי לדרוס הערת פנים שהוקלדה ועוד לא נשמרה (אחרי שליחה במייל) */
  const load = useCallback((keepNote?: boolean) => {
    void getDeliveryDesk({ data: id }).then((res) => {
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError("");
      setDesk(res.data);
      if (!keepNote) setNote(res.data.internalNote);
    });
  }, [id]);

  useEffect(() => {
    setDesk(null);
    load();
  }, [load, refreshKey]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // כשדיאלוג הביטול פתוח מעל, Esc סוגר רק אותו
      if (e.key === "Escape" && !document.getElementById("cancel-title")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function saveNote() {
    setSavingNote(true);
    const res = await setDeliveryNote({ data: { id, note } });
    setSavingNote(false);
    if (!res.ok) setNoteInfo(res.error);
    else {
      setNoteInfo("נשמר");
      load();
    }
  }

  const issued = desk?.moves.filter((m) => m.kind === "issue").reduce((s, m) => s + m.qty, 0) ?? 0;
  const returned = desk?.moves.filter((m) => m.kind === "return").reduce((s, m) => s - m.qty, 0) ?? 0;
  const totalQty = desk?.lines.reduce((s, l) => s + l.qty, 0) ?? 0;
  const off = desk?.status === "cancelled";

  return (
    <div className="no-print fixed inset-0 z-50 flex" role="presentation">
      <button type="button" aria-label="סגירת הפירוט" tabIndex={-1} className="hidden flex-1 bg-ink/30 md:block" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="false"
        aria-labelledby="drawer-title"
        className="flex h-full w-full flex-col overflow-hidden border-s border-line bg-paper shadow-xl md:w-[min(760px,94vw)]"
      >
        <header className="flex items-center gap-2 border-b border-line bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="drawer-title" className="flex flex-wrap items-center gap-2 text-lg font-bold">
              {noteName(desk?.lang ?? "he")}{" "}
              <bdi dir="ltr" className={off ? "text-muted line-through" : ""}>
                {desk ? docLabel(desk.docNo) : "…"}
              </bdi>
              {desk ? <StatusTag status={desk.view} cancelledDraft={desk.status === "cancelled" && !desk.issuedAt} /> : null}
            </h2>
            {desk ? <p className="truncate text-sm text-muted">{desk.customer} · תאריך {heDay(desk.docDate)}</p> : null}
          </div>
          <button ref={closeRef} type="button" aria-label="סגירה (Esc)" className="grid size-11 place-items-center rounded-xl hover:bg-paper" onClick={onClose}>
            <X className="size-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto">
          {error ? <p className="m-4 rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
          {!desk && !error ? (
            <div className="grid gap-3 p-4">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl bg-wait" />
              ))}
            </div>
          ) : null}
          {desk ? (
            <div className="grid gap-3 p-4">
              {off ? (
                <div className="rounded-xl border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="status">
                  <p className="font-semibold">{desk.issuedAt ? "התעודה בוטלה · לקריאה בלבד" : "טיוטה שבוטלה לפני הנפקה · לקריאה בלבד"}</p>
                  <p className="text-muted">
                    {heDateTime(desk.cancelledAt)}
                    {desk.cancelledBy ? ` · ${desk.cancelledBy}` : ""} · סיבה: {desk.cancelReason || "—"}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted">{VIEW_HINT[desk.view]}</p>
              )}

              <Card title="פרטים">
                <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
                  <Dt>לקוח</Dt>
                  <dd>
                    <button type="button" className="font-semibold text-action-ink hover:underline" onClick={() => onCustomer(desk.customer)}>
                      {desk.customer}
                    </button>
                    <span className="text-xs text-muted"> · כל התעודות של הלקוח</span>
                  </dd>
                  <Dt>כתובת למשלוח</Dt>
                  <dd>
                    <bdi>{addressOneLine(desk.shipAddress) || "—"}</bdi>
                  </dd>
                  <Dt>איש קשר</Dt>
                  <dd>
                    {desk.contact || "—"}
                    {desk.phone ? (
                      <>
                        {" · "}
                        <a href={`tel:${desk.phone}`} className="text-action-ink" dir="ltr">
                          {desk.phone}
                        </a>
                      </>
                    ) : null}
                  </dd>
                  {desk.shipNote ? (
                    <>
                      <Dt>הערת משלוח</Dt>
                      <dd>{desk.shipNote}</dd>
                    </>
                  ) : null}
                  <Dt>הופקה</Dt>
                  <dd>
                    {heDateTime(desk.createdAt)}
                    {desk.createdBy ? ` · ${desk.createdBy}` : ""}
                  </dd>
                  {desk.issuedAt ? (
                    <>
                      <Dt>הונפקה</Dt>
                      <dd>
                        {heDateTime(desk.issuedAt)}
                        {desk.issuedBy ? ` · ${desk.issuedBy}` : ""}
                        {desk.hasHash ? <span className="text-muted"> · קובץ חשבשבת נבנה</span> : null}
                      </dd>
                    </>
                  ) : null}
                  {desk.podName ? (
                    <>
                      <Dt>תעודה חתומה</Dt>
                      <dd>{desk.podName}</dd>
                    </>
                  ) : null}
                  {desk.shippedAt ? (
                    <>
                      <Dt>נשלחה</Dt>
                      <dd>
                        {heDateTime(desk.shippedAt)}
                        {desk.shippedBy ? ` · ${desk.shippedBy}` : ""}
                      </dd>
                    </>
                  ) : null}
                </dl>
              </Card>

              <Card title="תאריך המסמך">
                <DocDateEditor
                  id={desk.id}
                  docDate={desk.docDate}
                  changedBy={desk.docDateChangedBy}
                  changedAt={desk.docDateChangedAt}
                  block={desk.dateBlock}
                  onSaved={(text) => {
                    setNoteInfo(text);
                    load();
                  }}
                />
              </Card>

              <Card title={`שורות (${desk.lines.length}) · ${heNum(totalQty)} יח׳`}>
                <div className="-mx-3 overflow-x-auto">
                  <table className="w-full min-w-[640px] border-collapse text-sm">
                    <thead>
                      <tr>
                        <th className="px-3 py-1.5 text-right">מק״ט</th>
                        <th className="px-2 py-1.5 text-right">תיאור</th>
                        <th className="px-2 py-1.5 text-right">פרטים</th>
                        <th className="px-2 py-1.5 text-right">פקע / הזמנה</th>
                        <th className="px-2 py-1.5 text-right">הוזמן</th>
                        <th className="px-2 py-1.5 text-right">סופק</th>
                        <th className="px-3 py-1.5 text-right">זמין עכשיו</th>
                      </tr>
                    </thead>
                    <tbody>
                      {desk.lines.map((line) => {
                        const over = line.ordered > 0 && line.qty > line.ordered;
                        return (
                          <tr key={line.id} className="border-t border-line align-top">
                            <td className="px-3 py-1.5 font-semibold">
                              <bdi dir="ltr">{line.itemCode}</bdi>
                            </td>
                            <td className="px-2 py-1.5">{line.description}</td>
                            <td className="px-2 py-1.5">{line.details}</td>
                            <td className="px-2 py-1.5">
                              <Link to="/lookup" search={{ q: line.jobNo }} className="font-semibold text-action-ink hover:underline">
                                <bdi dir="ltr">{line.jobNo}</bdi>
                              </Link>
                              <span className="block text-xs text-muted">
                                <bdi dir="ltr">{line.orderCode || line.orderNo}</bdi>
                              </span>
                              {desk.status === "issued" || desk.status === "shipped" ? (
                                <span className="mt-1 block text-xs">
                                  {line.pallets.length ? (
                                    line.pallets.map((p) => (
                                      <span key={p.woNo} className="block font-semibold">
                                        {p.shipNo != null
                                          ? t("ship.notePallet", { n: p.shipNo, wo: p.woNo, qty: heNum(p.qty) })
                                          : t("ship.notePalletNoSign", { wo: p.woNo, qty: heNum(p.qty) })}
                                      </span>
                                    ))
                                  ) : (
                                    <span className="text-muted">{t("ship.noNotePallets")}</span>
                                  )}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-2 py-1.5">{line.ordered ? heNum(line.ordered) : "—"}</td>
                            <td className="px-2 py-1.5 font-semibold">
                              {heNum(line.qty)} <span className="font-normal text-muted">יח׳</span>
                              {over ? <span className="ms-1 rounded bg-hold px-1 text-xs font-normal">+{heNum(line.qty - line.ordered)}</span> : null}
                            </td>
                            <td className="px-3 py-1.5 text-muted">{heNum(line.availableNow)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {desk.auxCharges.length ? (
                <Card title="חויב גם בחשבשבת">
                  <p className="text-sm">באותו מסמך בחשבשבת, בלי מלאי ובלי הדפסה בתעודה: {desk.auxCharges.map((c) => `${c.itemCode} ${c.description} × ${heNum(c.qty)}`).join(" · ")}</p>
                </Card>
              ) : null}
              <Card title="השפעה על המלאי">
                <p className="text-sm">
                  נופק מהמחסן <span className="font-semibold">{heNum(issued)}</span> יח׳
                  {returned ? (
                    <>
                      {" · "}הוחזר <span className="font-semibold">{heNum(returned)}</span> יח׳
                    </>
                  ) : null}
                  {" · "}נטו <span className="font-semibold">{heNum(issued - returned)}</span> יח׳
                </p>
                <ul className="mt-2 grid gap-1 text-xs">
                  {desk.moves.map((m) => (
                    <li key={m.id} className="flex flex-wrap gap-x-2">
                      <span className={`rounded px-1.5 font-semibold ${m.kind === "issue" ? "bg-wait" : "bg-run text-run-ink"}`}>{m.kind === "issue" ? "ניפוק" : "החזרה"}</span>
                      <span>
                        פקע <bdi dir="ltr">{m.jobNo}</bdi> · <bdi dir="ltr">{m.itemCode}</bdi> · <bdi dir="ltr">{m.qty > 0 ? `+${heNum(m.qty)}` : `−${heNum(-m.qty)}`}</bdi>
                      </span>
                      <span className="text-muted">
                        {heDateTime(m.at)}
                        {m.by ? ` · ${m.by}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>

              <Card title="הערת פנים · לא מודפסת ללקוח">
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value);
                    setNoteInfo("");
                  }}
                  className="w-full rounded-lg border border-line bg-card px-3 py-2 text-sm outline-none focus:border-action"
                  placeholder="למשל: להתקשר לפני הגעה, הסחורה ממתינה לאיסוף…"
                />
                <div className="mt-1 flex items-center gap-2">
                  <BarButton tone="ghost" disabled={savingNote || note === desk.internalNote} onClick={() => void saveNote()}>
                    שמירת הערה
                  </BarButton>
                  <span className="text-xs text-muted">{noteInfo}</span>
                </div>
              </Card>

              <Card title="היסטוריה">
                <ol className="grid gap-2 border-s-2 border-line ps-3 text-sm">
                  {desk.events.map((e) => (
                    <li key={e.id} className="relative">
                      <span className="absolute -start-[1.05rem] top-1.5 size-2.5 rounded-full bg-action" aria-hidden />
                      <p>{e.detail}</p>
                      <p className="text-xs text-muted">
                        {heDateTime(e.at)}
                        {e.by ? ` · ${e.by}` : ""}
                      </p>
                    </li>
                  ))}
                  {desk.events.length === 0 ? <li className="text-muted">אין פעולות רשומות.</li> : null}
                </ol>
              </Card>
            </div>
          ) : null}
        </div>

        {desk ? (
          <footer className="grid gap-2 border-t border-line bg-card px-4 py-3">
            {desk.status === "issued" ? (
              <div className="grid gap-2 rounded-xl bg-action/5 p-2">
                <p className="text-sm font-semibold">התעודה הונפקה. מה הלאה?</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onSigned({ id: desk.id, label: docLabel(desk.docNo), customer: desk.customer })}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep"
                  >
                    <Camera className="size-4" />
                    קליטת תעודה חתומה
                  </button>
                  <button
                    type="button"
                    onClick={() => onCancel(desk.id)}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#b42318]/40 bg-card px-4 text-sm font-semibold text-[#b42318] hover:bg-hold"
                  >
                    <XCircle className="size-4" />
                    ביטול התעודה
                  </button>
                </div>
              </div>
            ) : null}
            <NoteMail id={desk.id} status={desk.status} docNo={desk.docNo} onSent={() => load(true)}>
              <Link
                to="/ship/$id"
                params={{ id: desk.id }}
                search={{ print: "" }}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-action px-4 text-sm font-semibold text-title hover:bg-action-deep"
              >
                <FileText className="size-4" />
                {desk.status === "draft" ? "פתיחה, עריכה והנפקה" : "פתיחת המסמך"}
              </Link>
              <Link
                to="/ship/$id"
                params={{ id: desk.id }}
                search={{ print: "1" }}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line bg-card px-4 text-sm font-semibold hover:bg-paper"
              >
                <Printer className="size-4" />
                הדפסה / PDF
              </Link>
              {desk.status !== "issued" ? (
                <button
                  type="button"
                  disabled={Boolean(desk.cancelBlock)}
                  onClick={() => onCancel(desk.id)}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#b42318]/40 bg-card px-4 text-sm font-semibold text-[#b42318] hover:bg-hold disabled:cursor-not-allowed disabled:opacity-50"
                  aria-describedby={desk.cancelBlock ? "cancel-block" : undefined}
                >
                  <XCircle className="size-4" />
                  ביטול תעודה
                </button>
              ) : null}
            </NoteMail>
            {desk.cancelBlock && desk.status !== "cancelled" ? (
              <p id="cancel-block" className="text-xs text-muted">
                {desk.cancelBlock}
              </p>
            ) : null}
          </footer>
        ) : null}
      </aside>
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-card p-3">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Dt({ children }: { children: ReactNode }) {
  return <dt className="text-muted">{children}</dt>;
}

/* ───────────── הפקה חדשה (הזרימה הקיימת) ───────────── */

function NewDeliveryPanel({ candidates: orders, reload }: { candidates: ShipCandidate[]; reload: () => void }) {
  const { t } = useT();
  const navigate = useNavigate();
  // בטלפון (המחסנאי בשטח): כרטיס לכל פקע במקום הטבלה, פרטי התעודה אחרי הרשימה, וכפתור ההפקה צמוד לתחתית
  const phone = usePhone();
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [note, setNote] = useState("");
  const [cards, setCards] = useState<CustomerCard[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  /** איסוף עצמי: מראים רק הזמנות שהלקוח אוסף במפעל ("ממתינות לאיסוף"); אחרת הכול, והן מסומנות בתג */
  const [pickupOnly, setPickupOnly] = useState(false);
  /** חיפוש חופשי: פקע, הזמנה, לקוח, מק״ט, תיאור, פרטים — כל מילה שהוקלדה צריכה להופיע */
  const [query, setQuery] = useState("");
  // "" = היום. אפשר להקדים לחודש הקודם בלבד
  const [docDate, setDocDate] = useState("");

  useEffect(() => {
    reload();
    void listCustomers().then((res) => {
      if (res.ok) setCards(res.data);
    });
  }, [reload]);

  // נבחרה = יש לה מפתח (גם 0: שורת סופרמרקט בלי משיכה נבחרת דרך המשטחים)
  const isPicked = (id: string) => Object.prototype.hasOwnProperty.call(picked, id);
  const chosen = orders.filter((row) => isPicked(row.id));
  // LOGIX-PARTIAL (הבעלים 30.11): בחירת משטחים לתעודה — כולם או חלק. בלי בחירה: הכמות שהוקלדה, כמו תמיד
  const [palletList, setPalletList] = useState<Record<string, OrderPallet[]>>({});
  const [palletPick, setPalletPick] = useState<Record<string, string[]>>({});
  const chosenKey = chosen.map((row) => row.id).join(",");
  useEffect(() => {
    if (!chosenKey) return;
    void orderPallets({ data: { orderIds: chosenKey.split(",") } }).then((res) => {
      if (res.ok) setPalletList(res.data);
    });
  }, [chosenKey]);
  const pickedPallets = (id: string) => (palletList[id] ?? []).filter((p) => (palletPick[id] ?? []).includes(p.woId));
  /** שורה שנבחרו לה משטחים: הכמות = סכום המשטחים */
  const qtyOf = (row: ShipCandidate) => (palletPick[row.id]?.length ? pickedPallets(row.id).reduce((n, p) => n + p.qty, 0) : (picked[row.id] ?? row.qty));
  /** שורה שאפשר לבחור: יש כמות להנפיק, או משטחים פנויים לבחירה (גם סופרמרקט בלי משיכה) */
  const canPick = (row: ShipCandidate) => row.limit > 0 || (row.freePallets ?? 0) > 0;
  /** שורת סופרמרקט בלי כמות שנאספה: רק דרך המשטחים */
  const needsPallets = (row: ShipCandidate) => row.supplyMode === "stock" && row.limit <= 0;
  const missingPallets = chosen.filter((row) => needsPallets(row) && !palletPick[row.id]?.length);
  const customer = chosen[0]?.customer ?? "";
  // פרטי אספקה (בעלים 3.11): בחירה ממקומות האספקה בכרטיס הלקוח, או מקום חדש שנכנס גם לכרטיס. ברירת המחדל — הכתובת הראשית
  const [sites, setSites] = useState<CustomerSites | null>(null);
  const [place, setPlaceValue] = useState<PlaceValue>(BLANK_PLACE);
  const setPlace = (change: Partial<PlaceValue>) => setPlaceValue((cur) => ({ ...cur, ...change }));
  const address = place.address;
  useEffect(() => {
    setSites(null);
    setPlaceValue((cur) => ({ ...BLANK_PLACE, address: cur.address }));
    if (!customer) return;
    void customerSites({ data: { name: customer } }).then((r) => {
      if (!r.ok || !r.data) return;
      setSites(r.data);
      const main = [r.data.address, r.data.city].filter(Boolean).join(", ");
      // אין כתובת מההזמנה — הכתובת הראשית של הלקוח
      setPlaceValue((cur) => ({ ...cur, address: cur.address || main }));
    });
  }, [customer]);
  // שפת התעודה: עברית (M) או אנגלית — Packing List (P). לקוח חו״ל בכרטיס — אנגלית מראש
  const [lang, setLang] = useState<DeliveryLang>("he");
  useEffect(() => {
    setLang(customerLang(sites));
  }, [sites]);
  // פירוט לכל שורה, בלי סיכום בין שורות: משטחים, מספר משטח, יח׳ בקרטון ומשקל קרטון. הקרטונים מחושבים, כל שינוי בכמות או ביח׳ בקרטון מעדכן אותם
  const [lineEdits, setLineEdits] = useState<Record<string, PackEdit>>({});
  const packRows = chosen.map((row) => {
    const qty = qtyOf(row);
    // הצעה: המשטחים שנבחרו, אחרת אלה שנותרו במחסן — לא כל מה שהגיע להזמנה אי פעם (the owner 1.12, M00317/26). בהנפקה נקבע לפי המשטחים שנקשרו
    const offered = palletPick[row.id]?.length || row.palletsLeft;
    const palletText = lineEdits[row.id]?.pallets ?? (offered ? String(offered) : "");
    const palletNo = lineEdits[row.id]?.palletNo ?? "";
    const perText = lineEdits[row.id]?.perCarton ?? (row.perCarton ? String(row.perCarton) : "");
    const kgText = lineEdits[row.id]?.cartonKg ?? "";
    const packed = packedLine(qty, Number(perText), Number(kgText));
    return { row, qty, palletText, palletNo, perText, kgText, ...packed, pallets: Number(palletText) || 0, cartonKg: Number(kgText) || 0 };
  });
  const packSum = packTotals(packRows);
  const editLine = (id: string, change: PackEdit) => setLineEdits((cur) => ({ ...cur, [id]: { ...cur[id], ...change } }));
  const hsMissing = Boolean(sites?.foreign && !sites.hsCode.trim());
  // תעודה אחת — לקוח אחד, ואופן אחד: משלוח ואיסוף עצמי לא באותה תעודה (גם השרת מסרב)
  const mixed = chosen.some((row) => row.customer !== customer || row.deliveryMethod !== chosen[0]?.deliveryMethod);
  const pickupCount = orders.filter((row) => row.deliveryMethod === "pickup").length;
  const customers = useMemo(() => [...new Set(orders.map((row) => row.customer))], [orders]);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // הופקה / לא הופקה (בעלים 22.11): שבבים עם מונים. מחסן סופרמרקט לא ברשימה הזו
  const [pick, setPick] = useState<"" | "noted" | "ready">("");
  const [showStock, setShowStock] = useState(false);
  const inList = orders.filter((row) => row.bucket !== "stock");
  const stockCount = orders.length - inList.length;
  const counts = { all: inList.length, ready: inList.filter((r) => inReady(r.bucket as never)).length, noted: inList.filter((r) => inNoted(r.bucket as never)).length };
  // "הצג שורות סופרמרקט": הדרך חזרה להזמנה רגילה (החזר להזמנה רגילה בכל שורה). שורת סופרמרקט לא נבחרת להפקת תעודה (משיכות: שלב ב׳)
  const visible = (showStock ? orders : inList).filter((row) => {
    if (pick === "ready" && !inReady(row.bucket as never)) return false;
    if (pick === "noted" && !inNoted(row.bucket as never)) return false;
    if (filter && row.customer !== filter) return false;
    if (pickupOnly && row.deliveryMethod !== "pickup") return false;
    if (!words.length) return true;
    const hay = [row.jobNo, row.orderNo, row.orderCode, row.customer, row.itemCode, row.description, row.details, row.docNo].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const addresses = useMemo(() => {
    const fromCards = cards.filter((row) => !customer || row.name === customer).map((row) => row.address);
    const fromOrders = orders.filter((row) => !customer || row.customer === customer).map((row) => row.shipAddress);
    return [...asOptions([...fromCards, ...fromOrders], "כתובות שמורות", 0), ...asOptions(CITIES, "ערים", 1)];
  }, [cards, customer, orders]);

  /** תעודה אחת — לקוח אחד: אחרי שנבחרה שורה, שורות של לקוח אחר נעולות */
  const otherCustomer = (row: ShipCandidate) => Boolean(customer) && row.customer !== customer;

  function toggle(row: ShipCandidate) {
    if (!canPick(row) || (otherCustomer(row) && !isPicked(row.id))) return;
    setPicked((cur) => {
      if (Object.prototype.hasOwnProperty.call(cur, row.id)) {
        const next = { ...cur };
        delete next[row.id];
        setPalletPick((p) => {
          const rest = { ...p };
          delete rest[row.id];
          return rest;
        });
        return next;
      }
      if (!address && row.shipAddress) setPlace({ address: row.shipAddress });
      if (!note && row.shipNote) setNote(row.shipNote);
      return { ...cur, [row.id]: Math.min(row.qty || row.limit, row.limit) };
    });
  }

  /** התעודה נוצרת כטיוטה בכל מקרה. print "1" — ישר לחלון ההדפסה וההנפקה; "" — "העבר לטיוטה": למסך הטיוטה בלבד (בעלים 5.11) */
  async function create(print: "1" | "") {
    if (mixed) {
      setError("תעודת משלוח היא ללקוח אחד");
      return;
    }
    if (missingPallets.length) {
      setError(t("ship.pickPalletsFirst", { jobs: missingPallets.map((row) => row.jobNo).join(", ") }));
      return;
    }
    setBusy(true);
    setError("");
    const res = await createDelivery({
      data: {
        shipAddress: address,
        shipNote: note,
        docDate,
        shipContact: place.contact,
        shipPhone: place.phone,
        shipInfo: shipInfoLine(place.hours, place.extra, lang),
        savePlace: place.newPlace && place.savePlace && Boolean(address.trim()),
        placeHours: place.hours.trim(),
        lang,
        lines: packRows.map((line) => ({ orderId: line.row.id, qty: line.qty, woIds: palletPick[line.row.id] ?? [], pallets: line.pallets, palletNo: line.palletNo, perCarton: Number(line.perText) || 0, cartonKg: line.cartonKg })),
      },
    });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else void navigate({ to: "/ship/$id", params: { id: res.data.id }, search: { print } });
  }

  const details =
    chosen.length > 0 ? (
        <div className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border border-line bg-card p-3 sm:grid-cols-2">
          <ShipPlaceFields sites={sites} value={place} addresses={addresses} onChange={setPlace} />
          <label className="text-sm">
            הערת משלוח
            <div className="mt-1">
              <SuggestInput value={note} options={asOptions(SHIP_NOTES, "הערות נפוצות", 0)} onChange={setNote} />
            </div>
          </label>
          <DocDatePicker value={docDate} onChange={setDocDate} />
          <div className="grid gap-1 text-sm">
            <span>שפת התעודה</span>
            <span className="flex gap-1" role="radiogroup" aria-label="שפת התעודה">
              {(["he", "en"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={lang === value}
                  className={`h-10 flex-1 rounded-lg border px-3 font-semibold ${lang === value ? "border-action bg-action-tint" : "border-line bg-card"}`}
                  onClick={() => setLang(value)}
                >
                  {value === "he" ? "עברית · M" : "English · P"}
                </button>
              ))}
            </span>
            {lang === "en" ? <span className="text-xs text-muted">Packing List באנגלית{sites?.incoterms ? ` · ${sites.incoterms}` : ""}{sites?.hsCode ? ` · HS ${sites.hsCode}` : ""}</span> : null}
          </div>
          <PackFields
            rows={packRows.map((line) => ({ key: line.row.id, jobNo: line.row.jobNo, itemCode: line.row.itemCode, description: line.row.description, qty: line.qty, palletText: line.palletText, palletNo: line.palletNo, perText: line.perText, kgText: line.kgText, cartons: line.cartons, split: line.split }))}
            weightKg={packSum.weightKg}
            onEdit={editLine}
          />
          <PalletChoice
            rows={chosen}
            list={palletList}
            value={palletPick}
            needs={needsPallets}
            onChange={(id, woIds) => setPalletPick((cur) => ({ ...cur, [id]: woIds }))}
          />
          {hsMissing ? (
            <p className="text-sm font-semibold text-late-ink sm:col-span-2" role="alert">
              ל{customer} מסומן לקוח חו״ל בלי HS CODE. משלימים בכרטיס הלקוח (לקוחות ← כרטיס) ואז מפיקים.
            </p>
          ) : null}
          {mixed ? (
            <p className="text-sm font-semibold text-late-ink" role="alert">
              נבחרו לקוחות שונים. תעודה אחת היא ללקוח אחד — מסירים את השורות של הלקוח האחר.
            </p>
          ) : (
            <p className="text-sm text-muted sm:col-span-2">תעודה ל{customer}. שורות של לקוחות אחרים נעולות עד שמבטלים את הבחירה.</p>
          )}
        </div>
    ) : null;

  const table = (
      <DataTable>
        <thead>
          <tr>
            <th className="px-2 py-2 text-right">בחר</th>
            <th className="px-2 py-2 text-right">פקע</th>
            <th className="px-2 py-2 text-right">{t("worker.customerOrder")}</th>
            <th className="px-2 py-2 text-right">לקוח</th>
            <th className="px-2 py-2 text-right">מקט</th>
            <th className="px-2 py-2 text-right">תיאור</th>
            <th className="px-2 py-2 text-right">כמות</th>
            <th className="px-2 py-2 text-right" title="מה שעוד לא יצא ללקוח בתעודות: הוזמן פחות מה שכבר יצא">כמות נותר</th>
            <th className="px-2 py-2 text-right" title="משטחים שהגיעו למחסן לפקעות של ההזמנה">משטחים</th>
            <th className="px-2 py-2 text-right">נדרש</th>
            <th className="px-2 py-2 text-right">מצב</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const noted = Boolean(row.deliveryId);
            return (
              <tr key={row.id} className={isPicked(row.id) ? "bg-run/40" : noted ? "bg-setup/40" : "even:bg-paper"}>
                <td className="px-2 py-1">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={isPicked(row.id)}
                    disabled={!canPick(row) || (otherCustomer(row) && !isPicked(row.id))}
                    title={otherCustomer(row) && !isPicked(row.id) ? `תעודה אחת — לקוח אחד (נבחר: ${customer})` : undefined}
                    onChange={() => toggle(row)}
                    aria-label={`בחירת פקע ${row.jobNo}`}
                  />
                </td>
                <td className="px-2 py-1 font-semibold">
                  {row.jobNo}
                  {row.draftOnly ? <span className="ms-1 rounded bg-setup px-1.5 py-0.5 text-xs font-semibold text-ink">{t("ship.draftTag")}</span> : null}
                  {row.stockBuild ? <span className="ms-1 rounded bg-setup px-1.5 py-0.5 text-xs font-semibold text-ink">{t("badge.supermarket")}</span> : null}{row.calloff ? <span className="ms-1 rounded bg-run px-1.5 py-0.5 text-xs font-semibold text-run-ink">{t("ship.calloffTag", { ref: row.calloffRef || "—" })}</span> : null}
                  {row.bucket === "stock" ? <span className="ms-1 rounded bg-paper px-1.5 py-0.5 text-xs font-semibold text-muted">{t("ship.stockTag")}</span> : null}
                </td>
                <td className="px-2 py-1"><bdi dir="ltr">{row.orderNo || row.orderCode}</bdi></td>
                <td className="px-2 py-1">{row.customer}</td>
                <td className="px-2 py-1">{row.itemCode}</td>
                <td className="px-2 py-1">
                  {row.description}
                  {row.details ? <span className="mt-0.5 block text-xs text-muted">{row.details}</span> : null}
                  {row.noPrice ? <PriceMissingChip className="mt-0.5 block w-fit" /> : null}
                </td>
                <td className="px-2 py-1">
                  <input
                    className="h-10 w-24 rounded-md border border-line bg-card px-2 disabled:opacity-50"
                    inputMode="numeric"
                    disabled={!isPicked(row.id) || Boolean(palletPick[row.id]?.length)}
                    value={isPicked(row.id) ? qtyOf(row) : row.qty}
                    onChange={(e) => setPicked((cur) => ({ ...cur, [row.id]: Number(e.target.value) }))}
                    aria-label={`כמות לפקע ${row.jobNo}`}
                  />
                  <span className="mr-2 text-xs text-muted">
                    במחסן {heNum(row.qty)}
                    {row.ordered > row.qty ? ` · מתוך ${heNum(row.ordered)}` : ""}
                    {row.limit > row.qty ? ` · עוד עד ${heNum(row.limit - row.qty)} בתחנות` : ""}
                  </span>
                </td>
                <td className="whitespace-nowrap px-2 py-1">
                  <span className="font-semibold">{heNum(row.remaining)}</span>
                  {row.ordered ? <span className="block text-xs text-muted">מתוך {heNum(row.ordered)}</span> : null}
                </td>
                <td className="whitespace-nowrap px-2 py-1">
                  {row.pallets ? (
                    <>
                      <span className="font-semibold">{heNum(row.pallets)}</span>
                      <span className="block text-xs text-muted">{heNum(row.palletQty)} יח׳</span>
                      <span className={`block text-xs font-semibold ${row.palletsLeft ? "text-ink" : "text-muted"}`} title={t("ship.palletsLeftTip", { qty: heNum(row.palletsLeftQty) })}>
                        {t("ship.palletsLeft", { n: heNum(row.palletsLeft) })}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
                <td className="px-2 py-1 text-sm">
                  <DueText due={row.dueDate} original={row.originalDueDate} waiting={row.dueWaiting} />
                </td>
                <td className="px-2 py-1 text-sm">
                  {row.deliveryMethod === "pickup" ? <span className="mb-0.5 block w-fit rounded bg-setup/60 px-1.5 text-xs font-bold">{t("pickup.badge")}</span> : null}
                  {noted ? (
                    <Link to="/ship" search={{ doc: row.deliveryId } as never} className="font-semibold text-action-ink">
                      {row.deliveryStatus === "issued" ? "הונפקה" : "טיוטה"} · <bdi dir="ltr">{docLabel(row.docNo)}</bdi>
                    </Link>
                  ) : (
                    <span className="text-muted">ממתינה</span>
                  )}
                  <SupplyModeButton row={row} onDone={reload} onError={setError} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </DataTable>
  );

  return (
    <section className={`grid min-w-0 grid-cols-1 gap-2 ${phone && chosen.length ? "pb-24" : ""}`}>
      <Note text={error} />
      <p className="text-sm text-muted">גם כמות חלקית שנשלחה למחסן מופיעה כאן. אפשר להוציא תעודה על מה שכבר במחסן, בלי לחכות לשאר.</p>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("ship.chipsLabel")}>
        {(
          [
            ["", t("ship.chipAll", { n: heNum(counts.all) })],
            ["ready", t("ship.chipReady", { n: heNum(counts.ready) })],
            ["noted", t("ship.chipNoted", { n: heNum(counts.noted) })],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={pick === id}
            onClick={() => setPick(id)}
            className={`h-11 rounded-lg border px-4 text-sm font-semibold ${pick === id ? "border-action bg-action text-white" : "border-line bg-card text-ink"}`}
          >
            {label}
          </button>
        ))}
        {stockCount ? (
          <label className="flex h-11 items-center gap-2 text-sm text-muted">
            <input type="checkbox" className="size-5" checked={showStock} onChange={(e) => setShowStock(e.target.checked)} />
            {t("ship.showStock", { n: heNum(stockCount) })}
          </label>
        ) : null}
      </div>
      {/* השורה בגובה 44: החיפוש, הלקוח וכפתור ההפקה (בעלים 25.10) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <input
            type="search"
            className="h-11 min-w-56 flex-1 rounded-lg border border-line bg-card px-3 text-sm sm:max-w-md"
            placeholder="חיפוש: פקע, הזמנה, לקוח, מק״ט, תיאור"
            aria-label="חיפוש בממתינות למשלוח"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {/* רשימה נפתחת רחבה כמו השם הארוך ברשימה — בטלפון שם לקוח ארוך דחף את כל המסך הצידה (25.10): לא יותר מהשורה */}
          <select className="h-11 min-w-0 max-w-full rounded-lg border border-line bg-card px-2 text-sm" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="סינון לפי לקוח">
            <option value="">כל הלקוחות</option>
            {customers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          {pickupCount > 0 ? (
            <button
              type="button"
              className={`h-11 rounded-lg border px-3 text-sm font-semibold ${pickupOnly ? "border-run-ink/40 bg-run/40" : "border-line bg-card"}`}
              aria-pressed={pickupOnly}
              onClick={() => setPickupOnly((on) => !on)}
            >
              {pickupOnly ? t("pickup.queueAll") : t("pickup.queue", { n: heNum(pickupCount) })}
            </button>
          ) : null}
          {words.length || filter || pickupOnly ? <span className="text-sm text-muted">{heNum(visible.length)} מתוך {heNum(orders.length)}</span> : null}
        </div>
        {phone ? null : (
          <div className="flex items-center gap-2">
            <BarButton tone="ghost" disabled={busy || chosen.length === 0 || mixed} onClick={() => void create("")}>
              העבר לטיוטה
            </BarButton>
            <BarButton tone="deep" disabled={busy || chosen.length === 0 || mixed} onClick={() => void create("1")}>
              הפקת תעודה{chosen.length ? ` (${chosen.length} שורות)` : ""}
            </BarButton>
          </div>
        )}
      </div>
      {phone ? null : details}
      {phone ? (
        <PhoneCandidates rows={visible} picked={picked} isPicked={isPicked} canPick={canPick} qtyOf={qtyOf} byPallets={(id) => Boolean(palletPick[id]?.length)} customer={customer} otherCustomer={otherCustomer} toggle={toggle} setQty={(id, qty) => setPicked((cur) => ({ ...cur, [id]: qty }))} onChanged={reload} onError={setError} />
      ) : (
        table
      )}
      {phone ? details : null}
      {phone && chosen.length > 0 ? (
        <div className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-[auto_minmax(0,1fr)] gap-2 border-t border-line bg-card p-3">
          <BarButton tone="ghost" disabled={busy || mixed} onClick={() => void create("")}>
            העבר לטיוטה
          </BarButton>
          <BarButton tone="deep" disabled={busy || mixed} onClick={() => void create("1")}>
            {busy ? "רגע…" : `הפקת תעודה (${chosen.length} שורות)`}
          </BarButton>
        </div>
      ) : null}
      {visible.length === 0 ? <p className="text-sm text-muted">אין עבודות במחסן. שליחה למחסן, גם של חלק מהכמות, מופיעה כאן עד שמוציאים עליה תעודה.</p> : null}
    </section>
  );
}

/** מתג סוג אספקה: "העבר לסופרמרקט" להזמנה רגילה עם כמות, "החזר להזמנה רגילה" לשורת סופרמרקט. בטלפון ובשולחן העבודה כאחד (בעלים 22.11) */
function SupplyModeButton({ row, onDone, onError }: { row: ShipCandidate; onDone: () => void; onError: (message: string) => void }) {
  const { t } = useT();
  const toStock = row.supplyMode !== "stock";
  if (toStock && !(row.issuedNotes === 0 && row.limit > 0)) return null;
  return (
    <button
      type="button"
      className="mt-1 block h-11 rounded-md border border-line bg-card px-3 text-xs font-semibold text-ink"
      title={toStock ? t("ship.toStockTip") : t("ship.toMtoTip")}
      onClick={() =>
        void setSupplyMode({ data: { orderId: row.id, mode: toStock ? "stock" : "mto" } } as never).then((res) => {
          if (res.ok) {
            showToast(toStock ? t("ship.movedToStock") : t("ship.movedToMto"));
            onDone();
          } else onError(res.error);
        })
      }
    >
      {toStock ? t("ship.toStock") : t("ship.toMto")}
    </button>
  );
}

/** טלפון: כרטיס לכל פקע במחסן — בחירה בלחיצה, הכמות בתעודה נפתחת כשהשורה נבחרה */
function PhoneCandidates({
  rows,
  isPicked,
  canPick,
  qtyOf,
  byPallets,
  customer,
  otherCustomer,
  toggle,
  setQty,
  onChanged,
  onError,
}: {
  rows: ShipCandidate[];
  picked?: Record<string, number>;
  isPicked: (id: string) => boolean;
  canPick: (row: ShipCandidate) => boolean;
  qtyOf: (row: ShipCandidate) => number;
  byPallets: (id: string) => boolean;
  customer: string;
  otherCustomer: (row: ShipCandidate) => boolean;
  toggle: (row: ShipCandidate) => void;
  setQty: (id: string, qty: number) => void;
  onChanged: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useT();
  return (
    <ul className="grid grid-cols-1 gap-2" aria-label="ממתינות למשלוח">
      {rows.map((row) => {
        const sel = isPicked(row.id);
        const locked = !canPick(row) || (otherCustomer(row) && !sel);
        return (
          <li key={row.id} className={`min-w-0 rounded-xl border p-3 ${sel ? "border-run-ink/40 bg-run/40" : "border-line bg-card"} ${locked ? "opacity-60" : ""}`}>
            <label className="flex items-start gap-3">
              <input type="checkbox" className="mt-1 size-6 shrink-0" checked={sel} disabled={locked} onChange={() => toggle(row)} aria-label={`בחירת פקע ${row.jobNo}`} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-lg font-bold">
                    {row.jobNo}
                    {row.draftOnly ? <span className="ms-1 rounded bg-setup px-1.5 py-0.5 text-xs font-semibold text-ink">{t("ship.draftTag")}</span> : null}
                    {row.stockBuild ? <span className="ms-1 rounded bg-setup px-1.5 py-0.5 text-xs font-semibold text-ink">{t("badge.supermarket")}</span> : null}{row.calloff ? <span className="ms-1 rounded bg-run px-1.5 py-0.5 text-xs font-semibold text-run-ink">{t("ship.calloffTag", { ref: row.calloffRef || "—" })}</span> : null}
                    {row.bucket === "stock" ? <span className="ms-1 rounded bg-paper px-1.5 py-0.5 text-xs font-semibold text-muted">{t("ship.stockTag")}</span> : null}
                  </span>
                  <span className="shrink-0 text-sm">
                    במחסן <b className="tabular-nums">{heNum(row.qty)}</b>
                  </span>
                </span>
                <span className="block truncate font-semibold">
                  {row.customer}
                  {row.deliveryMethod === "pickup" ? <span className="ms-2 rounded bg-setup/60 px-1.5 text-xs font-bold">{t("pickup.badge")}</span> : null}
                </span>
                <span className="block truncate text-sm text-muted">
                  <bdi>{row.itemCode}</bdi> · {row.description}
                </span>
                {row.noPrice ? <PriceMissingChip className="mt-0.5 block w-fit" /> : null}
                <span className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                  <span>{t("worker.customerOrder")} <bdi dir="ltr">{row.orderNo || row.orderCode}</bdi></span>
                  {row.pallets ? <span>{heNum(row.pallets)} משטחים</span> : null}
                  <span>נותר {heNum(row.remaining)}</span>
                  {row.limit > row.qty ? <span>עוד עד {heNum(row.limit - row.qty)} בתחנות</span> : null}
                  <span>
                    נדרש <DueText due={row.dueDate} original={row.originalDueDate} waiting={row.dueWaiting} />
                  </span>
                </span>
              </span>
            </label>
            {sel ? (
              <label className="mt-2 flex items-center gap-2 text-sm font-semibold">
                כמות בתעודה
                <input
                  className="h-12 w-32 rounded-md border border-line bg-card px-2 text-base"
                  inputMode="numeric"
                  value={qtyOf(row)}
                  disabled={byPallets(row.id)}
                  onChange={(e) => setQty(row.id, Number(e.target.value))}
                  aria-label={`כמות לפקע ${row.jobNo}`}
                />
              </label>
            ) : null}
            {otherCustomer(row) && !sel ? <p className="mt-1 text-xs text-muted">תעודה אחת — לקוח אחד (נבחר: {customer})</p> : null}
            <SupplyModeButton row={row} onDone={onChanged} onError={onError} />
            {row.deliveryId ? (
              <Link to="/ship" search={{ doc: row.deliveryId } as never} className="mt-1 inline-block text-sm font-semibold text-action-ink">
                {row.deliveryStatus === "issued" ? "הונפקה" : "טיוטה"} · <bdi dir="ltr">{docLabel(row.docNo)}</bdi>
              </Link>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * בחירת משטחים לתעודה (LOGIX-PARTIAL, הבעלים 30.11: "שליחה חלקית של משטחים, גם מתוך מלאי סופרמרקט"): לכל שורה שנבחרה, המשטחים הפנויים שלה בממתין למשלוח.
 * בלי סימון: הכמות שהוקלדה, כמו תמיד (המשטחים הוותיקים נקשרים בהנפקה). עם סימון: הכמות = סכום המשטחים, ורק הם יוצאים; השאר נשארים פתוחים בפקע.
 * משטח סופרמרקט שעוד לא במשיכה נמשך בהפקה, בשם מי שהפיק — בלי משיכה מראש.
 */
function PalletChoice({ rows, list, value, needs, onChange }: { rows: ShipCandidate[]; list: Record<string, OrderPallet[]>; value: Record<string, string[]>; needs: (row: ShipCandidate) => boolean; onChange: (id: string, woIds: string[]) => void }) {
  const { t } = useT();
  const withPallets = rows.filter((row) => (list[row.id] ?? []).length > 0);
  if (!withPallets.length) return null;
  return (
    <fieldset className="grid gap-2 text-sm sm:col-span-2">
      <legend className="font-semibold">{t("ship.choosePallets")}</legend>
      <p className="text-xs text-muted">{t("ship.choosePalletsHint")}</p>
      {withPallets.map((row) => {
        const pallets = list[row.id] ?? [];
        const on = value[row.id] ?? [];
        const sum = pallets.filter((p) => on.includes(p.woId)).reduce((n, p) => n + p.qty, 0);
        const all = pallets.every((p) => on.includes(p.woId));
        const left = pallets.filter((p) => !on.includes(p.woId));
        return (
          <div key={row.id} className="rounded-lg border border-line p-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold">
                {t("ship.palletsOfJob", { job: row.jobNo })}
                {needs(row) && !on.length ? <span className="ms-2 text-late-ink">{t("ship.pickPalletsStock")}</span> : null}
              </span>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="size-5" checked={all} onChange={(e) => onChange(row.id, e.target.checked ? pallets.map((p) => p.woId) : [])} />
                {t("ship.allPallets", { n: heNum(pallets.length) })}
              </label>
            </div>
            <ul className="mt-1 grid grid-cols-1 gap-1 sm:grid-cols-2">
              {pallets.map((p) => (
                <li key={p.woId}>
                  <label className={`flex items-center justify-between gap-2 rounded-md border px-2 py-2 ${on.includes(p.woId) ? "border-action bg-action-tint" : "border-line"}`}>
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-5"
                        checked={on.includes(p.woId)}
                        onChange={(e) => onChange(row.id, e.target.checked ? [...on, p.woId] : on.filter((x) => x !== p.woId))}
                        aria-label={t("ship.palletAria", { no: p.woNo })}
                      />
                      <bdi dir="ltr" className="font-semibold">{p.woNo}</bdi>
                      {row.supplyMode === "stock" ? <span className="text-xs text-muted">{p.collected ? t("ship.palletCollected") : t("ship.palletInStock")}{p.place ? ` · ${p.place}` : ""}</span> : null}
                    </span>
                    <span className="tabular-nums">{heNum(p.qty)}</span>
                  </label>
                </li>
              ))}
            </ul>
            {on.length ? (
              <p className="mt-1 text-xs">
                {t("ship.palletsChosen", { n: heNum(on.length), qty: heNum(sum) })}
                {left.length ? ` · ${t("ship.palletsStayOpen", { n: heNum(left.length), qty: heNum(left.reduce((n, p) => n + p.qty, 0)) })}` : ""}
              </p>
            ) : null}
          </div>
        );
      })}
    </fieldset>
  );
}
