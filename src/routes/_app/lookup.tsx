/**
 * שאילתא: חיפוש מצטמצם של פקעות וכרטיס פקע.
 *
 * חיפוש חופשי אחד + מסננים שנערמים (כל מסנן פעיל הוא תג שאפשר להסיר). הכל נשמר בכתובת (?q=&customer=&…&wo=),
 * כך שאפשר לשלוח קישור, לחזור אחורה, ולפתוח פקע ישירות (?q=241101 מתעודת משלוח).
 * בחירת פקע פותחת כרטיס (components/job-card.tsx) באותו מסך; קישורים בכרטיס פותחים פקעות אחרות כאן.
 */
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, ChevronUp, Download, Link2, Search, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { DueText } from "@/components/due-date-dialog";
import { CancelNote, JobCardView } from "@/components/job-card";
import { LotTag } from "@/components/lot-tag";
import { BarButton, Note, Shell, useProfile } from "@/components/mes-ui";
import { OrderFileButton } from "@/components/order-file-button";
import { exportJobs, getJobCard, mainJobOf, jobFacets, jobWhereNow, restoreOpenOrders, searchJobs, JOB_KIND_LABEL, type JobCard, type JobRow } from "@/lib/mes/api";
import type { WhereNow } from "@/lib/mes/rules/where-now";
import { CENTERS, centerName, heDate, heNum, WO_STATUS } from "@/lib/mes/catalog";
import { csvFileName, jobsCsv } from "@/lib/mes/rules/csv";
import { useT } from "@/lib/i18n";
import { canOpen } from "@/lib/mes/rules/roles";
import { canReadDies } from "@/lib/mes/rules/die-access";
import { dotText } from "@/lib/mes/rules/dies";
import { DateInput } from "@/components/date-input";

type LookupSearch = {
  q: string;
  woNo: string;
  relation: "" | "combo" | "child" | "parent" | "plain";
  customer: string;
  orderNo: string;
  item: string;
  description: string;
  status: string;
  station: string;
  code: string;
  from: string;
  to: string;
  user: string;
  page: number;
  wo: string;
  /** בן שחיפשו (190183/5): הכרטיס של הראשית, והבן מסומן במסלול הפקע (בעלים 16.11) */
  focus: string;
};

const EMPTY: LookupSearch = { q: "", woNo: "", relation: "", customer: "", orderNo: "", item: "", description: "", status: "", station: "", code: "", from: "", to: "", user: "", page: 1, wo: "", focus: "" };
const text = (v: unknown, max = 120) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");

function compact(s: LookupSearch): Partial<LookupSearch> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) if (k === "page" ? v !== 1 : v !== "") out[k] = v;
  return out as Partial<LookupSearch>;
}

export const Route = createFileRoute("/_app/lookup")({
  validateSearch: (s: Record<string, unknown>): Partial<LookupSearch> =>
    compact({
      q: text(s.q, 80),
      woNo: text(s.woNo, 60),
      relation: s.relation === "combo" || s.relation === "child" || s.relation === "parent" || s.relation === "plain" ? s.relation : "",
      customer: text(s.customer),
      orderNo: text(s.orderNo, 80),
      item: text(s.item, 80),
      description: text(s.description),
      status: text(s.status, 60),
      station: text(s.station, 40),
      code: text(s.code, 60),
      from: /^\d{4}-\d{2}-\d{2}$/.test(text(s.from)) ? text(s.from) : "",
      to: /^\d{4}-\d{2}-\d{2}$/.test(text(s.to)) ? text(s.to) : "",
      focus: text(s.focus, 80),
      user: text(s.user),
      page: Math.max(1, Math.floor(Number(s.page) || 1)),
      wo: text(s.wo, 80),
    }),
  component: LookupPage,
});

const STATUS_OPTIONS = ["open", "draft", "released", "held", "done"] as const;
const RELATIONS: { id: LookupSearch["relation"]; label: string }[] = [
  { id: "", label: "כל הסוגים" },
  { id: "plain", label: "רגילה" },
  { id: "parent", label: "אב / קומבינציה" },
  { id: "combo", label: "קומבינציה" },
  { id: "child", label: "בן" },
];

function LookupPage() {
  const profile = useProfile();
  const { t } = useT();
  // קישור לכרטיס המבלט רק למי שפותח את המחסן (ייצור / קדם דפוס / בעלים, או dies.read)
  const canSeeDies = canOpen(profile, "/dies") || canReadDies(profile);
  const navigate = useNavigate();
  const search: LookupSearch = { ...EMPTY, ...Route.useSearch() };
  const manager = profile.role === "manager";
  const [rows, setRows] = useState<JobRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(40);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [card, setCard] = useState<JobCard | null>(null);
  const [cardError, setCardError] = useState("");
  /** "איפה הכל עכשיו" של כל המשפחה (הבעלים 7.12): null עד שנטען, ובשגיאה — הכרטיס בלעדיו */
  const [where, setWhere] = useState<WhereNow | null>(null);
  const whereOf = useRef("");
  const [facets, setFacets] = useState<{ users: string[]; customers: string[] }>({ users: [], customers: [] });
  const [more, setMore] = useState(Boolean(search.woNo || search.orderNo || search.item || search.description || search.code || search.user || search.from || search.to));
  const [q, setQ] = useState(search.q);
  const openSingle = useRef(false);
  // יצאו מהמסך בזמן החיפוש (חץ החזרה, התפריט): התשובה לא מחזירה לכרטיס
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const go = useCallback(
    (patch: Partial<LookupSearch>, replace = false) => {
      void navigate({ to: "/lookup", search: (prev: Partial<LookupSearch>) => compact({ ...EMPTY, ...prev, page: 1, ...patch }) as never, replace } as never);
    },
    [navigate],
  );

  /**
   * פתיחת פקע מהחיפוש או מהרשימה (בעלים 16.11: "כניסה לשאילתא של בן תכניס לפקע הראשית קודם"): בן (190183/5) פותח את הראשית,
   * והבן מסומן במסלול הפקע. מתוך הכרטיס (קשרים, מסלול) נפתח הבן עצמו.
   */
  const openJob = useCallback(
    async (row: { id: string; woNo: string }, replace: boolean) => {
      if (!row.woNo.includes("/")) return go({ wo: row.id, focus: "", page: search.page }, replace);
      const main = await mainJobOf({ data: row.id });
      go(main.ok && main.data.id !== row.id ? { wo: main.data.id, focus: row.id, page: search.page } : { wo: row.id, focus: "", page: search.page }, replace);
    },
    [go, search.page],
  );

  const filters = { ...search, wo: undefined, focus: undefined };
  const key = JSON.stringify(filters);

  const load = useCallback(() => {
    setLoading(true);
    void searchJobs({ data: { ...search } }).then((res) => {
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setError("");
      setRows(res.data.rows);
      setTotal(res.data.total);
      setPageSize(res.data.pageSize);
      // פקע מדויקת (הקלדה מלאה או קישור ?q=241101) נפתחת ישר
      if (openSingle.current || (search.q && !search.wo)) {
        const explicit = openSingle.current;
        openSingle.current = false;
        const exact = res.data.rows.find((r) => r.woNo === search.q.trim());
        const hit = exact ?? (explicit && res.data.rows.length === 1 ? res.data.rows[0] : undefined);
        // ממתינה לפתיחה: אין כרטיס פקע — נשארת ברשימה עם הסטטוס, ולחיצה עוברת למסך הפתיחה
        // הוקלד כאן: הרשימה נשארת צעד, והחזרה סוגרת אליה. בקישור ממסך אחר — במקומה, את הרשימה לא ראו
        if (hit && !hit.orderOnly && mounted.current) void openJob(hit, !explicit);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(load, [load]);
  useEffect(() => setQ(search.q), [search.q]);
  useEffect(() => {
    void jobFacets().then((res) => res.ok && setFacets(res.data));
  }, []);

  const loadCard = useCallback(() => {
    if (!search.wo) {
      setCard(null);
      return;
    }
    // תשובה מאוחרת של פקע שכבר עזבו לא נכנסת לכרטיס של אחרת
    const asked = search.wo;
    if (whereOf.current !== asked) setWhere(null);
    whereOf.current = asked;
    void jobWhereNow({ data: asked }).then((res) => {
      if (whereOf.current === asked) setWhere(res.ok ? res.data : null);
    });
    void getJobCard({ data: search.wo }).then((res) => {
      if (!res.ok) {
        setCardError(res.error);
        setCard(null);
      } else {
        setCardError("");
        setCard(res.data);
      }
    });
  }, [search.wo]);
  useEffect(loadCard, [loadCard]);

  const statuses = search.status ? search.status.split(",") : [];
  const chips: { label: string; clear: Partial<LookupSearch> }[] = [];
  if (search.q) chips.push({ label: `חיפוש: ${search.q}`, clear: { q: "" } });
  if (search.woNo) chips.push({ label: `פקע: ${search.woNo}`, clear: { woNo: "" } });
  if (search.relation) chips.push({ label: `סוג: ${RELATIONS.find((r) => r.id === search.relation)?.label}`, clear: { relation: "" } });
  if (search.customer) chips.push({ label: `לקוח: ${search.customer}`, clear: { customer: "" } });
  if (search.orderNo) chips.push({ label: `הזמנה: ${search.orderNo}`, clear: { orderNo: "" } });
  if (search.item) chips.push({ label: `מק״ט: ${search.item}`, clear: { item: "" } });
  if (search.description) chips.push({ label: `תיאור: ${search.description}`, clear: { description: "" } });
  for (const st of statuses) chips.push({ label: `סטטוס: ${WO_STATUS[st] ?? st}`, clear: { status: statuses.filter((x) => x !== st).join(",") } });
  if (search.station) chips.push({ label: `תחנה: ${centerName(search.station)}`, clear: { station: "" } });
  if (search.code) chips.push({ label: `מיכל/משטח: ${search.code}`, clear: { code: "" } });
  if (search.from || search.to) chips.push({ label: `נפתחה: ${search.from ? heDate(search.from) : "…"} – ${search.to ? heDate(search.to) : "…"}`, clear: { from: "", to: "" } });
  if (search.user) chips.push({ label: `משתמש: ${search.user}`, clear: { user: "" } });

  async function doExport() {
    const res = await exportJobs({ data: { ...search } });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const csv = jobsCsv(
      res.data.map((r) => ({
        ...r,
        kindLabel: JOB_KIND_LABEL[r.kind],
        statusLabel: WO_STATUS[r.status] ?? r.status,
        stationLabel: r.station ? centerName(r.station) : "",
      })),
    );
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = csvFileName("שאילתא-פקעות");
    a.click();
    URL.revokeObjectURL(url);
    setInfo(`יוצאו ${res.data.length.toLocaleString("he-IL")} פקעות`);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setInfo("הקישור לחיפוש הזה הועתק");
    } catch {
      setInfo(window.location.href);
    }
  }

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const onCard = Boolean(search.wo);
  // בשורה של מספר הפקע, לא שורה משלהם: שהכרטיס ייכנס בגובה המסך (בעלים 2.11.2026)
  const cardNav = (
    <>
      <BarButton tone="ghost" onClick={() => go({ wo: "", focus: "", page: search.page })}>
        <ChevronRight className="size-4" />
        <span>
          <span className="@max-7xl:hidden">חזרה ל</span>תוצאות{total ? ` (${heNum(total)})` : ""}
        </span>
      </BarButton>
      <button type="button" aria-label="קישור לכרטיס" title="קישור לכרטיס" className="grid size-11 place-items-center rounded-lg border border-line bg-card text-title hover:bg-paper" onClick={() => void copyLink()}>
        <Link2 className="size-4" />
      </button>
    </>
  );

  return (
    <Shell title="שאילתא לפקע" backTo={onCard ? "/lookup" : "/floor"} backSearch={onCard ? (compact({ ...search, wo: "" }) as Record<string, string>) : undefined} hint="מחפשים פקע לפי כל פרט, מצמצמים עם מסננים, ופותחים כרטיס: איפה היא עכשיו, הכמויות, הקשרים, ההדפסות והתנועות. מנהל יכול לבטל צעד אחד אחורה עם סיבה.">
      <div className="flex flex-1 flex-col gap-3 p-3">
        {onCard ? null : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <form
                role="search"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-action"
                onSubmit={(e) => {
                  e.preventDefault();
                  openSingle.current = true;
                  if (q.trim() === search.q) load();
                  else go({ q: q.trim() });
                }}
              >
                <Search className="size-5 shrink-0 text-muted" aria-hidden />
                <input
                  type="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={t("lookup.searchPh")}
                  aria-label="חיפוש פקעות"
                  // 42 + המסגרת = 44, כמו "קישור" ו"ייצוא" שלידו (בעלים 25.10: "כל דבר בגובה שונה")
                  className="h-[42px] min-w-0 flex-1 bg-transparent text-base outline-none"
                />
                {q ? (
                  <button type="button" aria-label="ניקוי" className="grid size-9 place-items-center rounded-lg hover:bg-paper" onClick={() => go({ q: "" })}>
                    <X className="size-4" />
                  </button>
                ) : null}
                <button type="submit" className="hidden h-9 rounded-lg bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep sm:block">
                  חיפוש
                </button>
              </form>
              <BarButton tone="ghost" onClick={() => void copyLink()}>
                <Link2 className="size-4" />
                קישור
              </BarButton>
              <BarButton tone="ghost" disabled={!total} onClick={() => void doExport()}>
                <Download className="size-4" />
                ייצוא
              </BarButton>
            </div>

            <div className="grid gap-2 rounded-xl border border-line bg-card p-3">
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-wrap gap-1" role="group" aria-label="סטטוס">
                  {STATUS_OPTIONS.map((st) => {
                    const on = statuses.includes(st);
                    return (
                      <button
                        key={st}
                        type="button"
                        aria-pressed={on}
                        onClick={() => go({ status: (on ? statuses.filter((x) => x !== st) : [...statuses, st]).join(",") })}
                        className={`min-h-10 rounded-lg border px-3 text-sm ${on ? "border-action bg-action/10 font-semibold" : "border-line hover:bg-paper"}`}
                      >
                        {WO_STATUS[st] ?? st}
                      </button>
                    );
                  })}
                </div>
                <Select label="תחנה נוכחית" value={search.station} onChange={(v) => go({ station: v })}>
                  <option value="">כל התחנות</option>
                  {CENTERS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
                <Select label="לקוח" value={search.customer} onChange={(v) => go({ customer: v })}>
                  <option value="">כל הלקוחות</option>
                  {facets.customers.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
                <Select label="סוג פקע" value={search.relation} onChange={(v) => go({ relation: v as LookupSearch["relation"] })}>
                  {RELATIONS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </Select>
                <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="inline-flex h-10 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-action-ink hover:bg-paper">
                  {more ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                  עוד מסננים
                </button>
              </div>
              {more ? (
                <div className="flex flex-wrap items-end gap-2 border-t border-line pt-2">
                  <TextFilter label="מספר פקע" value={search.woNo} onApply={(v) => go({ woNo: v })} dir="ltr" />
                  <TextFilter label="הזמנת לקוח" value={search.orderNo} onApply={(v) => go({ orderNo: v })} dir="ltr" />
                  <TextFilter label="מק״ט" value={search.item} onApply={(v) => go({ item: v })} dir="ltr" />
                  <TextFilter label="תיאור" value={search.description} onApply={(v) => go({ description: v })} />
                  <TextFilter label="קוד מיכל / משטח" value={search.code} onApply={(v) => go({ code: v })} dir="ltr" />
                  <label className="grid gap-0.5 text-xs text-muted">
                    נפתחה מ־
                    <DateInput value={search.from} onChange={(e) => go({ from: e.target.value })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm text-ink" />
                  </label>
                  <label className="grid gap-0.5 text-xs text-muted">
                    עד
                    <DateInput value={search.to} onChange={(e) => go({ to: e.target.value })} className="h-10 rounded-lg border border-line bg-card px-2 text-sm text-ink" />
                  </label>
                  <Select label="נפתחה ע״י" value={search.user} onChange={(v) => go({ user: v })}>
                    <option value="">כל המשתמשים</option>
                    {facets.users.map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </Select>
                </div>
              ) : null}
              {chips.length ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {chips.map((chip) => (
                    <button key={chip.label} type="button" onClick={() => go(chip.clear)} className="inline-flex items-center gap-1 rounded-full bg-wait px-3 py-1 text-xs hover:bg-line" aria-label={`הסרת מסנן ${chip.label}`}>
                      <bdi>{chip.label}</bdi>
                      <X className="size-3" aria-hidden />
                    </button>
                  ))}
                  <button type="button" onClick={() => go({ ...EMPTY })} className="px-2 text-xs font-semibold text-action-ink hover:underline">
                    ניקוי הכל
                  </button>
                </div>
              ) : null}
            </div>
          </>
        )}

        <Note text={info} />
        {error ? (
          <p className="rounded-lg border border-line border-s-4 border-s-[#b42318] bg-card px-3 py-2 text-sm" role="alert">
            {error}
          </p>
        ) : null}

        {onCard ? (
          cardError ? (
            <>
              <div className="flex items-center gap-2">{cardNav}</div>
              <p className="rounded-lg bg-hold px-3 py-2 text-sm" role="alert">
                {cardError}
              </p>
            </>
          ) : card ? (
            <JobCardView
              key={card.wo.id}
              card={card}
              manager={manager}
              nav={cardNav}
              onOpen={(id) => go({ wo: id, focus: "", page: search.page }, false)}
              flow={search.focus || card.wo.id}
              where={where}
              onReload={loadCard}
              onInfo={(t) => {
                setInfo(t);
                setError("");
              }}
              onError={(t) => setError(t)}
            />
          ) : (
            // עד שהכרטיס נטען: אותה צורה בגובה מסך, שהתחתית לא תקפוץ (Speed Insights 18.10)
            <div className="@container min-h-dvh">
              <div className="grid content-start gap-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  {cardNav}
                  <div className="h-9 w-48 animate-pulse rounded-lg bg-wait" />
                </div>
                <div className="h-[26px] w-2/3 animate-pulse rounded-lg bg-wait" />
                <div className="h-[88px] animate-pulse rounded-xl bg-wait" />
                <div className="grid items-start gap-3 @[40rem]:grid-cols-2 @[68rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_15.5rem] @[90rem]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_19rem]">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-[517px] animate-pulse rounded-xl bg-wait" />
                  ))}
                </div>
              </div>
            </div>
          )
        ) : (
          <>
            {/* עד שהתוצאות הראשונות נטענות — גובה מסך, שהתחתית לא תקפוץ (Speed Insights 18.10) */}
            <ul className={`grid gap-2 sm:grid-cols-2 xl:grid-cols-3 ${rows ? "" : "min-h-dvh content-start"}`}>
              {loading && !rows
                ? Array.from({ length: 6 }, (_, i) => <li key={i} className="h-28 animate-pulse rounded-xl bg-wait" />)
                : (rows ?? []).map((r) => (
                    <li key={r.id} className="grid content-start gap-1">
                      <button
                        type="button"
                        // ממתינה לפתיחה: אין כרטיס פקע — למסך הפתיחה, מסונן למספר
                        onClick={() => (r.status === "open" ? void navigate({ to: "/open", search: { jobs: "", q: r.woNo } }) : r.orderOnly ? undefined : void openJob(r, false))}
                        className="grid h-full w-full gap-1 rounded-xl border border-line bg-card p-3 text-right outline-none hover:border-action focus-visible:ring-2 focus-visible:ring-action"
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-base font-bold">
                            {r.woNo}
                            {r.legacyNo ? <span className="ms-1 text-xs font-normal text-muted">פקע ישנה {r.legacyNo}</span> : null}
                          </span>
                          <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${r.status === "released" ? "bg-run text-run-ink" : r.status === "done" ? "bg-paper text-muted" : "bg-setup"}`}>
                            {WO_STATUS[r.status] ?? r.status}
                          </span>
                        </span>
                        <span className="truncate font-semibold">{r.customer}</span>
                        {r.cancel ? <CancelNote cancel={r.cancel} /> : null}
                        {/* "פרטים" (Black Box…) כמו בכרטיס הפקע — לפני התיאור, שלא ייחתך (בעלים 25.10: "זה מאוד חשוב") */}
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted">
                          <LotTag lot={r.lot} job={{ woNo: r.woNo, itemCode: r.itemCode, description: r.description }} className="shrink-0" />
                          <span className="min-w-0 grow basis-24 truncate">
                            <bdi dir="ltr">{r.itemCode}</bdi> · {r.description}
                          </span>
                        </span>
                        <span className="flex flex-wrap gap-x-2 text-xs text-muted">
                          {r.kind !== "regular" ? <span className="rounded bg-wait px-1.5 text-ink">{JOB_KIND_LABEL[r.kind]}</span> : null}
                          {r.station ? <span>{t("lookup.nowAt", { station: centerName(r.station) })}</span> : null}
                          {/* הבעלים 1.12: "1900 גיליון", לא "1,900 יח׳" — לפני השטאנץ הכמות בגיליונות. אותו כלל של כרטיס הפקע (jobQtyUnit), מחושב בשרת */}
                          <span data-qty-unit={r.unit ?? "units"}>{t(r.unit === "sheets" ? "lookup.qtySheets" : "lookup.qtyUnits", { n: heNum(r.qty) })}</span>
                          {r.unit === "sheets" && (r.perSheet ?? 0) > 1 ? <span>{t("lookup.qtyUnitsApprox", { n: heNum(r.qty * (r.perSheet ?? 1)) })}</span> : null}
                          {/* בעלים 16.11 (רשימת פלקו בטלפון): "צריך לראות גם הזמנת לקוח" — המספר היה שם, אבל "הזמנה" לבד לא אמר של מי */}
                          {r.orderNo ? (
                            <span>
                              הזמנת לקוח <bdi dir="ltr">{r.orderNo}</bdi>
                            </span>
                          ) : null}
                          {r.orderCode ? (
                            <span>
                              פנימית <bdi dir="ltr">{r.orderCode}</bdi>
                            </span>
                          ) : null}
                          {r.dueDate || r.dueWaiting ? (
                            <span>
                              נדרש <DueText due={r.dueDate} original={r.originalDueDate} waiting={r.dueWaiting} />
                            </span>
                          ) : null}
                        </span>
                      </button>
                      {/* המבלט של העבודה (Dies PR A3): הטקסט לכולם, והקישור לכרטיס במחסן רק למי שמורשה לראות אותו */}
                      {r.dot ? (
                        <span className="px-2 text-xs text-muted">
                          <bdi dir="ltr">{dotText(r.dot)}</bdi>
                          {r.dieId && canSeeDies ? (
                            <>
                              {" · "}
                              <Link to="/dies" search={{ die: r.dieId }} className="font-semibold text-action-ink hover:underline">
                                {t("lookup.dieCard")}
                              </Link>
                            </>
                          ) : null}
                        </span>
                      ) : null}
                      {/* קובץ ההזמנה של הלקוח (הבעלים 16.12): מנהל בלבד, בהזמנה יש מחירים */}
                      {manager && r.orderCode ? (
                        <span className="px-2 text-xs">
                          <OrderFileButton link refTo={{ orderCode: r.orderCode }} />
                        </span>
                      ) : null}
                      {/* שורה שבוטלה ואין לה פקע: חוזרת למסך הפתיחה (בעלים 8.11, 192289) */}
                      {manager && r.orderOnly && r.status === "cancelled" ? (
                        <BarButton
                          tone="ghost"
                          onClick={() =>
                            void restoreOpenOrders({ data: { ids: [r.id] } }).then((res) =>
                              res.ok ? void navigate({ to: "/open", search: { jobs: "", q: r.woNo } }) : setError(res.error),
                            )
                          }
                        >
                          החזרה מביטול
                        </BarButton>
                      ) : null}
                    </li>
                  ))}
            </ul>
            {!loading && rows && rows.length === 0 ? (
              <div className="grid place-items-center gap-2 rounded-xl border border-dashed border-line bg-card px-4 py-10 text-center">
                <p className="font-semibold">לא נמצאו פקעות</p>
                {chips.length ? (
                  <BarButton tone="ghost" onClick={() => go({ ...EMPTY })}>
                    ניקוי מסננים
                  </BarButton>
                ) : (
                  <p className="text-sm text-muted">עדיין אין פקעות במערכת.</p>
                )}
              </div>
            ) : null}
            {total > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-muted">
                  {heNum((search.page - 1) * pageSize + 1)}–{heNum(Math.min(total, search.page * pageSize))} מתוך {heNum(total)} פקעות{loading ? " · מעדכן…" : ""}
                </span>
                {pages > 1 ? (
                  <div className="flex items-center gap-1">
                    <BarButton tone="ghost" disabled={search.page <= 1} onClick={() => go({ page: search.page - 1 })}>
                      הקודם
                    </BarButton>
                    <span className="px-2">
                      עמוד {search.page} מתוך {pages}
                    </span>
                    <BarButton tone="ghost" disabled={search.page >= pages} onClick={() => go({ page: search.page + 1 })}>
                      הבא
                    </BarButton>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </Shell>
  );
}

function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    // לא רחב מהשורה: שם לקוח ארוך ברשימה דחף את כל המסך בטלפון הצידה (בעלים 25.10, סקירה)
    <label className="grid min-w-36 max-w-full gap-0.5 text-xs text-muted">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="h-10 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-sm text-ink">
        {children}
      </select>
    </label>
  );
}

function TextFilter({ label, value, onApply, dir }: { label: string; value: string; onApply: (v: string) => void; dir?: "ltr" }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const apply = () => draft.trim() !== value && onApply(draft.trim());
  return (
    <label className="grid gap-0.5 text-xs text-muted">
      {label}
      <input
        value={draft}
        dir={dir}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
        }}
        className="h-10 w-36 rounded-lg border border-line bg-card px-2 text-sm text-ink outline-none focus:border-action"
      />
    </label>
  );
}
