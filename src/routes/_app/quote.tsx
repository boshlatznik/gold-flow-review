import { PAYMENT_TERMS, quoteTerms } from "@/lib/mes/rules/payment-terms";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarButton, Note, Shell, SuggestInput, useProfile } from "@/components/mes-ui";
import { QuoteLetter, QuoteSheet } from "@/components/quote-letter";
import { listCustomers, listItems, listItemsPage, type ItemRow } from "@/lib/mes/api";
import { centerName, heMoney, heNum, type CustomerCard, type ItemCard } from "@/lib/mes/catalog";
import { jpegsToPdf, toBase64 } from "@/lib/mes/jpeg-pdf";
import { sheetsToJpeg } from "@/lib/mes/page-raster";
import {
  addContact,
  cancelQuote,
  convertQuote,
  getQuote,
  getQuoteRules,
  listContacts,
  quoteAgents,
  quoteAgentContacts,
  setQuoteAgentContact,
  type QuoteAgentContact,
  quoteDotInfo,
  removeContact,
  logQuoteWa,
  quoteWaBotOn,
  sendQuoteWaBot,
  QUOTE_PAGE,
  QUOTE_STATUS,
  saveQuote,
  searchQuotes,
  sendQuote,
  startQuote,
  updateContact,
  type DotInfo,
  type QuoteCard,
  type QuoteContact,
  type QuoteStatus,
} from "@/lib/mes/quote-api";
import { addItem, AUTO_STEPS, dropItem, INKS, itemAt, MAX_ITEMS, putItem, quoteItems, readQuoteInput, type InkId, calcQuote, customerBlock, defaultSideB, DIFFICULTIES, FLUTES, fluteOf, GLUE_TYPES, grade, isTooling, MAX_CUSTOM_STEPS, MAX_EXTRAS, UNPRICED, type CustomStep, MAX_TIERS, MOUNT_TYPES, mountType, newQuoteInput, paperOf, papersOf, sideBActive, STEPS, tierMarginOf, tierSaleFromMargin, tonFor, upsFromTyping, ZONES, type DifficultyId, type MountId, type QuoteExtra, type QuoteInput } from "@/lib/mes/quote";
import { SideBPanel } from "@/components/quote-side-b";
import { DieLayoutTool } from "@/components/die-layout-tool";
import { DecimalInput } from "@/components/decimal-input";
import { applyLayout, layoutSheetChanged, quoteBoard, requiredStep, requiredSteps } from "@/lib/mes/quote";
import { knifeTotal, LAYOUT_FROM, layoutFileUrl, type QuoteLayout } from "@/lib/mes/rules/die-layout";
import { dieNest, quoteSheetPlan, type SheetOption } from "@/lib/mes/die-layout-api";
import { AGENT_SHEETS } from "@/lib/mes/rules/agent";
import { defaultRules, type QuoteRuleView } from "@/lib/mes/quote-rules";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";
import { defaultAgent, quoteWaText, quoteWaUrl, sendRecipientsError } from "@/lib/mes/rules/quote-wa";
import { asOptions, CITIES, customerOptions, GSMS, type SuggestOption } from "@/lib/mes/suggest";
import { safeSession } from "@/lib/safe-storage";
import { HashCounter } from "@/components/hash-counter";
import { IMOVEIN } from "@/lib/mes/rules/hash-limits";

export const Route = createFileRoute("/_app/quote")({
  // customer — חזרה מקליטת לקוח חדש: ההצעה שהייתה פתוחה חוזרת, עם הלקוח שנקלט
  validateSearch: (s: Record<string, unknown>): { customer?: string; resume?: string } => ({
    customer: typeof s.customer === "string" ? s.customer.slice(0, 120) : undefined,
    resume: s.resume ? "1" : undefined,
  }),
  component: QuotePage,
});

/** ההצעה שהייתה פתוחה כשיצאו לקליטת לקוח — חוזרת כשהקליטה מסתיימת */
const INTAKE_STASH = "gold-flow.quote-intake";

/* הסגנון של דף הסוכן (סקיצה א, בעלים 25.10.2026) */
const FIELD = "h-11 w-full rounded-xl border-[1.5px] border-[#e7e2d6] bg-white px-3 text-[15px] text-[#111] outline-none focus:border-[#c39540]";
const SMALL = "h-9 rounded-lg border-[1.5px] border-[#e7e2d6] bg-white px-2 text-[14px] text-[#111] outline-none focus:border-[#c39540]";
const LABEL = "grid gap-1 text-[12px] font-semibold text-[#6b6458]";
/** שדה לקריאה בלבד (מק״ט שנפתח אוטומטית): אותו גובה ומסגרת, רקע חול */
const READONLY = FIELD.replace("bg-white", "bg-[#f7f4ee]") + " font-bold";
/** שורת התווית: גובה קבוע — תווית עם סוגריים / גרשיים לא מורידה את השדה שלה מתחת לשכן (בעלים 26.10, דוגמה מהמוצר) */
const LABEL_LINE = "block h-[18px] truncate leading-[18px]";
const CARD = "rounded-[20px] border-[1.5px] border-[#e7e2d6] bg-white p-4 sm:p-5";
/** כפתור גלולה — 36, כמו השדות הקטנים (SMALL): פקדים בשורה אחת בגובה אחד */
const PILL = "inline-flex h-9 items-center rounded-full border-[1.5px] px-3.5 text-[14px] font-medium whitespace-nowrap disabled:opacity-50";
const PILL_ON = "border-[#111] bg-[#111] text-white";
const PILL_OFF = "border-[#e7e2d6] bg-white text-[#111] hover:border-[#c39540]";
const BTN = "h-11 rounded-2xl border-[1.5px] border-[#d9d3c4] bg-white px-4 text-[15px] font-semibold text-[#111] disabled:opacity-50";
const BTN_BLACK = "h-11 rounded-2xl border-[1.5px] border-[#111] bg-[#111] px-5 text-[15px] font-semibold text-white disabled:opacity-50";
const GOLD = "linear-gradient(90deg,#c39540,#f2d47f,#c99b45)";

function Cell({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  // התווית בשורה אחת (ארוכה — נחתכת, המלאה בריחוף) והתוכן מלמעלה: שדות באותה שורה באותו גובה ובאותו ראש (בעלים 25.10, סקירה)
  return (
    <label className={`${LABEL} min-w-0 content-start ${wide ? "col-span-2" : ""}`} title={label}>
      <span className={LABEL_LINE}>{label}</span>
      {children}
    </label>
  );
}

function Num({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <Cell label={label}>
      <DecimalInput className={FIELD} value={value} blankZero onValue={onChange} />
    </Cell>
  );
}

/** כרטיס שלב: מספר (זהב = הושלם), כותרת והתוכן */
function Step({ n, title, done, hint, as = "section", tabs, children }: { n: number; title: string; done: boolean; hint?: string; as?: "section" | "article"; tabs?: React.ReactNode; children: React.ReactNode }) {
  const Tag = as;
  return (
    <Tag className={CARD} aria-label={title}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className={`grid size-[30px] flex-none place-items-center rounded-full text-[14px] font-bold ${done ? "bg-[#c39540] text-[#111]" : "bg-[#111] text-white"}`}>{n}</span>
        <h2 className="text-[19px] font-bold">{title}</h2>
        {hint ? <span className="text-[13px] text-[#6b6458]">{hint}</span> : null}
        {tabs}
      </div>
      {children}
    </Tag>
  );
}

const STATUS_TONE: Record<QuoteStatus, string> = { cancelled: "bg-[#f3e3e0] text-[#8a2f1d]", draft: "bg-[#f3efe4] text-[#5c4615]", agent: "bg-[#e6eef8] text-[#1e3f6b]", sent: "bg-[#e3f0ea] text-[#1e5b3c]", order: "bg-[#eeeeee] text-[#444]", superseded: "bg-[#eeeeee] text-[#777]" };

/** טיוטה, או טיוטה שנשלחה רק לסוכן: נערכת במקום, מודפסת מהטופס, בלי גרסה חדשה */
function stillDraft(status: QuoteStatus): boolean {
  return status === "draft" || status === "agent";
}

function StatusTag({ status, extra, quote }: { status: QuoteStatus; extra?: string; quote?: Pick<QuoteCard, "expired" | "validUntil"> }) {
  const { t } = useT();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${STATUS_TONE[status]}`}>
        {QUOTE_STATUS[status]}
        {extra ? ` · ${extra}` : ""}
      </span>
      {/* תוקף ההצעה (rules/quote-expiry.ts): נשלחה ועוד לא הוזמנה — עד מתי; עבר — "פג תוקף" */}
      {quote?.expired ? (
        <span className="rounded-full bg-[#f3e3e0] px-2.5 py-0.5 text-[12px] font-semibold text-[#8a2f1d]" data-testid="quote-expired">
          {t("quote.expired")} · {fmtDate(quote.validUntil)}
        </span>
      ) : status === "sent" && quote?.validUntil ? (
        <span className="text-[12px] text-muted">{t("quote.validUntil", { date: fmtDate(quote.validUntil) })}</span>
      ) : null}
    </span>
  );
}

const sameSheet = (input: Pick<QuoteInput, "sheetW" | "sheetL">, w: number, l: number) =>
  (Math.abs(input.sheetW - w) < 0.5 && Math.abs(input.sheetL - l) < 0.5) || (Math.abs(input.sheetW - l) < 0.5 && Math.abs(input.sheetL - w) < 0.5);
const price = (n: number) => `₪${n.toLocaleString("he-IL", { maximumFractionDigits: 3 })}`;

/**
 * הצעות מחיר — סקיצה א (בעלים 25.10.2026: "צריך להיראות יותר בסגנון של דף סוכן השטח"): רשימת ההצעות והחיפוש מימין,
 * חמישה שלבים — לקוח (+ קליטת לקוח חדש), מוצר (פריט קיים / עבודה חדשה עם מק״ט GL חדש, צורה מהאטלס / קובץ סכין / תמונה),
 * חומר והדפסה (גיליון אופטימלי מהסידור, אחרת ממידות הגיליון המוכרות), גימורים ותחנות, כמויות ומחיר — וסיכום המחיר ללקוח.
 */
function QuotePage() {
  const { t } = useT();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const profile = useProfile();
  /** ההצעה כולה: פריט 1 והפריטים הנוספים (more). הטופס במסך הוא הפריט שבלשונית הפתוחה (בעלים 18.11) */
  const [whole, setWhole] = useState<QuoteInput>(() => newQuoteInput());
  const [tab, setTab] = useState(0);
  const at = Math.min(tab, whole.more.length);
  const form = useMemo(() => itemAt(whole, at), [whole, at]);
  /** שינוי בפריט של הלשונית שהייתה פתוחה כשהפעולה התחילה (גם פעולה שמסתיימת אחרי מעבר לשונית) */
  function setForm(next: QuoteInput | ((cur: QuoteInput) => QuoteInput)) {
    setWhole((w) => putItem(w, at, typeof next === "function" ? next(itemAt(w, at)) : next));
  }
  /** מבלט במחסן לפי DOT — לחישוב המכתב של כל הפריטים, לא רק של הלשונית הפתוחה */
  const [dieStore, setDieStore] = useState<Record<string, boolean | null>>({});
  /** הרשימה או ההצעה הפתוחה (בעלים 26.10.2026: "לאחר לחיצה על הצעה חדשה דף ההצעות יעלם") */
  const [view, setView] = useState<"list" | "quote">("list");
  /** כלי הסידור פתוח — על הלשונית של הכפתור שנלחץ (אטלס = ממידות, קובץ סכין, תמונה) */
  const [nestStart, setNestStart] = useState<"file" | "gen" | "photo" | null>(null);
  /** הגיליונות האפשריים לסידור (ספירה מהירה) והגיליון הזול ליחידה */
  const [plan, setPlan] = useState<SheetOption[] | null>(null);
  const [planBusy, setPlanBusy] = useState("");
  /** ההצעה שנטענה (או נשמרה) — null = הצעה חדשה שעוד לא נשמרה */
  const [current, setCurrent] = useState<QuoteCard | null>(null);
  const [versions, setVersions] = useState<QuoteCard[]>([]);
  const [customers, setCustomers] = useState<CustomerCard[]>([]);
  const [items, setItems] = useState<ItemCard[]>([]);
  /** הפריטים של הלקוח שבהצעה (ניהול פריטים) */
  const [custItems, setCustItems] = useState<ItemRow[]>([]);
  const [rules, setRules] = useState<QuoteRuleView | null>(null);
  const [contacts, setContacts] = useState<QuoteContact[]>([]);
  /** איש הקשר של ההצעה (ברירת המחדל לשליחה), ועוד נמענים מסומנים */
  const [contactId, setContactId] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [draftContact, setDraftContact] = useState({ name: "", role: "", email: "", phone: "" });
  /** איש הקשר שנערך בטופס (בעלים 17.11); ריק — הוספה */
  const [editingContact, setEditingContact] = useState("");
  /** הסוכנים במפעל — הסוכן של ההצעה חותם על המכתב (בעלים 17.11) */
  const [agents, setAgents] = useState<{ userId: string; name: string }[]>([]);
  const [list, setList] = useState<QuoteCard[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"" | QuoteStatus>("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState<QuoteCard | null>(null);
  /** המכתב לצירוף (מצויר מחוץ למסך ונעטף כ־PDF) */
  const [mailSheet, setMailSheet] = useState<QuoteCard | null>(null);
  const mailRef = useRef<HTMLDivElement>(null);
  /** מה ידוע על ה־DOT: מבלט במחסן, יח׳ במבלט, אריזת מאסטר, גיליונות במשטח */
  const [dot, setDot] = useState<DotInfo | null>(null);
  const [marginFill, setMarginFill] = useState("");
  const [orderTier, setOrderTier] = useState(0);
  const [showCost, setShowCost] = useState(true);
  const dirty = !current || JSON.stringify(current.input) !== JSON.stringify(whole) || current.contactId !== contactId;
  // הצעה שנשלחה (ולא נערכה) מוצגת עם המחירון שנשלחה איתו; טיוטה — המחירון הנוכחי
  const book = (current && !stillDraft(current.status) && !dirty ? current.book : null) ?? rules ?? defaultRules();
  const priced = useMemo(() => calcQuote(form, book, dot?.dieInStore ?? null), [form, book, dot]);
  const block = customerBlock(priced);
  /** לכל מדרגה מחושבת — המקום שלה ב־form.tiers (מדרגה ריקה באמצע מדולגת בחישוב) */
  const tierIndex = form.tiers.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0);

  const loadCustomers = useCallback(() => void listCustomers().then((res) => res.ok && setCustomers(res.data)), []);
  useEffect(() => {
    loadCustomers();
    void listItems().then((res) => res.ok && setItems(res.data));
    void getQuoteRules().then((res) => res.ok && setRules(res.data));
  }, [loadCustomers]);

  // חזרה מקליטת לקוח: ההצעה שהייתה פתוחה, עם הלקוח החדש. בלי לקוח (חץ החזרה, ביטול) — כמו שהייתה
  useEffect(() => {
    const name = search.customer?.trim();
    if (!name && !search.resume) return;
    let stash: { form: QuoteInput; currentId: string; contactId: string } | null = null;
    try {
      stash = JSON.parse(safeSession.getItem(INTAKE_STASH) ?? "null");
      safeSession.removeItem(INTAKE_STASH);
    } catch {
      stash = null;
    }
    void (async () => {
      if (stash?.currentId) await open(stash.currentId);
      if (name) {
        setWhole((cur) => ({ ...(stash?.form ?? cur), customer: name, shipZone: "" }));
        setTab(0);
        setContactId("");
        setInfo(`הלקוח ${name} נקלט`);
        loadCustomers();
      } else if (stash) {
        setWhole(readQuoteInput(stash.form));
        setTab(0);
        setContactId(stash.contactId);
      }
      void navigate({ to: "/quote", search: {}, replace: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.customer, search.resume]);

  const loadList = useCallback(
    async (more = false) => {
      const res = await searchQuotes({ data: { q, status, offset: more ? list.length : 0 } });
      if (!res.ok) return setError(res.error);
      setList((cur) => (more ? [...cur, ...res.data.rows] : res.data.rows));
      setTotal(res.data.total);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, status],
  );
  useEffect(() => {
    const t = window.setTimeout(() => void loadList(), 200);
    return () => window.clearTimeout(t);
  }, [loadList]);

  // אנשי הקשר והפריטים של הלקוח שבטופס
  const customer = form.customer.trim();
  const loadCustItems = useCallback(() => {
    if (!customer) return setCustItems([]);
    void listItemsPage({ data: { customer, status: "open" } }).then((res) => res.ok && setCustItems(res.data.rows));
  }, [customer]);
  useEffect(() => {
    void quoteAgents({ data: "" }).then((res) => res.ok && setAgents(res.data.agents));
  }, []);
  useEffect(() => {
    if (!customer) {
      setContacts([]);
      setCustItems([]);
      return;
    }
    const t = window.setTimeout(() => {
      void listContacts({ data: customer }).then((res) => res.ok && setContacts(res.data));
      loadCustItems();
    }, 250);
    return () => window.clearTimeout(t);
  }, [customer, loadCustItems]);

  // DOT: מחסן המבלטים ואריזת המאסטר. ממלא רק שדות שלא הוקלדו ידנית
  const dotText = form.dot.trim();
  useEffect(() => {
    if (!dotText) return setDot(null);
    let live = true;
    const t = window.setTimeout(() => {
      void quoteDotInfo({ data: { dot: dotText, paperId: form.paperId, gsm: form.gsm, quoteId: current?.id ?? "" } }).then((res) => {
        if (!live || !res.ok) return;
        const info = res.data;
        setDot(info);
        setDieStore((m) => ({ ...m, [dotText]: info.dieInStore }));
        setForm((cur) => {
          if (cur.dot.trim() !== dotText) return cur;
          const next = { ...cur, sources: { ...cur.sources } };
          const fill = (field: "ups" | "perCarton" | "cartonsPerPallet" | "sheetsPerPallet", value: number, from: string) => {
            if (value <= 0 || cur.sources[field] === "manual" || cur.sources[field] === "file") return;
            next[field] = value;
            next.sources[field] = from;
          };
          fill("ups", info.ups, info.upsFrom);
          fill("perCarton", info.perCarton, info.packFrom);
          fill("cartonsPerPallet", info.cartonsPerPallet, info.packFrom);
          fill("sheetsPerPallet", info.sheetsPerPallet, info.palletFrom);
          return JSON.stringify(next) === JSON.stringify(cur) ? cur : next;
        });
      });
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dotText, form.paperId, form.gsm]);

  const names = useMemo(() => customerOptions(customers), [customers]);
  const itemOptions = useMemo(
    () => [
      ...custItems.map((item) => ({ value: item.code, hint: item.description, group: "פריטים של הלקוח", rank: 0, id: `c:${item.id}` })),
      ...items.filter((item) => !custItems.some((c) => c.code === item.itemCode)).map((item) => ({ value: item.itemCode, hint: item.description, group: "כל הפריטים", rank: 1, id: item.id })),
    ],
    [items, custItems],
  );
  const descriptions = useMemo(
    () => [
      ...custItems.filter((item) => item.description.trim()).map((item) => ({ value: item.description, hint: item.code, group: "פריטים של הלקוח", rank: 0, id: `c:${item.id}` })),
      ...items.filter((item) => item.description.trim()).map((item) => ({ value: item.description, hint: item.itemCode, group: "תיאורים שמורים", rank: 1, id: item.id })),
    ],
    [items, custItems],
  );
  const cities = useMemo(() => [...asOptions(customers.map((row) => row.city), "ערים של לקוחות", 0), ...asOptions(CITIES, "ערים", 1)], [customers]);
  const card = customers.find((row) => row.name.trim() === customer);
  // תנאי תשלום: מה שנבחר בהצעה, אחרת מכרטיס הלקוח; לקוח חדש — חובה לבחור לפני מכתב ללקוח
  const terms = quoteTerms(form.paymentTerms, card?.paymentTerms);
  const letterBlock = block || (terms ? "" : "חסרים תנאי תשלום — לקוח בלי תנאים בכרטיס: בוחרים בהצעה");
  const mainContact = contacts.find((c) => c.id === contactId) ?? null;
  const recipients = [...new Set([mainContact?.email ?? "", ...extra].filter(Boolean))];

  function patch(partial: Partial<QuoteInput>) {
    setForm((cur) => ({ ...cur, ...partial }));
  }
  function setCustomer(value: string) {
    const hit = customers.find((row) => row.name.trim() === value.trim());
    patch(hit?.city ? { customer: value, shipCity: hit.city, shipZone: "" } : { customer: value });
    setContactId("");
    setExtra([]);
  }
  function pickCustomer(option: SuggestOption) {
    const hit = option.id ? customers.find((row) => row.id === option.id) : undefined;
    patch({ customer: option.value, shipCity: form.shipCity || hit?.city || option.extra || "", shipZone: "" });
    setContactId("");
    setExtra([]);
    // הסוכן מכרטיס הלקוח, כשעוד לא נבחר סוכן להצעה
    void quoteAgents({ data: option.value }).then((res) => {
      if (res.ok && res.data.customerAgent) setForm((cur) => (cur.agentId ? cur : { ...cur, agentId: res.data.customerAgent }));
    });
  }
  function pickItem(option: SuggestOption) {
    const mine = option.id?.startsWith("c:") ? custItems.find((row) => `c:${row.id}` === option.id) : undefined;
    if (mine) return patch({ itemCode: mine.code, description: mine.description, dot: form.dot || mine.dot, newItem: false });
    const found = items.find((row) => row.id === option.id);
    patch(found ? { itemCode: found.itemCode, description: found.description, newItem: false } : { itemCode: option.value, newItem: false });
  }
  /** לקוח שלא קיים: קליטה מלאה בדף הלקוח, וחזרה להצעה כמו שהייתה */
  function startIntake() {
    try {
      safeSession.setItem(INTAKE_STASH, JSON.stringify({ form: whole, currentId: current?.id ?? "", contactId }));
    } catch {
      // בלי sessionStorage — חוזרים להצעה חדשה עם הלקוח
    }
    void navigate({ to: "/customers/new", search: { name: customer, back: "/quote?resume=1" } });
  }

  /** שינויים שלא נשמרו בהצעה הפתוחה — שואלים לפני שעוזבים אותה */
  const leaveOk = () => !current || !dirty || window.confirm(`בהצעה ${current.quoteNo} יש שינויים שלא נשמרו. לעזוב בלי לשמור?`);

  /** "+ הצעה חדשה": נפתחת מיד כטיוטה עם מספר, והרשימה נסגרת (בעלים 26.10.2026) */
  async function startNew() {
    if (!leaveOk()) return;
    setBusy(true);
    try {
      const res = await startQuote();
      if (!res.ok) return setError(res.error);
      await open(res.data.id);
      setInfo(`הצעה חדשה ${res.data.quoteNo} — נשמרה כטיוטה`);
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    const res = await getQuote({ data: id });
    if (!res.ok) return setError(res.error);
    setCurrent(res.data.quote);
    setVersions(res.data.versions);
    setWhole(res.data.quote.input);
    setTab(0);
    setOrderTier(0);
    setContactId(res.data.quote.contactId);
    setExtra([]);
    setPlan(null);
    setError("");
    setInfo("");
    setView("quote");
  }

  /** שמירה: טיוטה במקום; נשלחה / הזמנה — גרסה חדשה. מחזיר את ההצעה השמורה */
  async function save(): Promise<QuoteCard | null> {
    const res = await saveQuote({ data: { input: whole, id: current?.id ?? "", contactId } });
    if (!res.ok) {
      setError(res.error);
      return null;
    }
    const got = await getQuote({ data: res.data.id });
    if (!got.ok) {
      setError(got.error);
      return null;
    }
    setCurrent(got.data.quote);
    setVersions(got.data.versions);
    // עבודה חדשה: המק״ט GL שנפתח בשמירה חוזר לטופס
    // וגם פריט נוסף ריק שלא נשמר — יוצא מהטופס
    const codes = (input: QuoteInput) => JSON.stringify(quoteItems(input).map((item) => item.itemCode));
    if (codes(got.data.quote.input) !== codes(whole)) {
      setWhole(got.data.quote.input);
      loadCustItems();
    }
    setInfo(
      res.data.newVersion
        ? `נשמרה גרסה ${res.data.version} (${res.data.quoteNo}). מה שנשלח ללקוח נשאר כמו שהיה`
        : `נשמרה הצעה ${res.data.quoteNo}${form.newItem && !form.itemCode && got.data.quote.input.itemCode ? ` · נפתח פריט חדש ${got.data.quote.input.itemCode}` : ""}`,
    );
    void loadList();
    return got.data.quote;
  }

  /** הדפסה / שליחה / הזמנה פועלות על מה ששמור: שינוי שלא נשמר — נשמר קודם */
  async function saved(): Promise<QuoteCard | null> {
    return dirty ? save() : current;
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  const onSave = () => run(async () => void (await save()));
  const onPrint = () =>
    run(async () => {
      // הצעה שנשלחה / הפכה להזמנה מודפסת כמו ששמורה, בלי גרסה חדשה (בעלים 17.11: "ניתן להדפיס את ההצעה גם היא נקלטת ולא טיוטה")
      if (current && !stillDraft(current.status)) return setPrinting(current);
      if (letterBlock) return setError(`אי אפשר להדפיס: ${letterBlock}`);
      const quote = await saved();
      if (quote) setPrinting(quote);
    });
  const onCancelQuote = (undo: boolean) =>
    run(async () => {
      if (!current) return;
      const res = await cancelQuote({ data: { id: current.id, undo } });
      if (!res.ok) return setError(res.error);
      await open(current.id);
      void loadList();
    });
  const onConvert = () =>
    run(async () => {
      const quote = await saved();
      if (!quote) return;
      // תוקף ההצעה פג: אדם מאשר, והשרת בודק שוב (allowExpired)
      if (quote.expired && !window.confirm(t("quote.expiredConfirm", { date: fmtDate(quote.validUntil) }))) return;
      const res = await convertQuote({ data: { id: quote.id, tier: orderTier, item: at, allowExpired: quote.expired } });
      if (!res.ok) return setError(res.error);
      // הפקע נפתחה עם התהליך מההצעה: היא כבר במסך השחרור
      void navigate({ to: "/release", search: { wo: res.data.woId } });
    });
  const agentContact = contacts.find((c) => c.agent) ?? null;
  /** חלון השליחה (the owner 6.12): הנמענים רק מאנשי הקשר של כרטיס הלקוח (מייל ו/או נייד לכל אחד); חסר — משלימים בעריכת איש הקשר, והוא נשמר */
  const [dlg, setDlg] = useState<{ email: boolean; wa: boolean; mailIds: string[]; waId: string; message: string; agentId: string; agentMail: boolean; agentWa: boolean } | null>(null);
  /** סוכני המפעל עם המייל והנייד מהחשבון / מהכרטיס שלהם (the owner 7.12: שליחה לסוכן או לנמעני הלקוח, או לשניהם) */
  const [agentBook, setAgentBook] = useState<QuoteAgentContact[]>([]);
  const [fill, setFill] = useState({ email: "", phone: "" });
  /** מילוי מייל / נייד חסרים של הסוכן בחלון: נשמר ברשומת הסוכן, ותופס לכל ההצעות ולכל מקום באתר */
  async function saveAgentFill(field: "email" | "phone") {
    if (!dlg?.agentId) return;
    const res = await setQuoteAgentContact({ data: { userId: dlg.agentId, email: field === "email" ? fill.email : "", phone: field === "phone" ? fill.phone : "" } });
    if (!res.ok) return setError(res.error);
    setError("");
    setAgentBook((cur) => cur.map((a) => (a.userId === res.data.userId ? res.data : a)));
    setFill((cur) => ({ ...cur, [field]: "" }));
  }
  /** בוט הוואטסאפ דולק? null = עוד לא נטען. כבוי: טאב wa.me נפתח מראש בלחיצה; דולק: אף פעם לא נפתח טאב */
  const [botOn, setBotOn] = useState<boolean | null>(null);
  const openDialog = () => {
    void quoteWaBotOn({ data: "" }).then((res) => res.ok && setBotOn(res.data.enabled));
    const custContacts = contacts.filter((c) => !c.agent);
    const pre = custContacts.filter((c) => c.email && (c.id === contactId || extra.includes(c.email)));
    const first = pre[0] ?? custContacts.find((c) => c.email) ?? null;
    const base = pre.length ? pre : first ? [first] : [];
    setDlg({ email: true, wa: false, mailIds: base.map((c) => c.id), waId: base.find((c) => c.phone)?.id ?? "", message: t("quote.send.greeting"), agentId: form.agentId, agentMail: false, agentWa: false });
    void quoteAgentContacts({ data: "" }).then((res) => {
      if (!res.ok) return;
      setAgentBook(res.data);
      setDlg((cur) => (cur ? { ...cur, agentId: defaultAgent(cur.agentId, res.data) } : cur));
    });
  };
  const dlgMail = dlg ? contacts.filter((c) => !c.agent && dlg.mailIds.includes(c.id) && c.email) : [];
  const dlgWa = dlg ? contacts.find((c) => !c.agent && c.id === dlg.waId && c.phone) ?? null : null;
  const dlgAgent = dlg ? agentBook.find((a) => a.userId === dlg.agentId) ?? null : null;
  const agentTicked = !!dlg && !!dlgAgent && (dlg.email ? dlg.agentMail : false);
  const agentWaTicked = !!dlg && !!dlgAgent && dlg.wa && dlg.agentWa;
  /** למה אי אפשר לשלוח עכשיו (מוצג ליד הכפתור ובחלון), ריק = אפשר */
  const sendBlock = current?.status === "cancelled" ? t("quote.send.cancelled") : letterBlock ? t("quote.send.blocked", { why: letterBlock }) : "";
  const dlgError = dlg
    ? sendRecipientsError(
        {
          email: dlg.email,
          wa: dlg.wa,
          emails: [...dlgMail.map((c) => c.email), ...(agentTicked && dlgAgent ? [dlgAgent.email] : [])],
          phones: [...(dlgWa ? [dlgWa.phone ?? ""] : []), ...(agentWaTicked && dlgAgent ? [dlgAgent.phone] : [])],
        },
        (a) => a !== "",
      )
    : "";
  const onDialogSend = () =>
    run(async () => {
      if (!dlg || dlgError) return;
      if (sendBlock) return setError(sendBlock);
      // טאב wa.me נפתח מיד בלחיצה (אחרת הדפדפן חוסם אותו אחרי השליחה במייל) — אבל רק כשהבוט כבוי ויידרש; עם בוט דולק אין טאב בכלל
      let win = dlg.wa && botOn === false ? window.open("", "_blank") : null;
      if (win) win.opener = null;
      let tabUsed = false;
      try {
        // סוכן בלבד = "נשלחה לסוכן"; עם נמעני לקוח — השרת שולח גם לסוכן (עותק) ומסמן נשלחה
        const toAgent = dlgMail.length === 0 && agentTicked;
        const quote = dlg.email ? await sendMail(toAgent, dlgMail.map((c) => c.email), dlg.message, agentTicked ? dlg.agentId : "") : await saved();
        if (!quote) return;
        if (dlg.wa) {
          const targets = [...(dlgWa ? [{ phone: dlgWa.phone ?? "", agent: false }] : []), ...(agentWaTicked && dlgAgent ? [{ phone: dlgAgent.phone, agent: true }] : [])];
          // קודם הבוט של המפעל (PDF + הודעה); כבוי או בלי קובץ — wa.me כמו קודם (טאב אחד: רק לנמען הראשון)
          const pdf = targets.length ? (dlg.email ? lastPdf.current : await makePdf(quote)) : "";
          let fallbackOpened = false;
          let skipped = 0;
          for (const target of targets) {
            const tail = target.phone.replace(/\D/g, "").slice(-4);
            let state: "queued" | "dry" | "off" | "nofile" = "off";
            if (pdf) {
              const res = await sendQuoteWaBot({ data: { id: quote.id, phone: target.phone, pdf, message: dlg.message, toAgent: target.agent } });
              if (!res.ok) return void setError(res.error);
              state = res.data.state;
            }
            if (state === "queued" || state === "dry") {
              setInfo(t(state === "dry" ? "quote.wa.botDry" : "quote.wa.botSent", { no: quote.quoteNo, tail }));
            } else if (fallbackOpened) {
              skipped += 1;
            } else {
              const url = quoteWaUrl(target.phone, quoteWaText({ quoteNo: quote.quoteNo, customer: quote.customer, signer: signerOf(quote), toAgent: target.agent, message: dlg.message }));
              if (!url) return;
              // הבוט נכשל בלי טאב מוכן (למשל אין קובץ): נפתח עכשיו; הדפדפן עלול לחסום, ואז ההודעה נשארת בלי טאב
              if (!win) win = window.open("", "_blank");
              if (win) { win.opener = null; win.location.href = url; tabUsed = true; }
              void logQuoteWa({ data: { id: quote.id, tail, toAgent: target.agent } });
              fallbackOpened = true;
              setInfo(`${t("quote.wa.botOff")}. ${t("quote.wa.opened", { no: quote.quoteNo })}`);
            }
          }
          if (skipped) setInfo(`${t("quote.wa.botOff")}. ${t("quote.send.waSkipped", { n: String(skipped) })}`);
        }
        await open(quote.id);
        void loadList();
        setDlg(null);
      } finally {
        // כל יציאה (שגיאה, return מוקדם, חריגה) שלא השתמשה בטאב — סוגרת אותו; לא נשאר טאב ריק
        if (win && !tabUsed) win.close();
      }
    });
  /** המכתב מצויר מחוץ למסך ונעטף כ־PDF (base64); אותו PDF למייל ולבוט. נכשל — מציג שגיאה ומחזיר "" */
  const lastPdf = useRef("");
  async function makePdf(quote: QuoteCard): Promise<string> {
    setMailSheet(quote);
    await new Promise((r) => window.setTimeout(r, 60));
    const node = mailRef.current;
    if (!node) { setError("לא הצלחתי להכין את המכתב"); return ""; }
    try {
      lastPdf.current = toBase64(jpegsToPdf(await sheetsToJpeg(node, ".quote-sheet")));
      return lastPdf.current;
    } catch (e) {
      setError(`לא הצלחתי להכין את ה־PDF: ${e instanceof Error ? e.message : ""}`);
      return "";
    } finally {
      setMailSheet(null);
    }
  }
  /** שליחה במייל (הנתיב הקיים); מחזיר את ההצעה, או null אם נכשל */
  async function sendMail(toAgent: boolean, to: string[], message: string, agentId = ""): Promise<QuoteCard | null> {
    {
      if (toAgent && !agentId && !form.agentId) { setError("בחרו סוכן להצעה"); return null; }
      if (!toAgent && !to.length) { setError("בחרו איש קשר לשליחה (או הוסיפו אחד)"); return null; }
      if (letterBlock) { setError(`אי אפשר לשלוח: ${letterBlock}`); return null; }
      const quote = await saved();
      if (!quote) return null;
      const pdf = await makePdf(quote);
      if (!pdf) return null;
      const res = await sendQuote({ data: toAgent ? { id: quote.id, to: [], contactId: "", pdf, toAgent: true, agentId, message } : { id: quote.id, to, contactId, pdf, agentId, message } });
      if (!res.ok) { setError(res.error); return null; }
      await open(quote.id);
      setInfo(toAgent ? `ההצעה ${quote.quoteNo} נשלחה לסוכן (${res.data.sentTo}). ללקוח עוד לא נשלחה` : `ההצעה ${quote.quoteNo} נשלחה ל־${res.data.sentTo} (מ־Gmail, בחתימת ${res.data.sentBy})`);
      void loadList();
      return quote;
    }
  }

  /** המבלט והחיובים של ההצעה שבמכתב — מה ששמור בה (ובמחירון שלה), לא מה שבטופס כרגע */
  function letterTools(q: QuoteCard): { newDie: boolean; charges: typeof priced.charges; more: { newDie: boolean; charges: typeof priced.charges }[] } {
    const calcs = quoteItems(q.input).map((item, i) => (q === current && !dirty && i === at ? priced : calcQuote(item, q.book ?? book, dieStore[item.dot.trim()] ?? null)));
    const [first, ...rest] = calcs;
    return { newDie: first!.newDie, charges: first!.charges, more: rest.map((calc) => ({ newDie: calc.newDie, charges: calc.charges })) };
  }
  // הפריטים שלא בלשונית הפתוחה: המבלט במחסן לפי ה־DOT שלהם (בשביל המכתב)
  useEffect(() => {
    quoteItems(whole).forEach((item, i) => {
      const key = item.dot.trim();
      if (i === at || !key || key in dieStore) return;
      setDieStore((m) => ({ ...m, [key]: null }));
      void quoteDotInfo({ data: { dot: key, paperId: item.paperId, gsm: item.gsm, quoteId: current?.id ?? "" } }).then((res) => res.ok && setDieStore((m) => ({ ...m, [key]: res.data.dieInStore })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whole, at]);
  /** מעבר לשונית פריט: הסידור והמדרגה להזמנה — של הפריט */
  function goTab(i: number) {
    setTab(i);
    setPlan(null);
    setOrderTier(0);
    setNestStart(null);
  }
  /** מי חותם על המכתב: הסוכן של ההצעה, אחרת מי שמכין אותה */
  function signerOf(q: QuoteCard): string {
    return agents.find((a) => a.userId === q.input.agentId)?.name || profile.displayName || "מכירות";
  }
  function closeContactForm() {
    setDraftContact({ name: "", role: "", email: "", phone: "" });
    setEditingContact("");
    setAdding(false);
  }
  async function saveContact() {
    if (editingContact) {
      const before = contacts.find((c) => c.id === editingContact);
      const res = await updateContact({ data: { id: editingContact, ...draftContact } });
      if (!res.ok) return setError(res.error);
      setContacts((cur) => cur.map((c) => (c.id === res.data.id ? { ...c, ...res.data } : c)));
      if (before && before.email !== res.data.email) setExtra((cur) => cur.map((x) => (x === before.email ? res.data.email : x)));
      closeContactForm();
      return setError("");
    }
    const res = await addContact({ data: { customer, ...draftContact } });
    if (!res.ok) return setError(res.error);
    setContacts((cur) => [...cur, res.data]);
    if (!contactId) setContactId(res.data.id);
    else setExtra((cur) => [...cur, res.data.email]);
    closeContactForm();
    setError("");
  }
  /** עריכת איש קשר קיים — גם מכרטיס הלקוח (בעלים 17.11) */
  function editContact(c: QuoteContact) {
    setEditingContact(c.id);
    setDraftContact({ name: c.name, role: c.fromCard ? "" : c.role, email: c.email, phone: c.phone ?? "" });
    setAdding(true);
  }
  async function dropContact(c: QuoteContact) {
    if (!window.confirm(`להסיר את ${c.name} מאנשי הקשר של ${customer}?`)) return;
    const res = await removeContact({ data: c.id });
    if (!res.ok) return setError(res.error);
    setContacts((cur) => cur.filter((x) => x.id !== c.id));
    if (contactId === c.id) setContactId("");
    setExtra((cur) => cur.filter((x) => x !== c.email));
    closeContactForm();
    setError("");
  }

  /* ───── הגיליון: אופטימלי מהסידור (בעלים 25.10.2026: "מידת הנייר אם בוחרים קובץ או אטלס היא אופטימלית") ───── */

  /**
   * הסידור על גיליון אחר: סידור מלא של אותה יחידה (dieNest), והגיליון נכנס להצעה. הספירה המהירה (ups) יכולה לתת יותר
   * מהסידור המלא בזמן קצר — אז מסדרים שוב בזמן ארוך יותר ולוקחים את הטוב; על הכפתור — מה שבאמת סודר
   */
  async function applySheet(option: { w: number; l: number; ups?: number }, base: QuoteInput) {
    const layout = base.layout;
    if (!layout) return patch({ sheetW: option.w, sheetL: option.l });
    setPlanBusy(`מסדר על ${option.w}×${option.l}…`);
    try {
      const nestOn = (timeLimit: number) =>
        dieNest({
          data: {
            ref: layout.files.source,
            name: layout.files.sourceName,
            from: layout.from === "pdf" || layout.from === "cf2" ? "file" : layout.from,
            settings: { ...layout.settings, sheetW: option.w * 10, sheetH: option.l * 10, timeLimit },
          },
        });
      let res = await nestOn(5);
      if (res.ok && res.data.layout && option.ups && res.data.layout.ups < option.ups) {
        const again = await nestOn(15);
        if (again.ok && again.data.layout && again.data.layout.ups > res.data.layout.ups) res = again;
      }
      if (!res.ok) return setError(res.error);
      if (!res.data.layout) return setError(`היחידה לא נכנסת בגיליון ${option.w}×${option.l}`);
      const next: QuoteLayout = { ...res.data.layout, files: { ...res.data.layout.files, die: layout.files.die } };
      setForm((cur) => ({ ...applyLayout(cur, next), sheetW: option.w, sheetL: option.l }));
      setPlan((cur) => cur?.map((o) => (o.w === option.w && o.l === option.l ? { ...o, ups: next.ups } : o)) ?? cur);
    } finally {
      setPlanBusy("");
    }
  }

  /** הגיליונות המוכרים לסידור; auto — הזול ליחידה (לפחות 1000 ריצות) נכנס להצעה */
  async function checkSheets(base: QuoteInput, auto: boolean) {
    if (!base.layout) return;
    setPlanBusy("בודק את הגיליונות המוכרים…");
    const res = await quoteSheetPlan({ data: { input: base } });
    setPlanBusy("");
    if (!res.ok) return setError(res.error);
    setPlan(res.data);
    const best = res.data.find((o) => o.best);
    // מבלט קיים במחסן קובע את הסידור — לא מחליפים גיליון לבד
    if (auto && best && !sameSheet(base, best.w, best.l) && !dot?.dieInStore) await applySheet(best, base);
  }

  function applyFromTool(layout: QuoteLayout) {
    const next = { ...applyLayout(form, layout), sheetW: layout.settings.sheetW / 10, sheetL: layout.settings.sheetH / 10 };
    setForm(next);
    setNestStart(null);
    setPlan(null);
    void checkSheets(next, true);
  }

  /** מדרגת כמות: כמות ראשונה היא גם qty של ההזמנה */
  function setTier(i: number, value: string) {
    const tiers = [...form.tiers];
    tiers[i] = Math.max(0, Math.round(Number(value) || 0));
    patch({ tiers, qty: tiers.find((n) => n > 0) ?? 0 });
  }
  function removeTier(i: number) {
    const tiers = form.tiers.filter((_, j) => j !== i);
    patch({ tiers, sale: form.sale.filter((_, j) => j !== i), tierMargins: form.tierMargins.filter((_, j) => j !== i), qty: tiers.find((n) => n > 0) ?? 0 });
    setOrderTier(0);
  }
  /** המדרגה של form.tiers[i] בחישוב (מדרגה ריקה באמצע לא מחושבת) */
  const tierAt = (i: number) => {
    const k = tierIndex.indexOf(i);
    return k >= 0 ? priced.tiers[k] : undefined;
  };
  const padded = <T,>(list: T[], fill: T) => [...list, ...Array.from({ length: Math.max(0, form.tiers.length - list.length) }, () => fill)];
  /** מחיר שהוקלד: המדרגה במחיר קבוע (המרווח מוצג ממנו, ולא נעול) */
  function setSale(i: number, value: string) {
    const sale = padded(form.sale, 0);
    const n = Number(value);
    sale[i] = Number.isFinite(n) && n > 0 ? n : 0;
    const tierMargins = padded(form.tierMargins, null);
    tierMargins[i] = null;
    patch({ sale, tierMargins });
  }
  /**
   * מרווח למדרגה (בעלים 26.10.2026: "כל מדרגת כמות יהיה שליטה על המרווח עבורה"): המחיר ליחידה נגזר מהעלות ומשתנה איתה.
   * ריק — המרווח לא נעול, והמחיר נשאר כמו שהוא
   */
  function setTierMargin(i: number, text: string) {
    const tierMargins = padded(form.tierMargins, null);
    const raw = text.trim();
    // שדה שנמחק בזמן הקלדה — עוד לא מרווח; מחיר מוקלד משחרר את הנעילה
    if (!raw) return;
    const m = Number(raw);
    if (!Number.isFinite(m)) return;
    tierMargins[i] = m;
    const sale = padded(form.sale, 0);
    const tier = tierAt(i);
    if (tier) sale[i] = tierSaleFromMargin(tier, m, form.toolMargins);
    patch({ tierMargins, sale });
  }
  /** מרווח אחד לכל המדרגות (כל אחת נשארת ניתנת לשינוי) */
  function fillFromMargin() {
    const pct = Number(marginFill);
    if (!marginFill.trim() || !Number.isFinite(pct)) return;
    patch({
      tierMargins: form.tiers.map(() => pct),
      sale: form.tiers.map((_, i) => {
        const tier = tierAt(i);
        return tier ? tierSaleFromMargin(tier, pct, form.toolMargins) : 0;
      }),
    });
  }
  /** מרווח משלו למבלט חדש / לגלופות (בעלים 26.10.2026); ריק — במרווח המדרגה. מדרגות עם מרווח מתעדכנות לבד */
  function setToolMargin(id: string, text: string) {
    const toolMargins = { ...form.toolMargins };
    const raw = text.trim();
    if (!raw) delete toolMargins[id];
    else {
      const m = Number(raw);
      if (!Number.isFinite(m)) return;
      toolMargins[id] = m;
    }
    patch({ toolMargins });
  }
  /** מחיר המבלט ללקוח בשורה נפרדת; ריק — מהעלות והמרווח */
  function setDiePrice(text: string) {
    const raw = text.trim();
    if (!raw) return patch({ diePrice: null });
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) patch({ diePrice: Math.round(n * 100) / 100 });
  }
  /** תוספת מחוץ למחיר היחידה (בעלים 12.11: "לדוגמא לתוספת הטבעה"): שינוי שורה, הוספה והסרה */
  function setExtraLine(i: number, change: Partial<QuoteExtra>) {
    patch({ extras: form.extras.map((row, k) => (k === i ? { ...row, ...change } : row)) });
  }
  /** שלב חופשי ("+ שלב", בעלים 2.12): שינוי שורה; הוספה והסרה בכפתורים */
  function setCustomStep(i: number, change: Partial<CustomStep>) {
    patch({ customSteps: form.customSteps.map((row, k) => (k === i ? { ...row, ...change } : row)) });
  }
  /** עלות כלי שהוקלדה (גלופות לפי הגרפיקה, מבלט מהסכינאי); ריק — מהמחירון */
  function setToolCost(id: string, text: string) {
    const prices = { ...form.prices };
    const raw = text.trim();
    if (!raw) delete prices[id];
    else {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) return;
      prices[id] = Math.round(n * 100) / 100;
    }
    patch({ prices });
  }

  // מדרגה עם מרווח נעול: המחיר ליחידה נגזר מהעלות — שינוי בעבודה, בכלים או במרווח הכלים מעדכן אותו
  useEffect(() => {
    let changed = false;
    const sale = padded(form.sale, 0);
    form.tiers.forEach((_, i) => {
      const m = form.tierMargins[i];
      const tier = tierAt(i);
      if (m == null || !tier) return;
      const want = tierSaleFromMargin(tier, m, form.toolMargins);
      if (Math.abs((sale[i] ?? 0) - want) > 0.0004) {
        sale[i] = want;
        changed = true;
      }
    });
    if (changed) patch({ sale });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priced]);
  /** יח׳ במבלט בזמן הקלדה: אפשר למחוק את הספרה ולהקליד חדשה (בלי זה ה־1 חוזר מיד) */
  const [upsDraft, setUpsDraft] = useState<string | null>(null);
  /** שדה שהגיע מה־DOT ותוקן ביד: נשאר ידני */
  function setManual(field: "ups" | "perCarton" | "cartonsPerPallet" | "sheetsPerPallet", value: string) {
    const n = Math.max(0, Math.round(Number(value) || 0));
    patch({ [field]: field === "ups" ? Math.max(1, n) : n, sources: { ...form.sources, [field]: "manual" } });
  }
  function sourceTag(field: string): string {
    const from = form.sources[field];
    return from === "manual" ? " · ידני" : from === "file" ? " · מקובץ הסכין" : from ? ` · ${from}` : "";
  }

  const finishing = STEPS.filter((step) => !AUTO_STEPS.has(step.id));
  /** השם של מה שנבחר בתחנה — על הכפתור שלה */
  function pickName(stepId: string): string {
    const options = book.stations.find((row) => row.stepId === stepId)?.options ?? [];
    if (stepId === "mount") return [(options.length ? options : MOUNT_TYPES).find((row) => row.id === mountType(form))?.name ?? "", fluteOf(form) ? `גל ${fluteOf(form)}` : ""].filter(Boolean).join(" ");
    if (stepId === "pack") return form.perCarton ? `${heNum(form.perCarton)} בקרטון` : "";
    if (stepId === "ship") return form.shipCity;
    const id = form.picks[stepId] || (stepId === "glue" ? form.glueType : "");
    return (options.find((row) => row.id === id) ?? (stepId === "glue" ? GLUE_TYPES.find((row) => row.id === id) : undefined))?.name ?? "";
  }

  /** הכלים בהצעה (מבלט חדש, גלופות — גם של צד B): לכל אחד מרווח משלו */
  const tools = [...(priced.tiers[0]?.apart ?? []), ...(priced.tiers[0]?.lines ?? []).filter((line) => isTooling(line.id))];
  const knownSheet = AGENT_SHEETS.some((s) => sameSheet(form, s.w, s.l));
  /** כמה פריטים בהצעה: על כל שלב של הפריט — איזה פריט פתוח */
  const itemHint = whole.more.length ? `פריט ${heNum(at + 1)}` : undefined;
  const done = {
    customer: Boolean(customer && terms),
    product: Boolean(form.description.trim() || form.itemCode.trim()),
    material: form.gsm > 0 && form.sheetW > 0 && form.sheetL > 0 && form.ups > 0,
    finish: finishing.some((step) => step.id !== "print" && form.steps[step.id]),
    price: priced.tiers.length > 0 && priced.tiers.every((t) => t.sale > 0),
  };

  return (
    <Shell
      title="הצעות מחיר"
      backTo="/floor"
      // הפעולה האחרונה (בעלים 3.11.2026): מהצעה פתוחה לרשימה, כמו "כל ההצעות" — הטופס נשמר בזיכרון
      onBack={view === "quote" ? () => setView("list") : undefined}
      leaveOk={leaveOk}
      hint="רשימת ההצעות מימין, ההצעה בחמישה שלבים. הצעה שנשלחה לא נדרסת — עריכה שלה נשמרת כגרסה חדשה. עבודה חדשה מקבלת מק״ט GL חדש בשמירה. השליחה יוצאת מ־Gmail של המערכת עם המכתב כ־PDF, בחתימת המנהל ששלח."
    >
      {/* בלי רקע על כל הכרטיס: התוכן מתחיל 12 מקצה הכרטיס, כמו בשאר המסכים (בעלים 25.10, "שורה אחת, גובה אחד") */}
      <div className="no-print flex flex-1 flex-col">
        {view === "list" ? (
          <section aria-label="רשימת הצעות" className="grid min-w-0 content-start gap-3 p-3">
            <header className="flex flex-wrap items-center gap-2">
              <h1 className="text-[24px] font-extrabold">
                הצעות מחיר <span className="text-[15px] font-medium text-[#6b6458]">· {heNum(total)}</span>
              </h1>
              <span className="ms-auto flex flex-wrap gap-2">
                {current ? (
                  <button type="button" className={BTN} onClick={() => setView("quote")}>
                    חזרה להצעה <bdi dir="ltr">{current.quoteNo}</bdi>
                  </button>
                ) : null}
                <button type="button" disabled={busy} className="h-11 rounded-2xl border-[1.5px] border-[#c39540] px-5 text-[15px] font-semibold text-[#111] disabled:opacity-50" style={{ background: GOLD }} onClick={() => void startNew()}>
                  + הצעה חדשה
                </button>
              </span>
            </header>
            <Note text={error || info} />
            <div className="flex flex-wrap items-center gap-2">
              <input className={`${FIELD} min-w-0 max-w-md flex-1`} placeholder="חיפוש: מספר, לקוח, מק״ט, תאריך" value={q} onChange={(e) => setQ(e.target.value)} inputMode="search" aria-label="חיפוש הצעות" />
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="סטטוס">
                {(["", "draft", "agent", "sent", "order", "cancelled"] as const).map((st) => (
                  <button
                    key={st || "all"}
                    type="button"
                    aria-pressed={status === st}
                    onClick={() => setStatus(st)}
                    className={`inline-flex h-11 items-center rounded-full border-[1.5px] px-4 text-[14px] ${status === st ? "border-[#c39540] bg-[#fbf6ea] font-semibold text-[#5c4615]" : "border-[#e7e2d6] bg-white"}`}
                  >
                    {st ? QUOTE_STATUS[st] : "הכל"}
                    {status === st ? ` · ${heNum(total)}` : ""}
                  </button>
                ))}
              </div>
            </div>
            <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {list.map((row) => (
                <li key={row.id} className="flex min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      // ההצעה הפתוחה עם שינויים: חזרה אליה, לא טעינה מחדש שמוחקת אותם. הצעה אחרת — שואלים
                      if (row.id === current?.id && dirty) setView("quote");
                      else if (leaveOk()) void open(row.id);
                    }}
                    className={`grid h-full w-full min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-0.5 rounded-2xl border-[1.5px] px-3.5 py-3 text-right text-[14px] ${current?.rootId === row.rootId ? "border-[#c39540] bg-[#fffdf8]" : "border-[#e7e2d6] bg-white hover:border-[#c39540]"}`}
                  >
                    {/* עמודה minmax(0,1fr): תיאור ארוך בשורה התחתונה (truncate בתוך flex) לא מרחיב את העמודה מעבר לכרטיס (1400px: 641px, 198px מחוץ למסך) */}
                    <span className="flex min-w-0 items-center justify-between gap-2">
                      <bdi dir="ltr" className="font-bold">
                        {row.quoteNo}
                      </bdi>
                      <StatusTag status={row.status} quote={row} />
                    </span>
                    <span className={`truncate font-semibold ${row.customer ? "" : "text-[#6b6458]"}`}>{row.customer || "בלי לקוח עדיין"}</span>
                    <span className="flex min-w-0 justify-between gap-2 text-[12px] text-[#6b6458]">
                      <span className="min-w-0 truncate">{[row.itemCode, row.description].filter(Boolean).join(" · ") || "—"}</span>
                      <span className="shrink-0">
                        {row.unit > 0 ? `${price(row.unit)} ליח׳ · ` : ""}
                        {fmtDate(row.createdAt)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {list.length < total ? (
              <BarButton tone="ghost" onClick={() => void loadList(true)}>
                עוד {heNum(Math.min(QUOTE_PAGE, total - list.length))}
              </BarButton>
            ) : null}
            {!list.length ? <p className="text-[14px] text-[#6b6458]">{q || status ? "לא נמצאו הצעות" : "עדיין אין הצעות"}</p> : null}
          </section>
        ) : (
        <main className="min-w-0 p-3">
          <header className="mb-4 flex flex-wrap items-center gap-3">
            <button type="button" className={BTN} onClick={() => setView("list")}>
              כל ההצעות
            </button>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-[24px] font-extrabold">
                {current ? (
                  <>
                    <bdi dir="ltr">{current.quoteNo}</bdi>
                    {customer ? <span> · {customer}</span> : null}
                  </>
                ) : (
                  "הצעה חדשה"
                )}
              </h1>
              {current ? <StatusTag status={current.status} quote={current} extra={stillDraft(current.status) && !dirty ? `נשמרה ${fmtDateTime(current.updatedAt || current.createdAt)}` : ""} /> : null}
              {current && current.version > 1 ? <span className="text-[13px] text-[#6b6458]">גרסה {current.version}</span> : null}
              {versions.length > 1 && current ? (
                <span className="flex gap-1 text-[12px]">
                  {versions.map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      className={`rounded-full border-[1.5px] px-2 py-0.5 ${v.id === current.id ? "border-[#c39540] bg-[#fbf6ea] font-semibold" : "border-[#e7e2d6] bg-white"}`}
                      onClick={() => void open(v.id)}
                      title={`${v.quoteNo} · ${QUOTE_STATUS[v.status]}`}
                    >
                      ג׳{v.version}
                    </button>
                  ))}
                </span>
              ) : null}
              {current && dirty ? <span className="text-[13px] font-semibold text-[#9a3412]">{stillDraft(current.status) ? "שינויים לא נשמרו" : "שמירה תיצור גרסה חדשה"}</span> : null}
              {current?.sentAt ? (
                <span className="text-[12px] text-[#6b6458]">
                  נשלחה {fmtDateTime(current.sentAt)} ל־<bdi dir="ltr">{current.sentTo}</bdi> · {current.sentBy}
                </span>
              ) : null}
              {current?.orderCode ? <span className="text-[12px] text-[#6b6458]">הזמנה {current.orderCode}</span> : null}
            </div>
            <div className="ms-auto flex flex-wrap gap-2">
              {current && current.status !== "order" ? (
                <button type="button" className={BTN} disabled={busy} onClick={() => void onCancelQuote(current.status === "cancelled")}>
                  {current.status === "cancelled" ? "החזרת ההצעה" : "ביטול ההצעה"}
                </button>
              ) : null}
              <button type="button" className={BTN} disabled={busy || current?.status === "order" || current?.status === "cancelled"} onClick={() => void onConvert()}>
                הפיכה להזמנה
              </button>
              <button type="button" className={BTN} title={sendBlock} disabled={busy || current?.status === "cancelled"} onClick={openDialog}>
                {t("quote.send.button")}
              </button>
              {sendBlock && current?.status !== "cancelled" ? <span className="self-center text-[12px] text-[#9a3412]">{sendBlock}</span> : null}
              <button type="button" className={BTN} disabled={busy} onClick={() => void onPrint()}>
                המכתב
              </button>
              <button type="button" className={BTN_BLACK} disabled={busy || current?.status === "cancelled"} onClick={() => void onSave()}>
                שמירה
              </button>
            </div>
          </header>
          <div className="mb-3">
            <Note text={error || info} />
          </div>

          <div className="flex flex-wrap items-start gap-5">
            <div className="flex min-w-0 flex-[999_1_460px] flex-col gap-4">
              {/* 1 · הלקוח */}
              <Step n={1} title="הלקוח" done={done.customer}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid content-start gap-1.5">
                    <label className={LABEL}>
                      <span className={LABEL_LINE}>לקוח</span>
                      <SuggestInput value={form.customer} options={names} onChange={setCustomer} onPick={pickCustomer} placeholder="שם הלקוח" inputClassName={FIELD} />
                    </label>
                    {card ? (
                      <span className="text-[13px] text-[#6b6458]">{[card.taxId ? `ח.פ. ${card.taxId}` : "", card.city, card.paymentTerms, card.foreign ? "חו״ל" : ""].filter(Boolean).join(" · ") || "לקוח קיים"}</span>
                    ) : customer.length >= 2 ? (
                      <button type="button" className="justify-self-start rounded-xl bg-[#fbf6ea] px-3 py-2 text-[14px] font-bold text-[#111] hover:bg-[#f3e6c4]" onClick={startIntake}>
                        + לקוח חדש: ״{customer}״ — קליטה מלאה
                      </button>
                    ) : null}
                  </div>
                  <Cell label={form.paymentTerms ? "תנאי תשלום · נבחרו בהצעה" : card?.paymentTerms ? "תנאי תשלום · מכרטיס הלקוח" : "תנאי תשלום · לקוח חדש"}>
                    <SuggestInput
                      value={form.paymentTerms}
                      options={asOptions([...PAYMENT_TERMS], "תנאי תשלום", 0)}
                      onChange={(paymentTerms) => patch({ paymentTerms })}
                      onPick={(option) => patch({ paymentTerms: option.value })}
                      placeholder={card?.paymentTerms ? card.paymentTerms : "מזומן / שוטף + 30 / 30% מקדמה…"}
                      inputClassName={`${FIELD} ${terms ? "" : "border-[#e0a37a]"}`}
                    />
                  </Cell>
                  <Cell label="סוכן · חותם על ההצעה">
                    <select className={FIELD} aria-label="סוכן ההצעה" value={form.agentId} onChange={(e) => patch({ agentId: e.target.value })}>
                      <option value="">בלי סוכן — חתימת {profile.displayName || "המכין"}</option>
                      {agents.map((a) => (
                        <option key={a.userId} value={a.userId}>
                          {a.name}
                        </option>
                      ))}
                      {form.agentId && !agents.some((a) => a.userId === form.agentId) ? <option value={form.agentId}>סוכן שכבר לא ברשימה</option> : null}
                    </select>
                  </Cell>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="אנשי קשר">
                  {contacts.map((c) => {
                    const main = c.id === contactId;
                    const ticked = main || extra.includes(c.email);
                    return (
                      <span key={c.id} className={`flex h-9 items-center gap-1.5 rounded-full border-[1.5px] px-3 text-[14px] ${main ? PILL_ON : ticked ? "border-[#c39540] bg-[#fbf6ea]" : PILL_OFF}`}>
                        <input
                          type="checkbox"
                          className="size-4 accent-[#c39540]"
                          aria-label={`שליחה ל${c.name}`}
                          checked={ticked}
                          onChange={(e) => {
                            if (main) return setContactId(e.target.checked ? c.id : "");
                            setExtra((cur) => (e.target.checked ? [...cur, c.email] : cur.filter((x) => x !== c.email)));
                          }}
                        />
                        <button
                          type="button"
                          // הסוכן רק מקבל עותק: המכתב לא פונה אליו (בעלים 12.11)
                          title={c.agent ? `${c.email} — הסוכן של הלקוח, לקבלת עותק` : `${c.email}${c.role ? ` · ${c.role}` : ""} — איש הקשר של ההצעה`}
                          onClick={() => (c.agent ? setExtra((cur) => (cur.includes(c.email) ? cur.filter((x) => x !== c.email) : [...cur, c.email])) : setContactId(c.id))}
                          className={main ? "font-semibold" : ""}
                        >
                          {c.name}
                          {c.role ? <span className={main ? "text-white/70" : "text-[#6b6458]"}> · {c.role}</span> : null}
                        </button>
                        {c.agent ? null : (
                          <button type="button" className={`ms-0.5 grid size-7 place-items-center rounded-full text-[13px] ${main ? "text-white/80 hover:bg-white/15" : "text-[#6b6458] hover:bg-[#efeae0]"}`} title="עריכת איש הקשר" aria-label={`עריכת ${c.name}`} onClick={() => editContact(c)}>
                            ✎
                          </button>
                        )}
                      </span>
                    );
                  })}
                  {customer ? (
                    <button type="button" className={`${PILL} ${PILL_OFF} border-dashed`} onClick={() => (adding ? closeContactForm() : setAdding(true))}>
                      + איש קשר
                    </button>
                  ) : null}
                </div>
                {adding ? (
                  <form
                    className="mt-3 grid gap-2 rounded-2xl border-[1.5px] border-[#e7e2d6] bg-[#fffdf8] p-3 sm:grid-cols-[1fr_1fr_1.4fr_auto]"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveContact();
                    }}
                  >
                    <input className={FIELD} placeholder="שם" aria-label="שם איש הקשר" value={draftContact.name} onChange={(e) => setDraftContact((d) => ({ ...d, name: e.target.value }))} autoFocus />
                    <input className={FIELD} placeholder="תפקיד" aria-label="תפקיד" disabled={editingContact.startsWith("card:")} value={draftContact.role} onChange={(e) => setDraftContact((d) => ({ ...d, role: e.target.value }))} />
                    <input className={FIELD} placeholder="מייל" aria-label="מייל" type="email" dir="ltr" value={draftContact.email} onChange={(e) => setDraftContact((d) => ({ ...d, email: e.target.value }))} />
                    <input className={FIELD} placeholder={t("quote.contact.phone")} aria-label={t("quote.contact.phone")} type="tel" dir="ltr" value={draftContact.phone} onChange={(e) => setDraftContact((d) => ({ ...d, phone: e.target.value }))} />
                    <span className="flex flex-wrap gap-2">
                      <button type="submit" className={BTN_BLACK}>
                        {editingContact ? "שמירת איש הקשר" : "הוספה"}
                      </button>
                      {editingContact ? (
                        <>
                          {(() => {
                            const c = contacts.find((x) => x.id === editingContact);
                            return c && !c.fromCard ? (
                              <button type="button" className={BTN} onClick={() => void dropContact(c)}>
                                הסרה
                              </button>
                            ) : null;
                          })()}
                          <button type="button" className={BTN} onClick={closeContactForm}>
                            ביטול
                          </button>
                        </>
                      ) : null}
                    </span>
                    {editingContact.startsWith("card:") ? <p className="text-[12px] text-[#6b6458] sm:col-span-4">איש הקשר והמייל נשמרים בכרטיס הלקוח</p> : null}
                  </form>
                ) : null}
              </Step>

              {/* 2 · המוצר */}
              <Step
                n={2}
                title="המוצר"
                done={done.product}
                tabs={
                  // פריטים נוספים באותה הצעה (בעלים 18.11: "2 טאבים נוספים - לצורך תחשיב פריטים נוספים לאותה הצעה")
                  <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="פריטים בהצעה">
                    {quoteItems(whole).map((item, i) => (
                      <span key={i} className="inline-flex items-center">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={i === at}
                          title={item.description || item.itemCode || undefined}
                          className={`${PILL} max-w-[220px] truncate ${i === at ? PILL_ON : PILL_OFF}`}
                          onClick={() => goTab(i)}
                        >
                          {`פריט ${heNum(i + 1)}${item.description || item.itemCode ? ` · ${item.description || item.itemCode}` : ""}`}
                        </button>
                        {i > 0 && i === at ? (
                          <button
                            type="button"
                            aria-label={`הסרת פריט ${heNum(i + 1)}`}
                            className="ms-1 grid size-8 place-items-center rounded-full text-[16px] text-[#8a2f1d] hover:bg-[#f3e3e0]"
                            onClick={() => {
                              if (!window.confirm(`להסיר את פריט ${heNum(i + 1)} מההצעה?`)) return;
                              setWhole((w) => dropItem(w, i));
                              goTab(i - 1);
                            }}
                          >
                            ✕
                          </button>
                        ) : null}
                      </span>
                    ))}
                    {whole.more.length < MAX_ITEMS - 1 ? (
                      <button
                        type="button"
                        className={`${PILL} border-dashed ${PILL_OFF}`}
                        onClick={() => {
                          setWhole((w) => addItem(w));
                          goTab(whole.more.length + 1);
                        }}
                      >
                        {`+ פריט ${heNum(whole.more.length + 2)}`}
                      </button>
                    ) : null}
                  </div>
                }
              >
                <div className="flex flex-wrap items-start gap-4">
                  <div className="grid min-w-0 flex-[999_1_320px] gap-3 sm:grid-cols-2">
                    <div className="flex flex-wrap gap-2 sm:col-span-2" role="radiogroup" aria-label="פריט">
                      <button type="button" role="radio" aria-checked={!form.newItem} className={`${PILL} ${!form.newItem ? PILL_ON : PILL_OFF}`} onClick={() => patch({ newItem: false })}>
                        פריט קיים{custItems.length ? ` של הלקוח (${heNum(custItems.length)})` : ""}
                      </button>
                      <button type="button" role="radio" aria-checked={form.newItem} className={`${PILL} ${form.newItem ? PILL_ON : PILL_OFF}`} onClick={() => patch(form.newItem ? {} : { newItem: true, itemCode: "" })}>
                        עבודה חדשה — מק״ט חדש
                      </button>
                    </div>
                    <Cell label="תיאור" wide>
                      {form.newItem ? (
                        <input className={FIELD} value={form.description} onChange={(e) => patch({ description: e.target.value })} placeholder="למשל: מארז יין FINCA" />
                      ) : (
                        <SuggestInput
                          value={form.description}
                          options={descriptions}
                          onChange={(description) => patch({ description })}
                          onPick={(option) => pickItem({ ...option, value: option.hint ?? option.value })}
                          inputClassName={FIELD}
                        />
                      )}
                      {/* שם הפריט בחשבשבת: עד 100 תווים — פריט חדש נפתח בו, והפיכה להזמנה נבדקת לפיו (CTO 24.11, תוכנית C) */}
                      <HashCounter value={form.description} limit={IMOVEIN.itemName.len} hard />
                    </Cell>
                    {form.newItem ? (
                      <>
                        <Cell label="מק״ט · נפתח אוטומטית">
                          <input className={READONLY} dir="ltr" value={form.itemCode || "ייפתח בשמירה (GL-…)"} readOnly />
                        </Cell>
                        <Cell label="מק״ט הלקוח (לא חובה)">
                          <input className={FIELD} dir="ltr" value={form.customerCode} onChange={(e) => patch({ customerCode: e.target.value })} placeholder="למשל W-12" disabled={Boolean(form.itemCode)} />
                        </Cell>
                      </>
                    ) : (
                      <Cell label="מק״ט">
                        <SuggestInput value={form.itemCode} options={itemOptions} onChange={(itemCode) => patch({ itemCode })} onPick={pickItem} inputClassName={FIELD} />
                      </Cell>
                    )}
                    <Cell label="DOT (מבלט)" wide={form.newItem}>
                      <input className={FIELD} dir="ltr" value={form.dot} onChange={(e) => patch({ dot: e.target.value })} placeholder="ריק — מבלט חדש" />
                    </Cell>
                    <Cell label="מבלט חדש">
                      <select
                        className={FIELD}
                        value={form.newDie === null ? "auto" : form.newDie ? "yes" : "no"}
                        onChange={(e) => patch({ newDie: e.target.value === "auto" ? null : e.target.value === "yes" })}
                      >
                        <option value="auto">{`אוטומטי — ${dot?.dieInStore ? "במחסן, לא" : "חדש, כן"}`}</option>
                        <option value="yes">כן, מבלט חדש</option>
                        <option value="no">לא, יש מבלט</option>
                      </select>
                    </Cell>
                    <p className="text-[13px] text-[#6b6458] sm:col-span-2">
                      {!dotText
                        ? "בלי DOT: המבלט נחשב חדש, ויח׳ במבלט ואריזה נרשמים ידנית."
                        : dot
                          ? [
                              dot.dieInStore ? `המבלט במחסן${dot.dieLocation ? ` · ${dot.dieLocation}` : ""}` : dot.dieStatus ? `המבלט: ${dot.dieStatus}` : "המבלט לא במחסן",
                              dot.upsFrom ? `יח׳ במבלט ${dot.ups} ${dot.upsFrom}` : "",
                              dot.packFrom ? `יח׳ בקרטון ${dot.perCarton} ${dot.packFrom}` : "אין אריזת מאסטר שמורה",
                              dot.palletFrom ? `גיליונות במשטח ${dot.sheetsPerPallet} ${dot.palletFrom}` : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : "בודק את ה־DOT…"}
                    </p>
                  </div>
                  <div className="grid min-w-0 flex-[1_1_220px] justify-items-center gap-2 rounded-2xl border-[1.5px] border-dashed border-[#d9d3c4] bg-[#fffdf8] p-3">
                    {form.layout?.files.preview ? (
                      <img src={layoutFileUrl(form.layout.files.preview)} alt="הסידור על הגיליון" className="max-h-44 w-full rounded-lg border border-[#e7e2d6] bg-white object-contain" />
                    ) : (
                      <span className="py-4 text-center text-[13px] text-[#6b6458]">צורה מהאטלס, קובץ סכין או תמונה — והגיליון נבחר לבד</span>
                    )}
                    {form.layout ? (
                      <p className="grid gap-1 text-center text-[12px]" aria-label="סידור הסכינים">
                        <span className="font-semibold text-[#111]">
                          סידור ({LAYOUT_FROM[form.layout.from]}{form.layout.files.sourceName ? ` · ${form.layout.files.sourceName}` : ""}): {form.layout.ups} {form.layout.ups === form.layout.metrics.ups ? "יחידות במבלט" : `סטים בגיליון (${form.layout.metrics.ups} חלקים)`} · {Math.round(knifeTotal(form.layout.metrics) * 10) / 10} מ׳ סכין
                        </span>
                        <span className="flex flex-wrap justify-center gap-3">
                          {form.layout.files.pdf ? (
                            <a className="font-semibold text-[#8a6a22]" href={layoutFileUrl(form.layout.files.pdf)} download>
                              PDF
                            </a>
                          ) : null}
                          {form.layout.files.cf2 ? (
                            <a className="font-semibold text-[#8a6a22]" href={layoutFileUrl(form.layout.files.cf2)} download>
                              CF2
                            </a>
                          ) : null}
                          <button
                            type="button"
                            className="text-[#6b6458] hover:text-[#111]"
                            onClick={() => {
                              patch({ layout: null, sources: { ...form.sources, ups: "manual" } });
                              setPlan(null);
                            }}
                          >
                            הסרת הסידור
                          </button>
                        </span>
                        {layoutSheetChanged(form) ? <span className="font-semibold text-[#9a3412]">הגיליון בהצעה שונה מהגיליון של הסידור — מסדרים מחדש</span> : null}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap justify-center gap-1.5">
                      <button type="button" className={`${PILL} ${PILL_OFF} text-[13px]`} onClick={() => setNestStart("gen")}>
                        בחירה מהאטלס
                      </button>
                      <button type="button" className={`${PILL} ${PILL_OFF} text-[13px]`} onClick={() => setNestStart("file")}>
                        קובץ סכין
                      </button>
                      <button type="button" className={`${PILL} ${PILL_OFF} text-[13px]`} onClick={() => setNestStart("photo")}>
                        תמונה
                      </button>
                    </div>
                  </div>
                </div>
              </Step>

              {/* 3 · חומר והדפסה */}
              <Step n={3} title="חומר והדפסה" done={done.material} hint={itemHint}>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="נייר">
                  {papersOf(book).map((paper) => {
                    const on = form.paperId === paper.id;
                    return (
                      <button
                        key={paper.id}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        className={`grid h-full content-center gap-0.5 rounded-2xl border-[1.5px] px-3 py-2.5 text-right ${on ? "border-[#c39540] bg-[#fffdf8]" : "border-[#e7e2d6] bg-white hover:border-[#c39540]"}`}
                        onClick={() => patch({ paperId: paperOf(paper.id, book).id })}
                      >
                        <b className="text-[15px]">{paper.name}</b>
                        <span className="text-[12px] text-[#6b6458]">{heNum(tonFor(book, paper.id, form.gsm))} לטון</span>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Cell label="משקל (גר׳)">
                    <SuggestInput inputMode="numeric" value={String(form.gsm || "")} options={asOptions(GSMS, "משקלים נפוצים", 0)} onChange={(v) => patch({ gsm: Number(v) })} inputClassName={FIELD} />
                  </Cell>
                  <Cell label={form.tonManual ? "מחיר לטון · ידני" : "מחיר לטון · מהמחירון"}>
                    <span className="flex items-center gap-1">
                      <DecimalInput
                        className={`${FIELD} ${form.tonManual ? "border-[#c39540]" : ""}`}
                        value={form.tonManual ? form.ton : priced.ton}
                        blankZero={form.tonManual}
                        onValue={(n) => patch({ ton: n, tonManual: true })}
                      />
                      {form.tonManual ? (
                        <button type="button" className="text-[13px] text-[#8a6a22]" title="חזרה למחירון הנייר" onClick={() => patch({ tonManual: false, ton: tonFor(book, form.paperId, form.gsm) })}>
                          ↺
                        </button>
                      ) : null}
                    </span>
                  </Cell>
                  <Num label="רוחב גיליון" value={form.sheetW} onChange={(sheetW) => patch({ sheetW })} />
                  <Num label="אורך גיליון" value={form.sheetL} onChange={(sheetL) => patch({ sheetL })} />
                </div>

                <div className="mt-3 rounded-2xl border-[1.5px] border-[#e7e2d6] bg-[#fffdf8] p-3" aria-label="גיליון">
                  {form.layout ? (
                    <>
                      <p className={`${LABEL} mb-2`}>גיליון · נבחר אוטומטית מהסידור (הכי זול ליחידה, לפחות 1,000 ריצות)</p>
                      {plan ? (
                        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="גיליונות לסידור">
                          {plan.map((o) => {
                            const on = sameSheet(form, o.w, o.l);
                            return (
                              <button
                                key={`${o.w}x${o.l}`}
                                type="button"
                                role="radio"
                                aria-checked={on}
                                disabled={Boolean(planBusy)}
                                title={`${heNum(o.runs)} גיליונות בריצה · עלות ליחידה ${o.unitCost.toFixed(3)}`}
                                className={`${PILL} ${on ? PILL_ON : PILL_OFF}`}
                                onClick={() => void applySheet(o, form)}
                              >
                                <span>
                                  <bdi dir="ltr">{o.w}×{o.l}</bdi> · {o.ups} יח׳{o.best ? " · אופטימלי" : ""}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <button type="button" disabled={Boolean(planBusy)} className={`${PILL} ${PILL_OFF}`} onClick={() => void checkSheets(form, true)}>
                          בחירת הגיליון האופטימלי
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <p className={`${LABEL} mb-2`}>גיליון · בלי סידור (בלי קובץ / אטלס) — בוחרים ממידות הגיליון המוכרות</p>
                      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="מידות גיליון">
                        {AGENT_SHEETS.map((s) => {
                          const on = sameSheet(form, s.w, s.l);
                          return (
                            <button key={`${s.w}x${s.l}`} type="button" role="radio" aria-checked={on} className={`${PILL} ${on ? PILL_ON : PILL_OFF}`} onClick={() => patch({ sheetW: s.w, sheetL: s.l })}>
                              <bdi dir="ltr">{s.w}×{s.l}</bdi>
                            </button>
                          );
                        })}
                        {!knownSheet && form.sheetW > 0 && form.sheetL > 0 ? (
                          <span className={`${PILL} ${PILL_ON}`}>
                            <span>
                              <bdi dir="ltr">{form.sheetW}×{form.sheetL}</bdi> · מידה אחרת
                            </span>
                          </span>
                        ) : null}
                      </div>
                    </>
                  )}
                  {planBusy ? <p className="mt-2 text-[13px] font-semibold text-[#8a6a22]" role="status">{planBusy}</p> : null}
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Cell label={`יח׳ במבלט${sourceTag("ups")}`}>
                    <input
                      className={FIELD}
                      inputMode="numeric"
                      value={upsDraft ?? (form.ups || "")}
                      onChange={(e) => {
                        const typed = upsFromTyping(e.target.value);
                        setUpsDraft(typed.text);
                        if (typed.ups) setManual("ups", String(typed.ups));
                      }}
                      onBlur={() => setUpsDraft(null)}
                    />
                  </Cell>
                  <Num label="פחת (גיליונות)" value={form.waste} onChange={(waste) => patch({ waste: Math.max(0, Math.round(waste) || 0) })} />
                  <Cell label="צבעים">
                    <SuggestInput inputMode="numeric" value={String(form.colors || "")} options={asOptions(["1", "2", "4", "5", "6"], "צבעים", 0)} onChange={(v) => patch({ colors: Number(v) })} inputClassName={FIELD} />
                  </Cell>
                  <Cell label="פנטונים">
                    <input className={FIELD} inputMode="numeric" aria-label="מספר צבעי פנטון" title="צבעי ספוט בנוסף לצבעים — כל אחד מוסיף הכנה וריצה מהמחירון, ונספר בפלטות ובקושי" value={form.pantones || ""} onChange={(e) => patch({ pantones: Math.min(12, Math.max(0, Math.round(Number(e.target.value) || 0))) })} />
                  </Cell>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-semibold text-[#6b6458]">צבע</span>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="סוג צבע">
                    {[{ id: "", name: "רגיל" }, ...(book.inks ?? INKS)].map((ink) => (
                      <button key={ink.id || "plain"} type="button" role="radio" aria-checked={form.ink === ink.id} className={`${PILL} ${form.ink === ink.id ? PILL_ON : PILL_OFF}`} onClick={() => patch({ ink: ink.id as InkId })}>
                        {ink.name}
                      </button>
                    ))}
                  </div>
                  <label className="ms-2 flex items-center gap-1.5 text-[14px]">
                    <input type="checkbox" className="size-4 accent-[#111]" checked={form.process} onChange={(e) => patch({ process: e.target.checked })} />
                    פרוצס
                  </label>
                  <label className="flex items-center gap-1.5 text-[14px]">
                    <input
                      type="checkbox"
                      className="size-4 accent-[#111]"
                      checked={form.twoSided}
                      onChange={(e) => {
                        const on = e.target.checked;
                        // עם הצמדה: דו־צדדי = גיליון לצד B (דו״צ עם ח״צ E, או גב אל גב אם נבחר); בלי — חזרה לח״צ רגיל
                        if (form.steps.mount) {
                          const cur = mountType(form);
                          patch({ twoSided: on, picks: { ...form.picks, mount: on ? (cur === "b2b" ? "b2b" : "duplex") : "flute" }, sideB: on ? (form.sideB ?? defaultSideB(form)) : form.sideB });
                        } else patch({ twoSided: on });
                      }}
                    />
                    {form.steps.mount ? "דו־צדדי (צד B)" : "דו־צדדי"}
                  </label>
                </div>
                {sideBActive(form) ? (
                  <div className="mt-3">
                    <SideBPanel form={form} side={form.sideB ?? defaultSideB(form)} priced={priced} book={book} onChange={(sideB) => patch({ sideB })} />
                  </div>
                ) : null}
              </Step>

              {/* 4 · גימורים ותחנות */}
              <Step n={4} title="גימורים ותחנות" done={done.finish} hint={`${itemHint ? `${itemHint} · ` : ""}לחיצה מוסיפה או מורידה; לכל תחנה שבהצעה — בחירה, רמה ומחיר`}>
                <div className="flex flex-wrap gap-2" role="group" aria-label="תחנות">
                  {finishing.map((step) => {
                    const on = form.steps[step.id];
                    const missing = on && priced.lines.find((row) => row.id === step.id)?.missing;
                    const name = on ? pickName(step.id) : "";
                    // פירוק עם שטאנץ ואריזה — חובה (בעלים 28.10): מסומנים ולא יורדים
                    const must = requiredStep(step.id, form.steps);
                    return (
                      <button
                        key={step.id}
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        aria-label={step.label}
                        aria-disabled={must || undefined}
                        title={must ? "חובה" : undefined}
                        className={`${PILL} ${on ? PILL_ON : PILL_OFF} ${missing ? "ring-2 ring-[#e0a37a]" : ""}`}
                        onClick={() => (must ? undefined : patch({ steps: requiredSteps({ ...form.steps, [step.id]: !on }) }))}
                      >
                        <span>
                          {step.label}
                          {name ? <span className="opacity-75"> · {name}</span> : null}
                          {must ? <span className="opacity-75"> · חובה</span> : null}
                        </span>
                      </button>
                    );
                  })}
                  {form.customSteps.length < MAX_CUSTOM_STEPS ? (
                    <button type="button" className={`${PILL} ${PILL_OFF} border-dashed`} onClick={() => patch({ customSteps: [...form.customSteps, { name: "", per: "fixed", price: 0 }] })}>
                      {t("quote.addStep")}
                    </button>
                  ) : null}
                </div>
                <div className="mt-3 grid gap-1.5">
                  {finishing
                    .filter((step) => form.steps[step.id])
                    .map((step) => {
                      const options = book.stations.find((row) => row.stepId === step.id)?.options ?? [];
                      const pickedId = form.picks[step.id] || (step.id === "glue" && options.some((row) => row.id === form.glueType) ? form.glueType : "");
                      const line = priced.lines.find((row) => row.id === step.id);
                      const level = priced.levels.find((row) => row.stepId === step.id);
                      const manual = form.prices[step.id];
                      return (
                        <div key={step.id} className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border-[1.5px] border-[#efeae0] bg-[#fffdf8] px-3 py-1.5 text-[14px]">
                          <span className="min-w-20 font-semibold">{step.label}</span>
                          {step.id === "glue" && options.length === 0 ? (
                            <select aria-label="סוג הדבקה" className={`${SMALL} max-w-40`} value={form.glueType} onChange={(e) => patch({ glueType: e.target.value })}>
                              {GLUE_TYPES.map((row) => (
                                <option key={row.id} value={row.id}>
                                  {row.name}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          {step.id === "mount" ? (
                            <select
                              aria-label="סוג הצמדה"
                              className={`${SMALL} max-w-48`}
                              value={mountType(form)}
                              onChange={(e) => {
                                const id = e.target.value as MountId;
                                const two = MOUNT_TYPES.find((row) => row.id === id)?.twoSided ?? false;
                                patch({ picks: { ...form.picks, mount: id }, twoSided: two, sideB: two ? (form.sideB ?? defaultSideB(form)) : form.sideB });
                              }}
                            >
                              {(options.length ? options : MOUNT_TYPES).map((row) => (
                                <option key={row.id} value={row.id}>
                                  {row.name}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          {step.id === "mount" && fluteOf(form) ? (
                            <select aria-label="סוג הגל" className={SMALL} value={fluteOf(form)} onChange={(e) => patch({ picks: { ...form.picks, flute: e.target.value } })}>
                              {FLUTES.map((row) => (
                                <option key={row.id} value={row.id}>
                                  {row.name}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          {options.length > 0 && step.id !== "mount" ? (
                            <select
                              aria-label={`רשימת ${step.label}`}
                              className={`${SMALL} max-w-44`}
                              value={pickedId}
                              onChange={(e) => patch({ picks: { ...form.picks, [step.id]: e.target.value }, glueType: step.id === "glue" && e.target.value ? e.target.value : form.glueType })}
                            >
                              <option value="">לפי דרגת קושי</option>
                              {options.map((row) => (
                                <option key={row.id} value={row.id}>
                                  {row.name}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          {level ? (
                            <select
                              aria-label={`דרגת קושי ${step.label}`}
                              title={level.why ? `אוטומטי: ${level.why}` : "אוטומטי"}
                              className={`${SMALL} ${level.manual ? "border-[#c39540] font-semibold" : ""}`}
                              value={form.levels[step.id] ?? ""}
                              onChange={(e) => {
                                const next = { ...form.levels };
                                if (e.target.value) next[step.id] = e.target.value as DifficultyId;
                                else delete next[step.id];
                                patch({ levels: next });
                              }}
                            >
                              <option value="">{`אוטו׳ · ${grade(level.auto).name}`}</option>
                              {DIFFICULTIES.map((row) => (
                                <option key={row.id} value={row.id}>
                                  {row.name}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          {step.id === "strip" ? (
                            <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                              {`גיליונות במשטח${priced.palletGuess ? (priced.sheetsPerPallet ? " · לפי עובי" : "") : sourceTag("sheetsPerPallet")}`}
                              <input
                                className={`${SMALL} w-20 ${!priced.sheetsPerPallet ? "border-[#e0a37a]" : ""}`}
                                inputMode="numeric"
                                placeholder={priced.palletGuess && priced.sheetsPerPallet ? String(priced.sheetsPerPallet) : ""}
                                title="ריק — לפי עובי הגיליון (משקל מרחבי, והצמדה מוסיפה את הגלי)"
                                value={form.sheetsPerPallet || ""}
                                onChange={(e) => setManual("sheetsPerPallet", e.target.value)}
                              />
                            </label>
                          ) : null}
                          {step.id === "pack" ? (
                            <>
                              <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                                {`יח׳ בקרטון${sourceTag("perCarton")}`}
                                <input className={`${SMALL} w-20 ${!form.perCarton ? "border-[#e0a37a]" : ""}`} inputMode="numeric" value={form.perCarton || ""} onChange={(e) => setManual("perCarton", e.target.value)} />
                              </label>
                              <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                                {`קרטונים במשטח${sourceTag("cartonsPerPallet")}`}
                                <input className={`${SMALL} w-16`} inputMode="numeric" value={form.cartonsPerPallet || ""} onChange={(e) => setManual("cartonsPerPallet", e.target.value)} />
                              </label>
                            </>
                          ) : null}
                          {step.id === "ship" ? (
                            <>
                              <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                                עיר למשלוח
                                <SuggestInput value={form.shipCity} options={cities} onChange={(shipCity) => patch({ shipCity, shipZone: "" })} inputClassName={`${SMALL} w-32`} />
                              </label>
                              <select aria-label="איזור" className={SMALL} value={form.shipZone} onChange={(e) => patch({ shipZone: e.target.value })}>
                                <option value="">לפי העיר</option>
                                {ZONES.map((zone) => (
                                  <option key={zone.id} value={zone.id}>
                                    {zone.name}
                                  </option>
                                ))}
                              </select>
                              <span className="text-[12px] text-[#6b6458]">
                                {priced.freight.pallets} משטחים ({priced.freight.basis}) · {priced.freight.zone} · ראשון {heMoney(priced.freight.first)}, כל נוסף {heMoney(priced.freight.next)}
                              </span>
                            </>
                          ) : null}
                          <span className="ms-auto flex items-center gap-1">
                            {line?.missing === UNPRICED ? (
                              <span className="text-[12px] font-semibold text-[#9a3412]" role="status" title={t("quote.unpricedHint")}>
                                {t("quote.unpriced")}
                              </span>
                            ) : line?.missing ? (
                              <span className="text-[12px] font-semibold text-[#9a3412]">חסר</span>
                            ) : null}
                            <DecimalInput
                              aria-label={`מחיר ל${step.label}`}
                              title="סכום ידני קבוע לכל הכמויות. ריק — לפי המחירון"
                              className={`h-9 w-24 rounded-lg border-[1.5px] px-2 text-left text-[14px] text-[#111] ${manual != null ? "border-[#c39540] bg-white" : "border-[#e7e2d6] bg-[#f7f4ee]"}`}
                              value={manual ?? line?.amount ?? 0}
                              onValue={(_, text) => {
                                const raw = text.trim();
                                const next = { ...form.prices };
                                if (!raw) {
                                  delete next[step.id];
                                  return patch({ prices: next });
                                }
                                const n = Number(raw);
                                if (!Number.isFinite(n) || n < 0) return;
                                patch({ prices: { ...form.prices, [step.id]: Math.round(n * 100) / 100 } });
                              }}
                            />
                            {manual != null ? (
                              <button
                                type="button"
                                className="text-[13px] text-[#8a6a22]"
                                title="חזרה למחירון"
                                onClick={() => {
                                  const next = { ...form.prices };
                                  delete next[step.id];
                                  patch({ prices: next });
                                }}
                              >
                                ↺
                              </button>
                            ) : null}
                          </span>
                        </div>
                      );
                    })}
                </div>
                {form.customSteps.length ? (
                  <div className="mt-3 grid gap-1.5" role="group" aria-label={t("quote.customTitle")}>
                    <p className="text-[12px] font-semibold text-[#6b6458]">{t("quote.customTitle")}</p>
                    {form.customSteps.map((row, i) => {
                      const line = priced.lines.find((l) => l.id === `custom:${i}`);
                      return (
                        <div key={i} className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl border-[1.5px] border-[#efeae0] bg-[#fffdf8] px-3 py-1.5 text-[14px]">
                          <input
                            className={`${SMALL} min-w-40 flex-1 ${row.name.trim() ? "" : "border-[#e0a37a]"}`}
                            aria-label={t("quote.customName", { n: i + 1 })}
                            placeholder={t("quote.customNamePh")}
                            maxLength={60}
                            value={row.name}
                            onChange={(e) => setCustomStep(i, { name: e.target.value })}
                          />
                          <select className={`${SMALL} w-32`} aria-label={t("quote.customPer", { n: i + 1 })} value={row.per} onChange={(e) => setCustomStep(i, { per: e.target.value === "sheet" ? "sheet" : e.target.value === "k" ? "k" : "fixed" })}>
                            <option value="fixed">{t("quote.customPer.fixed")}</option>
                            <option value="sheet">{t("quote.customPer.sheet")}</option>
                            <option value="k">{t("quote.customPer.k")}</option>
                          </select>
                          <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                            {t("quote.customPrice")}
                            <DecimalInput className={`${SMALL} w-24 ${row.price > 0 ? "" : "border-[#e0a37a]"}`} aria-label={`${t("quote.customPrice")} ${i + 1}`} value={row.price} blankZero onValue={(n) => setCustomStep(i, { price: Math.max(0, Number(n) || 0) })} />
                          </label>
                          <span className="ms-auto text-[13px] tabular-nums text-[#6b6458]">{line ? heMoney(line.amount) : ""}</span>
                          <button type="button" className="min-h-11 px-2 text-[13px] text-[#6b6458] hover:text-[#111]" aria-label={t("quote.customRemove", { n: i + 1 })} onClick={() => patch({ customSteps: form.customSteps.filter((_, k) => k !== i) })}>
                            ✕
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </Step>

              {/* 5 · כמויות ומחיר — עלות ומרווח פנימיים, לא מגיעים ללקוח */}
              <Step n={5} title="כמויות ומחיר" done={done.price} as="article" hint={itemHint}>
                {priced.missing.length ? <p className="mb-2 text-[13px] font-semibold text-[#9a3412]">חסר: {priced.missing.join(" · ")}</p> : null}
                {tools.length ? (
                  <div className="mb-3 grid gap-1.5" role="group" aria-label="כלים — מבלט וגלופות">
                    <p className="text-[12px] font-semibold text-[#6b6458]">כלים — כל אחד במרווח משלו (ריק — במרווח המדרגה). מבלט חדש: בשורה נפרדת ללקוח, אלא אם מסמנים "בתוך המחיר ליחידה"</p>
                    {tools.map((line) => {
                      const id = line.id.replace(/^b:/, "");
                      const sideB = line.id.startsWith("b:");
                      const own = form.toolMargins[id];
                      // מבלט בשורה נפרדת (בעלים 12.11): מחיר ללקוח משלו, מחוץ למחיר היחידה
                      const apartDie = id === "dieTool" && !sideB && form.dieApart;
                      const dieCharge = priced.charges.find((row) => row.kind === "die");
                      return (
                        <div key={line.id} className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border-[1.5px] border-[#efeae0] bg-[#fffdf8] px-3 py-1.5 text-[14px]">
                          <span className="min-w-20 font-semibold">{line.label}</span>
                          <span className="min-w-0 truncate text-[12px] text-[#6b6458]">{line.grade}</span>
                          <span className="ms-auto flex flex-wrap items-center gap-2">
                            <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                              עלות
                              {sideB ? (
                                <span className="tabular-nums text-[#111]">{heMoney(line.amount)}</span>
                              ) : (
                                <DecimalInput
                                  aria-label={`עלות ${line.label}`}
                                  title="עלות שהוקלדה (גלופות לפי הגרפיקה, מבלט מהסכינאי). ריק — מהמחירון"
                                  className={`${SMALL} w-24 ${form.prices[id] != null ? "border-[#c39540]" : "bg-[#f7f4ee]"}`}
                                  value={form.prices[id] ?? line.amount}
                                  onValue={(_, text) => setToolCost(id, text)}
                                />
                              )}
                            </label>
                            {apartDie ? (
                              <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                                מחיר ללקוח
                                <DecimalInput
                                  aria-label="מחיר המבלט ללקוח"
                                  title="חיוב חד־פעמי בשורה נפרדת. ריק — העלות במרווח המבלט (או במרווח הנעול של הכמות הראשונה)"
                                  className={`${SMALL} w-24 font-semibold ${form.diePrice != null ? "border-[#c39540]" : "bg-[#f7f4ee]"}`}
                                  value={form.diePrice ?? dieCharge?.price ?? null}
                                  onValue={(_, text) => setDiePrice(text)}
                                />
                              </label>
                            ) : (
                              <>
                                <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                                  מרווח %
                                  <DecimalInput
                                    aria-label={`מרווח ${line.label}`}
                                    placeholder="כמדרגה"
                                    className={`${SMALL} w-20 ${own != null ? "border-[#c39540]" : ""}`}
                                    value={own ?? null}
                                    onValue={(_, text) => setToolMargin(id, text)}
                                  />
                                </label>
                                <span className="min-w-28 text-[13px] font-semibold">{own != null ? `ללקוח ${heMoney(line.amount * (1 + own / 100))}` : "במרווח המדרגה"}</span>
                              </>
                            )}
                            {id === "dieTool" && !sideB ? (
                              <label className="flex min-h-11 items-center gap-1.5 text-[12px] font-semibold text-[#3f3a31]">
                                <input type="checkbox" className="size-4 accent-[#111]" checked={!form.dieApart} onChange={(e) => patch({ dieApart: !e.target.checked })} />
                                בתוך המחיר ליחידה
                              </label>
                            ) : null}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[40rem] border-collapse text-[14px]">
                    <thead>
                      <tr className="text-right text-[12px] text-[#6b6458]">
                        {["כמות", "גיליונות", "עלות ליחידה", "מרווח %", "מחיר ללקוח", "סה״כ", ...(priced.tiers.length > 1 ? ["להזמנה"] : []), ""].map((h, i) => (
                          <th key={i} className="border-b-[1.5px] border-[#e7e2d6] px-1.5 py-2 font-semibold">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {form.tiers.map((qty, i) => {
                        const k = tierIndex.indexOf(i);
                        const tier = k >= 0 ? priced.tiers[k] : undefined;
                        return (
                          <tr key={i} className="border-b border-[#efeae0]">
                            <td className="px-1.5 py-1.5">
                              <input className={`${SMALL} w-24 font-bold`} inputMode="numeric" aria-label={`כמות ${i + 1}`} value={qty || ""} onChange={(e) => setTier(i, e.target.value)} />
                            </td>
                            <td className="px-1.5">{tier ? heNum(tier.sheets) : "—"}</td>
                            <td className="px-1.5 font-semibold tabular-nums">{tier ? tier.unitCost.toFixed(3) : "—"}</td>
                            <td className="px-1.5">
                              {tier
                                ? (() => {
                                    const locked = form.tierMargins[i];
                                    const shown = locked ?? tierMarginOf(tier, tier.sale, form.toolMargins);
                                    return (
                                      <DecimalInput
                                        className={`${SMALL} w-20 font-semibold ${locked != null ? "border-[#c39540]" : ""} ${shown != null && shown < 0 ? "text-[#9a3412]" : "text-[#1e5b3c]"}`}
                                        aria-label={`מרווח לכמות ${tier.qty}`}
                                        title={locked != null ? "מרווח נעול — המחיר ליחידה משתנה עם העלות" : "המרווח מהמחיר שהוקלד. הקלדת מרווח נועלת אותו"}
                                        value={shown}
                                        onValue={(_, text) => setTierMargin(i, text)}
                                      />
                                    );
                                  })()
                                : null}
                            </td>
                            <td className="px-1.5">
                              {tier ? (
                                <DecimalInput
                                  className={`${SMALL} w-24 ${tier.sale > 0 ? "" : "border-[#e0a37a]"}`}
                                  aria-label={`מחיר מכירה ליחידה לכמות ${tier.qty}`}
                                  value={form.sale[i]}
                                  blankZero
                                  onValue={(_, text) => setSale(i, text)}
                                />
                              ) : null}
                              {/* העיגול ל־0.05 (בעלים 23.11): מה שהוקלד מול המחיר שבחישוב ובמכתב */}
                              {tier && Number(form.sale[i]) > 0 && Math.abs(Number(form.sale[i]) - tier.sale) > 1e-9 ? (
                                <span className="block text-[12px] font-semibold text-[#8a6a22]">מעוגל ל־₪{tier.sale.toFixed(2)}</span>
                              ) : null}
                            </td>
                            <td className="px-1.5 font-semibold">{tier && tier.sale > 0 ? heMoney(tier.saleTotal) : "—"}</td>
                            {priced.tiers.length > 1 ? (
                              <td className="px-1.5">{tier ? <input type="radio" name="order-tier" className="size-4 accent-[#111]" aria-label={`הזמנה בכמות ${tier.qty}`} checked={orderTier === k} onChange={() => setOrderTier(k)} /> : null}</td>
                            ) : null}
                            <td className="px-1.5">
                              {form.tiers.length > 1 ? (
                                <button type="button" className="text-[13px] text-[#6b6458] hover:text-[#111]" title="הסרת הכמות" aria-label={`הסרת כמות ${i + 1}`} onClick={() => removeTier(i)}>
                                  ✕
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {form.tiers.length < MAX_TIERS ? (
                    <button type="button" className={`${PILL} ${PILL_OFF} border-dashed`} onClick={() => patch({ tiers: [...form.tiers, 0], sale: [...padded(form.sale, 0), 0], tierMargins: [...padded(form.tierMargins, null), null] })}>
                      + כמות
                    </button>
                  ) : null}
                  <span className="flex items-center gap-1.5">
                    <input className={`${SMALL} w-20`} inputMode="decimal" aria-label="מרווח %" placeholder="מרווח %" value={marginFill} onChange={(e) => setMarginFill(e.target.value)} />
                    <button type="button" className={`${PILL} ${PILL_OFF}`} disabled={!marginFill.trim() || !Number.isFinite(Number(marginFill))} onClick={fillFromMargin}>
                      מרווח לכל המדרגות
                    </button>
                  </span>
                  <button type="button" className="ms-auto text-[14px] font-semibold text-[#8a6a22]" onClick={() => setShowCost((v) => !v)}>
                    {showCost ? "הסתרת פירוט העלות" : "פירוט עלות לפי תחנה"}
                  </button>
                </div>
                <div className="mt-3 grid gap-1.5" role="group" aria-label="תוספות מחוץ למחיר היחידה">
                  <p className="text-[12px] font-semibold text-[#6b6458]">תוספות מחוץ למחיר היחידה — שורה נפרדת במכתב ובהזמנה (למשל תוספת הטבעה)</p>
                  {form.extras.map((row, i) => (
                    <div key={i} className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl border-[1.5px] border-[#efeae0] bg-[#fffdf8] px-3 py-1.5 text-[14px]">
                      <input className={`${SMALL} min-w-40 flex-1`} aria-label={`שם התוספת ${i + 1}`} placeholder="שם התוספת" maxLength={60} value={row.name} onChange={(e) => setExtraLine(i, { name: e.target.value })} />
                      <label className="flex items-center gap-1 text-[12px] text-[#6b6458]">
                        מחיר
                        <DecimalInput className={`${SMALL} w-24 ${row.price > 0 ? "" : "border-[#e0a37a]"}`} aria-label={`מחיר התוספת ${i + 1}`} value={row.price} blankZero onValue={(n) => setExtraLine(i, { price: Math.max(0, Number(n) || 0) })} />
                      </label>
                      <select className={`${SMALL} w-28`} aria-label={`חיוב התוספת ${i + 1}`} value={row.per} onChange={(e) => setExtraLine(i, { per: e.target.value === "unit" ? "unit" : "once" })}>
                        <option value="once">חד־פעמי</option>
                        <option value="unit">ליחידה</option>
                      </select>
                      <button type="button" className="min-h-11 px-2 text-[13px] text-[#6b6458] hover:text-[#111]" aria-label={`הסרת תוספת ${i + 1}`} onClick={() => patch({ extras: form.extras.filter((_, k) => k !== i) })}>
                        ✕
                      </button>
                    </div>
                  ))}
                  {form.extras.length < MAX_EXTRAS ? (
                    <button type="button" className={`${PILL} ${PILL_OFF} justify-self-start border-dashed`} onClick={() => patch({ extras: [...form.extras, { name: "", price: 0, per: "once" }] })}>
                      + תוספת
                    </button>
                  ) : null}
                </div>
                <p className="mt-2 text-[12px] text-[#6b6458]">
                  גיליון {heMoney(priced.sheetCost)} · טון {heNum(priced.ton)} · ניתוב: {priced.route.map(centerName).join(" · ") || "—"}
                </p>
                {showCost && priced.tiers.length ? (
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[34rem] text-[13px]">
                      <thead>
                        <tr className="border-b border-[#e7e2d6] text-right text-[12px] text-[#6b6458]">
                          <th className="py-1 font-normal">תחנה</th>
                          <th className="font-normal">פירוט (כמות {heNum(priced.tiers[0]!.qty)})</th>
                          {priced.tiers.map((tier, k) => (
                            <th key={k} className="text-left font-normal">
                              {heNum(tier.qty)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {priced.tiers[0]!.lines.map((line) => (
                          <tr key={line.id} className="border-b border-[#efeae0] align-top">
                            <td className="py-1">{line.label}</td>
                            <td className={`text-[12px] ${line.missing ? "font-semibold text-[#9a3412]" : "text-[#6b6458]"}`}>{line.missing ?? line.grade}</td>
                            {priced.tiers.map((tier, k) => (
                              <td key={k} className="text-left tabular-nums">
                                {heMoney(tier.lines.find((row) => row.id === line.id)?.amount ?? 0)}
                              </td>
                            ))}
                          </tr>
                        ))}
                        <tr className="font-semibold">
                          <td className="py-1">עלות</td>
                          <td />
                          {priced.tiers.map((tier, k) => (
                            <td key={k} className="text-left tabular-nums">
                              {heMoney(tier.cost)}
                            </td>
                          ))}
                        </tr>
                        <tr className="text-[#6b6458]">
                          <td className="py-1">ליחידה</td>
                          <td />
                          {priced.tiers.map((tier, k) => (
                            <td key={k} className="text-left tabular-nums">
                              {tier.unitCost.toFixed(3)}
                            </td>
                          ))}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                ) : null}
                <p className="mt-2 text-[12px] text-[#6b6458]">העלות, הקושי והמרווח פנימיים. במכתב ללקוח: הכמויות ומחיר המכירה בלבד.</p>
              </Step>
            </div>

            {/* הסיכום: המחיר ללקוח והמכתב */}
            <aside aria-label="סיכום" className="flex w-full min-w-0 flex-[1_1_250px] flex-col gap-3 lg:sticky lg:top-4 lg:max-w-[320px]">
              <div className={CARD}>
                <p className={`${LABEL} mb-2`}>המחיר ללקוח</p>
                {priced.tiers.length ? (
                  priced.tiers.map((tier, k) => (
                    <div key={k} className="flex items-baseline justify-between gap-2 py-0.5">
                      <span>{heNum(tier.qty)}</span>
                      <b className="text-[22px] text-[#8a6a22]">{tier.sale > 0 ? price(tier.sale) : "—"}</b>
                    </div>
                  ))
                ) : (
                  <p className="text-[14px] text-[#6b6458]">מקלידים כמות</p>
                )}
                {priced.charges.length ? (
                  <ul className="mt-2 grid gap-0.5 border-t border-[#efeae0] pt-2 text-[13px]" aria-label="חיובים נוספים">
                    {priced.charges.map((row, i) => (
                      <li key={i} className="flex items-baseline justify-between gap-2">
                        <span>+ {row.name}</span>
                        <b>
                          {heMoney(row.price)} {row.per === "unit" ? "ליחידה" : "חד־פעמי"}
                        </b>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-2 text-[13px] text-[#6b6458]">{[card?.foreign ? "בלי מע״מ (חו״ל)" : "לפני מע״מ", terms || "בלי תנאי תשלום", form.steps.ship ? "כולל משלוח" : "בלי משלוח"].join(" · ")}</p>
                {letterBlock ? <p className="mt-2 rounded-xl bg-[#fdf3ea] px-3 py-2 text-[13px] font-semibold text-[#7a3a10]">{letterBlock}</p> : null}
              </div>
              <button type="button" className={`${CARD} grid justify-items-center gap-2 text-center hover:border-[#c39540]`} disabled={busy} onClick={() => void onPrint()}>
                <span className="grid h-[150px] w-[112px] content-start gap-1.5 rounded-lg border border-[#e7e2d6] bg-white p-2" aria-hidden="true">
                  <span className="h-1.5 w-3/5 rounded-sm bg-[#111]" />
                  <span className="h-7 rounded bg-[#f7f4ee]" />
                  <span className="h-1.5 rounded-sm bg-[#1f2328]" />
                  <span className="h-1 w-11/12 bg-[#e7e2d6]" />
                  <span className="h-1 w-4/5 bg-[#e7e2d6]" />
                </span>
                <span className="font-semibold text-[#8a6a22]">תצוגת המכתב ללקוח</span>
              </button>
              {profile.role === "manager" ? (
                <button type="button" className="text-[13px] text-[#6b6458] hover:text-[#111]" onClick={() => void navigate({ to: "/manage", search: { tab: "price" } })}>
                  ניהול תמחור
                </button>
              ) : null}
            </aside>
          </div>
        </main>
        )}
      </div>

      {nestStart ? (
        <div className="fixed inset-0 z-40 grid place-items-start overflow-y-auto bg-header/50 p-2 sm:p-6" role="dialog" aria-modal="true" aria-label="קליטה מקובץ סכין">
          <div className="mx-auto w-full max-w-5xl rounded-xl bg-card p-3 shadow-xl sm:p-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-lg font-bold text-title">{nestStart === "gen" ? "צורה מהאטלס" : nestStart === "photo" ? "צורה מתמונה" : "קובץ סכין"} — סידור על הגיליון</h2>
              <button type="button" className="h-9 rounded-md px-3 text-sm text-muted hover:bg-paper" onClick={() => setNestStart(null)}>
                סגירה
              </button>
            </div>
            <DieLayoutTool
              sheetW={Math.round(form.sheetW * 10)}
              sheetH={Math.round(form.sheetL * 10)}
              rules={book.dieLayout}
              board={quoteBoard(form, book)}
              start={nestStart}
              applyLabel="החלה על ההצעה"
              onApply={applyFromTool}
            />
          </div>
        </div>
      ) : null}
      {/* המכתב לצירוף ל־PDF: מוסתר, מצויר מחוץ למסך בזמן השליחה */}
      {dlg ? (
        <div className="fixed inset-0 z-40 grid place-items-start overflow-y-auto bg-header/50 p-2 sm:p-6" role="dialog" aria-modal="true" aria-label={t("quote.send.title")}>
          <div className="mx-auto w-full max-w-[560px] rounded-2xl bg-white p-4 text-[15px]">
            <h2 className="mb-1 text-[18px] font-bold">{t("quote.send.title")}</h2>
            <p className="mb-3 text-[12px] text-[#6b6458]">{t("quote.send.pick")}</p>
            <div className="mb-2 flex gap-4 font-semibold">
              <label className="flex items-center gap-2">
                <input type="checkbox" className="size-4 accent-[#c39540]" checked={dlg.email} onChange={(e) => setDlg({ ...dlg, email: e.target.checked })} />
                {t("quote.send.email")}
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="size-4 accent-[#c39540]" checked={dlg.wa} onChange={(e) => setDlg({ ...dlg, wa: e.target.checked })} />
                {t("quote.send.wa")}
              </label>
            </div>
            <ul className="mb-3 grid gap-1" aria-label={t("quote.send.contacts")}>
              {contacts.filter((c) => !c.agent).map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-[#e7e2d6] px-2 py-1.5">
                  <b className="min-w-[70px]">{c.name}</b>
                  <label className="flex items-center gap-1">
                    <input type="checkbox" className="size-4 accent-[#c39540]" disabled={!dlg.email || !c.email} aria-label={`${t("quote.send.email")} ${c.name}`} checked={dlg.mailIds.includes(c.id)} onChange={(e) => setDlg({ ...dlg, mailIds: e.target.checked ? [...dlg.mailIds, c.id] : dlg.mailIds.filter((x) => x !== c.id) })} />
                    <bdi dir="ltr" className="text-[13px]">{c.email || t("quote.send.noEmail")}</bdi>
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="radio" name="quote-wa" className="accent-[#c39540]" disabled={!dlg.wa || !c.phone} aria-label={`${t("quote.send.wa")} ${c.name}`} checked={dlg.waId === c.id} onChange={() => setDlg({ ...dlg, waId: c.id })} onClick={() => dlg.waId === c.id && setDlg({ ...dlg, waId: "" })} />
                    <bdi dir="ltr" className="text-[13px]">{c.phone || t("quote.send.noPhone")}</bdi>
                  </label>
                  {c.agent ? null : (
                    <button
                      type="button"
                      className="ms-auto text-[13px] font-semibold text-[#8a6a1f] underline"
                      onClick={() => {
                        setDlg(null);
                        editContact(c);
                      }}
                    >
                      {t("quote.send.editContact")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <section className="mb-3 rounded-xl border border-[#e7e2d6] px-2 py-1.5" aria-label={t("quote.send.agent")}>
              <div className="flex flex-wrap items-center gap-2">
                <b className="min-w-[70px]">{t("quote.send.agent")}</b>
                <select className={`${FIELD} !w-auto`} aria-label={t("quote.send.agentPick")} value={dlg.agentId} onChange={(e) => setDlg({ ...dlg, agentId: e.target.value, agentMail: false, agentWa: false })}>
                  <option value="">{t("quote.send.agentNone")}</option>
                  {agentBook.map((a) => (
                    <option key={a.userId} value={a.userId}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              {dlgAgent ? (
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <label className="flex items-center gap-1">
                    <input type="checkbox" className="size-4 accent-[#c39540]" disabled={!dlg.email || !dlgAgent.email} aria-label={`${t("quote.send.email")} ${dlgAgent.name}`} checked={dlg.agentMail} onChange={(e) => setDlg({ ...dlg, agentMail: e.target.checked })} />
                    <bdi dir="ltr" className="text-[13px]">{dlgAgent.email || t("quote.send.noEmail")}</bdi>
                  </label>
                  {dlgAgent.email ? null : (
                    <span className="flex items-center gap-1">
                      <input dir="ltr" type="email" className={`${FIELD} !h-9 !w-44`} aria-label={t("quote.send.fillEmail")} placeholder={t("quote.send.fillEmail")} value={fill.email} onChange={(e) => setFill({ ...fill, email: e.target.value })} />
                      <button type="button" className={BTN} disabled={!fill.email.trim()} onClick={() => void saveAgentFill("email")}>{t("quote.send.fillSave")}</button>
                    </span>
                  )}
                  <label className="flex items-center gap-1">
                    <input type="checkbox" className="size-4 accent-[#c39540]" disabled={!dlg.wa || !dlgAgent.phone} aria-label={`${t("quote.send.wa")} ${dlgAgent.name}`} checked={dlg.agentWa} onChange={(e) => setDlg({ ...dlg, agentWa: e.target.checked })} />
                    <bdi dir="ltr" className="text-[13px]">{dlgAgent.phone || t("quote.send.noPhone")}</bdi>
                  </label>
                  {dlgAgent.phone ? null : (
                    <span className="flex items-center gap-1">
                      <input dir="ltr" type="tel" className={`${FIELD} !h-9 !w-36`} aria-label={t("quote.send.fillPhone")} placeholder={t("quote.send.fillPhone")} value={fill.phone} onChange={(e) => setFill({ ...fill, phone: e.target.value })} />
                      <button type="button" className={BTN} disabled={!fill.phone.trim()} onClick={() => void saveAgentFill("phone")}>{t("quote.send.fillSave")}</button>
                    </span>
                  )}
                </div>
              ) : null}
            </section>
            {sendBlock ? <p className="mb-2 text-[13px] font-semibold text-[#9a3412]">{sendBlock}</p> : null}
            {dlg.wa ? <p className="mb-2 text-[12px] text-[#6b6458]">{t("quote.send.waNote")}</p> : null}
            <label className="mb-1 block font-semibold" htmlFor="quote-msg">{t("quote.send.message")}</label>
            <textarea id="quote-msg" className="mb-2 h-24 w-full rounded-lg border-[1.5px] border-[#e7e2d6] p-2" maxLength={1000} value={dlg.message} onChange={(e) => setDlg({ ...dlg, message: e.target.value })} />
            {dlgError ? <p className="mb-2 text-[13px] text-[#9a3412]">{t(`quote.send.err.${dlgError}`)}</p> : null}
            <div className="flex gap-2">
              <button type="button" className={BTN_BLACK} disabled={busy || !!dlgError || !!sendBlock} onClick={() => void onDialogSend()}>
                {t("quote.send.go")}
              </button>
              <button type="button" className={BTN} onClick={() => setDlg(null)}>
                {t("quote.send.cancel")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {mailSheet ? (
        <div ref={mailRef} className="no-print hidden">
          <QuoteSheet quote={mailSheet} seller={signerOf(mailSheet)} card={card} book={book} contact={mainContact} vatRate={profile.locale?.vatRate} currency={profile.locale?.currency} {...letterTools(mailSheet)} />
        </div>
      ) : null}
      {printing ? (
        <QuoteLetter quote={printing} seller={signerOf(printing)} card={card} book={book} contact={mainContact} vatRate={profile.locale?.vatRate} currency={profile.locale?.currency} {...letterTools(printing)} onClose={() => setPrinting(null)} />
      ) : null}
    </Shell>
  );
}
