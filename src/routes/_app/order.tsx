import { NOTHING_MISSING, orderMissing } from "@/lib/mes/rules/order-missing";
import { orderQtyRefusal, orderQtyValue } from "@/lib/mes/rules/order-qty";
import { HoursPicker } from "@/components/hours-picker";
import { hasRole } from "@/lib/mes/rules/roles";
import { markOrderSaved } from "@/lib/order-saved";
import { createFileRoute, Link, useBlocker, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { MergeLinesDialog, type MergedLine } from "@/components/merge-lines-dialog";
import { suggestMergeGroups, type MergeLine } from "@/lib/mes/rules/order-line-merge";
import { cleanUnitPrice } from "@/lib/mes/rules/unit-price";
import { copyBelow, insertBelow, valueFromAbove } from "@/lib/mes/rules/order-lines";
import { copyableOrderLines } from "@/lib/mes/rules/copy-order";
import { setBeforeSignOut } from "@/lib/nav/before-sign-out";
import { readTrail, writeTrail } from "@/lib/nav/trail";
import { deliveryFromSite, siteForOrder, orderDraftHasContent, siteMatchesHead } from "@/lib/mes/rules/order-form";
import type { DeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { gapPct, gapText, sameSum } from "@/lib/mes/rules/po-totals";
import { useT } from "@/lib/i18n";
import { OrderHashDialog, type HashAskLine, type HashDecision } from "@/components/order-hash-checks";
import { hasFinding, type HashCardMark } from "@/lib/mes/rules/order-hash-checks";
import { showToast } from "@/components/toast";
import { HashCounter, HashDetailsInput, HashOrderRefNote } from "@/components/hash-counter";
import { HESHIN, IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { splitAtLimit } from "@/lib/mes/rules/order-hash";
import { customerLang, type DocLang } from "@/lib/mes/rules/doc-lang";
import { BarButton, Note, Shell, SuggestInput, TEXT_INPUT_CLASS, TextInput, useProfile } from "@/components/mes-ui";
import { checkOrderLines, checkOrderNo, createItem, createPurchaseOrder, deleteOrderDraft, getOrderDraft, listAgents, listCustomerItems, listCustomers, listItems, listOrderDrafts, searchItems, peekNumbers, readOrderStream, saveCustomer, saveOrderDraft, type OpenedOrder, type OrderDraftRow } from "@/lib/mes/api";
import { CustomerQuickSearch, DraftsPanel, OpenedOrdersPanel } from "@/components/order-book";
import { ShownInput } from "@/components/shown-input";
import { OrderNoNotice } from "@/components/order-no-notice";
import type { OrderNoCheck } from "@/lib/mes/rules/order-no-match";
import { draftTitle } from "@/lib/mes/rules/customer-search";
import { salesOnly } from "@/lib/mes/rules/roles";
import { draftStationNotes, unassignedInstructions } from "@/lib/mes/note-ai";
import { businessDue, documentDue } from "@/lib/mes/rules/business-days";
import { headerDue, staleDueNote } from "@/lib/mes/rules/intake-dates";
import { fmtDate } from "@/lib/mes/rules/dates";
import { HEAD_SPEC_KEYS, mergeSpecs, sharedSpec, specEmpty, withLineSpecs, withoutKeys, type PoSpec } from "@/lib/mes/rules/po-spec";
import { DocSpecHint } from "@/components/doc-spec-hint";
import {
  CENTERS,
  emptySpec,
  heMoney,
  heNum,
  centerName,
  JOB_TYPES,
  ORDER_SOURCES,
  unitFromTotal,
  unitPriceShown,
  VARNISHES,
  YES_NO,
  type CustomerCard,
  type ItemCard,
  type OrderSpec,
} from "@/lib/mes/catalog";
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { DateInput } from "@/components/date-input";
// הקטנת הצילום — אותו קורא גם למפעל ניסיון (lib/mes/read-file.ts)
import { shrinkPhoto } from "@/lib/mes/read-file";
import { existingCustomerFor } from "@/lib/mes/rules/name-match";
import { orderCurrency } from "@/lib/mes/rules/order-currency";
import { CURRENCIES } from "@/lib/mes/rules/delivery-pack";
import { printAfterPaint } from "@/lib/next-paint";
import {
  asOptions,
  CITIES,
  COLOR_COUNTS,
  customerOptions,
  fieldOptions,
  GLUES,
  GSMS,
  MATERIALS,
  PACKS,
  PANTONES,
  RATES,
  SHEET_SIZES,
  UPS,
  WASTE,
  type SuggestOption,
} from "@/lib/mes/suggest";
import { safeSession } from "@/lib/safe-storage";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine, shortNameEn } from "@/lib/mes/rules/plant-profile";

export const Route = createFileRoute("/_app/order")({
  // ?draft=<id>: טיוטה שנוצרה מבחוץ — הזמנה חוזרת מדוחות חשבשבת (בעלים 1.11.2026) — נפתחת בטופס
  validateSearch: (s: Record<string, unknown>): { draft?: string } => (typeof s.draft === "string" && s.draft ? { draft: s.draft.slice(0, 80) } : {}),
  component: OrderPage,
});

const VAT = 0.18;

type Line = {
  key: string;
  itemCode: string;
  barcode: string;
  description: string;
  qty: string;
  due: string;
  unitPrice: string;
  /** מחיר כללי שהוקלד לשורה: המחיר ליחידה מחושב ממנו ומהכמות (withLinePrice) */
  totalInput?: string;
  details: string;
  /** פריט חדש שסומן חומר עזר בפתיחת ההזמנה (בעלים 2.11). כרטיס קיים קובע בשרת */
  aux?: boolean;
  /** מאיפה השורה (הזמנה חוזרת מחשבשבת: "מחשבשבת: הזמנה 22390 · 27.10.26") — רק לתצוגה ליד המחיר */
  src?: string;
  /** שורה מאוחדת: הפירוט המקורי של הלקוח, נשמר על השורה */
  mergedFrom?: string;
  /** התאריך שהלקוח ביקש לשורה הזו במסמך (גם כשעבר והוחלף ב־due) — נשמר כ"תאריך אספקה מבוקש" של השורה */
  requested?: string;
  /** ההזמנה של הלקוח של הלקוח בשורה הזו, מהמסמך (לקוח א "הז. של לקוח") — נשמרת ב־spec.customerPo של השורה */
  customerPo?: string;
  /** השורות שאוחדו, לביטול האיחוד לפני שפותחים את ההזמנה */
  mergedLines?: Line[];
  /** מפרט שנקרא מהמסמך לשורה הזו (rules/po-spec): ממלא שדות ריקים במפרט של הפקע שלה. מה שזהה בכל השורות עולה לראש הטופס */
  spec?: PoSpec;
  /** The item code came from the customer's item memory (rules/intake-item-memory.ts): code — what it filled, was — what the reader gave. Shown under the code while it is still that code */
  memory?: { code: string; was: string; trial?: boolean; shown?: boolean };
  /** Fields the index filled from the customer's last saved order for this item (rules/intake-item-memory.ts, INTAKE-E step 3): shown under the code with its source */
  history?: { fields: string[]; count: number; order: string; at: string; trial?: boolean; shown?: boolean };
  /** פריט שלא נמצא בחשבשבת (בעלים 25.11): התשובה בחלון שלפני השמירה — "open" לפתוח כרטיס, "missing" פריט חסר (rules/order-hash-checks) */
  hashCard?: HashCardMark;
  /** "פרטים" לחשבשבת (עד 20) כשהפרטים ארוכים מזה (the owner 16.12, HashDetailsInput). בלי — החיתוך בגבול מילה */
  hashDetails?: string;
};

type Head = {
  customerId: string;
  customer: string;
  customerNo: string;
  taxId: string;
  orderNo: string;
  /** הבעלים 24.11: סופרמרקט במקום מספר הזמנה — ייצור למלאי (orders.kind='stock_build'). מספר ההזמנה של הלקוח מגיע אחר כך, במשיכה מהמלאי */
  supermarket?: boolean;
  orderSource: (typeof ORDER_SOURCES)[number];
  sourceRef: string;
  openedOn: string;
  /** מה שהלקוח ביקש (מההזמנה שלו); dueDate — מה שאנחנו מתחייבים, לפיו מתוכנן הייצור */
  requestedDate: string;
  dueDate: string;
  contact: string;
  phone: string;
  email: string;
  shipAddress: string;
  city: string;
  deliverTo: string;
  deliverContact: string;
  deliverAddress: string;
  deliverCity: string;
  deliverPhone: string;
  /** אספקה (משתמש, 18.10.2026 — לפי ההדמיה): סוג המקום, שעות קבלה, אמצעי פריקה, תיאום מוקדם */
  shipPlaceKind: string;
  /** "+ מקום אספקה חדש" (הבעלים 13.12): המקום שהוקלד נשמר גם בכרטיס הלקוח */
  savePlace: boolean;
  shipHours: string;
  shipUnload: string;
  shipCoordinate: string;
  /** איסוף עצמי (rules/delivery-method): הלקוח אוסף במפעל, ההזמנה לא תחנה בסידור המשאיות */
  deliveryMethod: DeliveryMethod;
  supplierContact: string;
  supplierEmail: string;
  endCustomer: string;
  supplierNo: string;
  docTitle: string;
  firstJobNo: string;
  jobType: string;
  perSheet: string;
  wastePct: string;
  unitsPerHour: string;
  material: string;
  gsm: string;
  lengthMm: string;
  widthMm: string;
  heightMm: string;
  colorsFace: string;
  colorsBack: string;
  pantones: string;
  varnish: string;
  die: string;
  dieTool: string;
  glue: string;
  packType: string;
  notes: string;
  /** הזמנה מחו״ל: בלי מע״מ, בלי תרגום */
  foreign: boolean;
  /** הסכום שבמסמך (לפני מע״מ) כשההזמנה נקראה מקובץ או ממייל: סה״כ השורות מושווה אליו עד השמירה (rules/po-totals.ts). 0 = אין */
  docTotal: number;
  /** מטבע הזמנה מחו״ל: מהכרטיס, אחרת מהמסמך; ריק = ברירת המחדל (rules/order-currency) */
  currency: string;
  /** שפת המסמכים של ההזמנה (מהלקוח; אפשר לשנות) — נוסעת עם הפקעות */
  docLang: DocLang;
  customerPo: string;
  reference: string;
};

function isoShift(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function blankLine(due: string, key: string): Line {
  return { key, itemCode: "", barcode: "", description: "", qty: "", due, unitPrice: "", details: "" };
}

/** כמה שורות נפתחות בשדה פריט: כל פריטי הלקוח, לא 8 הראשונים (השרת שולח עד 400) */
const ITEM_LIST_LIMIT = 400;
const CUSTOMER_ITEMS_FAILED = "לא הצלחתי לטעון את המק״טים של הלקוח. מנסים שוב, ובינתיים הקלדה מחפשת בכל הפריטים";
const TYPING_SEARCHES = " · הקלדה מחפשת בכל הפריטים";

type MakatForm = { itemCode: string; barcode: string; description: string; details: string };
const BLANK_MAKAT: MakatForm = { itemCode: "", barcode: "", description: "", details: "" };

/** הטופס כפי שמשווים אותו למה שנשמר. "פתיחת מק״ט חדש" נכנסת רק כשהוקלד בה משהו */
function formKey(head: Head, lines: Line[], stationNote: Record<string, string>, makat: MakatForm | null = null) {
  return JSON.stringify({ head, lines, stationNote, ...(makat ? { makat } : {}) });
}

/** למה הטיוטה לא נשמרה, בעברית: שגיאת רשת או ניתוק לא מגיעות ממנו בעברית */
function draftProblem(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e ?? "");
  if (/unauthor|\b401\b/i.test(text)) return "נותקת מהמערכת, ולכן הטיוטה לא נשמרה. נכנסים שוב בלשונית אחרת וחוזרים לכאן.";
  if (!text || /fetch|network|timeout|load failed/i.test(text)) return "אין חיבור לשרת, ולכן הטיוטה לא נשמרה. בודקים את החיבור ומנסים שוב.";
  return text;
}

/**
 * אפשרויות של שדה פריט (בעלים 3.11: "התצוגה תראה רק מקטים של הלקוח. חיפוש יפתח מקטים נוספים"):
 * בשדה ריק filterSuggestions פותח רק rank 0 — פריטי הלקוח. הקלדה פותחת גם את השאר,
 * אחריהם ובכותרת משלהם: rank 10 רחוק מכל ניקוד של פריטי הלקוח, והכותרות לא מתערבבות
 */
function itemOptions(items: ItemCard[], mine: ReadonlyMap<string, number>, label: string, value: (item: ItemCard) => string, hint: (item: ItemCard) => string, note = TYPING_SEARCHES): SuggestOption[] {
  const others = mine.size ? `${label} נוספים` : `${label} שמורים`;
  return items
    .filter((item) => value(item).trim())
    .map((item) => ({
      value: value(item),
      hint: hint(item),
      group: mine.has(item.id) ? `${label} של הלקוח${note}` : others,
      rank: mine.has(item.id) ? 0 : 10,
      id: item.id,
      // האחרון שהוזמן קודם, כפי שהשרת שלח
      order: mine.get(item.id),
    }));
}

/** מאחד פריטים: מה שנטען עכשיו קודם (הכי עדכני), ומה שכבר במסך נשאר */
function mergeItems(fresh: ItemCard[], cur: ItemCard[]): ItemCard[] {
  const known = new Set(fresh.map((item) => item.id));
  return [...fresh, ...cur.filter((item) => !known.has(item.id))];
}

function blankHead(): Head {
  return {
    customerId: "",
    customer: "",
    customerNo: "",
    taxId: "",
    orderNo: "",
    orderSource: "הזמנת רכש",
    sourceRef: "",
    openedOn: isoShift(0),
    requestedDate: "",
    dueDate: businessDue(),
    contact: "",
    phone: "",
    email: "",
    shipAddress: "",
    city: "",
    deliverTo: "",
    deliverContact: "",
    deliverAddress: "",
    deliverCity: "",
    deliverPhone: "",
    shipPlaceKind: "",
    savePlace: false,
    shipHours: "",
    shipUnload: "",
    shipCoordinate: "",
    deliveryMethod: "delivery",
    supplierContact: "",
    supplierEmail: "",
    endCustomer: "",
    supplierNo: "",
    docTitle: "",
    firstJobNo: "",
    jobType: "רגיל",
    perSheet: "1",
    wastePct: "0",
    unitsPerHour: "",
    material: "",
    gsm: "",
    lengthMm: "",
    widthMm: "",
    heightMm: "",
    colorsFace: "",
    colorsBack: "",
    pantones: "",
    varnish: "אין",
    die: "לא",
    dieTool: "",
    glue: "",
    packType: "",
    notes: "",
    foreign: false,
    docTotal: 0,
    currency: "",
    docLang: "he",
    customerPo: "",
    reference: "",
  };
}

function lineMoney(qty: string, price: string): number {
  const q = orderQtyValue(qty);
  const p = Number(price.replace(",", "."));
  if (!Number.isFinite(q) || !Number.isFinite(p) || q < 0 || p < 0) return 0;
  return Math.round(q * p * 100) / 100;
}

/**
 * מחיר כללי + כמות (בעלים 1.11.2026): "המערכת תחלק אוטומטית למחיר יחידה אין סופי". הסכום שהוקלד נשאר קבוע גם כשהכמות משתנה
 * או מגיעה אחריו; מחיר ליחידה שמוקלד אחר כך גובר, ומאז הסכום נגזר ממנו.
 */
/** השדה של כל עמודה בטבלת הפריטים, לפי סדר העמודות */
const LINE_CELLS = ["itemCode", "barcode", "qty", "due", "description", "details", "unitPrice", "totalInput"] as const;

function withLinePrice(line: Line, partial: Partial<Line>): Line {
  const next = { ...line, ...partial };
  if ("unitPrice" in partial) return { ...next, totalInput: undefined };
  if ("totalInput" in partial && !next.totalInput?.trim()) return { ...next, totalInput: undefined, unitPrice: "" };
  // שורה מאוחדת: המחיר המחושב נקי, עד 6 ספרות (בעלים 18.11, D2); סכום שהוקלד בשורה רגילה — מחיר מלא (בעלים 1.11)
  if (("totalInput" in partial || "qty" in partial) && next.totalInput) return { ...next, unitPrice: next.mergedFrom ? cleanUnitPrice(unitFromTotal(next.totalInput, next.qty)) : unitFromTotal(next.totalInput, next.qty) };
  return next;
}

function OrderPage() {
  const navigate = useNavigate();
  const { t } = useT();
  const profile = useProfile();
  // נייר המכתבים בהדפסה: פרטי המפעל (plant_profile, מיגרציה 0351)
  const plantDoc = usePlantProfile();
  // סימון חומר עזר: בעלים ואדמיניסטרציה. מנהל מכירות פותח הזמנה בלי האפשרות
  const canMarkAux = hasRole(profile, "admin");
  const [head, setHead] = useState<Head>(blankHead);
  const [lines, setLines] = useState<Line[]>(() => [blankLine(businessDue(), "1")]);
  const [picked, setPicked] = useState<string[]>([]);
  const [mergeAsk, setMergeAsk] = useState<string[] | null>(null);
  const [noSuggest, setNoSuggest] = useState(false);
  const [stationNote, setStationNote] = useState<Record<string, string>>({});
  const [openStations, setOpenStations] = useState<Record<string, boolean>>({});
  const [seq, setSeq] = useState(2);
  // השורה שנוספה עכשיו: אחרי הציור הסמן עובר למק״ט שלה
  const [focusLine, setFocusLine] = useState("");
  useEffect(() => {
    if (!focusLine) return;
    document.querySelector<HTMLInputElement>(`tr[data-line-key="${focusLine}"] input`)?.focus();
    setFocusLine("");
  }, [focusLine]);
  // CUSTOMER PO# / אסמכתה בהזמנה מקומית: מוצגים כשיש בהם ערך (מהמסמך או מטיוטה), ונשארים גם כשמרוקנים אותם בהקלדה
  const [refsOpen, setRefsOpen] = useState(false);
  const [customers, setCustomers] = useState<CustomerCard[]>([]);
  /** סוכן המכירות של הלקוח: נרשם בפתיחת הלקוח (ואפשר לשנות בניהול הלקוחות) */
  const [agents, setAgents] = useState<{ userId: string; name: string }[]>([]);
  const [agentId, setAgentId] = useState("");
  useEffect(() => {
    void listAgents().then((res) => res.ok && setAgents(res.data));
  }, []);
  // לקוח אחר — הסוכן מהכרטיס שלו (בחירה ידנית מתאפסת)
  useEffect(() => setAgentId(""), [head.customer]);
  const [items, setItems] = useState<ItemCard[]>([]);
  /** הפריטים של הלקוח שבטופס, והסדר שלהם (בעלים 3.11): רק הם נפתחים בשדה ריק; הקלדה מחפשת בכל הפריטים */
  const [customerItemIds, setCustomerItemIds] = useState<ReadonlyMap<string, number>>(new Map<string, number>());
  const [customerItemsRetry, setCustomerItemsRetry] = useState(0);
  /** מה שמוקלד במק״ט / ברקוד / תיאור: חיפוש בכל הפריטים, ומה שנמצא מצטרף לרשימה (בעלים 1.11 — נטענים רק 400 האחרונים בשימוש) */
  const [itemQuery, setItemQuery] = useState("");
  const [makatOpen, setMakatOpen] = useState(false);
  /** מפרט מלא: נפתח מהצ׳קבוקס בבלוק הוראות הייצור. סגור — לא מוצג ולא מודפס */
  const [specOpen, setSpecOpen] = useState(false);
  const [makat, setMakat] = useState<MakatForm>(BLANK_MAKAT);
  const [makatAux, setMakatAux] = useState(false);
  /** "פתיחת מק״ט חדש": מק״ט חדש אוטומטי (GL-…, נפתח פריט בפריטים — כמו שם) או מק״ט שמוקלד (בעלים 1.11) */
  const [makatAuto, setMakatAuto] = useState(true);
  const [error, setError] = useState("");
  /** אחרי ניסיון פתיחה עם חוסר: השדות החסרים נצבעים, עד שממלאים אותם (בעלים 11.11) */
  const [showMissing, setShowMissing] = useState(false);
  const [done, setDone] = useState("");
  const [duplicate, setDuplicate] = useState("");
  /** מספר הזמנת לקוח שכבר נקלט (בעלים 11.11): נבדק כשעוזבים את השדה; מוצג רק כל עוד המספר בשדה הוא זה שנבדק */
  const [poCheck, setPoCheck] = useState<OrderNoCheck | null>(null);
  const poAsked = useRef("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<{ name: string; mime: string; data: string } | null>(null);
  const [readPct, setReadPct] = useState(0);
  const [readOn, setReadOn] = useState(false);
  /** נפתחה מהצעה במסך האישורים — ההצעה מסומנת "טופל" רק כשההזמנה נשמרת */
  const [mailProposalId, setMailProposalId] = useState("");
  /** קובץ שנגרר ונקרא: מזהה הקריאה שנשמרה בשרת — נשלח בשמירה, ליומן המקור של כל שדה */
  const [readId, setReadId] = useState("");
  const [readSummary, setReadSummary] = useState<{ customer: string; orderNo: string; lines: number; note: string } | null>(null);
  /** קריאה בזרימה: מזהה העבודה, הערות התחנה שהיו לפני הקריאה (בסיס שאליו מתווסף מה שזוהה), ומה הוחל לאחרונה */
  const readAbort = useRef<AbortController | null>(null);
  const lastPulled = useRef<PulledOrder | null>(null);
  const notesBase = useRef<Record<string, string> | null>(null);
  /** מה שהקריאה מהמסמך מילאה במפרט שבראש הטופס: קריאה מעודכנת (זרימה) מחליפה רק את שלה, לא מה שהוקלד */
  const autoSpec = useRef<PoSpec>({});
  const lastApplied = useRef("");
  const [readStage, setReadStage] = useState("");
  const [ask, setAsk] = useState<null | "order" | "customer">(null);
  /** בדיקות חשבשבת לפני השמירה (בעלים 25.11): השורות שיש מה לשאול / להזהיר עליהן; checkingHash — השאלה לשרת בדרך */
  const [hashAsk, setHashAsk] = useState<HashAskLine[] | null>(null);
  const [checkingHash, setCheckingHash] = useState(false);
  const [nextOrder, setNextOrder] = useState<string | null>(null);
  // לשוניות: הטופס, טיוטות, הזמנות שנפתחו. הטופס נשאר בזיכרון במעבר בין הלשוניות
  const [tab, setTab] = useState<"form" | "drafts" | "orders">("form");
  const [drafts, setDrafts] = useState<OrderDraftRow[]>([]);
  /** הטיוטה שפתוחה בטופס: שמירה נוספת מעדכנת אותה; פתיחת ההזמנה מוחקת אותה */
  const [draftId, setDraftIdState] = useState("");
  /** אותה טיוטה, בתוך שמירה שרצה: state יגיע רק ברינדור הבא */
  const draftRef = useRef("");
  /** מתי הטיוטה נשמרה בפעם האחרונה שהמסך ראה אותה: מה שמסך אחר שמר אחרי זה לא נדרס */
  const draftVersion = useRef("");
  const setDraftId = (id: string, version = "") => {
    draftRef.current = id;
    draftVersion.current = version;
    setDraftIdState(id);
  };
  const [draftNote, setDraftNote] = useState("");
  /** השמירה האוטומטית: מוצג בשורת הלשוניות, ולכן לא מזיז את הטופס ולא מחליף הודעה אחרת */
  const [saveState, setSaveState] = useState<"" | "saved" | "failed">("");
  /** כמה פעמים ברצף השמירה נכשלה: כל עוד יש כישלון מנסים שוב, גם בלי הקלדה */
  const [saveFailures, setSaveFailures] = useState(0);
  const saveTimer = useRef<number | undefined>(undefined);
  /** הטיוטה נשמרה בנפרד כי במקור שלה משהו השתנה: מה שנאמר על זה */
  const forkNote = useRef("");

  const loadDrafts = useCallback(async () => {
    const res = await listOrderDrafts();
    if (res.ok) setDrafts(res.data);
  }, []);
  useEffect(() => {
    void loadDrafts();
  }, [loadDrafts]);
  // הזמנה חוזרת מחשבשבת: מגיעים עם ?draft= — הטיוטה נפתחת בטופס, והכתובת מתנקה (רענון לא פותח אותה שוב)
  const draftParam = Route.useSearch().draft;
  const navigateOrder = Route.useNavigate();
  const [repeat, setRepeat] = useState<{ docs: number[]; by: string; sent: boolean } | null>(null);
  useEffect(() => {
    if (!draftParam) return;
    void openDraft(draftParam);
    void navigateOrder({ search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftParam]);
  // מנהל מכירות בלבד: בלי "הזמנות שנפתחו" (רשימת כל ההזמנות במפעל) — רק הטופס והטיוטות שלו
  const onlySales = salesOnly(profile);
  /** הטופס הריק, או כפי שנשמר בטיוטה: מה שהשתנה ממנו נשמר, ובלעדיו אין מה לכתוב */
  const savedForm = useRef<string | null>(null);
  savedForm.current ??= formKey(head, lines, stationNote);
  const makatTyped = makatOpen && Object.values(makat).some((value) => value.trim());
  const formNow = formKey(head, lines, stationNote, makatTyped ? makat : null);
  const hasContent = orderDraftHasContent(head, blankHead(), lines, stationNote) || makatTyped;
  /** הטופס התמלא בלי שמישהו הקליד (הזמנה מהמייל, הזמנה שכבר קלוטה): עד שיוקלד משהו אין מה לשמור ואין על מה לשאול */
  const [baselineNext, setBaselineNext] = useState(false);
  useEffect(() => {
    if (!baselineNext) return;
    savedForm.current = formNow;
    setBaselineNext(false);
  }, [baselineNext, formNow]);
  /** כתיבה אחת בכל רגע: שתי שמירות ראשונות במקביל היו פותחות שתי טיוטות. formGen: טופס שהתחלף לא כותב יותר */
  const writing = useRef<Promise<unknown>>(Promise.resolve());
  const formGen = useRef(0);
  /** ההזמנה נפתחה, או שכבר ענו: יציאה בלי שאלה */
  const closing = useRef(false);
  // a save on its way (QA N1, 13.12: a double click on "שמירה" in the Hashavshevet window opened 26/00265 and 26/00266): busy shows only
  // after the next render, so a second click in the same moment is stopped here
  const submitting = useRef(false);
  const [clearing, setClearing] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [leaveError, setLeaveError] = useState("");
  // בעלים 3.11: "ביציאה המערכת תשאל האם למחוק טיוטה (אם לא נשארת בטיוטות)". סגירת הדפדפן לא שואלת: הטיוטה פשוט נשארת
  const leaving = useBlocker({
    shouldBlockFn: ({ current, next }) => !closing.current && current.pathname !== next.pathname && (Boolean(draftRef.current) || (formNow !== savedForm.current && hasContent)),
    enableBeforeUnload: false,
    withResolver: true,
  });
  const asking = leaving.status === "blocked" || clearing;
  // חץ החזרה מרוקן את המסלול לפני שהשאלה עוצרת אותו: מי שנשאר בהזמנה מקבל אותו בחזרה
  const trailBefore = useRef(readTrail());
  if (leaving.status !== "blocked") trailBefore.current = readTrail();

  /** קובץ שעוד נקרא: עוצרים אותו, כדי שלא ימלא את הטופס שבא אחריו ולא ייכתב לטיוטה שלו */
  function abortRead() {
    readAbort.current?.abort();
    readAbort.current = null;
    notesBase.current = null;
    autoSpec.current = {};
    setReadOn(false);
    setBusy(false);
  }

  function resetForm() {
    formGen.current += 1;
    abortRead();
    setHead(blankHead());
    setLines([blankLine(businessDue(), "1")]);
    setRefsOpen(false);
    setPicked([]);
    setNoSuggest(false);
    savedForm.current = formKey(blankHead(), [blankLine(businessDue(), "1")], {});
    setMakat(BLANK_MAKAT);
    setMakatOpen(false);
    setSaveState("");
    setSaveFailures(0);
    setStationNote({});
    setOpenStations({});
    setSeq(2);
    setFile(null);
    setReadOn(false);
    setReadPct(0);
    setReadSummary(null);
    setMailProposalId("");
    setReadId("");
    setAgentId("");
    setRepeat(null);
  }

  /**
   * כותב את הטופס לטיוטה, אחרי מה שכבר נכתב. null: הטופס התחלף בינתיים.
   * הטיוטה השתנתה או נמחקה במסך אחר: לא דורסים ולא מאבדים. מה שהוקלד כאן נשמר כטיוטה נפרדת.
   * unchanged: כאן לא הוקלד כלום מאז השמירה, ולכן שינוי של מישהו אחר הוא פשוט האחרון.
   */
  function writeDraft({ unchanged = false } = {}) {
    const gen = formGen.current;
    const form = formNow;
    const input = {
      title: draftTitle(head, lines),
      customer: head.customer,
      orderNo: head.orderNo,
      lines: lines.filter((l) => l.itemCode || l.description || l.qty).length,
      // גם פרטי ההזמנה החוזרת: שמירה בלעדיהם הייתה מוחקת אותם מהטיוטה
      data: JSON.stringify({ v: 1, head, lines, stationNote, openStations, seq, agentId, mailProposalId, ...(readId ? { readId } : {}), ...(repeat ? { repeat } : {}), ...(makatTyped ? { makat } : {}) }),
    };
    const run = writing.current.then(async () => {
      if (gen !== formGen.current) return null;
      let res = await saveOrderDraft({ data: { id: draftRef.current, base: draftVersion.current, ...input } });
      if (res.ok && res.data.conflict && gen === formGen.current) {
        const { conflict, by } = res.data;
        if (conflict === "changed" && unchanged) return res;
        res = await saveOrderDraft({ data: { id: "", base: "", ...input } });
        if (res.ok) {
          forkNote.current =
            conflict === "changed"
              ? `הטיוטה שונתה במסך אחר${by ? ` (${by})` : ""}. מה שהוקלד כאן נשמר כטיוטה נפרדת`
              : "הטיוטה נמחקה או שנפתחה ממנה הזמנה במסך אחר. מה שהוקלד כאן נשמר כטיוטה חדשה";
          setDraftNote(forkNote.current);
          void loadDrafts();
        }
      }
      if (res.ok && gen === formGen.current) {
        savedForm.current = form;
        setDraftId(res.data.id, res.data.updatedAt);
      }
      return res;
    });
    writing.current = run.catch(() => undefined);
    return run;
  }

  async function saveDraft() {
    setError("");
    setDone("");
    window.clearTimeout(saveTimer.current);
    forkNote.current = "";
    const fail = (message: string) => {
      setError(message);
      showToast(message, "error");
      setSaveState("failed");
      setSaveFailures((n) => n + 1);
    };
    let res: Awaited<ReturnType<typeof writeDraft>>;
    try {
      res = await writeDraft();
    } catch (e) {
      fail(draftProblem(e));
      return;
    }
    if (!res) return;
    if (!res.ok) {
      fail(res.error);
      return;
    }
    setSaveFailures(0);
    setSaveState("saved");
    if (forkNote.current) showToast(forkNote.current);
    else {
      showToast("הטיוטה נשמרה");
      setDraftNote(`הטיוטה נשמרה: ${draftTitle(head, lines)}${file ? ". הקובץ עצמו לא נשמר בטיוטה — מצרפים אותו שוב לפני הפתיחה" : ""}`);
    }
    void loadDrafts();
  }

  // בעלים 3.11: "כל הזמנה שהוקלדה ובתהליך פתיחה תשמר כטיוטה". שתי שניות אחרי ההקלדה האחרונה, ולכן הקלדה רצופה היא כתיבה אחת למסד
  // לא בזמן השאלה ואחריה (טיוטה שנמחקה לא חוזרת), לא בזמן קריאת קובץ, ולא על הזמנה שכבר קלוטה. נכשלה: מנסים שוב גם בלי הקלדה
  useEffect(() => {
    if (busy || asking || duplicate || closing.current || !hasContent || formNow === savedForm.current) return;
    const timer = window.setTimeout(
      () => {
        if (formNow === savedForm.current) return;
        const first = !draftRef.current;
        const failed = () => {
          setSaveState("failed");
          setSaveFailures((n) => n + 1);
        };
        void writeDraft()
          .then((res) => {
            if (!res) return;
            if (!res.ok) return failed();
            setSaveFailures(0);
            setSaveState("saved");
            if (first) void loadDrafts();
          })
          .catch(failed);
      },
      saveFailures ? 15000 : 2000,
    );
    saveTimer.current = timer;
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formNow, busy, hasContent, asking, duplicate, saveFailures]);

  /**
   * מה שהוקלד ברגע האחרון, לפני שעוזבים את הטופס.
   * sure: גם בלי שינוי כותבים, כי מי שבחר "להשאיר בטיוטות" צריך למצוא אותה שם גם אם נמחקה בינתיים במסך אחר
   */
  async function flushDraft({ sure = false } = {}) {
    window.clearTimeout(saveTimer.current);
    const dirty = hasContent && formNow !== savedForm.current;
    if (dirty || (sure && draftRef.current && hasContent)) {
      const res = await writeDraft({ unchanged: !dirty });
      if (res && !res.ok) throw new Error(res.error);
    } else await writing.current;
  }

  // יציאה בלי שאלה: לשונית שנסגרת או מוסתרת, ניתוק מהמערכת, חלון שהצטמצם. מה שהוקלד נכתב בדרך החוצה, ככל שאפשר
  const flushLatest = useRef(flushDraft);
  flushLatest.current = flushDraft;
  useEffect(() => {
    const flushAway = () => {
      if (!closing.current) void flushLatest.current().catch(() => undefined);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flushAway();
    };
    document.addEventListener("visibilitychange", onHide);
    const dropGuard = setBeforeSignOut(() => (closing.current ? Promise.resolve() : flushLatest.current()));
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      dropGuard();
      flushAway();
    };
  }, []);

  function clearForm() {
    resetForm();
    setDraftId("");
    setAsk(null);
    setError("");
    setDone("");
    setDraftNote("");
    showToast("הטופס נוקה");
  }

  /** התשובה לשאלה ביציאה (או בניקוי הטופס): keep = הטיוטה נשארת, delete = נמחקת */
  async function answerLeave(answer: "keep" | "delete") {
    window.clearTimeout(saveTimer.current);
    setLeaveBusy(true);
    setLeaveError("");
    try {
      if (answer === "keep") await flushDraft({ sure: true });
      else {
        // שמירה שמחכה בתור לא תחזיר את הטיוטה אחרי המחיקה
        formGen.current += 1;
        await writing.current;
        if (draftRef.current) {
          const res = await deleteOrderDraft({ data: draftRef.current });
          if (!res.ok) throw new Error(res.error);
          setDraftId("");
        }
      }
    } catch (e) {
      setLeaveError(draftProblem(e));
      return;
    } finally {
      setLeaveBusy(false);
    }
    finishLeave();
  }

  /** עוזבים או מנקים. גם אחרי כישלון, כשמי שעונה בוחר לצאת בכל זאת: אי אפשר להיתקע במסך */
  function finishLeave() {
    setLeaveError("");
    if (clearing) {
      setClearing(false);
      clearForm();
      void loadDrafts();
      return;
    }
    closing.current = true;
    leaving.proceed?.();
  }

  /** עוזבים את הטופס אל טיוטה אחרת או העתק: קודם מה שהוקלד נשמר. לא נשמר — הטופס נשאר כמו שהוא, עם הסיבה */
  async function flushBeforeSwitch() {
    abortRead();
    try {
      await flushDraft();
      return true;
    } catch (e) {
      const message = draftProblem(e);
      setError(message);
      showToast(message, "error");
      return false;
    }
  }

  async function openDraft(id: string) {
    if (!(await flushBeforeSwitch())) return;
    const res = await getOrderDraft({ data: id }).catch((e: unknown) => ({ ok: false as const, error: draftProblem(e) }));
    if (!res.ok) {
      setError(res.error);
      void loadDrafts();
      return;
    }
    try {
      const saved = JSON.parse(res.data.data) as { head?: Partial<Head>; lines?: Line[]; stationNote?: Record<string, string>; openStations?: Record<string, boolean>; seq?: number; agentId?: string; mailProposalId?: string; readId?: string; repeat?: { docs?: number[]; by?: string; sent?: boolean }; makat?: MakatForm; source?: string; pulled?: PulledOrder; warnings?: string[] };
      resetForm();
      // טיוטה שהמיון האוטומטי של הקליטה פתח (mail/triage-act.server.ts): ההזמנה שנקראה מהמייל — באותו מסלול כמו אישור ידני של הצעה
      if (saved.source === "mail" && saved.pulled && !saved.head) {
        setRepeat(null);
        applyPulled(saved.pulled);
        setBaselineNext(true);
        setMailProposalId(saved.mailProposalId ?? "");
        setReadId("");
        setDraftId(id, res.data.updatedAt);
        setError("");
        setDone("");
        const warn = (saved.warnings ?? []).map((w) => t(`triage.warn.${w}` as never)).join(" ");
        setDraftNote([t("triage.draftOpened", { customer: saved.pulled.customer || "—", orderNo: saved.pulled.orderNo || "—" }), warn].filter(Boolean).join("\n"));
        setTab("form");
        return;
      }
      setRepeat(saved.repeat ? { docs: saved.repeat.docs ?? [], by: saved.repeat.by ?? "", sent: Boolean(saved.repeat.sent) } : null);
      const openedHead = { ...blankHead(), ...saved.head };
      const openedLines = saved.lines?.length ? saved.lines : [blankLine(businessDue(), "1")];
      setHead(openedHead);
      setLines(openedLines);
      savedForm.current = formKey(openedHead, openedLines, saved.stationNote ?? {}, saved.makat ?? null);
      if (saved.makat) {
        setMakat(saved.makat);
        setMakatOpen(true);
      }
      setStationNote(saved.stationNote ?? {});
      setOpenStations(saved.openStations ?? {});
      setSeq(saved.seq ?? (saved.lines?.length ?? 1) + 1);
      setAgentId(saved.agentId ?? "");
      setMailProposalId(saved.mailProposalId ?? "");
      setReadId(saved.readId ?? "");
      setDraftId(id, res.data.updatedAt);
      setError("");
      setDone("");
      setDraftNote(`טיוטה נפתחה: ${drafts.find((d) => d.id === id)?.title ?? draftTitle({ ...blankHead(), ...saved.head }, saved.lines ?? [])}`);
      setTab("form");
    } catch {
      setError("הטיוטה פגומה ולא נפתחה");
    }
  }

  async function removeDraft(row: OrderDraftRow) {
    if (!window.confirm(`למחוק את הטיוטה "${row.title}"?`)) return;
    const open = row.id === draftRef.current;
    if (open) {
      // שמירה שמחכה בתור לא תחזיר אותה
      window.clearTimeout(saveTimer.current);
      formGen.current += 1;
      await writing.current;
    }
    const res = await deleteOrderDraft({ data: row.id });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    // הטיוטה שפתוחה בטופס נמחקה: גם הטופס מתרוקן, אחרת ההקלדה הבאה הייתה מחזירה אותה
    if (open) {
      resetForm();
      setDraftId("");
    }
    setDraftNote(`הטיוטה נמחקה: ${row.title}`);
    void loadDrafts();
  }

  /** "הזמנה חדשה מאותם פרטים": הלקוח והשורות מהזמנה שנפתחה, בלי מספר הזמנה ובלי תאריכים ישנים */
  async function copyOrder(order: OpenedOrder) {
    if (!(await flushBeforeSwitch())) return;
    resetForm();
    setDraftId("");
    const due = businessDue();
    setHead({
      ...blankHead(),
      customerId: customers.find((c) => c.name.trim() === order.customer.trim())?.id ?? "",
      customer: order.customer,
      customerNo: order.customerNo,
      taxId: order.taxId,
      contact: order.contact,
      phone: order.phone,
      email: order.email,
      shipAddress: order.address,
      city: order.city,
      foreign: order.foreign,
      currency: order.foreign ? order.currency : "",
      docLang: order.docLang,
    });
    // רק שורות פעילות: לא צד B ולא שורה שבוטלה (rules/copy-order)
    const items = copyableOrderLines(order.items);
    setLines(items.map((item, i) => ({ ...blankLine(due, String(i + 1)), itemCode: item.itemCode, description: item.description, qty: String(item.qty), unitPrice: item.unitPrice })));
    setSeq(items.length + 1);
    setDraftNote(`הטופס מולא מהזמנה ${order.orderCode}. חסרים מספר הזמנת הלקוח ותאריכי אספקה חדשים`);
    setTab("form");
  }

  // Ctrl+S — שמירת טיוטה (במקום "שמירת דף" של הדפדפן)
  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveDraftRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const totals = useMemo(() => {
    const net = lines.reduce((sum, line) => sum + lineMoney(line.qty, line.unitPrice), 0);
    // הזמנה מחו״ל: המחיר נטו, בלי מע״מ
    const vat = head.foreign ? 0 : Math.round(net * VAT * 100) / 100;
    const count = lines.filter((line) => orderQtyValue(line.qty) > 0).length;
    return { net, vat, gross: Math.round((net + vat) * 100) / 100, count };
  }, [lines, head.foreign]);
  const currency = orderCurrency({ foreign: head.foreign ? "כן" : "", currency: head.currency });
  // מחיר או כמות ששונו ביד אחרי הקריאה (לקוח יג 1738: 1.42 במקום 1.55): סה״כ השורות מול הסכום שבמסמך, פער מעל 0.5%
  const docGap = (head.docTotal ?? 0) > 0 && totals.count > 0 && !sameSum(totals.net, head.docTotal) ? gapPct(totals.net, head.docTotal) : 0;

  const names = useMemo(() => customerOptions(customers), [customers]);
  // מקומות האספקה מהכרטיס: בוחרים מהרשימה
  const customerSites = useMemo(() => customers.find((c) => (head.customerId ? c.id === head.customerId : c.name === head.customer))?.sites ?? [], [customers, head.customerId, head.customer]);
  // מקום אספקה שהוקלד ואינו בכרטיס: אפשר לשמור אותו בכרטיס (הבעלים 13.12). "new" — נבחר "+ מקום אספקה חדש"
  const placeSavable = head.deliveryMethod !== "pickup" && !!head.deliverAddress.trim() && !siteMatchesHead(customerSites, head);
  const siteIndex = customerSites.findIndex((s) => s.label === head.deliverTo && (!head.deliverAddress.trim() || s.address === head.deliverAddress));
  const placeMode = siteIndex >= 0 ? String(siteIndex) : head.savePlace ? "new" : "-1";
  const contacts = useMemo(
    () => fieldOptions(customers.map((row) => ({ id: row.id, name: row.name, value: row.contact })), "אנשי קשר"),
    [customers],
  );
  const phones = useMemo(
    () => fieldOptions(customers.map((row) => ({ id: row.id, name: row.name, value: row.phone })), "טלפונים"),
    [customers],
  );
  const emails = useMemo(
    () => fieldOptions(customers.map((row) => ({ id: row.id, name: row.name, value: row.email })), "אימיילים"),
    [customers],
  );
  const taxIds = useMemo(
    () => fieldOptions(customers.map((row) => ({ id: row.id, name: row.name, value: row.taxId })), "ח.פ."),
    [customers],
  );
  const numbers = useMemo(
    () => fieldOptions(customers.map((row) => ({ id: row.id, name: row.name, value: row.customerNo })), "מספרי לקוח"),
    [customers],
  );
  const cities = useMemo(() => [...asOptions(customers.map((row) => row.city), "ערים של לקוחות", 0), ...asOptions(CITIES, "ערים", 1)], [customers]);
  const addresses = useMemo(
    () => fieldOptions(customers.map((row) => ({ id: row.id, name: row.name, value: row.address })), "כתובות"),
    [customers],
  );
  const itemCodes = useMemo(() => itemOptions(items, customerItemIds, "מק״טים", (item) => item.itemCode, (item) => item.description), [items, customerItemIds]);
  const barcodes = useMemo(() => itemOptions(items, customerItemIds, "ברקודים", (item) => item.barcode, (item) => item.description), [items, customerItemIds]);
  const descriptions = useMemo(() => itemOptions(items, customerItemIds, "תיאורים", (item) => item.description, (item) => item.itemCode), [items, customerItemIds]);
  // שם העבודה: אותו כלל, אבל הקלדה בו לא מחפשת
  const docTitles = useMemo(() => itemOptions(items, customerItemIds, "תיאורים", (item) => item.description, (item) => item.itemCode, ""), [items, customerItemIds]);

  function set<K extends keyof Head>(key: K, value: Head[K]) {
    setHead((cur) => ({ ...cur, [key]: value }));
  }

  /** עזיבת השדה "מס׳ הזמנת לקוח": אותו מספר כבר נקלט? לא חוסם; שגיאה ברשת — בשקט (השמירה עדיין בודקת מספר זהה) */
  function checkPo(value: string) {
    const typed = value.trim();
    if (!typed || typed === poAsked.current) return;
    poAsked.current = typed;
    void checkOrderNo({ data: { orderNo: typed, draftId: draftRef.current } })
      .then((res) => {
        if (res.ok && poAsked.current === typed) setPoCheck(res.data);
      })
      .catch(() => {
        if (poAsked.current === typed) poAsked.current = "";
      });
  }

  useEffect(() => {
    let live = true;
    Promise.all([listCustomers(), listItems(), peekNumbers()])
      .then(([people, catalog, numbers]) => {
        if (!live) return;
        if (!people.ok) setError(people.error);
        else setCustomers(people.data);
        if (!catalog.ok) setError(catalog.error);
        else setItems((cur) => mergeItems(catalog.data, cur));
        if (numbers.ok) setNextOrder(numbers.data.nextOrder);
      })
      .catch(() => {
        if (live) setError("לא הצלחתי לטעון לקוחות ומק״טים");
      });
    return () => {
      live = false;
    };
  }, []);

  function applyCustomer(id: string) {
    const found = customers.find((row) => row.id === id);
    if (!found) {
      setHead((cur) => ({ ...cur, customerId: "" }));
      return;
    }
    setHead((cur) => ({
      ...cur,
      customerId: found.id,
      customer: found.name,
      customerNo: found.customerNo,
      taxId: found.taxId,
      contact: found.contact,
      phone: found.phone,
      email: found.email,
      shipAddress: found.address,
      city: found.city,
      // לקוח חו״ל בכרטיס — ההזמנה בלי מע״מ
      foreign: found.foreign ? true : cur.foreign,
      currency: found.currency || cur.currency,
      docLang: customerLang(found),
      // מקום אספקה אחד בכרטיס, ועוד לא נכתב כלום: הוא. כמה מקומות: בוחרים מהרשימה
      ...(cur.deliverTo || cur.deliverAddress || cur.deliverCity ? {} : (() => {
        const site = siteForOrder(found.sites, {});
        return site ? deliveryFromSite(site) : {};
      })()),
    }));
  }

  function typeCustomer(value: string) {
    const hit = customers.find((row) => row.name.trim() === value.trim());
    if (hit) {
      applyCustomer(hit.id);
      return;
    }
    const market = names.find((row) => row.rank === 1 && row.value === value.trim());
    setHead((cur) => ({
      ...cur,
      customer: value,
      customerId: "",
      city: cur.city || market?.extra || cur.city,
    }));
  }

  function pickCustomer(option: SuggestOption) {
    if (option.id) {
      applyCustomer(option.id);
      return;
    }
    setHead((cur) => ({
      ...cur,
      customerId: "",
      customer: option.value,
      city: cur.city || option.extra || "",
    }));
  }

  function pickCard(option: SuggestOption, key: "contact" | "phone" | "email" | "taxId" | "customerNo" | "shipAddress") {
    if (option.id) applyCustomer(option.id);
    else set(key, option.value);
  }

  // לקוח אחר — הרשימה שלו. תשובה מאוחרת של הלקוח הקודם לא נכנסת. טעינה שנכשלה נאמרת, ומנסים שוב
  useEffect(() => {
    setCustomerItemIds((cur) => (cur.size ? new Map<string, number>() : cur));
    const name = head.customer.trim();
    if (name.length < 2) return;
    let stale = false;
    let again: number | undefined;
    const failed = () => {
      if (stale) return;
      setError((cur) => cur || CUSTOMER_ITEMS_FAILED);
      again = window.setTimeout(() => setCustomerItemsRetry((n) => n + 1), 20000);
    };
    const timer = window.setTimeout(() => {
      void listCustomerItems({ data: name })
        .then((res) => {
          if (stale) return;
          if (!res.ok) return failed();
          setError((cur) => (cur === CUSTOMER_ITEMS_FAILED ? "" : cur));
          setItems((cur) => mergeItems(res.data, cur));
          setCustomerItemIds(new Map(res.data.map((item, index) => [item.id, index])));
        })
        .catch(failed);
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
      window.clearTimeout(again);
    };
  }, [head.customer, customerItemsRetry]);

  useEffect(() => {
    const q = itemQuery.trim();
    if (q.length < 2) return;
    const timer = window.setTimeout(() => {
      void searchItems({ data: q }).then((res) => {
        if (!res.ok || !res.data.length) return;
        setItems((cur) => mergeItems(res.data, cur));
        // מק״ט שהוקלד במלואו לפני שהפריט נטען — ממלאים עכשיו מה שריק בשורה
        setLines((cur) =>
          cur.map((line) => {
            const hit = res.data.find((item) => item.itemCode === line.itemCode.trim());
            if (!hit || line.description.trim()) return line;
            return { ...line, barcode: line.barcode || hit.barcode, description: hit.description, details: line.details.trim() ? line.details : hit.details };
          }),
        );
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [itemQuery]);

  /** כרטיס הפריט של מק״ט, מבין מה שנטען למסך. הקובע הסופי הוא השרת (כל הכתיבים) */
  const cardOfCode = (code: string) => {
    const typed = code.trim().toLowerCase();
    return typed ? items.find((row) => row.itemCode.toLowerCase() === typed) : undefined;
  };

  function fillKnownItem(key: string, itemCode: string) {
    const found = items.find((row) => row.itemCode === itemCode.trim());
    patchLine(key, found ? { itemCode, ...fromItem(key, found) } : { itemCode });
  }

  /** מה שפריט שמור ממלא בשורה: ברקוד, תיאור, ופרטים (LOT) כשהשדה בשורה ריק */
  function fromItem(key: string, found: ItemCard): Partial<Line> {
    const current = lines.find((line) => line.key === key);
    return { barcode: found.barcode, description: found.description, ...(found.details && !current?.details.trim() ? { details: found.details } : {}) };
  }

  function knownCustomer(name: string) {
    const key = name.trim();
    return customers.find((row) => row.name.trim() === key);
  }

  function keep(current: string, incoming: string) {
    return incoming.trim() ? incoming.trim() : current;
  }

  // הזמנה שאושרה במסך האישורים נפתחת כאן כטיוטה לעריכה (לא נשמרת עד שלוחצים "פתיחת הזמנה")
  useEffect(() => {
    let raw = "";
    try {
      raw = safeSession.getItem("nativ-mail-order") ?? "";
      safeSession.removeItem("nativ-mail-order");
      setMailProposalId(safeSession.getItem("nativ-mail-proposal") ?? "");
      safeSession.removeItem("nativ-mail-proposal");
    } catch {
      raw = "";
    }
    if (!raw) return;
    try {
      const pulled = JSON.parse(raw) as PulledOrder;
      applyPulled(pulled);
      setBaselineNext(true);
      // תאריך אספקה שעבר בין קריאת המייל לפתיחה: מוחלף עכשיו (documentDue), ונאמר כאן
      const pastDue = staleDueNote(pulled);
      setReadSummary({ customer: pulled.customer, orderNo: pulled.orderNo, lines: pulled.lines.length, note: ["נפתח מהמייל כטיוטה לעריכה. בדקו והשלימו לפני הפתיחה.", pastDue].filter(Boolean).join("\n") });
    } catch {
      // טיוטה פגומה — ממשיכים בטופס ריק
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyPulled(raw: PulledOrder) {
    // המפרט שכתוב במסמך (תוכנית הקליטה P1-6): לכל שורה שלה; ערך זהה בכל השורות עולה לראש הטופס, רק לשדה ריק
    const pulled = withLineSpecs(raw);
    const shared = sharedSpec(pulled.lines.map((line) => line.spec));
    const wasAuto = autoSpec.current;
    autoSpec.current = shared;
    setHead((cur) => {
      // ח.פ. קודם: אותו ח.פ. = אותו לקוח, גם כשבמסמך מופיע מותג. אחרת לפי שם
      const tax = pulled.taxId.replace(/\D/g, "");
      const known =
        (tax.length >= 8 ? customers.find((row) => row.taxId.replace(/\D/g, "") === tax) : undefined) ??
        customers.find((row) => row.name.trim() === pulled.customer.trim()) ??
        // אותו לקוח בכתיב אחר ("תעשיות תמרוקים - שיק 1989" = "תעשיות תמרוקים שיק")
        existingCustomerFor(pulled.customer, customers) ??
        undefined;
      const base = known
        ? {
            ...cur,
            customerId: known.id,
            customer: known.name,
            customerNo: known.customerNo,
            taxId: known.taxId,
            contact: known.contact,
            phone: known.phone,
            email: known.email,
            shipAddress: known.address,
            city: known.city,
          }
        : { ...cur, customerId: "" };
      return {
        ...base,
        customer: keep(base.customer, pulled.customer),
        taxId: keep(base.taxId, pulled.taxId),
        contact: keep(base.contact, pulled.contact),
        phone: keep(base.phone, pulled.phone),
        email: keep(base.email, pulled.email),
        shipAddress: keep(base.shipAddress, pulled.address),
        city: keep(base.city, pulled.city),
        deliverTo: keep(base.deliverTo, pulled.shipToName),
        deliverContact: keep(base.deliverContact, pulled.shipToContact),
        deliverAddress: keep(base.deliverAddress, pulled.shipToAddress),
        deliverCity: keep(base.deliverCity, pulled.shipToCity),
        deliverPhone: keep(base.deliverPhone, pulled.shipToPhone),
        // איסוף עצמי שנקרא מהמסמך / המייל; בחירה ביד לא נדרסת בקריאה שאומרת משלוח
        deliveryMethod: pulled.deliveryMethod === "pickup" ? "pickup" : base.deliveryMethod,
        // SHIP TO מהקובץ. מקום מהכרטיס שמוזכר בו נבחר לבד; בלי כלום בקובץ ומקום אחד בכרטיס — הוא (בעלים 1.11)
        ...(() => {
          const site = siteForOrder(known?.sites, { name: pulled.shipToName, address: pulled.shipToAddress, city: pulled.shipToCity });
          return site ? deliveryFromSite(site) : {};
        })(),
        supplierContact: keep(base.supplierContact, pulled.supplierContact),
        supplierEmail: keep(base.supplierEmail, pulled.supplierEmail),
        orderNo: keep(base.orderNo, pulled.orderNo),
        openedOn: keep(base.openedOn, pulled.openedOn),
        // מועד האספקה מהמסמך; בלי תאריך במסמך, או תאריך שכבר עבר — פתיחה + 20 ימי עבודה (בעלים 18.11, documentDue)
        dueDate: documentDue(headerDue(pulled), "").due,
        // מה שהלקוח ביקש: התאריך שבמסמך כמו שהוא (גם אם עבר), ואף פעם לא תאריך ההזמנה עצמה (headerDue)
        requestedDate: keep(base.requestedDate, headerDue(pulled)),
        supplierNo: keep(base.supplierNo, pulled.supplierNo),
        docTitle: keep(base.docTitle, pulled.docTitle),
        endCustomer: keep(base.endCustomer, pulled.endCustomer),
        sourceRef: keep(base.sourceRef, pulled.notes),
        orderSource: "הזמנת רכש",
        ...Object.fromEntries(HEAD_SPEC_KEYS.flatMap((key) => (specEmpty(base[key]) || base[key] === wasAuto[key] ? [[key, shared[key] ?? blankHead()[key]]] : []))),
        // מחיר לאלף (הסכום תאם רק אחרי המרה): לא משווים מול סכום השורות בטופס
        docTotal: pulled.totalsCheck && !pulled.totalsCheck.perThousand ? (pulled.totalsCheck.docTotal ?? 0) : 0,
        // לקוח חו״ל לפי הכרטיס נשאר חו״ל, גם כשהמסמך לא מסומן ככזה. המטבע: הכרטיס, אחרת המסמך
        foreign: Boolean(pulled.foreign) || Boolean(known?.foreign),
        docLang: customerLang({ docLang: known?.docLang, foreign: Boolean(pulled.foreign) || Boolean(known?.foreign) }),
        currency: known?.currency || pulled.currency || "",
        customerPo: pulled.customerPo ?? "",
        reference: pulled.reference ?? "",
      };
    });
    // הוראות שכבר מוינו לתחנות בשרת (גוף המייל דרך xAI), ועוד המיון המהיר של ההערות והפרטים
    const drafted = [...(pulled.stationNotes ?? []), ...draftStationNotes([pulled.notes, ...pulled.lines.map((line) => line.details)].filter(Boolean).join("\n"))];
    if (drafted.length > 0) {
      setStationNote((cur) => {
        // בזמן קריאה בזרימה: מחשבים מחדש מהבסיס, כדי ששורה שהתעדכנה לא תיכתב פעמיים
        const next = { ...(notesBase.current ?? cur) };
        for (const note of drafted) {
          const prev = next[note.centerId]?.trim() ?? "";
          next[note.centerId] = prev && !prev.includes(note.text) ? `${prev}\n${note.text}` : note.text;
        }
        return next;
      });
      setOpenStations((cur) => {
        const next = { ...cur };
        for (const note of drafted) next[note.centerId] = true;
        return next;
      });
    }
    if (pulled.lines.length > 0) {
      // שורה שאוחדה כבר בקריאה (לקוח א: הדפסה + גימור, בעלים D2): השורות המקוריות נשארות עליה, ו"ביטול איחוד" מחזיר אותן
      const fromDoc = (line: PulledLine, key: string): Line => ({
          key,
          itemCode: line.itemCode,
          barcode: line.barcode,
          description: line.description,
          qty: line.qty,
          // התאריך של השורה במסמך, אחרת של ההזמנה; בלי שניהם, או תאריך שכבר עבר — פתיחה + 20 ימי עבודה (בעלים 18.11)
          due: documentDue(line.due, headerDue(pulled)).due,
          // מה שהלקוח ביקש לשורה הזו (התאריך שבמסמך, גם אם עבר) — נשמר על השורה כ"תאריך אספקה מבוקש"
          requested: documentDue(line.due, "").documentDate,
          unitPrice: line.unitPrice,
          details: line.details,
          ...(line.customerPo ? { customerPo: line.customerPo } : {}),
          ...(line.memory ? { memory: { code: line.itemCode, was: line.memory.was, ...(line.memory.trial ? { trial: true } : {}) } } : {}),
          ...(line.history ? { history: { fields: line.history.fields, count: line.history.count, order: line.history.order, at: line.history.at, ...(line.history.trial ? { trial: true } : {}) } } : {}),
          // שורת מבלט שעברה ל־SH03 בקליטה (rules/die-line.ts): חומר עזר, כמו כרטיס SH03
          ...(line.aux ? { aux: true } : {}),
          // שורה שנבנתה מכמה שורות במסמך לפי הכלל של הלקוח (לקוח ג בגיליונות, לקוח ב, לקוח א): השורות המקוריות נשמרות עליה, כמו באיחוד ידני
          ...(line.mergedFrom ? { mergedFrom: line.mergedFrom } : {}),
          // מה שעלה לראש הטופס לא נשאר גם על השורה: מי שמוחק אותו שם — מחק
          ...(Object.keys(withoutKeys(line.spec, Object.keys(shared) as (keyof PoSpec)[])).length ? { spec: withoutKeys(line.spec, Object.keys(shared) as (keyof PoSpec)[]) } : {}),
          ...(line.mergedLines?.length
            ? { mergedFrom: line.mergedFrom ?? "", mergedLines: withLineSpecs({ ...pulled, notes: "", lines: line.mergedLines }).lines.map((part, j) => fromDoc(part, `${key}.${j + 1}`)), ...(Number(line.lineTotal) > 0 ? { totalInput: String(Number(line.lineTotal)) } : {}) }
            : {}),
        });
      setLines(pulled.lines.map((line, index) => fromDoc(line, String(index + 1))));
      setSeq(pulled.lines.length + 1);
    }
  }

  useEffect(() => () => readAbort.current?.abort(), []);

  type Fixes = { from: string; to: string }[];

  /** סוף קריאה (הושלמה, נעצרה, או אין התקדמות): מה שזוהה נשאר במסך */
  function settleRead(pulled: PulledOrder | null, finished: boolean, note: string, fixList: Fixes = [], existing = "") {
    readAbort.current = null;
    notesBase.current = null;
    setBusy(false);
    setReadOn(false);
    setReadPct(finished ? 100 : readPctOf(pulled));
    if (existing) setDuplicate(existing);
    if (!pulled || (!pulled.customer && !pulled.orderNo && !pulled.lines.length)) {
      setReadSummary({ customer: "", orderNo: "", lines: 0, note: note || "לא זוהה פרט בקובץ — אפשר להזין ידנית." });
      return;
    }
    const count = pulled.lines.length;
    const fixes = fixList.length ? `תוקן לפי קטלוג הפריטים: ${fixList.map((f) => `⁦${f.from}⁩ → ⁦${f.to}⁩`).join(", ")}. בדקו שזה נכון. ` : "";
    // הוראות בלי תחנה ברורה וסכומים שלא מתאימים — מוצגים לבדיקה, לא נעלמים
    const loose = pulled.lines.flatMap((line) => unassignedInstructions(line.details).map((text) => `${line.itemCode}: ${text}`));
    const checks = [
      note,
      ...(pulled.layoutNotes ?? []),
      // שדות שכלל שנלמד מתיקוני המשרד קבע: מסומנים, עם מה שנקרא במקור (לא בשקט)
      ...(pulled.learned ?? [])
        .filter((m) => !m.shadow)
        .map((m) => `${t(m.state === "trial" ? "learned.trial" : "learned.on")} — ${t("learned.detail", { field: t(`intake.field.${m.field}`), value: m.value, read: m.read || t("learned.blank") })}`),
      loose.length ? `לאישור — הוראות בלי תחנה (נשמרות על העבודה): ${loose.join(" · ")}` : "",
      pulled.reference ? `הזמנה מקושרת: ${pulled.reference}` : "",
    ].filter(Boolean);
    setReadSummary({
      customer: pulled.customer,
      orderNo: pulled.orderNo,
      lines: count,
      note: [fixes + (pulled.registryNote || (count > 0 ? "אפשר לתקן לפני השמירה." : "לא זוהו שורות — יש להוסיף אותן ידנית.")), ...checks].join("\n"),
    });
  }

  /** פרט חדש שזוהה נכתב מיד לשדה שלו */
  function takePartial(pulled: PulledOrder) {
    const key = JSON.stringify(pulled);
    if (key === lastApplied.current) return;
    lastApplied.current = key;
    lastPulled.current = pulled;
    applyPulled(pulled);
    setReadPct(readPctOf(pulled));
  }

  /** עצור: מבטלים את הבקשה. מה שכבר זוהה נשאר — אין ניקוי */
  function stopRead() {
    readAbort.current?.abort();
    settleRead(lastPulled.current, false, "הקליטה נעצרה. מה שכבר זוהה נשאר — אפשר להשלים ידנית, לתקן שדה, או לפתוח את ההזמנה.");
  }

  async function streamRead(next: { name: string; mime: string; data: string }) {
    const abort = new AbortController();
    readAbort.current = abort;
    try {
      const res = (await readOrderStream({ data: next, signal: abort.signal })) as unknown as Response;
      if (!res.body) throw new Error("התשובה ריקה");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          // הטופס התחלף: מה שעוד מגיע מהקובץ לא שייך אליו
          if (readAbort.current !== abort) return;
          const event = JSON.parse(line) as { type: string; stage?: string; pulled?: PulledOrder | null; message?: string; existing?: string; fixes?: Fixes; readId?: string };
          if (event.stage) setReadStage(event.stage);
          if (event.pulled) takePartial(event.pulled);
          if (event.type === "done") setReadId(event.readId ?? "");
          if (event.type === "done") return settleRead(event.pulled ?? lastPulled.current, true, "", event.fixes ?? [], event.existing ?? "");
          if (event.type === "idle" || event.type === "error") {
            settleRead(event.pulled ?? lastPulled.current, false, "");
            setError(event.message ?? "הקריאה נעצרה");
            return;
          }
        }
      }
      // הזרם נסגר בלי סיום מסודר: מה שזוהה נשאר
      if (readAbort.current === abort) settleRead(lastPulled.current, false, "הקריאה הסתיימה בלי תשובה מלאה. מה שזוהה נשאר — אפשר להשלים ידנית.");
    } catch (error) {
      if (abort.signal.aborted) return; // "עצור" כבר סגר את הקריאה
      settleRead(lastPulled.current, false, "");
      setError(error instanceof Error && error.message ? error.message : "הקריאה נקטעה. מה שזוהה נשאר — אפשר להשלים ידנית.");
    }
  }

  async function onPickFile(fileIn: File | undefined) {
    if (!fileIn) return;
    if (fileIn.size > 15_000_000) {
      setError("הקובץ גדול מ-15MB");
      return;
    }
    // טיוטה פתוחה עם שורות או מספר הזמנה: הקובץ לא דורס אותה. היא נשארת ב"טיוטות", ומה שנקרא הוא טיוטה חדשה
    if (draftRef.current && (head.orderNo.trim() || lines.some((line) => line.itemCode.trim() || line.description.trim() || line.qty.trim()))) {
      if (!(await flushBeforeSwitch())) return;
      setDraftId("");
      setDraftNote('הטיוטה שהייתה פתוחה נשארה ב"טיוטות". מה שנקרא מהקובץ נשמר כטיוטה חדשה');
      void loadDrafts();
    }
    const gen = formGen.current;
    setBusy(true);
    setError("");
    setDone("");
    setDuplicate("");
    setReadOn(true);
    setReadSummary(null);
    setReadPct(4);
    setReadStage("מכין את הקובץ");
    lastApplied.current = "";
    lastPulled.current = null;
    notesBase.current = { ...stationNote };
    // צילום מהטלפון מוקטן לפני העלאה: אותה קריאות, פי כמה פחות זמן העלאה
    const prepared = await shrinkPhoto(fileIn);
    if (gen !== formGen.current) return;
    if (prepared.data.length > 8_000_000) {
      settleRead(null, false, "");
      setError("הקובץ גדול מדי גם אחרי הקטנה. עד כ־6MB");
      return;
    }
    setFile(prepared);
    setReadStage("שולח את הקובץ");
    void streamRead(prepared);
  }

  function startNewCustomer() {
    setHead((cur) => ({
      ...cur,
      customerId: "",
      customer: "",
      customerNo: "",
      taxId: "",
      contact: "",
      phone: "",
      email: "",
      shipAddress: "",
      city: "",
    }));
    setError("");
    setDone("");
  }

  const missing = showMissing ? orderMissing(head, lines) : NOTHING_MISSING;

  function requestSave(kind: "order" | "customer") {
    setError("");
    // אותם כללים כמו בשרת; מה שחסר נצבע בשורה שלו עד שממלאים (rules/order-missing). שמירת לקוח — רק השם
    const found = kind === "order" ? orderMissing(head, lines) : null;
    // כמות לא תקינה (QA F14): ההודעה בשפת המסך
    const badQty = found?.badQty && found.first === orderQtyRefusal(found.badQty.n, found.badQty.typed) ? found.badQty : null;
    const gap = found ? (badQty ? t("order.qtyBad", { n: badQty.n, qty: badQty.typed }) : found.first) : head.customer.trim() ? "" : "חסר שם לקוח";
    if (gap) {
      setShowMissing(true);
      setError(gap);
      showToast(gap, "error");
      return;
    }
    if (kind === "order") {
      void hashChecks();
      return;
    }
    afterHashChecks(kind);
  }

  /**
   * בדיקות חשבשבת לפני פתיחת ההזמנה (בעלים 25.11, rules/order-hash-checks.ts): פריט שחסר בחשבשבת, חסר מק״ט, תיאור מעל 100, מחיר שלא נכנס
   * לשורה 24, מחיר אפס. משהו לשאול / להזהיר — חלון; אחרת ממשיכים. השרת לא ענה — ממשיכים: "לא ידוע" לא חוסם
   */
  async function hashChecks() {
    // רק שורות שנשמרות (כמות גדולה מאפס, כמו בשרת): שורה ריקה בסוף הטבלה לא נשאלת
    const saved = lines.map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => (orderQtyValue(l.qty) || 0) > 0);
    if (!saved.length) return afterHashChecks("order");
    setCheckingHash(true);
    const res = await checkOrderLines({ data: { lines: saved.map(({ l }) => ({ itemCode: l.itemCode, description: l.description, unitPrice: l.unitPrice, merged: Boolean(l.mergedFrom) })), foreign: Boolean(head.foreign) } }).catch(() => null);
    setCheckingHash(false);
    const asks: HashAskLine[] = res?.ok
      ? res.data.lines.flatMap((c, i) => {
          const row = saved[i];
          return row && hasFinding(c) ? [{ ...c, key: row.l.key, n: row.n, description: row.l.description || row.l.itemCode }] : [];
        })
      : [];
    if (asks.length) {
      setHashAsk(asks);
      return;
    }
    afterHashChecks("order");
  }

  /** התשובות מהחלון נכנסות לשורות (הסימון לכרטיס, תיאור מקוצר שנבחר), ואז השמירה כרגיל */
  function applyHashDecisions(decisions: Record<string, HashDecision>) {
    const next = lines.map((l) => {
      const d = decisions[l.key];
      return d ? { ...l, hashCard: d.hashCard, ...(d.description ? { description: d.description } : {}) } : { ...l, hashCard: "" as const };
    });
    setLines(next);
    setHashAsk(null);
    afterHashChecks("order", next);
  }

  function afterHashChecks(kind: "order" | "customer", ready?: Line[]) {
    if (knownCustomer(head.customer)) {
      void commit(kind, true, ready);
      return;
    }
    setAsk(kind);
  }

  async function commit(kind: "order" | "customer", register: boolean, ready?: Line[]) {
    setAsk(null);
    if (kind === "customer") {
      if (!register) return;
      setBusy(true);
      setError("");
      setDone("");
      const res = await saveCustomer({
        data: {
          customer: head.customer,
          customerNo: head.customerNo,
          taxId: head.taxId,
          contact: head.contact,
          phone: head.phone,
          email: head.email,
          address: head.shipAddress,
          city: head.city,
          ...(agentId ? { agentUserId: agentId } : {}),
        },
      }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error && !/fetch|network/i.test(e.message) ? e.message : "אין חיבור לשרת. הלקוח לא נשמר" }));
      setBusy(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setCustomers((cur) => [res.data, ...cur.filter((row) => row.name !== res.data.name)]);
      set("customerId", res.data.id);
      setDone(`הלקוח ${res.data.name} נקלט`);
      return;
    }
    await submit(register, ready);
  }

  /** שורה ריקה: מתחת לשורה שה־+ שלה נלחץ (below), או בסוף הטבלה. הסמן עובר למק״ט של השורה החדשה */
  function addLine(below?: string) {
    const key = String(seq);
    setLines((cur) => (below ? insertBelow(cur, below, blankLine(head.dueDate, key)) : [...cur, blankLine(head.dueDate, key)]));
    setSeq((n) => n + 1);
    setFocusLine(key);
  }

  /** Shift + לחיצה על + (בעלים 5.11, סקיצה שאושרה): שורה זהה, מיד מתחת לשורה שנלחצה */
  function copyLine(key: string) {
    setLines((cur) => copyBelow(cur, key, String(seq)));
    setSeq((n) => n + 1);
  }

  /**
   * F3 בתא (בעלים 5.11, סקיצה שאושרה): התוכן של התא שמעל נכנס לתא, ודורס מה שכתוב בו. תא ריק מעל: כלום.
   * רק התא הזה: מק״ט שהועתק לא ממלא תיאור ומחיר. מחוץ לתאים F3 נשאר החיפוש של הדפדפן.
   */
  function copyCellFromAbove(e: ReactKeyboardEvent<HTMLTableSectionElement>) {
    if (e.key !== "F3") return;
    const target = e.target as HTMLElement;
    const row = target.closest("tr");
    const cell = target.closest("td");
    if (!row || !cell || !target.matches("textarea, input:not([type=checkbox])")) return;
    e.preventDefault();
    const line = lines[row.sectionRowIndex];
    const field = LINE_CELLS[cell.cellIndex];
    if (!line || !field) return;
    // אותו כלל כמו בחלון שינוי ההזמנה (rules/order-lines valueFromAbove)
    const value = valueFromAbove(lines, row.sectionRowIndex, (above) => {
      const money = lineMoney(above.qty, above.unitPrice);
      return field === "totalInput" ? above.totalInput ?? (money ? String(money) : "") : above[field];
    });
    if (value) patchLine(line.key, { [field]: value });
  }

  async function addMakat() {
    let itemCode = makat.itemCode.trim();
    const description = makat.description.trim();
    if (makatAuto) {
      // מק״ט חדש אוטומטי: נפתח פריט בפריטים (GL-…) עם הלקוח של ההזמנה — כמו "פריט חדש" שם
      if (!description) {
        setError("למק״ט חדש אוטומטי צריך תיאור");
        return;
      }
      const res = await createItem({ data: { description, customer: head.customer, barcode: makat.barcode, details: makat.details, origin: "order", aux: makatAux } });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      itemCode = res.data.code;
      setItems((cur) => [...cur, { id: res.data.id, itemCode, barcode: res.data.barcode, description: res.data.description, details: res.data.details, aux: res.data.aux }]);
      setCustomerItemIds((cur) => new Map(cur).set(res.data.id, -1));
      showToast(`נפתח פריט ${itemCode}`);
    } else if (!itemCode && !description) {
      setError("למק״ט חדש צריך קוד או תיאור");
      return;
    }
    if (makatAux && !itemCode) {
      setError("לחומר עזר צריך מק״ט");
      return;
    }
    setLines((cur) => [
      ...cur,
      { ...blankLine(head.dueDate, String(seq)), itemCode, barcode: makat.barcode.trim(), description, details: makat.details.trim(), aux: makatAux },
    ]);
    setSeq((n) => n + 1);
    setMakat({ itemCode: "", barcode: "", description: "", details: "" });
    setMakatAux(false);
    setMakatOpen(false);
    setError("");
  }

  /**
   * "מק״ט חדש (GL)" בשורה בלי מק״ט (CTO 24.11, תוכנית C: בחשבשבת אין שורה בלי מק״ט): נפתח פריט בפריטים מהתיאור של השורה, כמו "מק״ט חדש
   * אוטומטי". לקוח שעוד לא נקלט — הפריט נפתח בלי לקוח, ונקשר אליו כשההזמנה נפתחת
   */
  async function openGlCode(key: string) {
    const line = lines.find((row) => row.key === key);
    const description = line?.description.trim() ?? "";
    if (!line || !description) return;
    setBusy(true);
    const res = await createItem({ data: { description, customer: knownCustomer(head.customer) ? head.customer : "", barcode: line.barcode, details: line.details, origin: "order", aux: Boolean(line.aux) } }).catch(
      (e: unknown) => ({ ok: false as const, error: e instanceof Error && !/fetch|network/i.test(e.message) ? e.message : "אין חיבור לשרת. הפריט לא נפתח" }),
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      showToast(res.error, "error");
      return;
    }
    setItems((cur) => [...cur, { id: res.data.id, itemCode: res.data.code, barcode: res.data.barcode, description: res.data.description, details: res.data.details, aux: res.data.aux }]);
    setCustomerItemIds((cur) => new Map(cur).set(res.data.id, -1));
    patchLine(key, { itemCode: res.data.code });
    setError("");
    showToast(t("hashcode.opened", { code: res.data.code }));
  }

  /** "העבר את העודף לפרטים": התיאור עד 100 תווים בגבול מילה (שם הפריט בחשבשבת), והשאר בתחילת הפרטים */
  function moveDescriptionRest(key: string) {
    const line = lines.find((row) => row.key === key);
    if (!line) return;
    const { keep, rest } = splitAtLimit(line.description, IMOVEIN.itemName.len);
    if (!rest) return;
    patchLine(key, { description: keep, details: [rest, line.details.trim()].filter(Boolean).join("\n") });
  }

  const mergeable = (line: Line) => !line.aux && !cardOfCode(line.itemCode)?.aux && !line.mergedLines;
  const asMerge = (line: Line): MergeLine => ({ itemCode: line.itemCode, description: line.description, details: line.details, qty: Number(line.qty) || 0, unitPrice: line.unitPrice, due: line.due });
  const pickedLines = lines.filter((line) => picked.includes(line.key) && mergeable(line));
  const openToMerge = lines.filter(mergeable);
  const suggestion = noSuggest ? undefined : suggestMergeGroups(openToMerge.map(asMerge))[0]?.map((i) => openToMerge[i]!);
  const mergeLines = lines.filter((line) => mergeAsk?.includes(line.key));
  /** יחידות מגיליון ידועות: מציעים כמות. לא ידועות: ריק, כדי שלא יאשרו גיליונות בתור יחידות */
  const suggestedUnits = Number(head.perSheet) > 1 ? (Number(mergeLines[0]?.qty) || 0) * Number(head.perSheet) : 0;

  function applyMerge(keys: string[], merged: MergedLine) {
    setLines((cur) => {
      const group = cur.filter((line) => keys.includes(line.key));
      return cur.flatMap((line) => {
        if (!keys.includes(line.key)) return [line];
        if (line.key !== group[0]!.key) return [];
        return [{ ...line, itemCode: merged.itemCode, description: merged.description, details: merged.details, qty: String(merged.qty), unitPrice: merged.unitPrice, totalInput: merged.total > 0 ? String(merged.total) : undefined, due: merged.due || line.due, src: undefined, mergedFrom: merged.mergedFrom, mergedLines: group, spec: mergeSpecs(group.map((row) => row.spec)) }];
      });
    });
    setPicked([]);
    setMergeAsk(null);
  }

  function undoMerge(key: string) {
    setLines((cur) => cur.flatMap((line) => (line.key === key && line.mergedLines ? line.mergedLines : [line])));
  }

  function patchLine(key: string, partial: Partial<Line>) {
    setLines((cur) => cur.map((line) => (line.key === key ? withLinePrice(line, partial) : line)));
  }

  if (profile.role !== "manager") {
    return (
      <Shell title="פתיחת הזמנה" backTo="/floor">
        <p className="p-6 text-center">פתיחת הזמנה שמורה למנהל.</p>
      </Shell>
    );
  }

  /** ready — השורות אחרי חלון בדיקות חשבשבת (setLines עוד לא חל באותו רגע) */
  async function submit(registerCustomer: boolean, ready?: Line[]) {
    if (submitting.current) return;
    submitting.current = true;
    const sendLines = ready ?? lines;
    setBusy(true);
    setError("");
    setDone("");
    const spec: OrderSpec = {
      ...emptySpec(),
      openedOn: head.openedOn,
      promisedDate: head.dueDate,
      requestedDate: head.requestedDate,
      docTitle: head.docTitle,
      contact: head.contact,
      phone: head.phone,
      email: head.email,
      shipAddress: head.deliverAddress || head.shipAddress,
      // הערת המשלוח (מוצגת במשלוחים): המקום, איש הקשר, העיר, הטלפון — ומה שצריך לדעת כשמגיעים
      shipNote: [
        head.deliveryMethod === "pickup" ? "איסוף עצמי" : "",
        head.deliverTo,
        head.shipPlaceKind,
        head.deliverContact,
        head.deliverCity,
        head.deliverPhone,
        head.shipHours ? `שעות קבלה: ${head.shipHours}` : "",
        head.shipUnload === "כן" ? "יש אמצעי פריקה" : head.shipUnload === "לא" ? "אין אמצעי פריקה" : "",
        head.deliveryMethod !== "pickup" && head.shipCoordinate === "כן" ? "נדרש תיאום מוקדם" : "",
      ].filter(Boolean).join(" · "),
      shipToName: head.deliverTo,
      shipToContact: head.deliverContact,
      shipToCity: head.deliverCity,
      shipToPhone: head.deliverPhone,
      shipPlaceKind: head.shipPlaceKind,
      shipHours: head.shipHours,
      shipUnload: head.shipUnload,
      shipCoordinate: head.shipCoordinate,
      deliveryMethod: head.deliveryMethod === "pickup" ? "pickup" : "",
      supplierContact: head.supplierContact,
      supplierEmail: head.supplierEmail,
      city: head.city,
      endCustomer: head.endCustomer,
      supplierNo: head.supplierNo,
      customerNo: head.customerNo,
      taxId: head.taxId,
      poRef: head.orderNo,
      orderSource: head.orderSource,
      sourceRef: head.sourceRef,
      material: head.material,
      gsm: head.gsm,
      lengthMm: head.lengthMm,
      widthMm: head.widthMm,
      heightMm: head.heightMm,
      colorsFace: head.colorsFace,
      colorsBack: head.colorsBack,
      pantones: head.pantones,
      varnish: head.varnish,
      die: head.die,
      dieTool: head.dieTool,
      glue: head.glue,
      packType: head.packType,
      wastePct: head.wastePct,
      internalNote: head.notes,
      priority: "רגילה",
      foreign: head.foreign ? "כן" : "",
      currency: head.foreign ? currency : "",
      // לקוח חו״ל שנבחרה לו עברית: נשמר בפירוש. בלי זה הזמנת חו״ל באנגלית (orderLang)
      docLang: head.docLang === "en" ? "en" : head.foreign ? "he" : "",
      customerPo: head.customerPo,
      reference: head.reference,
    };
    const res = await createPurchaseOrder({
      data: {
        customer: head.customer,
        customerNo: head.customerNo,
        taxId: head.taxId,
        contact: head.contact,
        phone: head.phone,
        email: head.email,
        address: head.shipAddress,
        city: head.city,
        orderSource: head.orderSource,
        sourceRef: head.sourceRef,
        orderNo: head.supermarket ? "" : head.orderNo,
        supermarket: Boolean(head.supermarket),
        dueDate: head.dueDate,
        firstJobNo: head.firstJobNo,
        perSheet: Number(head.perSheet) || 1,
        unitsPerHour: Number(head.unitsPerHour) || 0,
        jobType: head.jobType,
        spec,
        stationNotes: CENTERS.flatMap((center) => {
          const text = stationNote[center.id]?.trim() ?? "";
          return text ? [{ centerId: center.id, text }] : [];
        }),
        lines: sendLines.map((line) => ({
          itemCode: line.itemCode,
          barcode: line.barcode,
          description: line.description,
          // the typed text: the server reads "1,000" as 1000 and refuses -500 / 0.4 with a message (QA F14), the same rule as here
          qty: line.qty,
          unitPrice: line.unitPrice,
          due: line.due,
          requested: line.requested ?? "",
          details: line.details,
          mergedFrom: line.mergedFrom ?? "",
          customerPo: line.customerPo ?? "",
          aux: Boolean(line.aux),
          spec: line.spec ?? {},
          hashCard: line.hashCard ?? "",
          hashDetails: line.hashDetails ?? "",
        })),
        registerCustomer,
        // מקום אספקה חדש שהוקלד (לא מהכרטיס) וסומן לשמירה — נכנס לכרטיס הלקוח (הבעלים 13.12)
        savePlace: head.savePlace && placeSavable,
        fileName: file?.name ?? "",
        fileMime: file?.mime ?? "",
        fileData: file?.data ?? "",
        mailProposalId,
        readId,
      },
    }).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error && !/fetch|network/i.test(e.message) ? e.message : "אין חיבור לשרת. ההזמנה לא נפתחה" }));
    submitting.current = false;
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      showToast(res.error, "error");
      return;
    }
    closing.current = true;
    const jobsText = res.data.jobNos.length ? `פקעות ${res.data.jobNos.join(", ")}` : "חומר עזר בלבד, בלי פקע";
    showToast(`הזמנה ${res.data.orderCode} נפתחה · ${jobsText}`);
    const placed = res.data.notes.map((n) => `${centerName(n.centerId)}: ${n.text}`).join(" · ");
    if (res.data.jobNos.length) {
      markOrderSaved(res.data.orderCode);
      void navigate({
        to: "/open",
        // order: אישור פתיחת ההזמנה — במסך הפתיחה יש כפתור להדפסה
        search: { jobs: res.data.jobNos.join(","), q: head.orderNo || res.data.orderCode, order: res.data.orderCode },
      });
    } else {
      // רק חומר עזר: אין מה לפתוח במסך הפתיחה
      void navigate({ to: "/order-print/$code", params: { code: res.data.orderCode } });
    }
    setDone(
      `הזמנה ${res.data.orderCode} נשמרה. ${res.data.jobNos.length ? `פקעות: ${res.data.jobNos.join(", ")}` : "חומר עזר בלבד, בלי פקע"}` +
        (placed ? `. הוראות עבודה: ${placed}` : ""),
    );
    // נפתחה מטיוטה — הטיוטה כבר לא נחוצה. שמירה שרצה עכשיו הייתה יוצרת אותה מחדש, ולכן מחכים לה
    await writing.current;
    if (draftRef.current) {
      await deleteOrderDraft({ data: draftRef.current }).catch(() => undefined);
      setDraftId("");
      void loadDrafts();
    }
    resetForm();
    const numbers = await peekNumbers();
    if (numbers.ok) setNextOrder(numbers.data.nextOrder);
    const [people, catalog] = await Promise.all([listCustomers(), listItems()]);
    if (people.ok) setCustomers(people.data);
    if (catalog.ok) setItems((cur) => mergeItems(catalog.data, cur));
  }

  return (
    <Shell
      title="פתיחת הזמנה"
      backTo="/floor"
      hint="מספר ההזמנה והפקעות נקבעים מהמסד. אפשר למשוך פרטים מקובץ, או להזין ידנית. לקוח חדש מבקש אישור לפני קליטה."
      actions={
        <div className="grid grid-cols-4 gap-2">
          <BarButton tone="deep" disabled={busy || checkingHash} onClick={() => requestSave("order")}>
            {checkingHash ? t("orderHash.checking") : busy ? "שומר…" : "פתיחת הזמנה"}
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={() => void saveDraft()}>
            שמירת טיוטה
          </BarButton>
          <BarButton
            tone="ghost"
            onClick={() => (draftId || (hasContent && formNow !== savedForm.current) ? setClearing(true) : clearForm())}
          >
            ניקוי טופס
          </BarButton>
          {/* הדפסת הטופס (A4 לאורך) או שמירה כ־PDF מחלון ההדפסה. השמירה למערכת — "פתיחת הזמנה" */}
          <BarButton
            tone="ghost"
            onClick={() => {
              showToast("נפתח חלון ההדפסה — שם אפשר גם לשמור כ־PDF");
              // ההודעה מוצגת לפני שחלון ההדפסה עוצר את הדף
              window.setTimeout(printAfterPaint, 80);
            }}
          >
            הדפס / שמור PDF
          </BarButton>
        </div>
      }
    >
      {/* כל רוחב המסך (משתמש, 18.10.2026: "הכל צריך לנצל את רוחב המסך") */}
      <div className="mx-auto flex w-full max-w-[2200px] flex-1 flex-col gap-3 p-3 2xl:px-5 print:p-0">
        <div className="no-print flex flex-wrap items-center gap-x-3 border-b border-line">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="פתיחת הזמנה">
          {(
            [
              ["form", draftId ? "טופס · טיוטה פתוחה" : "הזמנה חדשה"],
              ["drafts", `טיוטות (${drafts.length})`],
              ["orders", "הזמנות שנפתחו"],
            ] as const
          ).filter(([key]) => key !== "orders" || !onlySales).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`-mb-px h-11 border-b-2 px-3 text-sm font-semibold ${tab === key ? "border-action text-ink" : "border-transparent text-muted hover:text-ink"}`}
              onClick={() => {
                setTab(key);
                if (key === "drafts") void loadDrafts();
              }}
            >
              {label}
            </button>
          ))}
        </div>
          {saveState === "failed" ? (
            <span role="status" className="rounded-md bg-hold px-2 py-1 text-xs">
              הטיוטה לא נשמרה. מנסים שוב
            </span>
          ) : saveState === "saved" && draftId ? (
            <span role="status" className="text-xs text-muted">
              נשמר אוטומטית כטיוטה{file ? ". הקובץ עצמו לא נשמר בטיוטה — מצרפים אותו שוב לפני הפתיחה" : ""}
            </span>
          ) : null}
        </div>
        {leaving.status === "blocked" || clearing ? (
          <LeaveDraft
            title={draftTitle(head, lines)}
            busy={leaveBusy}
            error={leaveError}
            saved={formNow === savedForm.current}
            forceLabel={clearing ? "לנקות בכל זאת" : "לצאת בכל זאת"}
            onKeep={() => void answerLeave("keep")}
            onDelete={() => void answerLeave("delete")}
            onForce={finishLeave}
            onStay={() => {
              setLeaveError("");
              setClearing(false);
              writeTrail(trailBefore.current);
              leaving.reset?.();
            }}
          />
        ) : null}
        <div className="no-print">
          <Note text={error || done || draftNote} />
        </div>
        {repeat && tab === "form" && draftId ? (
          <p className="no-print rounded-lg border border-action bg-action-tint px-3 py-2 text-sm text-title" role="status">
            <b className="text-action-ink">הזמנה חוזרת</b> מחשבשבת{repeat.docs.length ? ` (הזמנה ${repeat.docs.join(", ")})` : ""}
            {repeat.sent && repeat.by ? ` · נשלחה ע״י ${repeat.by}` : ""} — הכמויות והמחירים מההזמנה הקודמת. בדקו אותם, את הזמנת הלקוח ואת תאריך האספקה לפני הפתיחה.
          </p>
        ) : null}
        {tab === "drafts" ? <DraftsPanel drafts={drafts} currentId={draftId} onOpen={(id) => void openDraft(id)} onDelete={(row) => void removeDraft(row)} /> : null}
        {tab === "orders" ? <OpenedOrdersPanel onCopy={copyOrder} /> : null}
        <div className={tab === "form" ? "contents" : "hidden"}>
        {done ? (
          <Link to="/open" search={{ jobs: "", q: "" }} className="no-print text-sm font-semibold text-action-ink">
            מעבר לפתיחת פקע
          </Link>
        ) : null}

        {/* מסך מלא, בלוק מתחת לבלוק (משתמש, 19.10.2026 — לפי ההדמיה, גרסה 17): תווית ליד השדה, פס זהב בקצה, שדות לבנים על רקע אפור בהיר.
            "הדפס / שמור PDF" מדפיס את הטופס הזה בלבד, A4 לאורך (styles.css, order-form) */}
        <div className="order-form flex flex-col gap-3">
          {/* נייר המכתבים — בהדפסה בלבד */}
          <header className="hidden items-start justify-between gap-4 border-b-2 border-action pb-2 print:flex">
            <div className="min-w-0">
              <p className="text-lg font-bold text-title">{docLine(plantDoc, "delivery.name")}</p>
              <p className="text-xs text-muted">{plantDoc.addressHe}</p>
              <p className="text-xs text-title">
                {[plantDoc.phone && `טל. ${plantDoc.phone}`, plantDoc.fax && `פקס. ${plantDoc.fax}`].filter(Boolean).join(" · ")}
                {plantDoc.email ? (
                  <>
                    {" · "}
                    <bdi dir="ltr">{plantDoc.email}</bdi>
                  </>
                ) : null}
                {plantDoc.website ? (
                  <>
                    {" · "}
                    <bdi dir="ltr">{plantDoc.website}</bdi>
                  </>
                ) : null}
                {plantDoc.taxId ? ` · ח.פ. ${plantDoc.taxId}` : null}
              </p>
            </div>
            {plantDoc.logoUrl ? <img src={plantDoc.logoUrl} alt={shortNameEn(plantDoc)} className="h-14 w-auto shrink-0 object-contain" /> : null}
          </header>

          {/* כותרת: מספר ההזמנה (מהמסד, לא לעריכה), תאריך, סוכן, וקליטה מקובץ */}
          <section className="order-block rounded-lg border border-line border-s-4 border-s-action bg-paper px-4 py-3" aria-label="כותרת ההזמנה">
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
              <h2 className="text-2xl font-extrabold text-title" title="מספר ההזמנה נקבע מהמסד. בכל שנה הסדרה מתחילה מחדש מ־00001">
                הזמנה <bdi>{nextOrder ?? "…"}</bdi>
              </h2>
              <Field label="תאריך">
                <span className="block w-44">
                  <DateInput className={TEXT_INPUT_CLASS} value={head.openedOn} onChange={(e) => set("openedOn", e.target.value)} />
                </span>
              </Field>
              {agents.length ? (
                <Field label="סוכן מכירות">
                  <select className="h-11 min-w-40 rounded-lg border border-line bg-card px-3" value={agentId || (customers.find((c) => c.name.trim() === head.customer.trim())?.agentUserId ?? "")} onChange={(e) => setAgentId(e.target.value)} aria-label="סוכן מכירות">
                    <option value="">בלי סוכן</option>
                    {agents.map((a) => (
                      <option key={a.userId} value={a.userId}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </Field>
              ) : null}
              <div className="no-print flex min-w-72 flex-1 flex-wrap items-center justify-end gap-3">
                {readOn || (readPct > 0 && readPct < 100) ? (
                  <div className="flex min-w-64 flex-1 items-center gap-3">
                    <span className="text-sm font-semibold tabular-nums text-ink">{readPct}%</span>
                    <div className="h-2 min-w-24 flex-1 overflow-hidden rounded-full bg-card">
                      <div className="h-full rounded-full bg-action transition-[width] duration-300" style={{ width: `${readPct}%` }} />
                    </div>
                    <span className="text-xs text-muted">{readOn ? readStage || readStep(readPct) : readStep(readPct)}</span>
                    {readOn ? (
                      <BarButton tone="ghost" onClick={stopRead}>
                        עצור
                      </BarButton>
                    ) : null}
                  </div>
                ) : file ? (
                  <p className="flex min-w-0 items-center gap-2 text-sm">
                    <bdi className="min-w-0 truncate text-muted" dir="ltr" title={file.name}>
                      {file.name}
                    </bdi>
                    <span className="shrink-0 font-semibold text-run-ink">קריאת הקובץ הושלמה · 100%</span>
                  </p>
                ) : null}
                <label
                  className={`flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-line bg-card px-3 text-sm ${file ? "h-10" : "h-11 flex-1 justify-center sm:flex-none"}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void onPickFile(e.dataTransfer.files?.[0]);
                  }}
                >
                  <span className="font-semibold text-action-ink">{file ? "החלפת קובץ" : "PDF או תמונה של ההזמנה"}</span>
                  {file ? null : <span className="text-xs text-muted">לחיצה או גרירה לכאן</span>}
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp,.pdf"
                    className="sr-only"
                    disabled={readOn}
                    onChange={(e) => void onPickFile(e.target.files?.[0])}
                  />
                </label>
              </div>
            </div>
            {readSummary?.note ? <p className="no-print mt-2 whitespace-pre-line rounded-md bg-card px-3 py-2 text-xs text-muted">{readSummary.note}</p> : null}
          </section>

          {/* לקוח: שורה דקה לחיפוש / הוספה / שמירה, ואז שם | מס׳ לקוח | ח.פ., לידי | טלפון | אימייל, כתובת | עיר */}
          <Block label="פרטי הלקוח">
            <div className="no-print flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line pb-2 text-sm">
              <span className="w-full max-w-md">
                <CustomerQuickSearch customers={customers} onPick={applyCustomer} />
              </span>
              <button type="button" className="font-semibold text-action-ink" onClick={startNewCustomer}>
                הוספת לקוח חדש
              </button>
              <span className="text-muted" aria-hidden>
                /
              </span>
              <button type="button" className="font-semibold text-action-ink disabled:opacity-50" disabled={busy} onClick={() => requestSave("customer")} title="שומר את הפרטים בכרטיס הלקוח (לקוח חדש — אחרי אישור)">
                שמירת הלקוח
              </button>
              {head.customerId ? <span className="text-xs text-muted">נבחר: {head.customer}</span> : null}
            </div>
            <Row cols="c3a">
              <Field label="שם לקוח" missing={missing.head.includes("customer")}>
                <SuggestInput value={head.customer} options={names} onChange={typeCustomer} onPick={pickCustomer} placeholder="לקוח שמור, או חברה מוכרת במשק" />
                <HashCounter value={head.customer} limit={HESHIN.name.len} />
              </Field>
              <Field label="מס׳ לקוח">
                <SuggestInput value={head.customerNo} options={numbers} placeholder="מספר אצלנו" onChange={(value) => set("customerNo", value)} onPick={(option) => pickCard(option, "customerNo")} />
              </Field>
              <Field label="ח.פ. / עוסק">
                <SuggestInput value={head.taxId} options={taxIds} onChange={(value) => set("taxId", value)} onPick={(option) => pickCard(option, "taxId")} />
              </Field>
            </Row>
            <Row cols="c3b">
              <Field label="לידי">
                <SuggestInput value={head.contact} options={contacts} onChange={(value) => set("contact", value)} onPick={(option) => pickCard(option, "contact")} />
                <HashCounter value={head.contact} limit={IMOVEIN.contact.len} />
              </Field>
              <Field label="טלפון">
                <SuggestInput inputMode="tel" value={head.phone} options={phones} onChange={(value) => set("phone", value)} onPick={(option) => pickCard(option, "phone")} />
                <HashCounter value={head.phone} limit={HESHIN.phone.len} />
              </Field>
              <Field label="אימייל">
                <SuggestInput type="email" value={head.email} options={emails} onChange={(value) => set("email", value)} onPick={(option) => pickCard(option, "email")} />
                <HashCounter value={head.email} limit={HESHIN.email.len} />
              </Field>
            </Row>
            <Row cols="c2a">
              <Field label="כתובת הלקוח">
                <SuggestInput value={head.shipAddress} options={addresses} onChange={(value) => set("shipAddress", value)} onPick={(option) => pickCard(option, "shipAddress")} />
                <HashCounter value={head.shipAddress} limit={HESHIN.address.len} />
              </Field>
              <Field label="עיר הלקוח">
                <SuggestInput value={head.city} options={cities} onChange={(value) => set("city", value)} />
                <HashCounter value={head.city} limit={HESHIN.city.len} />
              </Field>
            </Row>
            {/* לקוח בלי מס׳ לקוח: חשבון חדש בחשבשבת, או שנמצא שם לפי השם בשליחה הראשונה (CTO 24.11, תוכנית C) */}
            {head.customer.trim() && !head.customerNo.trim() ? <p className="no-print text-xs text-muted" role="note">{t("hashacct.new")}</p> : null}
          </Block>

          {/* הזמנה: מס׳ הזמנת הלקוח בכותרת הבלוק; מתחת מקור, מבוקש, צפוי; לקוח סופי וסוג עבודה; חו״ל; שם העבודה; ההערה; אצל הלקוח */}
          <Block
            label="פרטי ההזמנה"
            head={
              <>
                <h2 className="text-base font-bold text-title">פרטי ההזמנה</h2>
                <span className="w-full max-w-md">
                  <label className="mb-1 flex min-h-10 items-center gap-2 text-sm font-semibold">
                    <input type="checkbox" className="size-5" checked={Boolean(head.supermarket)} onChange={(e) => set("supermarket", e.target.checked)} aria-describedby="supermarket-hint" />
                    {t("order.supermarket")}
                  </label>
                  {head.supermarket ? (
                    <p id="supermarket-hint" className="rounded-lg bg-soft px-3 py-2 text-sm text-muted">{t("order.supermarketHint")}</p>
                  ) : (
                    <Field label="מס׳ הזמנת לקוח" missing={missing.head.includes("orderNo")}>
                      <TextInput value={head.orderNo} onChange={(e) => set("orderNo", e.target.value)} onBlur={(e) => checkPo(e.target.value)} placeholder={head.orderSource === "הזמנת רכש" ? "PO260000083" : "אם אין מספר — אפשר להשאיר ריק"} />
                      <HashCounter value={head.orderNo} limit={IMOVEIN.customerOrder.len} hard />
                      <HashOrderRefNote orderNo={head.orderNo} />
                    </Field>
                  )}
                </span>
              </>
            }
          >
            {poCheck && poCheck.orderNo.trim() === head.orderNo.trim() ? (
              <OrderNoNotice check={{ ...poCheck, drafts: poCheck.drafts.filter((d) => d.id !== draftId) }} customer={head.customer} onClose={() => setPoCheck(null)} />
            ) : null}
            <Row cols="c3">
              <Field label="מהיכן נפתחת">
                <Select value={head.orderSource} options={ORDER_SOURCES} onChange={(v) => set("orderSource", v as Head["orderSource"])} />
              </Field>
              <Field label="תאריך אספקה מבוקש">
                <DateInput className={TEXT_INPUT_CLASS} value={head.requestedDate} onChange={(e) => set("requestedDate", e.target.value)} title="מה שהלקוח ביקש (מההזמנה שלו)" />
              </Field>
              <Field label="מועד אספקה צפוי" strong missing={missing.head.includes("dueDate")}>
                <span className="block rounded-lg ring-2 ring-action/60">
                  <DateInput className={TEXT_INPUT_CLASS} value={head.dueDate} onChange={(e) => set("dueDate", e.target.value)} title="מה שאנחנו מתחייבים — לפיו מתוכנן הייצור" />
                </span>
              </Field>
            </Row>
            <p className="no-print text-xs text-muted">ברירת מחדל למועד האספקה: 20 ימי עבודה מהיום, בלי שישי, שבת וחג.</p>
            <Row cols="c2">
              <Field label="לקוח סופי">
                <SuggestInput value={head.endCustomer} options={names} placeholder="אם ההזמנה עבור לקוח של הלקוח" onChange={(value) => set("endCustomer", value)} />
              </Field>
              <Field label="סוג עבודה">
                <Select value={head.jobType} options={JOB_TYPES} onChange={(v) => set("jobType", v)} />
              </Field>
            </Row>
            <Row cols="c2">
              <Field label="שפת מסמכים">
                <select className="h-11 w-full rounded-lg border border-line bg-card px-2" value={head.docLang} onChange={(e) => set("docLang", e.target.value as DocLang)} aria-label="שפת מסמכים">
                  <option value="he">עברית</option>
                  <option value="en">English — שלטים, תוויות, אישור הזמנה ותעודה באנגלית</option>
                </select>
              </Field>
            </Row>
            {head.foreign ? (
              <>
                <p className="rounded-lg bg-card px-3 py-2 text-sm ring-1 ring-line">הזמנה מחו״ל: השדות כמו במסמך, בלי תרגום. המחיר נטו, בלי מע״מ. בלי בדיקת ח.פ. ורשם החברות.</p>
                <Row cols="c2">
                  <Field label="מטבע המחיר">
                    <select className="h-11 w-full rounded-lg border border-line bg-card px-2" dir="ltr" value={currency} onChange={(e) => set("currency", e.target.value)}>
                      {CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </Field>
                </Row>
              </>
            ) : null}
            {head.foreign || refsOpen || head.customerPo || head.reference ? (
              <Row cols="c2">
                <Field label="CUSTOMER PO#">
                  <TextInput dir="ltr" value={head.customerPo} onChange={(e) => (setRefsOpen(true), set("customerPo", e.target.value))} />
                </Field>
                <Field label="אסמכתה מהמסמך">
                  <TextInput dir="ltr" value={head.reference} onChange={(e) => (setRefsOpen(true), set("reference", e.target.value))} />
                </Field>
              </Row>
            ) : null}
            <Field label="שם העבודה">
              <SuggestInput value={head.docTitle} options={docTitles} onChange={(value) => set("docTitle", value)} />
            </Field>
            <Field label={head.orderSource === "הוראה במייל" ? "ההוראה מהמייל" : head.orderSource === "אישור לקוח" ? "מה הלקוח אישר" : "הערה מההזמנה"} missing={missing.head.includes("sourceRef")}>
              <Area
                small
                value={head.sourceRef}
                onChange={(v) => set("sourceRef", v)}
                placeholder={head.orderSource === "הוראה במייל" ? "מי שלח, מתי, ומה ביקש" : head.orderSource === "אישור לקוח" ? "מספר אישור, הצעת מחיר, כמות ומחיר" : "הערה שמופיעה על הזמנת הרכש"}
              />
            </Field>
            {/* מה שכתוב עלינו בהזמנה שלהם — לא מקום האספקה */}
            <div className="grid gap-2 border-t border-line pt-2 lg:grid-cols-[auto_1fr_1fr_1.3fr] lg:items-center lg:gap-x-4 print:grid-cols-[auto_1fr_1fr_1.3fr] print:items-center print:gap-x-3" role="group" aria-label="אצל הלקוח">
              <span className="text-sm font-bold text-title">אצל הלקוח</span>
              <Field label="מספר ספק אצל הלקוח">
                <TextInput value={head.supplierNo} onChange={(e) => set("supplierNo", e.target.value)} />
              </Field>
              <Field label="איש קשר שלנו">
                <TextInput value={head.supplierContact} onChange={(e) => set("supplierContact", e.target.value)} placeholder="עדי" />
              </Field>
              <Field label="אימייל שלנו אצלם">
                <TextInput type="email" value={head.supplierEmail} onChange={(e) => set("supplierEmail", e.target.value)} placeholder="user24@example.com" />
              </Field>
            </div>
          </Block>

          {/* פריטים: + בתוך תא המק״ט מוסיף שורה, × מוחק (לא את האחרונה); הסיכום בעמודת הסה״כ */}
          <section className="order-block rounded-lg border border-line border-s-4 border-s-action bg-paper px-4 py-3" aria-label="שורות ההזמנה">
            {makatOpen ? (
              <div className="no-print mb-3 grid gap-3 rounded-lg border border-line bg-card p-3 sm:grid-cols-4" role="group" aria-label="פתיחת מק״ט חדש">
                {/* כמו "פריט חדש" בפריטים (בעלים 1.11: "חסרה האפשרות למק״ט אוטומטי"): GL-… נפתח בפריטים עם הלקוח של ההזמנה */}
                <div className="flex flex-wrap items-center gap-2 sm:col-span-4" role="radiogroup" aria-label="מק״ט חדש">
                  {(
                    [
                      [true, "מק״ט חדש אוטומטי (GL-…)"],
                      [false, "מק״ט קיים — הקלדה"],
                    ] as const
                  ).map(([auto, label]) => (
                    <button
                      key={label}
                      type="button"
                      role="radio"
                      aria-checked={makatAuto === auto}
                      className={`h-11 rounded-lg border px-3 text-sm font-semibold ${makatAuto === auto ? "border-action bg-action-tint text-title" : "border-line bg-card text-ink hover:border-muted/40"}`}
                      onClick={() => setMakatAuto(auto)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {makatAuto ? null : (
                  <Field label="מק״ט" stacked>
                    <SuggestInput
                      value={makat.itemCode}
                      options={itemCodes}
                      limit={ITEM_LIST_LIMIT}
                      placeholder="קוד חדש או מק״ט שמור"
                      onChange={(value) => {
                        setMakat((cur) => ({ ...cur, itemCode: value }));
                        setItemQuery(value);
                      }}
                      onPick={(option) => {
                        const found = items.find((row) => row.id === option.id);
                        setMakat(found ? { itemCode: found.itemCode, barcode: found.barcode, description: found.description, details: found.details } : { ...makat, itemCode: option.value });
                      }}
                    />
                  </Field>
                )}
                <Field label="ברקוד" stacked>
                  <SuggestInput
                    value={makat.barcode}
                    options={barcodes}
                    limit={ITEM_LIST_LIMIT}
                    onChange={(value) => {
                      setMakat((cur) => ({ ...cur, barcode: value }));
                      setItemQuery(value);
                    }}
                    onPick={(option) => {
                      const found = items.find((row) => row.id === option.id);
                      if (found) {
                        setMakat({ itemCode: found.itemCode, barcode: found.barcode, description: found.description, details: found.details });
                        setMakatAuto(false);
                      }
                    }}
                  />
                </Field>
                <Field label="תיאור" stacked>
                  <SuggestInput
                    value={makat.description}
                    options={descriptions}
                    limit={ITEM_LIST_LIMIT}
                    onChange={(value) => {
                      setMakat((cur) => ({ ...cur, description: value }));
                      setItemQuery(value);
                    }}
                    onPick={(option) => {
                      const found = items.find((row) => row.id === option.id);
                      if (found) {
                        setMakat({ itemCode: found.itemCode, barcode: found.barcode, description: found.description, details: found.details });
                        setMakatAuto(false);
                      }
                    }}
                  />
                </Field>
                <Field label="פרטים (LOT)" stacked>
                  <TextInput aria-label="פרטים (LOT) למק״ט החדש" value={makat.details} onChange={(e) => setMakat((cur) => ({ ...cur, details: e.target.value }))} />
                  <HashCounter value={makat.details} limit={IMOVEIN.lineDetails.len} />
                </Field>
                <AuxMark known={cardOfCode(makat.itemCode)} canMark={canMarkAux} checked={makatAux} onChange={setMakatAux} label="חומר עזר למק״ט החדש" />
                <div className="flex items-end">
                  <BarButton onClick={() => void addMakat()}>{makatAuto ? "פתיחת הפריט והוספה לשורות" : "הוספה לשורות"}</BarButton>
                </div>
              </div>
            ) : null}
            {suggestion ? (
              <p className="no-print mb-1 flex flex-wrap items-center gap-2 rounded-lg bg-paper px-3 py-2 text-sm" role="status">
                <span>השורות {suggestion.map((line) => lines.indexOf(line) + 1).join(", ")} נראות כמו שלבים של פריט אחד.</span>
                <button type="button" className="rounded-md border border-line px-2 py-1 text-xs font-semibold hover:bg-card" onClick={() => setMergeAsk(suggestion.map((line) => line.key))}>
                  איחוד
                </button>
                <button type="button" className="rounded-md border border-line px-2 py-1 text-xs font-semibold hover:bg-card" onClick={() => setNoSuggest(true)}>
                  להשאיר כך
                </button>
              </p>
            ) : null}
            <div className="overflow-x-auto">
              {/* עמודות יחסיות: במחשב בלי גלילה הצידה. ברקוד אחרי מק״ט, אספקה לשורה אחרי כמות (הזמנה עם כמה תאריכים) */}
              <table className="order-items w-full min-w-[1040px] table-fixed border-separate border-spacing-x-1 border-spacing-y-1 text-sm">
                <colgroup>
                  <col style={{ width: "15%" }} />
                  <col style={{ width: "11%" }} />
                  <col style={{ width: "7rem" }} />
                  <col style={{ width: "10rem" }} />
                  <col style={{ width: "27%" }} />
                  <col style={{ width: "17%" }} />
                  <col style={{ width: "7rem" }} />
                  <col style={{ width: "9.5rem" }} />
                  <col className="no-print" style={{ width: "4.25rem" }} />
                </colgroup>
                <thead>
                  <tr className="text-title">
                    {["מק״ט", "ברקוד", "כמות", "אספקה", "תיאור הפריט", "פרטים", head.foreign ? `מחיר יח׳ (${currency})` : "מחיר יח׳", "סה״כ"].map((label) => (
                      <th key={label} className="h-10 rounded-md border border-line bg-card px-2 text-center font-bold">
                        {label}
                      </th>
                    ))}
                    <th className="no-print" />
                  </tr>
                </thead>
                <tbody onKeyDown={copyCellFromAbove}>
                  {lines.map((line, index) => (
                    <tr key={line.key} data-line-key={line.key} data-testid="order-line">
                      <td className={missing.lines[line.key]?.some((f) => f === "item" || f === "itemCode") ? "field-missing" : undefined}>
                        <span className="flex items-center gap-1">
                          <button type="button" className="no-print grid h-11 w-7 shrink-0 place-items-center rounded-md border border-line bg-card text-lg font-bold text-action-ink hover:bg-action-tint" aria-label={t("order.lines.addBelow")} title={t("order.lines.addBelowTitle")} data-testid="order-line-add" onClick={(e) => (e.shiftKey ? copyLine(line.key) : addLine(line.key))}>
                            +
                          </button>
                          <span className="min-w-0 flex-1">
                            <SuggestInput
                              inputClassName={cell}
                              value={line.itemCode}
                              options={itemCodes}
                              limit={ITEM_LIST_LIMIT}
                              onChange={(value) => {
                                fillKnownItem(line.key, value);
                                setItemQuery(value);
                              }}
                              onPick={(option) => {
                                const found = items.find((row) => row.id === option.id);
                                patchLine(line.key, found ? { itemCode: found.itemCode, ...fromItem(line.key, found) } : { itemCode: option.value });
                              }}
                            />
                          </span>
                        </span>
                        {line.itemCode.trim() ? <AuxMark known={cardOfCode(line.itemCode)} canMark={canMarkAux} checked={Boolean(line.aux)} onChange={(aux) => patchLine(line.key, { aux })} label={`חומר עזר שורה ${index + 1}`} /> : null}
                        {/* בלי מק״ט — לא יעבור לחשבשבת: פריט חדש בלחיצה (CTO 24.11) */}
                        {line.memory && line.memory.code === line.itemCode ? (
                          // on trial (learned lately, kept fewer than three times): a strong mark, and the value that was read one press away. Established: a quiet mark
                          <button
                            type="button"
                            className={`no-print mt-0.5 block text-start text-[11px] leading-tight ${line.memory.trial ? "rounded bg-[#fef3c7] px-1 py-0.5 font-bold text-[#92400e]" : "font-semibold text-muted"}`}
                            data-testid="line-from-memory"
                            data-trial={line.memory.trial ? "1" : "0"}
                            aria-expanded={Boolean(line.memory.shown)}
                            onClick={() => patchLine(line.key, { memory: { ...line.memory!, shown: !line.memory!.shown } })}
                          >
                            {t(line.memory.trial ? "order.memoryTrial" : "order.fromMemory")}
                            {line.memory.shown ? ` · ${line.memory.was ? t("order.memoryWas", { was: line.memory.was }) : t("order.memoryEmpty")}` : ""}
                          </button>
                        ) : null}
                        {line.history ? (
                          // the index: what it filled (die, price, details, spec) and, one press away, the order it came from and how many saves confirmed it
                          <button
                            type="button"
                            className={`no-print mt-0.5 block text-start text-[11px] leading-tight ${line.history.trial ? "rounded bg-[#fef3c7] px-1 py-0.5 font-bold text-[#92400e]" : "font-semibold text-muted"}`}
                            data-testid="line-from-history"
                            data-trial={line.history.trial ? "1" : "0"}
                            aria-expanded={Boolean(line.history.shown)}
                            onClick={() => patchLine(line.key, { history: { ...line.history!, shown: !line.history!.shown } })}
                          >
                            {t("order.fromHistory", { fields: [...new Set(line.history.fields.map((f) => t(f === "die" || f === "dieTool" ? "order.historyDie" : f === "unitPrice" ? "order.historyPrice" : f === "details" ? "order.historyDetails" : "order.historySpec")))].join(", ") })}
                            {line.history.shown ? ` · ${t("order.historySource", { order: line.history.order || "—", date: line.history.at ? fmtDate(new Date(line.history.at)) : "—", count: String(line.history.count) })}` : ""}
                          </button>
                        ) : null}
                        {!line.itemCode.trim() && line.description.trim() ? (
                          <button type="button" className="no-print mt-0.5 text-xs font-semibold text-action-ink underline disabled:opacity-50" disabled={busy} title={t("hashcode.newTitle")} data-testid="order-line-gl" onClick={() => void openGlCode(line.key)}>
                            {t("hashcode.new")}
                          </button>
                        ) : null}
                      </td>
                      <td>
                        <SuggestInput
                          inputClassName={cell}
                          value={line.barcode}
                          options={barcodes}
                          limit={ITEM_LIST_LIMIT}
                          onChange={(value) => {
                            patchLine(line.key, { barcode: value });
                            setItemQuery(value);
                          }}
                          onPick={(option) => {
                            const found = items.find((row) => row.id === option.id);
                            patchLine(line.key, found ? { itemCode: found.itemCode, ...fromItem(line.key, found) } : { barcode: option.value });
                          }}
                        />
                      </td>
                      <td className={missing.lines[line.key]?.includes("qty") ? "field-missing" : undefined}>
                        <input className={cell} inputMode="numeric" aria-label={`כמות שורה ${index + 1}`} value={line.qty} onChange={(e) => patchLine(line.key, { qty: e.target.value })} />
                      </td>
                      <td>
                        <DateInput className={cell} aria-label={`אספקה שורה ${index + 1}`} value={line.due} onChange={(e) => patchLine(line.key, { due: e.target.value })} />
                      </td>
                      <td className={missing.lines[line.key]?.some((f) => f === "item" || f === "description") ? "field-missing" : undefined}>
                        <SuggestInput
                          inputClassName={cell}
                          value={line.description}
                          options={descriptions}
                          limit={ITEM_LIST_LIMIT}
                          onChange={(value) => {
                            patchLine(line.key, { description: value });
                            setItemQuery(value);
                          }}
                          onPick={(option) => {
                            const found = items.find((row) => row.id === option.id);
                            patchLine(line.key, found ? { itemCode: found.itemCode, ...fromItem(line.key, found) } : { description: option.value });
                          }}
                        />
                        <HashCounter value={line.description} limit={IMOVEIN.itemName.len} hard onMove={() => moveDescriptionRest(line.key)} />
                      </td>
                      <td>
                        {/* פרטים: טעם / גרסה / סניף, פרטי הדפסה, או (custr) המק״ט של custr */}
                        <textarea
                          aria-label="פרטים"
                          rows={Math.min(4, Math.max(1, line.details.split("\n").length))}
                          className={`${cell} block resize-y py-2`}
                          value={line.details}
                          onChange={(e) => patchLine(line.key, { details: e.target.value })}
                        />
                        {/* עמודת "פרטים" בשורה בחשבשבת: 20 תווים (the owner 14.12). מעל — נקבע כאן מה ייכנס שם, לא נחתך בשליחה (the owner 16.12) */}
                        <HashDetailsInput details={line.details} value={line.hashDetails} onChange={(hashDetails) => patchLine(line.key, { hashDetails })} label={`${t("hashlen.details", { limit: IMOVEIN.lineDetails.len })} ${index + 1}`} />
                        <DocSpecHint spec={line.spec} onDrop={() => patchLine(line.key, { spec: undefined })} />
                        {line.mergedLines ? (
                          <button type="button" className="no-print mt-0.5 text-xs font-semibold text-action-ink" onClick={() => undoMerge(line.key)}>
                            שורה מאוחדת · ביטול איחוד
                          </button>
                        ) : null}
                      </td>
                      <td className={missing.lines[line.key]?.includes("unitPrice") ? "field-missing" : undefined}>
                        <ShownInput className={cell} aria-label={`מחיר יח׳ שורה ${index + 1}`} value={line.unitPrice} shown={unitPriceShown(line.unitPrice)} onValue={(unitPrice) => patchLine(line.key, { unitPrice })} />
                        {line.src ? <span className="no-print mt-0.5 block text-[11px] leading-tight text-muted">{line.src}</span> : null}
                      </td>
                      <td>
                        {/* מחיר כללי: אפשר להקליד כאן במקום מחיר ליחידה */}
                        <ShownInput
                          className={`${cell} text-center font-semibold tabular-nums`}
                          aria-label={`סה״כ שורה ${index + 1}`}
                          value={line.totalInput ?? (lineMoney(line.qty, line.unitPrice) ? String(lineMoney(line.qty, line.unitPrice)) : "")}
                          shown={heMoney(lineMoney(line.qty, line.unitPrice) || lineMoney("1", line.totalInput ?? ""), currency)}
                          onValue={(totalInput) => patchLine(line.key, { totalInput })}
                        />
                      </td>
                      <td className="no-print text-center">
                        <span className="flex items-center justify-center gap-1">
                        {lines.length > 1 && mergeable(line) ? <input type="checkbox" checked={picked.includes(line.key)} onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, line.key] : cur.filter((key) => key !== line.key)))} aria-label={`סימון לאיחוד שורה ${index + 1}`} /> : null}
                        <button
                          type="button"
                          aria-label={`מחיקת שורה ${index + 1}`}
                          title="מחיקת השורה"
                          className="grid h-11 w-8 place-items-center rounded-md border border-line bg-card text-lg font-bold text-late-ink hover:bg-paper disabled:opacity-30"
                          disabled={lines.length === 1}
                          onClick={() => setLines((cur) => cur.filter((row) => row.key !== line.key))}
                        >
                          ×
                        </button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                {/* הסיכום מיושר לעמודת הסה״כ */}
                <tfoot aria-label="סיכום הזמנה">
                  {(
                    [
                      [`סה״כ לפני מע״מ · ${heNum(totals.count)} שורות`, heMoney(totals.net, currency), false],
                      [head.foreign ? "מע״מ (הזמנה מחו״ל)" : "מע״מ 18%", head.foreign ? "בלי מע״מ" : heMoney(totals.vat, currency), false],
                      ["סה״כ כולל מע״מ", heMoney(totals.gross, currency), true],
                    ] as const
                  ).map(([label, value, strong]) => (
                    <tr key={label}>
                      <td colSpan={5} />
                      <td colSpan={2} className={`px-2 text-end ${strong ? "font-bold text-action-ink" : "text-muted"}`}>
                        {label}
                      </td>
                      <td>
                        <span className={`flex h-10 items-center justify-center rounded-md border bg-card px-2 tabular-nums ${strong ? "border-action text-base font-extrabold text-action-ink" : "border-line font-semibold"}`}>{value}</span>
                      </td>
                      <td className="no-print" />
                    </tr>
                  ))}
                  {docGap ? (
                    <tr className="no-print" data-testid="doc-total-gap">
                      <td colSpan={9} className="px-2 pt-1 text-end text-sm font-semibold text-[#b42318]" role="alert">
                        {t("totals.formGap", { doc: heMoney(head.docTotal, currency), pct: gapText(docGap) })}
                      </td>
                    </tr>
                  ) : null}
                </tfoot>
              </table>
            </div>
            <p className="no-print mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted">
              <span>{t("order.lines.hint")}</span>
              <button type="button" className="font-semibold text-action-ink" data-testid="order-line-add-end" onClick={() => addLine()}>
                {t("order.lines.addEnd")}
              </button>
              <button type="button" className="font-semibold text-action-ink disabled:opacity-40" disabled={pickedLines.length < 2} onClick={() => setMergeAsk(pickedLines.map((line) => line.key))}>
                איחוד שורות{pickedLines.length ? ` (${pickedLines.length})` : ""}
              </button>
              <button type="button" className="font-semibold text-action-ink" onClick={() => setMakatOpen((open) => !open)}>
                פתיחת מק״ט חדש
              </button>
            </p>
          </section>

          {/* אספקה: כן/לא בשורת הכותרת; המקבל (השם על התעודה) ראשון, מקום האספקה (מחסן / אתר), איש קשר, טלפון; כתובת | עיר | שעות */}
          <Block
            label="אספקה"
            head={
              <>
                <h2 className="text-base font-bold text-title">{head.deliveryMethod === "pickup" ? t("pickup.sectionPickup") : "אספקה"}</h2>
                <fieldset className="flex items-center gap-3 text-sm">
                  <legend className="float-start me-1 font-bold text-title">{t("pickup.method")}</legend>
                  {(["delivery", "pickup"] as const).map((option) => (
                    <label key={option} className="flex h-9 cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="deliveryMethod"
                        checked={head.deliveryMethod === option}
                        onChange={() => set("deliveryMethod", option)}
                        className="size-4 accent-[var(--color-action-deep)]"
                      />
                      {option === "pickup" ? t("pickup.pickup") : t("pickup.delivery")}
                    </label>
                  ))}
                </fieldset>
                {head.deliveryMethod === "pickup" ? null : (
                  <>
                    <YesNo label="קיימים אמצעי פריקה" value={head.shipUnload} onChange={(v) => set("shipUnload", v)} />
                    <YesNo label="נדרש תיאום מוקדם" value={head.shipCoordinate} onChange={(v) => set("shipCoordinate", v)} />
                  </>
                )}
              </>
            }
          >
            <p className="no-print text-xs text-muted">{head.deliveryMethod === "pickup" ? t("pickup.hint") : "מקום האספקה יכול להיות שונה מכתובת הלקוח"}</p>
            {head.deliveryMethod !== "pickup" && (customerSites.length || head.customer.trim()) ? (
              <Row cols="c2">
                <Field label={t("place.fromCard")}>
                  <select
                    className="h-11 w-full rounded-lg border border-line bg-card px-2"
                    aria-label={t("place.fromCard")}
                    value={placeMode}
                    onChange={(e) => {
                      if (e.target.value === "new") {
                        // מקום חדש: השדות למטה מתרוקנים להקלדה, והמקום יישמר בכרטיס הלקוח עם פתיחת ההזמנה
                        setHead((cur) => ({ ...cur, deliverTo: "", shipPlaceKind: "", deliverContact: "", deliverPhone: "", deliverAddress: "", deliverCity: "", shipHours: "", shipCoordinate: "", savePlace: true }));
                        requestAnimationFrame(() => document.getElementById("order-deliver-to")?.focus());
                        return;
                      }
                      const site = customerSites[Number(e.target.value)];
                      if (site) setHead((cur) => ({ ...cur, ...deliveryFromSite(site), deliverCity: "", savePlace: false }));
                    }}
                  >
                    <option value="-1">{t("place.pick")}</option>
                    {customerSites.map((s, i) => (
                      <option key={s.label + s.address} value={String(i)}>
                        {[s.label, s.address].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                    <option value="new">{t("place.new")}</option>
                  </select>
                </Field>
                <div className="flex flex-col justify-end gap-1 pb-1 text-sm">
                  {placeMode === "new" ? <p className="no-print text-xs text-muted">{t("place.newHint")}</p> : !customerSites.length ? <p className="no-print text-xs text-muted">{t("place.noSites")}</p> : null}
                  {placeSavable ? (
                    <label className="no-print flex h-9 cursor-pointer items-center gap-1.5">
                      <input type="checkbox" checked={head.savePlace} onChange={(e) => set("savePlace", e.target.checked)} className="size-4 accent-[var(--color-action-deep)]" />
                      {t("place.save")}
                    </label>
                  ) : null}
                </div>
              </Row>
            ) : null}
            <Row cols="c4">
              <Field label="שם המקבל">
                <TextInput id="order-deliver-to" value={head.deliverTo} onChange={(e) => set("deliverTo", e.target.value)} placeholder="השם על התעודה" />
              </Field>
              <Field label="מקום האספקה">
                <TextInput value={head.shipPlaceKind} onChange={(e) => set("shipPlaceKind", e.target.value)} placeholder="מחסן, מרלו״ג או אתר" />
              </Field>
              <Field label="איש קשר">
                <TextInput value={head.deliverContact} onChange={(e) => set("deliverContact", e.target.value)} placeholder="מי שמקבל את הסחורה" />
              </Field>
              <Field label="טלפון">
                <TextInput inputMode="tel" value={head.deliverPhone} onChange={(e) => set("deliverPhone", e.target.value)} />
              </Field>
            </Row>
            <Row cols="c3c">
              <Field label="כתובת אספקה">
                <TextInput value={head.deliverAddress} onChange={(e) => set("deliverAddress", e.target.value)} />
              </Field>
              <Field label="עיר">
                <TextInput value={head.deliverCity} onChange={(e) => set("deliverCity", e.target.value)} />
              </Field>
              <Field label="שעות קבלה">
                <HoursPicker value={head.shipHours} onChange={(hours) => set("shipHours", hours)} />
              </Field>
            </Row>
          </Block>

          {/* הוראות ייצור: כפתור לכל שלב במפעל (+ לפני הוראה, ✓ אחרי); לחיצה פותחת מקום להוראה לתחנה הזו בלבד. מפרט מלא — צ׳קבוקס */}
          <Block
            label="הוראות ייצור"
            head={
              <>
                <h2 className="text-base font-bold text-title">
                  הוראות ייצור <span className="ms-1 text-sm font-semibold text-muted tabular-nums">{CENTERS.filter((c) => (stationNote[c.id] ?? "").trim()).length}</span>
                </h2>
                <span className="no-print text-xs text-muted">לחיצה על תהליך פותחת מקום להוראות</span>
              </>
            }
          >
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-5">
              {CENTERS.map((center) => {
                const has = (stationNote[center.id] ?? "").trim() !== "";
                const open = openStations[center.id] === true;
                return (
                  <button
                    key={center.id}
                    type="button"
                    aria-pressed={open}
                    onClick={() => setOpenStations((cur) => ({ ...cur, [center.id]: !open }))}
                    className={`h-11 rounded-lg border px-2 text-sm font-semibold ${has ? "border-action bg-action-tint text-title" : open ? "border-action bg-card text-title print:hidden" : "border-line bg-card text-ink hover:border-muted/40 print:hidden"}`}
                  >
                    {has ? "✓" : "+"} {center.name}
                  </button>
                );
              })}
            </div>
            {CENTERS.some((c) => openStations[c.id]) ? (
              <div className="grid gap-3 lg:grid-cols-2">
                {CENTERS.filter((c) => openStations[c.id]).map((center) => (
                  <label key={center.id} className={`grid gap-1 text-sm ${(stationNote[center.id] ?? "").trim() ? "" : "print:hidden"}`}>
                    <span className="font-semibold text-title">הוראה ל{center.name}</span>
                    <textarea
                      className="min-h-16 w-full rounded-md border border-line bg-card px-2 py-2 text-sm"
                      value={stationNote[center.id] ?? ""}
                      placeholder="הוראה לתחנה הזו בלבד"
                      onChange={(e) => setStationNote((cur) => ({ ...cur, [center.id]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
            ) : null}
            <label className="no-print flex w-fit cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-[var(--color-action-deep)]" checked={specOpen} onChange={(e) => setSpecOpen(e.target.checked)} />
              <span className="font-semibold text-title">מפרט מלא</span>
              <span className="text-muted">לא חובה בפתיחה</span>
            </label>
            {/* המפרט נפתח מהצ׳קבוקס; סגור — לא מוצג ולא מודפס */}
            {specOpen ? (
              <div className="@container rounded-md border border-line bg-card p-3" aria-label="מפרט מלא" role="group">
                <p className="mb-2 hidden text-sm font-bold text-title print:block">מפרט מלא</p>
                <div className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-4 @7xl:grid-cols-6">
                  <Field label="אורך מ״מ" stacked>
                    <SuggestInput inputMode="numeric" value={head.lengthMm} options={asOptions(SHEET_SIZES.map((size) => size.split("×")[1] ?? ""), "אורכים נפוצים", 0)} onChange={(value) => set("lengthMm", value)} />
                  </Field>
                  <Field label="רוחב מ״מ" stacked>
                    <SuggestInput inputMode="numeric" value={head.widthMm} options={asOptions(SHEET_SIZES.map((size) => size.split("×")[0] ?? ""), "רוחבים נפוצים", 0)} onChange={(value) => set("widthMm", value)} />
                  </Field>
                  <Field label="גובה מ״מ" stacked>
                    <TextInput inputMode="numeric" value={head.heightMm} onChange={(e) => set("heightMm", e.target.value)} />
                  </Field>
                  <Field label="חומר" stacked>
                    <SuggestInput value={head.material} options={asOptions(MATERIALS, "חומרים", 0)} placeholder="בריסטול דו״צ" onChange={(value) => set("material", value)} />
                  </Field>
                  <Field label="גרם" stacked>
                    <SuggestInput inputMode="numeric" value={head.gsm} options={asOptions(GSMS, "משקלים נפוצים", 0)} placeholder="300" onChange={(value) => set("gsm", value)} />
                  </Field>
                  <Field label="צבעי פנים" stacked>
                    <SuggestInput inputMode="numeric" value={head.colorsFace} options={asOptions(COLOR_COUNTS, "צבעים", 0)} placeholder="4" onChange={(value) => set("colorsFace", value)} />
                  </Field>
                  <Field label="צבעי גב" stacked>
                    <SuggestInput inputMode="numeric" value={head.colorsBack} options={asOptions(COLOR_COUNTS, "צבעים", 0)} onChange={(value) => set("colorsBack", value)} />
                  </Field>
                  <Field label="פנטונים" stacked>
                    <SuggestInput value={head.pantones} options={asOptions(PANTONES, "פנטונים נפוצים", 0)} onChange={(value) => set("pantones", value)} />
                  </Field>
                  <Field label="לכה" stacked>
                    <Select value={head.varnish} options={VARNISHES} onChange={(v) => set("varnish", v)} />
                  </Field>
                  <Field label="שטאנץ" stacked>
                    <Select value={head.die} options={YES_NO} onChange={(v) => set("die", v)} />
                  </Field>
                  <Field label="מספר כלי" stacked>
                    <SuggestInput value={head.dieTool} options={asOptions(["חדש", "מבלט קיים"], "כלי", 0)} onChange={(value) => set("dieTool", value)} />
                  </Field>
                  <Field label="הדבקה" stacked>
                    <SuggestInput value={head.glue} options={asOptions(GLUES, "סוגי הדבקה", 0)} placeholder="שני כנפונים" onChange={(value) => set("glue", value)} />
                  </Field>
                  <Field label="אריזה" stacked>
                    <SuggestInput value={head.packType} options={asOptions(PACKS, "אריזה", 0)} placeholder="עד 25 בחבילה" onChange={(value) => set("packType", value)} />
                  </Field>
                  <Field label="יח׳ במבלט" stacked>
                    <SuggestInput inputMode="numeric" value={head.perSheet} options={asOptions(UPS, "אאוטים", 0)} onChange={(value) => set("perSheet", value)} />
                  </Field>
                  <Field label="פחת %" stacked>
                    <SuggestInput inputMode="decimal" value={head.wastePct} options={asOptions(WASTE, "פחת מקובל", 0)} onChange={(value) => set("wastePct", value)} />
                  </Field>
                  <Field label="יחידות לשעה" stacked>
                    <SuggestInput inputMode="numeric" value={head.unitsPerHour} options={asOptions(RATES, "קצב מקובל", 0)} onChange={(value) => set("unitsPerHour", value)} />
                  </Field>
                  <label className="grid gap-1 text-sm @xl:col-span-2 @4xl:col-span-4 @7xl:col-span-6">
                    <span className="font-semibold text-muted">הערות להזמנה</span>
                    <Area value={head.notes} onChange={(v) => set("notes", v)} />
                  </label>
                </div>
              </div>
            ) : null}
          </Block>
        </div>
        {hashAsk ? <OrderHashDialog lines={hashAsk} busy={busy} onSave={applyHashDecisions} onBack={() => setHashAsk(null)} /> : null}
        {mergeAsk && mergeLines.length > 1 ? <MergeLinesDialog lines={mergeLines.map(asMerge)} currency={currency} foreign={head.foreign} units={suggestedUnits} onCancel={() => setMergeAsk(null)} onDone={(merged) => applyMerge(mergeAsk, merged)} /> : null}
        {ask ? (
          <div className="fixed inset-0 z-20 grid place-items-center bg-header/50 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-md rounded-lg border border-line bg-card p-4">
              <h2 className="text-lg font-semibold">האם לקלוט לקוח חדש?</h2>
              <p className="mt-2 text-sm text-muted">הלקוח לא שמור אצלך. אלה הפרטים שייכנסו לכרטיס:</p>
              <ul className="mt-3 grid gap-1 text-sm">
                <li>{head.customer}</li>
                {head.customerNo ? <li>מספר לקוח {head.customerNo}</li> : null}
                {head.taxId ? <li>ח.פ. {head.taxId}</li> : null}
                {head.contact ? <li>לידי {head.contact}</li> : null}
                {head.phone ? <li>{head.phone}</li> : null}
                {head.email ? <li>{head.email}</li> : null}
                {head.city || head.shipAddress ? <li>{[head.city, head.shipAddress].filter(Boolean).join(" · ")}</li> : null}
              </ul>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <BarButton onClick={() => void commit(ask, true)}>כן, לקלוט</BarButton>
                <BarButton tone="ghost" onClick={() => void commit(ask, false)}>
                  {ask === "order" ? "בלי לקלוט לקוח" : "לא"}
                </BarButton>
              </div>
            </div>
          </div>
        ) : null}
        {duplicate ? (
          <div className="fixed inset-0 z-30 grid place-items-center bg-header/50 p-4" role="dialog" aria-modal="true">
            <div className="w-full max-w-md rounded-lg border border-line bg-card p-4">
              <h2 className="text-lg font-semibold">ההזמנה כבר קלוטה</h2>
              <p className="mt-2 text-sm">{duplicate}</p>
              <div className="mt-4">
                <BarButton
                  onClick={() => {
                    setBaselineNext(true);
                    setDuplicate("");
                  }}
                >
                  הבנתי
                </BarButton>
              </div>
            </div>
          </div>
        ) : null}
        </div>
      </div>
    </Shell>
  );
}

const cell = "h-11 w-full min-w-0 rounded-md border border-line bg-card px-2";

/** אחוז לפי מה שכבר זוהה (לא לפי זמן) */
function readPctOf(pulled: PulledOrder | null): number {
  if (!pulled) return 4;
  const fields = [pulled.customer, pulled.taxId, pulled.orderNo, pulled.openedOn].filter(Boolean).length;
  return Math.min(95, 8 + fields * 10 + pulled.lines.length * 12);
}

function readStep(pct: number): string {
  if (pct >= 100) return "הקריאה הסתיימה. הפרטים למטה מוכנים לתיקון.";
  if (pct >= 74) return "מסדר כתובות, ח.פ. ותאריך אספקה.";
  if (pct >= 48) return "מזהה לקוח, שורות ומחירים.";
  if (pct >= 22) return "קורא טקסט, ואם ההזמנה סרוקה — את התמונה.";
  return "פותח את הקובץ.";
}

/** בלוק בטופס: רקע אפור בהיר, פס זהב דק בקצה הימני, כותרת על פס לבן (אם יש), ושורות שדות */
function Block({ label, head, children }: { label: string; head?: ReactNode; children: ReactNode }) {
  return (
    <section className="order-block rounded-lg border border-line border-s-4 border-s-action bg-paper px-4 py-3" aria-label={label}>
      {head ? <div className="order-block-head mb-3 flex flex-wrap items-center gap-x-8 gap-y-2 rounded-md border border-line bg-card px-3 py-2">{head}</div> : null}
      <div className="grid gap-2">{children}</div>
    </section>
  );
}

/** הרשתות שבהדמיה — במחשב ובהדפסה (A4) אותו סידור; בטאבלט שניים, בטלפון אחד מתחת לשני */
const GRIDS = {
  c3a: "lg:grid-cols-[2fr_0.85fr_1.1fr] print:grid-cols-[2fr_0.85fr_1.1fr]",
  c3b: "lg:grid-cols-[1.1fr_1fr_1.7fr] print:grid-cols-[1.1fr_1fr_1.7fr]",
  c2a: "lg:grid-cols-[2fr_1fr] print:grid-cols-[2fr_1fr]",
  c3: "lg:grid-cols-3 print:grid-cols-3",
  c2: "lg:grid-cols-2 print:grid-cols-2",
  c4: "lg:grid-cols-[1.3fr_1.2fr_1fr_1fr] print:grid-cols-[1.3fr_1.2fr_1fr_1fr]",
  c3c: "lg:grid-cols-[2fr_1fr_1fr] print:grid-cols-[2fr_1fr_1fr]",
} as const;

/** שורת שדות */
function Row({ cols, children }: { cols: keyof typeof GRIDS; children: ReactNode }) {
  return <div className={`grid gap-x-4 gap-y-2 md:grid-cols-2 ${GRIDS[cols]}`}>{children}</div>;
}

/**
 * שדה: התווית ליד השדה (כמו בהדמיה); בטלפון — מעליו.
 * stacked: תמיד מעל (המפרט ופתיחת מק״ט). strong: מודגש (מועד אספקה צפוי).
 */
function Field({ label, children, stacked, strong, missing }: { label: string; children: ReactNode; stacked?: boolean; strong?: boolean; missing?: boolean }) {
  // חסר: השורה כולה נצבעת (styles.css .field-missing)
  const gap = missing ? " field-missing p-1" : "";
  if (stacked) {
    return (
      <label className={`grid gap-1 text-sm${gap}`}>
        <span className="font-semibold text-muted">{label}</span>
        <span className="min-w-0">{children}</span>
      </label>
    );
  }
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-sm md:flex-row md:items-center md:gap-2 print:flex-row print:items-center print:gap-2${gap}`} data-missing={missing ? "" : undefined}>
      <span className={`shrink-0 whitespace-nowrap font-semibold ${strong ? "text-action-ink" : "text-title"}`}>{label}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </label>
  );
}

/** כן / לא (אמצעי פריקה, תיאום מוקדם) בשורת הכותרת של האספקה — לחיצה נוספת על הבחירה מבטלת אותה */
function YesNo({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <fieldset className="flex items-center gap-3 text-sm">
      <legend className="float-start me-1 font-bold text-title">{label}</legend>
      {["כן", "לא"].map((option) => (
        <label key={option} className="flex h-9 cursor-pointer items-center gap-1.5">
          <input type="radio" name={label} checked={value === option} onChange={() => onChange(option)} onClick={() => value === option && onChange("")} className="size-4 accent-[var(--color-action-deep)]" />
          {option}
        </label>
      ))}
    </fieldset>
  );
}

function Select({
  value,
  options,
  onChange,
}: {
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    // 44 — כמו TextInput שלידה (בעלים 25.10: "כל דבר בגובה שונה")
    <select className="h-11 w-full rounded-md border border-line bg-card px-3" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((option) => (
        <option key={option}>{option}</option>
      ))}
    </select>
  );
}

function Area({ value, onChange, placeholder, small }: { value: string; onChange: (value: string) => void; placeholder?: string; small?: boolean }) {
  return (
    <textarea
      rows={small ? 1 : undefined}
      className={`${small ? "min-h-11" : "min-h-24"} w-full rounded-md border border-line bg-card px-3 py-2 outline-none focus:border-action`}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * חומר עזר בפתיחת הזמנה (בעלים 2.11: "גם אם הפריט נפתח בפתיחת ההזמנה — אם פריט חדש תהיה אופציה לסימון"). פריט קיים: מה שבכרטיס, לקריאה.
 * פריט חדש: אפשרות לסימון, למי שמותר לו.
 */
function AuxMark({ known, canMark, checked, onChange, label }: { known?: ItemCard; canMark: boolean; checked: boolean; onChange: (aux: boolean) => void; label: string }) {
  if (known) return known.aux ? <span className="no-print mt-0.5 block text-[11px] font-semibold leading-tight text-action-ink">חומר עזר: לא נכנס לייצור, מחויב עם האספקה</span> : null;
  if (!canMark) return null;
  return (
    <label className="no-print mt-0.5 flex items-center gap-1 text-[11px] leading-tight text-muted">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      חומר עזר: לא נכנס לייצור, מחויב עם האספקה
    </label>
  );
}

/** השאלה ביציאה מהטופס (בעלים 3.11). מי שלא מוחק, הטיוטה נשארת */
function LeaveDraft({ title, busy, error, saved, forceLabel, onKeep, onDelete, onForce, onStay }: { title: string; busy: boolean; error: string; saved: boolean; forceLabel: string; onKeep: () => void; onDelete: () => void; onForce: () => void; onStay: () => void }) {
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-3" role="presentation">
      <section role="alertdialog" aria-modal="true" aria-labelledby="leave-draft-title" className="w-full max-w-md rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="leave-draft-title" className="text-lg font-bold">
          למחוק את הטיוטה?
        </h2>
        <p className="bidi-auto mt-1 text-sm font-semibold">{title}</p>
        {saved ? (
          <p className="mt-1 text-sm text-muted">הטופס נשמר כטיוטה. מי שלא מוחק, הטיוטה נשארת ב"טיוטות", ואפשר להמשיך ממנה.</p>
        ) : (
          <p className="mt-1 text-sm text-muted">השינויים האחרונים עוד לא נשמרו. "להשאיר בטיוטות" שומר אותם עכשיו, ואפשר להמשיך בה אחר כך.</p>
        )}
        {error ? <p className="mt-2 rounded-lg bg-hold px-3 py-2 text-sm">{error}</p> : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <BarButton disabled={busy} onClick={onKeep}>
            להשאיר בטיוטות
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onDelete}>
            למחוק את הטיוטה
          </BarButton>
          <BarButton tone="ghost" onClick={onStay}>
            חזרה להזמנה
          </BarButton>
          {error ? (
            <BarButton tone="ghost" disabled={busy} onClick={onForce}>
              {forceLabel}
            </BarButton>
          ) : null}
        </div>
      </section>
    </div>
  );
}
