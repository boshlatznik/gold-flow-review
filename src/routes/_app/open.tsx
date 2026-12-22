import { useT } from "@/lib/i18n";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChildAskDialog, type ChildAsk } from "@/components/child-ask";
import { LotTag } from "@/components/lot-tag";
import { combName as shortCombName } from "@/lib/mes/rules/comb-name";

/** למה ההצעה למעלה (העתק מפקע, לפני הקלדה) */
const BASIS_LABEL = { dot: "אותו מבלט", item: "אותו מק״ט", text: "מספר מהתיאור", customer: "אותו לקוח" } as const;

/** שם הקומבינציה לפי הכלל (מק״ט · מבלט · תאריכים / מעורב) מהשורות שסומנו */
function autoName(rows: OrderRow[], code: string): string {
  return shortCombName(rows.map((r) => ({ itemCode: r.itemCode, jobNo: r.jobNo, description: r.description, dueDate: r.dueDate, dot: r.spec.dieTool })), code);
}
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { BarButton, DataTable, Note, Shell, SuggestInput, useProfile } from "@/components/mes-ui";
import { OrderFileButton } from "@/components/order-file-button";
import { OrderChangeWindow } from "@/components/order-book";
import {
  advanceOrder,
  comboCopyQuestions,
  deleteOpenOrders,
  listCancelledOpen,
  restoreOpenOrders,
  type CancelledLine,
  findRepeats,
  listOpenOrders,
  mergeOrders,
  peekCombCode,
  searchCopyJobs,
  searchJobs,
  suggestCopyJobs,
  type JobRow,
  type MergeResult,
  type RepeatSource,
} from "@/lib/mes/api";
import { centerName, heDate, heNum, JOB_TYPES, type OrderRow } from "@/lib/mes/catalog";
import { dueLabel } from "@/lib/mes/rules/due-waiting";
import { listQuotes, type QuoteCard } from "@/lib/mes/quote-api";
import { STEPS } from "@/lib/mes/quote";
import { asOptions } from "@/lib/mes/suggest";
import { dotText } from "@/lib/mes/rules/dies";
import { oneItem } from "@/lib/mes/rules/release-qty";
import { canOpen, hasRole } from "@/lib/mes/rules/roles";
import { moduleActive } from "@/lib/platform/module-registry";
import { priceMissing } from "@/lib/mes/rules/price-missing";
import { PriceMissingChip } from "@/components/price-missing";
import { elsewhereRows, jobElsewhere } from "@/lib/mes/rules/job-place";
import { takeOrderSaved } from "@/lib/order-saved";

export const Route = createFileRoute("/_app/open")({
  // מה שלא בכתובת לא נוסף אליה: הוספת ערכים ריקים גרמה להפניה (307) וסיבוב נוסף לשרת בכל פתיחה ישירה של המסך
  validateSearch: (search: Record<string, unknown>): { jobs?: string; q?: string; order?: string } => ({
    ...(typeof search.jobs === "string" ? { jobs: search.jobs } : {}),
    ...(typeof search.q === "string" ? { q: search.q } : {}),
    /** הזמנה שנפתחה עכשיו (ממסך פתיחת ההזמנה) — להדפסת אישור ההזמנה */
    ...(typeof search.order === "string" && search.order ? { order: search.order } : {}),
  }),
  component: OpenPage,
});

type Edit = { qty: number; gross: number; jobType: string; linked: string; ups: number };
/** מקור להעתקה לצד באיחוד: פקע קיימת (גם סגורה) או הצעת מחיר. המקור עצמו לא משתנה */
type SideSource = { woId: string; quoteId: string; label: string; detail: string };

function OpenPage() {
  const navigate = useNavigate();
  const { jobs = "", q: queryFromOrder = "", order: openedOrder } = Route.useSearch();
  const [rows, setRows] = useState<OrderRow[]>([]);
  // עד שהרשימה הראשונה מגיעה — "טוען…" בגובה המסך, לא כותרות טבלה ריקות שזזות כשהשורות מגיעות (CLS ב־/open)
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  // פעם אחת, מיד אחרי שמירה. הגעה מחלון ההזמנה, חץ החזרה או רענון — לא נשמר כאן כלום עכשיו
  const [saved, setSaved] = useState(() => (jobs && takeOrderSaved(openedOrder ?? "") ? "ההזמנה נשמרה. הפקעות החדשות מסומנות." : ""));
  const [q, setQ] = useState(queryFromOrder);
  /** מה שביקשו ולא ממתין כאן (עבר לשחרור, ברצפה): איפה זה עכשיו, ולא "אין" */
  const [elsewhere, setElsewhere] = useState<JobRow[]>([]);
  /** הפקעות שבכתובת שכבר נענו (פקע שלא נמצאה בשום מקום נאמרת רק אחרי התשובה) */
  const [answered, setAnswered] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [busy, setBusy] = useState(false);
  // ביטול פקע = ביטול השורה בהזמנה (בעלים, 20.10.2026): הפקע יורדת, השורה נשארת בהזמנה מבוטלת עם הסיבה
  const [cancelAsk, setCancelAsk] = useState<{ jobs: string[]; reason: string } | null>(null);
  /**
   * כמה פקעות לשחרור במרוכז (בעלים 11.11): בלי מקור — כל אחת בוחרת תהליך בשחרור, כרגיל; מפקע / מהצעה — כולן מקבלות את אותו תהליך ואותם מאפיינים.
   * תמיד חלון אישור קודם ("תיהיה התראה לאישור שחרור/העתקה מרוכזת")
   */
  const [bulkAsk, setBulkAsk] = useState<{ woId: string; quoteId: string; linked: string; label: string } | null>(null);
  // הדרך חזרה (בעלים, 2.11.2026): שינוי ההזמנה בלי לבטל, ורשימת שורות שבוטלו עם החזרה
  const profile = useProfile();
  const canChangeOrder = hasRole(profile, "admin");
  const canRelease = canOpen(profile, "/release");
  // מודול הצעות המחיר כבוי (הבעלים 13.12.2026): אין "העתק מהצעה"
  const quotesOn = moduleActive(profile, "quotes");
  const [changing, setChanging] = useState("");
  const [cancelled, setCancelled] = useState<CancelledLine[]>([]);
  const [cancelledOpen, setCancelledOpen] = useState(false);
  /** העתקה לקומבינציה: בנים שלא זוהו מול המקור — שואלים ממי להעתיק, ואז ממשיכים */
  const [childAsk, setChildAsk] = useState<(ChildAsk & { go: (choice: Record<string, string>) => void }) | null>(null);

  /** לפני העתקה מקומבינציה של החדשה: יש בנים שלא זוהו — שואלים; אין — ממשיכים מיד */
  async function askChildrenThen(sourceWoId: string, target: { parentId?: string; orderIds?: string[] }, go: (choice: Record<string, string>) => void) {
    if (!sourceWoId) return go({});
    const q = await comboCopyQuestions({ data: { sourceWoId, parentId: target.parentId ?? "", orderIds: target.orderIds ?? [] } });
    if (q.ok && q.data.unclear.length) setChildAsk({ ...q.data, go });
    else go({});
  }
  const [combOpen, setCombOpen] = useState(false);
  const [combName, setCombName] = useState("");
  const [combCode, setCombCode] = useState("");
  const [repeats, setRepeats] = useState<RepeatSource[]>([]);
  const [copyOn, setCopyOn] = useState(true);
  const [sourceWoId, setSourceWoId] = useState("");
  const [sourceQuoteId, setSourceQuoteId] = useState("");
  const [picker, setPicker] = useState<"" | "wo" | "quote">("");
  const [jobQuery, setJobQuery] = useState("");
  const [jobHits, setJobHits] = useState<RepeatSource[]>([]);
  /** לפני הקלדה, לשורה אחת: על מה הרשימה צומצמה (אותו מק״ט / מבלט / לקוח) */
  const [jobBasis, setJobBasis] = useState("");
  const [quotes, setQuotes] = useState<QuoteCard[]>([]);
  /** איחוד: מאיפה מועתקים הניתוב והמאפיינים לכל צד (צד א׳ = הפקע המאוחדת, צד ב׳ = דו צדדי) */
  const [sources, setSources] = useState<{ a: SideSource | null; b: SideSource | null }>({ a: null, b: null });
  const [twoSided, setTwoSided] = useState(false);
  const [side, setSide] = useState<"a" | "b">("a");
  const [quoteQuery, setQuoteQuery] = useState("");
  /** אחרי הפתיחה: ה־COMB, החברים והצדדים */
  const [opened, setOpened] = useState<MergeResult | null>(null);
  const noteRef = useRef<HTMLDivElement>(null);

  async function reload(dropGone = false) {
    const res = await listOpenOrders().catch(() => null);
    if (!res) setError("לא הצלחתי לטעון הזמנות");
    else if (!res.ok) setError(res.error);
    else {
      setRows(res.data);
      // שורה שנמחקה בחלון ההזמנה לא נשארת מסומנת
      if (dropGone) setSelected((cur) => cur.filter((id) => res.data.some((row) => row.id === id)));
    }
    setLoaded(true);
    const gone = await listCancelledOpen().catch(() => null);
    if (gone?.ok) setCancelled(gone.data);
  }

  useEffect(() => {
    void reload();
  }, []);

  // הודעה מוצגת למעלה; כשגוללים למטה ולוחצים — מביאים אותה לעין, אחרת הכפתור נראה כאילו לא עשה כלום
  useEffect(() => {
    if (error) noteRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [error]);

  const wanted = useMemo(() => jobs.split(",").map((item) => item.trim()).filter(Boolean), [jobs]);
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || !wanted.length || !loaded) return;
    landed.current = true;
    const ids = rows.filter((row) => wanted.includes(row.jobNo)).map((row) => row.id);
    if (ids.length) setSelected(ids);
    // הפקעות כבר לא כאן: אין מה לסמן
    else setSaved("");
  }, [wanted, rows, loaded]);

  const visible = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return rows;
    // גם מס׳ ההזמנה שבטבלה: הזמנה בלי מספר לקוח מגיעה מהשמירה עם החיפוש לפיו
    return rows.filter((r) =>
      [r.jobNo, r.itemCode, r.customer, r.orderNo, r.orderCode, r.description].some((v) => v.toLowerCase().includes(query)),
    );
  }, [q, rows]);

  // בעלים 3.11.2026, 26/00028: "הפקע אינה נמצאת במסך הפתיחה למרות שנפתחה". הפקע עברה לשחרור, והמסך אמר רק "אין"
  const missing = useMemo(() => (loaded ? wanted.filter((no) => !rows.some((row) => row.jobNo === no)) : []), [loaded, wanted, rows]);
  const missingKey = missing.join(",");
  // חיפוש שהוקלד ואין לו שורות. החיפוש שהגיע עם הכתובת נענה דרך מספרי הפקעות: מספר ההזמנה יכול להשתנות בינתיים
  const typed = !loaded || visible.length > 0 || (missing.length > 0 && q.trim() === queryFromOrder) ? "" : q.trim();
  useEffect(() => {
    if (!missingKey && !typed) {
      setElsewhere([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      const asked = missingKey ? missingKey.split(",") : [];
      void Promise.all([Promise.all(asked.map((woNo) => searchJobs({ data: { woNo } }))), typed ? searchJobs({ data: { q: typed } }) : null])
        .then(([numbers, text]) => {
          if (!live) return;
          const own = elsewhereRows(numbers.flatMap((res) => (res.ok ? res.data.rows : [])), asked);
          const more = text?.ok ? elsewhereRows(text.data.rows, []).filter((row) => !own.some((o) => o.id === row.id)) : [];
          setElsewhere([...own, ...more]);
          setAnswered(missingKey);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [missingKey, typed]);
  const unknown = answered === missingKey ? missing.filter((no) => !elsewhere.some((row) => row.woNo === no)) : [];

  const searchIdeas = useMemo(
    () => [
      ...asOptions([...new Set(rows.map((row) => row.jobNo))], "פקעות", 0),
      ...asOptions([...new Set(rows.map((row) => row.customer))], "לקוחות", 0),
      ...asOptions([...new Set(rows.map((row) => row.itemCode))], "מק״טים", 0),
      ...asOptions([...new Set(rows.map((row) => row.orderNo))], "הזמנות", 0),
    ],
    [rows],
  );

  function editOf(row: OrderRow): Edit {
    return (
      edits[row.id] ?? {
        qty: row.qtyForWo,
        gross: row.grossQty,
        jobType: (JOB_TYPES as readonly string[]).includes(row.jobType) ? row.jobType : "רגיל",
        linked: "",
        ups: 1,
      }
    );
  }

  function patch(id: string, row: OrderRow, partial: Partial<Edit>) {
    setEdits((cur) => ({ ...cur, [id]: { ...editOf(row), ...cur[id], ...partial } }));
  }

  /** src: העתקה שנבחרה עכשיו בחלון (מפקע / מהצעה) — מעבר לשחרור מיד, בלי לחכות ל"העבר לשחרור" */
  async function advance(src?: { woId: string; quoteId: string; linked: string }) {
    const row = rows.find((r) => r.id === selected[0]);
    if (!row || selected.length !== 1) {
      setError("סמנו פקע אחת, או כמה פקעות לאיחוד");
      return;
    }
    const edit = editOf(row);
    setBusy(true);
    setError("");
    const res = await advanceOrder({
      data: {
        orderId: row.id,
        qty: edit.qty,
        gross: edit.gross,
        jobType: edit.jobType,
        linked: src ? src.linked : edit.linked,
        sourceWoId: src ? src.woId : copyOn && !sourceQuoteId ? sourceWoId : "",
        sourceQuoteId: src ? src.quoteId : copyOn ? sourceQuoteId : "",
      },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void navigate({ to: "/release", search: { wo: res.data.id } });
  }

  /** שחרור מרוכז: כל פקע מסומנת באותה קריאה כמו פקע אחת, אחת אחרי השנייה. מה שנכשל נשאר מסומן עם הסיבה */
  async function advanceAll(src: { woId: string; quoteId: string; linked: string }) {
    const picked = rows.filter((row) => selected.includes(row.id));
    setBulkAsk(null);
    setBusy(true);
    setError("");
    const failed: string[] = [];
    const left: string[] = [];
    let first = "";
    for (const row of picked) {
      const edit = editOf(row);
      const res = await advanceOrder({
        data: { orderId: row.id, qty: edit.qty, gross: edit.gross, jobType: edit.jobType, linked: src.woId || src.quoteId ? src.linked : edit.linked, sourceWoId: src.woId, sourceQuoteId: src.quoteId },
      }).catch(() => ({ ok: false as const, error: "אין חיבור לשרת" }));
      if (res.ok) first ||= res.data.id;
      else {
        failed.push(`${row.jobNo}: ${res.error}`);
        left.push(row.id);
      }
    }
    setBusy(false);
    if (!failed.length && first) {
      void navigate({ to: "/release", search: { wo: first } });
      return;
    }
    setSelected(left);
    setError(`${picked.length - failed.length} מתוך ${picked.length} עברו לשחרור. לא עברו: ${failed.join(" · ")}`);
    await reload();
  }

  /** override: מקור שנבחר עכשיו בחלון ההעתקה (ה־state עוד לא התעדכן) */
  async function merge(override?: { a: SideSource | null; b: SideSource | null }, childChoice?: Record<string, string>) {
    const src = override ?? sources;
    const picked = rows.filter((row) => selected.includes(row.id));
    if (picked.length < 2) {
      setError("בחרו לפחות שני חלקים");
      return;
    }
    if (upsTotal < 2) {
      setError("על הגיליון צריכים להיות לפחות שני חלקים");
      return;
    }
    // צד א׳ מקומבינציה של החדשה: בנים שלא זוהו — שואלים קודם
    if (!childChoice && src.a?.woId) return askChildrenThen(src.a.woId, { orderIds: picked.map((row) => row.id) }, (choice) => void merge(src, choice));
    setChildAsk(null);
    setBusy(true);
    setError("");
    const pick = (src: SideSource | null) => ({ woId: src?.woId ?? "", quoteId: src?.quoteId ?? "" });
    const res = await mergeOrders({
      data: {
        childChoice: childChoice ?? {},
        // השם האוטומטי נקבע בשרת עם המק״ט שהתקבל בפועל; שם שנכתב ידנית — נשלח כמו שהוא
        name: combName.trim() && combName.trim() !== autoName(picked, combCode) ? combName.trim() : "",
        twoSided,
        sideA: pick(src.a),
        sideB: pick(twoSided ? src.b : null),
        parts: picked.map((row) => {
          const edit = editOf(row);
          return { orderId: row.id, qty: edit.qty, ups: edit.ups };
        }),
      },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data.copied.length && canRelease) {
      void navigate({ to: "/release", search: { wo: res.data.id } });
      return;
    }
    setOpened(res.data);
    setCombOpen(false);
    setCombName("");
    setSelected([]);
    setSaved("");
    await reload();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function startMerge() {
    const pickedRows = rows.filter((row) => selected.includes(row.id));
    if (pickedRows.length < 2) {
      setError("סמנו לפחות שתי שורות לאיחוד");
      return;
    }
    setCombOpen(true);
    setSources({ a: null, b: null });
    setTwoSided(false);
    setSide("a");
    setOpened(null);
    setError("");
    setCombName(autoName(pickedRows, ""));
    void peekCombCode().then((res) => {
      if (!res.ok) return;
      setCombCode(res.data);
      // השם לפי הכלל עם המק״ט: COMB/0010 · DGLW6583 · 5 תאריכים (רק אם לא נכתב שם אחר בינתיים)
      setCombName((cur) => (!cur.trim() || cur === autoName(pickedRows, "") ? autoName(pickedRows, res.data) : cur));
    });
  }

  const selectedRow = selected.length === 1 ? rows.find((row) => row.id === selected[0]) ?? null : null;

  useEffect(() => {
    if (!selectedRow?.repeat) {
      setRepeats([]);
      if (!sourceQuoteId) setSourceWoId("");
      return;
    }
    let live = true;
    void findRepeats({ data: selectedRow.id }).then((res) => {
      if (!live || !res.ok) return;
      setRepeats(res.data);
      if (!sourceQuoteId) {
        setSourceWoId(res.data[0]?.woId ?? "");
        setCopyOn(res.data.length > 0);
      }
    });
    return () => {
      live = false;
    };
  }, [selectedRow?.id, selectedRow?.repeat, sourceQuoteId]);

  function removeSelected() {
    if (selected.length === 0) {
      setError("סמנו פקע לביטול");
      return;
    }
    setCancelAsk({ jobs: rows.filter((row) => selected.includes(row.id)).map((row) => row.jobNo), reason: "" });
  }

  async function confirmCancel() {
    if (!cancelAsk) return;
    if (!cancelAsk.reason.trim()) return setError("רושמים סיבה לביטול");
    setBusy(true);
    setError("");
    const res = await deleteOpenOrders({ data: { ids: selected, reason: cancelAsk.reason.trim() } });
    setCancelAsk(null);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setRows((cur) => cur.filter((row) => !selected.includes(row.id)));
    setSelected([]);
    setCombOpen(false);
    setCancelledOpen(true);
    const gone = await listCancelledOpen().catch(() => null);
    if (gone?.ok) setCancelled(gone.data);
  }

  async function restoreLine(id: string) {
    setBusy(true);
    setError("");
    const res = await restoreOpenOrders({ data: { ids: [id] } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    await reload();
  }

  /** הזמנה של הפקע המסומנת, לשינוי במקום. לפקע מהישנה אין הזמנה כאן */
  const orderOfMarked = selected.length === 1 ? (rows.find((row) => row.id === selected[0])?.orderCode ?? "") : "";

  /** מקור לצד באיחוד (הצד שנבחר כרגע) */
  /**
   * מקור לאיחוד: נבחר בחלון (מפקע / מהצעה) — האיחוד נפתח מיד ועובר לשחרור, בלי לחיצה על "פתיחת פקע מאוחדת".
   * דו צדדי — כשנבחרו שני הצדדים.
   */
  function setSideSource(src: SideSource | null) {
    const next = { ...sources, [side]: src };
    setSources(next);
    if (src && (!twoSided || (next.a && next.b))) void merge(next);
  }

  async function openJobs() {
    if (!combOpen && selected.length === 0) {
      setError("סמנו פקע אחת כדי לחבר אותה לפקע קיימת");
      return;
    }
    setPicker("wo");
    setJobQuery("");
    setJobHits([]);
    setError("");
  }

  // שורה אחת, בלי הקלדה: קודם אותו מק״ט, אין — אותו מבלט, אין — אותו לקוח. הקלדה מחפשת בכל הפקעות
  // כמה שורות (איחוד): לפי השורה הראשונה שסומנה
  const suggestFor = picker === "wo" && !jobQuery.trim() ? selectedRow?.id ?? selected[0] ?? "" : "";
  useEffect(() => {
    if (picker !== "wo") return;
    let live = true;
    const timer = window.setTimeout(() => {
      if (suggestFor) {
        void suggestCopyJobs({ data: suggestFor }).then((res) => {
          if (!live) return;
          if (!res.ok) setError(res.error);
          else {
            setJobHits(res.data.hits);
            setJobBasis(res.data.label || "אין פקע עם אותו מק״ט, מבלט או לקוח — הקלידו כדי לחפש בכל הפקעות");
          }
        });
        return;
      }
      void searchCopyJobs({ data: jobQuery.trim() }).then((res) => {
        if (!live) return;
        if (!res.ok) setError(res.error);
        else {
          setJobHits(res.data);
          setJobBasis("");
        }
      });
    }, 160);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [picker, jobQuery, suggestFor]);

  async function openQuotes() {
    if (!combOpen && selected.length === 0) {
      setError("סמנו פקע אחת להעתקה, או פתחו איחוד");
      return;
    }
    setPicker("quote");
    setQuoteQuery("");
    setError("");
    const res = await listQuotes();
    if (!res.ok) setError(res.error);
    else setQuotes(res.data);
  }

  function chooseJob(hit: RepeatSource) {
    if (combOpen) {
      setSideSource({
        woId: hit.woId,
        quoteId: "",
        label: `${hit.combo ? "קומבינציה" : "פקע"} ${hit.jobNo}${hit.combCode ? ` (${hit.combCode})` : ""}`,
        detail: hit.route.map(centerName).join(" ← ") || "בלי ניתוב",
      });
      setPicker("");
      setJobQuery("");
      return;
    }
    setPicker("");
    setJobQuery("");
    // כמה פקעות: כולן מהפקע הזו, אחרי אישור
    if (selected.length > 1) return setBulkAsk({ woId: hit.woId, quoteId: "", linked: hit.jobNo, label: `העתקה מ${hit.combo ? "קומבינציה" : "פקע"} ${hit.jobNo}: כל הפקעות מקבלות את אותו תהליך ואותם מאפיינים` });
    if (selectedRow) patch(selectedRow.id, selectedRow, { linked: hit.jobNo });
    setSourceWoId(hit.woId);
    setSourceQuoteId("");
    setCopyOn(true);
    void advance({ woId: hit.woId, quoteId: "", linked: hit.jobNo });
  }

  function chooseQuote(hit: QuoteCard) {
    if (combOpen) {
      setSideSource({
        woId: "",
        quoteId: hit.id,
        label: `הצעה ${hit.quoteNo}`,
        detail: STEPS.filter((step) => hit.input.steps[step.id] && step.centerId).map((step) => step.label).join(" · ") || "בלי תהליך",
      });
      setPicker("");
      return;
    }
    setPicker("");
    if (selected.length > 1) return setBulkAsk({ woId: "", quoteId: hit.id, linked: "", label: `העתקה מהצעה ${hit.quoteNo}: כל הפקעות מקבלות את אותו תהליך ואותם מאפיינים` });
    setSourceQuoteId(hit.id);
    setSourceWoId("");
    setCopyOn(true);
    void advance({ woId: "", quoteId: hit.id, linked: selectedRow ? editOf(selectedRow).linked : "" });
  }

  const chosenJob = jobHits.find((hit) => hit.woId === sourceWoId) ?? repeats.find((hit) => hit.woId === sourceWoId) ?? null;
  const chosenQuote = quotes.find((hit) => hit.id === sourceQuoteId) ?? null;
  const picked = rows.filter((row) => selected.includes(row.id));
  const upsTotal = picked.reduce((sum, row) => sum + editOf(row).ups, 0);
  /** אותו מק״ט בכל השורות (כמה תאריכים): פריט אחד — יח׳ במבלט של המבלט, לא לפי השורות */
  const single = oneItem(picked.map((row) => ({ item: row.itemCode, role: row.lot })));
  const sheets = picked.length
    ? Math.max(...picked.map((row) => Math.ceil(editOf(row).qty / Math.max(1, editOf(row).ups))))
    : 0;
  const shownQuotes = useMemo(() => {
    const query = quoteQuery.trim().toLowerCase();
    if (!query) return quotes;
    return quotes.filter((hit) => [hit.quoteNo, hit.customer, hit.itemCode, hit.description].some((v) => String(v ?? "").toLowerCase().includes(query)));
  }, [quotes, quoteQuery]);
  // מיון לפי כל עמודה (משתמש, 20.10.2026); בלי מיון — לפי האספקה, כמו שהשרת מחזיר
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const toggleSort = (key: SortKey) => setSort((cur) => (cur?.key === key ? (cur.dir === 1 ? { key, dir: -1 } : null) : { key, dir: 1 }));
  const sortedRows = useMemo(() => {
    if (!sort) return visible;
    return [...visible].sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "he", { numeric: true });
      return c * sort.dir;
    });
  }, [visible, sort]);
  const hasOrderCode = visible.some((row) => row.orderCode);

  /** חלונית האיחוד: בטבלה, צמודה לשורה העליונה שסומנה (לא בראש העמוד) */
  const firstPicked = combOpen ? sortedRows.find((row) => selected.includes(row.id)) : undefined;
  const comboPanel = combOpen ? (
          <section className="flex flex-col gap-3 rounded-xl border border-line bg-card p-3">
            <div>
              <p className="text-sm font-semibold">פקע אחת, כמה חלקים על הגיליון</p>
              <p className="text-sm text-muted">
                {single
                  ? `אותו מק״ט (${picked[0]?.itemCode ?? ""}) ב־${picked.length} תאריכים: יח׳ במבלט לפי המבלט — מועתקות מהפקע שבוחרים ב"העתק מפקע", או נקבעות בשורת השחרור. גיליונות = הכמות הכוללת ÷ יח׳ במבלט.`
                  : "בכל שורה רושמים כמה עותקים מהחלק יושבים על גיליון אחד. שני מכסים ושתי תחתיות הם 4 יחידות. אחרי השטאנץ כל חלק ממשיך בניתוב שלו."}
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
              <label className="text-sm">
                שם הפקע
                <SuggestInput
                  value={combName}
                  placeholder="לדוגמה: קופסה לבנה מכסה ותחתית"
                  options={asOptions(
                    [
                      autoName(picked, combCode),
                      picked.length > 0 && new Set(picked.map((row) => row.customer)).size === 1 ? `${picked[0]?.customer ?? ""} מאוחד` : "",
                      "מכסה ותחתית",
                    ],
                    "שמות סבירים",
                    0,
                  )}
                  onChange={setCombName}
                />
              </label>
              <div>
                <p className="text-sm text-muted">מק״ט הגיליון</p>
                <p className="mt-2 text-lg font-semibold">{combCode || "COMB/0000"}</p>
              </div>
            </div>
            <ul className="grid gap-1 text-sm">
              {picked.map((row) => {
                const edit = editOf(row);
                const partSheets = Math.ceil(edit.qty / Math.max(1, edit.ups));
                return (
                  <li key={row.id}>
                    <span className="font-semibold">{row.jobNo}</span> · {row.itemCode} · אספקה {dueLabel(row.dueDate, row.dueWaiting)}:{" "}
                    {single ? `${heNum(edit.qty)} יח׳` : <>{heNum(edit.ups)} על הגיליון · {heNum(edit.qty)} יח׳ · {heNum(partSheets)} גיליונות</>}
                  </li>
                );
              })}
            </ul>
            <p className="text-sm font-semibold">
              {single
                ? `${heNum(picked.reduce((sum, row) => sum + editOf(row).qty, 0))} יח׳ בסך הכל · יח׳ במבלט: מהעתקה או בשחרור`
                : `${heNum(upsTotal)} יחידות במבלט · ${heNum(sheets)} גיליונות להדפסה`}
            </p>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                className="size-5"
                checked={twoSided}
                onChange={(e) => {
                  setTwoSided(e.target.checked);
                  if (!e.target.checked) setSide("a");
                }}
              />
              דו צדדי (צד א׳ וצד ב׳ על אותו גיליון)
            </label>
            {/* דו צדדי: בלי בחירה לכל צד — מקור דו צדדי: כל צד מקבל את שלו; מקור רגיל / קומבינציה: צד ב׳ מקבל אותו תהליך ומאפיינים (sideBFromSource) */}
            <div className="grid gap-2">
              {(["a"] as const).map((key) => {
                const src = sources[key];
                const active = side === key;
                return (
                  <div
                    key={key}
                    className={`rounded-lg border p-3 text-sm ${active ? "border-action bg-action/5" : "border-line"}`}
                    onClick={() => setSide(key)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold">
                        העתקה לאיחוד
                      </p>
                      {src ? (
                        <button
                          type="button"
                          className="text-sm font-semibold text-action-ink"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSources((cur) => ({ ...cur, [key]: null }));
                          }}
                        >
                          בטל העתקה
                        </button>
                      ) : null}
                    </div>
                    {src ? (
                      <>
                        <p className="mt-1">מקושרת אל {src.label}. הניתוב והמאפיינים מועתקים; המקור לא משתנה, הכמויות והזמנות הלקוח נשארות.</p>
                        <p className="mt-1 text-muted">{src.detail}</p>
                      </>
                    ) : (
                      <p className="mt-1 text-muted">
                        «העתק מפקע» (כל פקע, גם סגורה) או «העתק מהצעה». בלי העתקה — ניתוב נקבע במסך השחרור.
                      </p>
                    )}
                    {twoSided ? (
                      <p className="mt-1 text-muted">צד ב׳ (נפתח עם D): ממקור דו צדדי — כל צד מקבל את שלו; ממקור רגיל או קומבינציה — צד ב׳ מקבל תהליך ומאפיינים זהים.</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
            {!single && picked.length > 1 && new Set(picked.map((row) => Math.ceil(editOf(row).qty / Math.max(1, editOf(row).ups)))).size > 1 ? (
              <p className="text-sm text-muted">החלקים לא יוצאים לאותו מספר גיליונות. כדאי ליישר את הכמות או את מספר העותקים.</p>
            ) : null}
          </section>
  ) : null;
  // נפתחה החלונית — מגיעים אליה (היא צמודה לשורה העליונה שסומנה)
  useEffect(() => {
    if (!combOpen) return;
    requestAnimationFrame(() => document.getElementById("combo-panel-row")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, [combOpen]);

  return (
    <Shell
      title={combOpen ? "פקע קומבינציה" : "פתיחת פקע חדשה"}
      backTo="/floor"
      // הפעולה האחרונה (בעלים 3.11.2026): החץ סוגר את חלון האיחוד, כמו "חזרה לפתיחה", בלי לאבד את הסימון
      onBack={combOpen ? () => setCombOpen(false) : undefined}
      hint={
        combOpen
          ? "החלקים מודפסים יחד על אותו גיליון. אחרי השטאנץ כל חלק נפתח לניתוב משלו."
          : "פקע אחת עוברת לשחרור. כמה שורות מסומנות אפשר לאחד לפקע אחת."
      }
      actions={
        <div className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${canChangeOrder ? "lg:grid-cols-7" : "lg:grid-cols-6"}`}>
          {combOpen ? (
            <BarButton tone="deep" disabled={busy} onClick={() => void merge()}>
              פתיחת פקע מאוחדת
            </BarButton>
          ) : (
            <BarButton
              tone="deep"
              disabled={busy || selected.length === 0}
              onClick={() => (selected.length > 1 ? setBulkAsk({ woId: "", quoteId: "", linked: "", label: "בלי העתקה: כל פקע בוחרת תהליך במסך השחרור, אחת אחת, כרגיל" }) : void advance())}
            >
              {selected.length > 1 ? `העבר לשחרור (${selected.length})` : "העבר לשחרור"}
            </BarButton>
          )}
          <BarButton tone="ghost" disabled={busy || (!combOpen && selected.length === 0)} onClick={() => void openJobs()}>
            העתק מפקע
          </BarButton>
          {quotesOn ? (
            <BarButton tone="ghost" disabled={busy || (!combOpen && selected.length === 0)} onClick={() => void openQuotes()}>
              העתק מהצעה
            </BarButton>
          ) : null}
          {combOpen ? (
            <BarButton tone="ghost" onClick={() => setCombOpen(false)}>
              חזרה לפתיחה
            </BarButton>
          ) : (
            <BarButton tone="ghost" disabled={busy || selected.length < 2} onClick={() => void startMerge()}>
              איחוד פקעות
            </BarButton>
          )}
          <BarButton tone="ghost" disabled={busy || selected.length === 0} onClick={removeSelected}>
            ביטול פקע
          </BarButton>
          {canChangeOrder ? (
            <BarButton tone="ghost" disabled={busy || !orderOfMarked} onClick={() => setChanging(orderOfMarked)}>
              שינוי הזמנה
            </BarButton>
          ) : null}
          {/* קובץ ההזמנה של הלקוח (הבעלים 16.12): לשורה אחת מסומנת */}
          <OrderFileButton refTo={{ orderCode: orderOfMarked }} disabled={busy} />
          <BarButton tone="ghost" onClick={() => void navigate({ to: "/floor" })}>
            חזרה
          </BarButton>
        </div>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        {/* חיפוש מימין (תחילת השורה בעברית), הספירה משמאל */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full sm:max-w-xs">
            <SuggestInput value={q} options={searchIdeas} onChange={setQ} placeholder="חיפוש" />
          </div>
          <p className="text-sm text-muted">{visible.length === rows.length ? visible.length : `${visible.length} מתוך ${rows.length}`} שורות ממתינות לפתיחה</p>
        </div>
        <div ref={noteRef}>
          <Note text={error || saved} />
        </div>
        {elsewhere.length || unknown.length ? (
          <div className="grid gap-1 rounded-xl border border-line bg-card px-3 py-2 text-sm" role="group" aria-label="לא ממתינות כאן">
            {elsewhere.map((row) => {
              const place = jobElsewhere(row, canRelease);
              return (
                <p key={row.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    {place.text}
                    {row.status === "released" && row.station ? ` · עכשיו ב${centerName(row.station)}` : ""}
                  </span>
                  {place.link ? (
                    <Link to={place.link.to} search={place.link.search as never} className="font-semibold text-action-ink underline">
                      {place.link.label}
                    </Link>
                  ) : null}
                </p>
              );
            })}
            {unknown.map((no) => (
              <p key={no} className="flex flex-wrap items-center gap-2">
                <span>פקע {no} לא ממתינה כאן</span>
                <Link to="/lookup" search={{ q: no } as never} className="font-semibold text-action-ink underline">
                  לחיפוש בשאילתא
                </Link>
              </p>
            ))}
            {typed ? (
              <Link to="/lookup" search={{ q: typed } as never} className="font-semibold text-action-ink underline">
                כל התוצאות בשאילתא
              </Link>
            ) : null}
          </div>
        ) : null}
        {openedOrder && !error ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-action bg-card px-3 py-2">
            <span className="font-semibold">הזמנה {openedOrder} נפתחה.</span>
            <Link to="/order-print/$code" params={{ code: openedOrder }} className="inline-flex h-11 items-center gap-1 rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep">
              הדפסת אישור הזמנה
            </Link>
          </div>
        ) : null}
        {opened ? (
          <section className="flex flex-col gap-2 rounded-xl border border-action bg-card p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-xs text-muted">נפתח איחוד · ממתין במסך השחרור</p>
                <h2 className="text-xl font-bold">
                  {opened.code} · {opened.name}
                </h2>
                <p className="text-sm text-muted">
                  פקע {opened.woNo} ·{" "}
                  {opened.ups > 0 ? `${heNum(opened.ups)} יחידות במבלט · ${heNum(opened.sheets)} גיליונות` : "יח׳ במבלט עוד לא נקבעו — קובעים בשורת השחרור"}
                </p>
              </div>
              <div className="flex gap-2">
                {canRelease ? (
                  <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => void navigate({ to: "/release", search: { wo: opened.id } })}>
                    למסך השחרור
                  </button>
                ) : (
                  <Link to="/lookup" search={{ wo: opened.id } as never} className="text-sm font-semibold text-action-ink">
                    לכרטיס הפקע
                  </Link>
                )}
                <button type="button" className="text-sm font-semibold text-muted" onClick={() => setOpened(null)}>
                  סגור
                </button>
              </div>
            </div>
            {canRelease ? null : <p className="text-sm text-muted">להוציא ממנו פקע או לפרק אותו: מנהל ייצור, במסך השחרור.</p>}
            <ul className="grid gap-1 text-sm">
              {opened.members.map((m) => (
                <li key={m.jobNo}>
                  פקע {m.jobNo} · {m.itemCode}
                  {m.ups > 0 ? ` · ${heNum(m.ups)} על הגיליון` : ""}
                </li>
              ))}
            </ul>
            {opened.sides ? (
              <p className="text-sm font-semibold">
                דו צדדי: צד א׳ {opened.sides.a} · צד ב׳ {opened.sides.b}
              </p>
            ) : null}
            {opened.copied.length ? <p className="text-sm text-muted">הועתק: {opened.copied.join(" · ")}. המקורות לא השתנו.</p> : null}
          </section>
        ) : null}
        {/* סימון V לא פותח כרטיס (בעלים 4.11.2026: "כל החלק האינפורמטיבי מיותר ... לחיצה על V לא צריכה לפתוח שום דבר כרגע"). נשאר רק מה שמשנה את ההעברה: ההעתקה מריצה קודמת, שלא תקרה בלי שרואים */}
        {!combOpen && selectedRow && copyOn && (chosenJob || chosenQuote || repeats.length > 0) ? (
          <div className="rounded-lg border border-setup bg-setup/40 p-3">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="size-5" checked={copyOn} onChange={(e) => setCopyOn(e.target.checked)} />
              העתק בהעברה לשחרור
            </label>
            {chosenQuote ? (
              <p className="mt-1 text-sm">מהצעת מחיר {chosenQuote.quoteNo}. הכמות והזמנת הלקוח לא משתנים.</p>
            ) : chosenJob ? (
              <p className="mt-1 text-sm">
                מקושרת אל פקע {chosenJob.jobNo}
                {chosenJob.orderNo ? ` · הזמנה ${chosenJob.orderNo}` : ""}. בהעברה לשחרור מועתקים הניתוב והמאפיינים. הכמות והזמנת הלקוח נשארות.
              </p>
            ) : (
              <p className="mt-1 text-sm">הזמנה חוזרת. בחרו מאיזו פקע להעתיק.</p>
            )}
            {!chosenQuote && repeats.length > 0 ? (
              <select
                className="mt-2 h-10 w-full rounded-md border border-line bg-card px-2 text-sm"
                value={sourceWoId}
                onChange={(e) => {
                  setSourceWoId(e.target.value);
                  setSourceQuoteId("");
                }}
              >
                {repeats.map((hit) => (
                  <option key={hit.woId} value={hit.woId}>
                    פקע {hit.jobNo} · אספקה {hit.dueDate ? heDate(hit.dueDate) : "—"}
                    {hit.dot ? ` · ${dotText(hit.dot)}` : ""}
                    {hit.lot ? ` · ${hit.lot}` : ""} · {hit.customer} · {hit.route.map(centerName).join(" · ") || "בלי ניתוב"}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        ) : null}
        {loaded ? (
        <DataTable>
          <thead>
            <tr className="bg-paper text-muted">
              <th className="px-2 py-2 text-right">בחר</th>
              {/* לחיצה על כותרת ממיינת לפיה; שוב — בסדר הפוך (משתמש, 20.10.2026) */}
              <SortTh label="פקע" k="jobNo" sort={sort} onSort={toggleSort} />
              {/* מס׳ הזמנה פנימי קיים רק בהזמנות שנפתחו כאן; מהמערכת הישנה יש רק הזמנת לקוח (עמודה נפרדת) */}
              {hasOrderCode ? <SortTh label="מס׳ הזמנה" k="orderCode" sort={sort} onSort={toggleSort} /> : null}
              <SortTh label="מקט" k="itemCode" sort={sort} onSort={toggleSort} />
              <SortTh label="תיאור" k="description" sort={sort} onSort={toggleSort} />
              <SortTh label="פרטים" k="details" sort={sort} onSort={toggleSort} />
              <SortTh label="הזמנת לקוח" k="orderNo" sort={sort} onSort={toggleSort} />
              <SortTh label="לקוח" k="customer" sort={sort} onSort={toggleSort} />
              <SortTh label="כ.מוזמנת" k="qtyOrdered" sort={sort} onSort={toggleSort} />
              {/* לגליון, כמות בפקע וברוטו — במסך השחרור (משתמש, 20.10.2026); כאן: מתי לספק ומתי ההזמנה נפתחה */}
              <SortTh label="אספקה" k="dueDate" sort={sort} onSort={toggleSort} />
              <SortTh label="נפתחה" k="openedAt" sort={sort} onSort={toggleSort} />
              <SortTh label="סוג" k="jobType" sort={sort} onSort={toggleSort} />
              {combOpen && !single ? <th className="px-2 py-2 text-right">על הגיליון</th> : null}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => {
              const edit = editOf(row);
              const on = selected.includes(row.id);
              const panelHere = firstPicked?.id === row.id;
              return (
                <Fragment key={row.id}>
                {panelHere ? (
                  <tr id="combo-panel-row">
                    <td colSpan={99} className="p-2">
                      {comboPanel}
                    </td>
                  </tr>
                ) : null}
                <tr className={on ? "bg-action/10" : "even:bg-paper"}>
                  <td className="px-2 py-1">
                    <input
                      type="checkbox"
                      className="size-5"
                      checked={on}
                      onChange={() => setSelected((cur) => (cur.includes(row.id) ? cur.filter((id) => id !== row.id) : [...cur, row.id]))}
                      aria-label={`בחירת פקע ${row.jobNo}`}
                    />
                  </td>
                  {/* מספרים וקודים לא נשברים באמצע (SO-7830) — התיאור והלקוח נשברים לשורות */}
                  <td className="whitespace-nowrap px-2 py-1 font-semibold">
                    {row.jobNo}
                  </td>
                  {hasOrderCode ? <td className="whitespace-nowrap px-2 py-1 font-semibold">{row.orderCode || "—"}</td> : null}
                  <td className="whitespace-nowrap px-2 py-1">{row.itemCode}{row.repeat ? <span className="mr-1 rounded-full bg-setup px-1.5 text-xs font-semibold">חוזר</span> : null}</td>
                  <td className="px-2 py-1">
                    {row.description}
                    {/* שורה בלי מחיר (CTO 24.11): לאדמיניסטרציה, שמשלימה מחיר בחלון ההזמנה */}
                    {canChangeOrder && priceMissing({ itemCode: row.itemCode, unitPrice: row.spec.unitPrice, aux: Boolean(row.aux), cancelled: false }) ? <PriceMissingChip className="ms-1" /> : null}
                  </td>
                  <td className="px-2 py-1">
                    {/* "פרטים" של השורה בלבד (orders.lot). details הוא תקציר כל ההזמנה, לא פרט של השורה (בעלים 22.11) */}
                    <LotTag lot={row.lot} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1">{row.stockBuild ? <SupermarketBadge /> : row.orderNo}</td>
                  <td className="px-2 py-1">{row.customer}</td>
                  <td className="px-2 py-1">{heNum(row.qtyOrdered)}</td>
                  <td className="whitespace-nowrap px-2 py-1">{dueLabel(row.dueDate, row.dueWaiting)}</td>
                  <td className="whitespace-nowrap px-2 py-1">{row.openedAt ? heDate(row.openedAt) : "—"}</td>
                  <td className="px-2 py-1">
                    <select
                      className="h-10 rounded-md border border-line bg-card px-2"
                      value={edit.jobType}
                      onChange={(e) => patch(row.id, row, { jobType: e.target.value })}
                    >
                      {JOB_TYPES.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </td>
                  {combOpen && !single ? (
                    <td className="px-2 py-1">
                      <input
                        className="h-10 w-20 rounded-md border border-line bg-card px-2"
                        inputMode="numeric"
                        value={edit.ups}
                        onChange={(e) => patch(row.id, row, { ups: Number(e.target.value) })}
                      />
                    </td>
                  ) : null}
                </tr>
                </Fragment>
              );
            })}
          </tbody>
        </DataTable>
        ) : (
          <p className="min-h-dvh text-sm text-muted">טוען…</p>
        )}
        {loaded && visible.length === 0 && !error ? (
          rows.length ? (
            <p className="text-sm text-muted">
              אין שורות לחיפוש הזה.{" "}
              <button type="button" className="font-semibold text-action-ink underline" onClick={() => setQ("")}>
                הצגת כל {rows.length} השורות שממתינות
              </button>
            </p>
          ) : (
            <p className="text-sm text-muted">אין הזמנות שממתינות לפתיחה. הזמנה חדשה נפתחת באזור הניהול.</p>
          )
        ) : null}
        {cancelled.length ? (
          <details className="rounded-lg border border-line px-3 py-2 text-sm" open={cancelledOpen} onToggle={(e) => setCancelledOpen(e.currentTarget.open)} role="group" aria-label="בוטלו לאחרונה">
            <summary className="cursor-pointer font-semibold">בוטלו לאחרונה ({cancelled.length})</summary>
            <ul className="mt-2 grid gap-2">
              {cancelled.map((line) => (
                <li key={line.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 first:border-0 first:pt-0">
                  <span className="min-w-0">
                    <b>{line.jobNo}</b> · {[line.itemCode, line.description].filter(Boolean).join(" ")} · {heNum(line.qty)} · {line.customer}
                    {line.orderCode ? <> · הזמנה <bdi dir="ltr">{line.orderCode}</bdi></> : null}
                    <span className="block text-xs text-muted">
                      {heDate(line.at)}
                      {line.reason ? ` — ${line.reason}` : ""}
                    </span>
                  </span>
                  <button type="button" disabled={busy} className="rounded-md border border-line px-2 py-1 text-xs font-semibold hover:bg-paper disabled:opacity-50" aria-label={`החזרת פקע ${line.jobNo} למסך הפתיחה`} onClick={() => void restoreLine(line.id)}>
                    החזרה למסך הפתיחה
                  </button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
      {changing ? <OrderChangeWindow orderCode={changing} onClose={() => setChanging("")} onChanged={() => void reload(true)} /> : null}
      {bulkAsk ? (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <section className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4" role="dialog" aria-label="שחרור מרוכז">
            <h2 className="text-lg font-bold">להעביר {selected.length} פקעות לשחרור?</h2>
            <p className="rounded-lg bg-setup/40 p-2 text-sm font-semibold">{bulkAsk.label}</p>
            <ul className="max-h-60 overflow-auto text-sm">
              {rows
                .filter((row) => selected.includes(row.id))
                .map((row) => (
                  <li key={row.id}>
                    <b>{row.jobNo}</b> · {row.description || row.itemCode} · {heNum(editOf(row).qty)}
                  </li>
                ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy} onClick={() => void advanceAll(bulkAsk)}>
                כן, להעביר את כולן
              </BarButton>
              <BarButton tone="ghost" onClick={() => setBulkAsk(null)}>
                חזרה
              </BarButton>
            </div>
          </section>
        </div>
      ) : null}
      {cancelAsk ? (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <section className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4" role="dialog" aria-label="ביטול שורות בהזמנה">
            <h2 className="text-lg font-bold">{cancelAsk.jobs.length === 1 ? `ביטול פקע ${cancelAsk.jobs[0]}` : `ביטול ${cancelAsk.jobs.length} פקעות`}</h2>
            <p className="text-sm text-muted">הפקע יורדת ממסך הפתיחה, והשורה שלה בהזמנה מסומנת "בוטלה" עם הסיבה. שאר השורות בהזמנה לא משתנות, ואפשר להחזיר אותה מ"בוטלו לאחרונה" שבתחתית המסך.</p>
            {canChangeOrder && orderOfMarked ? (
              <div className="grid gap-1 rounded-lg bg-paper p-2 text-sm">
                <span>רק לתקן פרטים, כמות או שורה נוספת? לא צריך לבטל:</span>
                <BarButton
                  tone="ghost"
                  onClick={() => {
                    setCancelAsk(null);
                    setChanging(orderOfMarked);
                  }}
                >
                  שינוי הזמנה במקום ביטול
                </BarButton>
              </div>
            ) : null}
            <label className="grid gap-1 text-sm">
              סיבה
              <input autoFocus className="h-11 rounded-lg border border-line bg-card px-2" value={cancelAsk.reason} onChange={(e) => setCancelAsk((cur) => (cur ? { ...cur, reason: e.target.value } : cur))} onKeyDown={(e) => e.key === "Enter" && void confirmCancel()} aria-label="סיבת הביטול" placeholder="למשל: נפתחה פעמיים / הלקוח ביטל" />
            </label>
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy || !cancelAsk.reason.trim()} onClick={() => void confirmCancel()}>
                ביטול הפקע
              </BarButton>
              <BarButton tone="ghost" onClick={() => setCancelAsk(null)}>
                חזרה
              </BarButton>
            </div>
          </section>
        </div>
      ) : null}
      {picker === "quote" ? (
        <div className="fixed inset-0 z-40 overflow-auto bg-ink/40 p-4">
          <section className="mx-auto mt-6 w-full max-w-xl rounded-xl border border-line bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">העתק מהצעה</h2>
                <p className="mt-1 text-sm text-muted">
                  ההצעה ממלאת חומר, גיליון, צבעים ותהליך.{combOpen ? " ההצעה עצמה לא משתנה." : " ההזמנה נשארת מקושרת להצעה."}
                </p>
              </div>
              <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => setPicker("")}>
                סגור
              </button>
            </div>
            <input
              autoFocus
              value={quoteQuery}
              onChange={(e) => setQuoteQuery(e.target.value)}
              placeholder="מספר הצעה, לקוח, מק״ט או תיאור"
              className="mt-3 h-12 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:border-action"
            />
            <p className="mt-2 text-xs text-muted">{shownQuotes.length === 0 ? "אין התאמה" : `${shownQuotes.length} הצעות`}</p>
            <ul className="mt-2 grid max-h-96 gap-1 overflow-auto">
              {shownQuotes.map((hit) => (
                <li key={hit.id}>
                  <button type="button" className="w-full rounded-lg border border-line px-3 py-2 text-right text-sm hover:bg-paper" onClick={() => chooseQuote(hit)}>
                    <span className="font-semibold">{hit.quoteNo}</span> · {hit.customer} · {hit.itemCode || "בלי מק״ט"} · {hit.description}
                    <span className="mt-1 block text-muted">
                      {STEPS.filter((step) => hit.input.steps[step.id] && step.centerId).map((step) => step.label).join(" · ") || "בלי תהליך"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
      {picker === "wo" ? (
        <div className="fixed inset-0 z-40 overflow-auto bg-ink/40 p-4">
          <section className="mx-auto mt-6 w-full max-w-xl rounded-xl border border-line bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">העתק מפקע</h2>
                <p className="mt-1 text-sm text-muted">
                  הקלידו פרט על הפקע המקשרת: מספר, לקוח, מק״ט, הזמנה, תיאור, פרטים או DOT. הרשימה מצטמצמת, ואז בוחרים.
                </p>
              </div>
              <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => setPicker("")}>
                סגור
              </button>
            </div>
            <input
              autoFocus
              value={jobQuery}
              onChange={(e) => setJobQuery(e.target.value)}
              placeholder="פרט על הפקע"
              className="mt-3 h-12 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:border-action"
            />
            {jobBasis ? (
              <p className="mt-2 text-sm font-semibold">
                {jobBasis}
                {jobHits.length ? <span className="font-normal text-muted"> · {jobHits.length} פקעות · הקלדה מחפשת בכל הפקעות</span> : null}
              </p>
            ) : (
              <p className="mt-2 text-xs text-muted">{jobHits.length === 0 ? "אין התאמה" : `${jobHits.length} פקעות`}</p>
            )}
            <ul className="mt-2 grid max-h-96 gap-1 overflow-auto">
              {jobHits.map((hit) => (
                <li key={hit.woId}>
                  <button
                    type="button"
                    className="w-full rounded-lg border border-line px-3 py-2 text-right text-sm hover:bg-paper"
                    onClick={() => chooseJob(hit)}
                  >
                    <span className="font-semibold">
                      {hit.combo ? "קומבינציה" : "פקע"} {hit.jobNo}
                    </span>
                    {hit.basis && hit.basis !== "other" ? (
                      <span className="ms-2 rounded-full bg-action-tint px-2 py-0.5 text-xs font-semibold text-action-ink">{hit.why || BASIS_LABEL[hit.basis]}</span>
                    ) : null}
                    {hit.combCode ? ` · ${hit.combCode}` : ""}
                    {hit.orderNo ? ` · ${hit.orderNo}` : ""} · {hit.customer}
                    <span className="mt-1 block text-muted">
                      {hit.itemCode} · {hit.description}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-x-3 text-xs">
                      <span>אספקה {hit.dueDate ? heDate(hit.dueDate) : "—"}</span>
                      <span>{dotText(hit.dot || "—")}</span>
                      {hit.lot ? <span>פרטים: {hit.lot}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
      {childAsk ? <ChildAskDialog ask={childAsk} busy={busy} onCancel={() => setChildAsk(null)} onConfirm={(choice) => childAsk.go(choice)} /> : null}
    </Shell>
  );
}

/** עמודות שאפשר למיין לפיהן במסך פתיחת הפקע */
type SortKey = "jobNo" | "orderCode" | "itemCode" | "description" | "details" | "orderNo" | "customer" | "qtyOrdered" | "dueDate" | "openedAt" | "jobType";

function sortValue(row: OrderRow, key: SortKey): string | number {
  if (key === "qtyOrdered") return row.qtyOrdered;
  if (key === "details") return row.lot;
  if (key === "openedAt") return row.openedAt ?? "";
  // ממתין ללא תאריך — אחרי כל התאריכים
  if (key === "dueDate") return row.dueWaiting ? "9999-12-31" : row.dueDate;
  return String(row[key] ?? "");
}

function SortTh({ label, k, sort, onSort }: { label: string; k: SortKey; sort: { key: SortKey; dir: 1 | -1 } | null; onSort: (key: SortKey) => void }) {
  const on = sort?.key === k;
  return (
    <th className="px-2 py-2 text-right" aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button type="button" className={`inline-flex items-center gap-1 font-semibold ${on ? "text-title" : ""}`} onClick={() => onSort(k)}>
        {label}
        <span aria-hidden className="text-xs">{on ? (sort.dir === 1 ? "▲" : "▼") : "↕"}</span>
      </button>
    </th>
  );
}

/** סופרמרקט (0304): ייצור למלאי בלי מספר הזמנה — במקום מספר ההזמנה */
function SupermarketBadge() {
  const { t } = useT();
  return <span className="rounded-full bg-setup px-2 py-0.5 text-xs font-semibold text-ink">{t("badge.supermarket")}</span>;
}
