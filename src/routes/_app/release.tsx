import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { SlotPlanPanel } from "@/components/slot-plan-panel";
import { LotTag } from "@/components/lot-tag";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { BarButton, DataTable, Note, Shell, useProfile } from "@/components/mes-ui";
import { OrderFileButton } from "@/components/order-file-button";
import { moduleActive } from "@/lib/platform/module-registry";
import { SheetPlanner } from "@/components/sheet-planner";
import { ChildAskDialog, type ChildAsk } from "@/components/child-ask";
import { OrderStrip, StepNumberDialog, type StepAsk } from "@/components/route-order";
import { insertAt as insertStep, moveTo as moveStep, removeAt as removeStep } from "@/lib/mes/rules/route-order";
import { DueDateDialog, DueText } from "@/components/due-date-dialog";
import { releaseIssues, type ReleaseIssue } from "@/lib/mes/rules/release-issues";
import { applySharedProcess, applySlotPlan, comboCopyQuestions, gilionMates, leaveCombo, removeDraft, renameCombo, type RemoveMode, listRelease, releaseOneUnit, releaseWork, saveReleaseLine, searchCopyJobs, type GilionMate, type ReleaseLine, type RepeatSource } from "@/lib/mes/api";
import { CENTERS, centerName, endAtShip, heNum } from "@/lib/mes/catalog";
import { listQuotes, type QuoteCard } from "@/lib/mes/quote-api";
import { STEPS } from "@/lib/mes/quote";
import { comboForUnits, placesForCut, qtyForPerSheet, releaseUnits, oneItem, type ComboPart } from "@/lib/mes/rules/release-qty";
import { autoSlot } from "@/lib/mes/rules/slot-plan";
import { firstFloorCenter } from "@/lib/mes/api/info-steps";
import { safeSession } from "@/lib/safe-storage";
import { useT } from "@/lib/i18n";
import { gilionFullText } from "@/lib/mes/rules/release-gilion";

export const Route = createFileRoute("/_app/release")({
  // wo: הפקע שהגיעה ממסך הפתיחה (קידום / העתקה) — מסומנת ומוצגת
  validateSearch: (search: Record<string, unknown>): { wo?: string } => (typeof search.wo === "string" && search.wo ? { wo: search.wo } : {}),
  component: ReleasePage,
});

/** valid: היחידות במבלט האחרונות שהיו תקינות; hint: הסבר כשהערך שהוקלד לא תואם להרכב הגיליון */
/** perSheet = מקומות של הפקעות בגיליון (יחידות × חיתוך, בלי ריקים); cut = חיתוך */
type Draft = { qty: string; perSheet: string; cut?: string; valid?: string; hint?: string };

/** יוצאים מכאן למסך התהליך / המאפיינים: הסימון מחכה לחזרה (אישור, חזרה, גם של הדפדפן). נקרא פעם אחת */
const PICKED_KEY = "gf-release-picked";
function keepPicked(ids: string[]) {
  try {
    safeSession.setItem(PICKED_KEY, JSON.stringify(ids));
  } catch {
    // אחסון חסום — פשוט בלי לזכור
  }
}
function takePicked(): string[] {
  try {
    const raw = safeSession.getItem(PICKED_KEY);
    safeSession.removeItem(PICKED_KEY);
    const ids = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** מה ממשיך אחרי התשובה בחלון "לשמור או לא". "" — נשארים במסך */
type SaveNext = "" | "release" | "route" | "traits";
const SAVE_NEXT: Record<SaveNext, string> = { "": "", release: "אחר כך ייפתח אישור השחרור.", route: "אחר כך ייפתח התהליך.", traits: "אחר כך ייפתחו המאפיינים." };

/** שינוי שלא נשמר: מה השתנה בשורה, ולשמור או לא */
function SaveAsk({ row, edit, next, busy, onAnswer, onClose }: { row?: ReleaseLine; edit?: Draft; next: SaveNext; busy: boolean; onAnswer: (keep: boolean) => void; onClose: () => void }) {
  const changes = row && edit
    ? [
        ["כ.בפקע", String(row.qty), edit.qty],
        ["יח׳ במבלט", perSheetText(row), edit.perSheet],
        ["חיתוך", String(row.cut || 1), edit.cut ?? String(row.cut || 1)],
      ].filter(([, was, now]) => was !== now)
    : [];
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label="שינוי שלא נשמר">
      <section className="grid w-full max-w-lg gap-3 rounded-xl border border-line bg-card p-4">
        <h2 className="text-lg font-bold text-title">לשמור את השינוי{row ? ` בפקע ${row.woNo}` : ""}?</h2>
        {changes.length ? (
          <ul className="grid gap-1 text-sm">
            {changes.map(([label, was, now]) => (
              <li key={label} className="flex flex-wrap justify-between gap-2 rounded-md bg-paper px-2 py-1.5">
                <span className="font-semibold text-title">{label}</span>
                <span>
                  {was || "—"} ← <b>{now || "—"}</b>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {next ? <p className="text-sm text-muted">{SAVE_NEXT[next]}</p> : null}
        <div className="flex flex-wrap gap-2">
          <BarButton disabled={busy} onClick={() => onAnswer(true)}>
            כן, לשמור
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={() => onAnswer(false)}>
            לא לשמור
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            חזרה לשורה
          </BarButton>
        </div>
      </section>
    </div>
  );
}

function ReleasePage() {
  const navigate = useNavigate();
  const { t } = useT();
  const { wo: arrived } = Route.useSearch();
  const [rows, setRows] = useState<ReleaseLine[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [dirty, setDirty] = useState(false);
  /** השורה שבה השינוי שלא נשמר */
  const [dirtyRow, setDirtyRow] = useState("");
  /** חלון "לשמור או לא", ומה ממשיך אחריו */
  const [saveAsk, setSaveAsk] = useState<{ next: SaveNext } | null>(null);
  const [resume, setResume] = useState<SaveNext>("");
  /** חלון האישור לפני שחרור לרצפה */
  const [releaseAsk, setReleaseAsk] = useState(false);
  /** הדגשה רגעית של ההערה על שורה (שחרור עם שורה חסומה) */
  const [nudge, setNudge] = useState<{ id: string; at: number } | null>(null);
  const [mates, setMates] = useState<GilionMate[] | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  /** שם הפקע המאוחדת המסומנת: אפשר לשנות אותו גם אחרי האיחוד (בעלים 2.11) */
  const [nameDraft, setNameDraft] = useState("");
  const [busy, setBusy] = useState(false);
  /** חלון המחיקה: בחירה (החזרה לפתיחה / מחיקה מלאה), ואזהרה לפני מחיקה מלאה */
  const [removeAsk, setRemoveAsk] = useState<null | "choose" | "warn">(null);
  const [share, setShare] = useState(false);
  /** "תהליך זהה" מפקע לקומבינציה: בנים שלא זוהו מול המקור — שואלים ממי להעתיק (כמו במסך הפתיחה) */
  const [childAsk, setChildAsk] = useState<(ChildAsk & { go: (choice: Record<string, string>) => void }) | null>(null);
  /** איחוד שכבר שובץ: חלון השיבוץ נפתח שוב רק בלחיצה */
  const [replan, setReplan] = useState("");
  const [planner, setPlanner] = useState(false);
  const [slip, setSlip] = useState<ReleaseLine | null>(null);

  async function load() {
    const res = await listRelease();
    if (!res.ok) setError(res.error);
    else {
      setRows(res.data);
      setDrafts(
        Object.fromEntries(res.data.map((row) => [row.id, { qty: String(row.qty), perSheet: perSheetText(row), cut: String(row.cut || 1) }])),
      );
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const landed = useRef(false);
  const picked = useRef<string[] | null>(null);
  useEffect(() => {
    picked.current ??= takePicked();
    if (!rows.length || !picked.current.length) return;
    const back = picked.current.filter((id) => rows.some((row) => row.id === id));
    picked.current = [];
    if (!back.length) return;
    landed.current = true;
    setSelected(back);
    window.setTimeout(() => document.getElementById(`rel-${back[0]}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  }, [rows]);
  useEffect(() => {
    if (landed.current || !arrived || !rows.some((row) => row.id === arrived)) return;
    landed.current = true;
    setSelected([arrived]);
    window.setTimeout(() => document.getElementById(`rel-${arrived}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  }, [arrived, rows]);

  const one = selected.length === 1 ? rows.find((row) => row.id === selected[0]) ?? null : null;
  /** שני פריטים שעוד לא שובצו: בלי החלטה אמיתית — בלי מסך השיבוץ */
  // שני פריטים, או יותר כשהגיליון האחד יוצא בדיוק (onlyRealPlan; בעלים 15.11, COMB/0050)
  const slotHere = one && one.partCount >= 2 && one.parts?.length === one.partCount && !oneItem(one.parts) && !one.parts.some((p) => p.cancelled) && !one.slotPlanned && !one.noAutoSlot ? autoSlot(one.parts, one.perSheet + one.emptySlots, one.qty) : null;
  const autoKey = one && slotHere?.kind === "apply" && replan !== one.id ? `${one.id}:${slotHere.plan.slotsPerSheet}` : "";
  const autoTried = useRef(new Set<string>());
  /** השיבוץ האוטומטי נכשל: חוזרים למסך השיבוץ, עם הסיבה */
  const [autoFailed, setAutoFailed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    // אחד בכל פעם: סיום של שיבוץ קודם היה פותח את השורה הזו באמצע שלה
    if (!autoKey || dirty || busy || !one || slotHere?.kind !== "apply" || autoTried.current.has(autoKey)) return;
    autoTried.current.add(autoKey);
    const failed = (text: string) => {
      setAutoFailed((cur) => new Set(cur).add(autoKey));
      setError(text);
      // ייתכן שהשרת כבר כתב (התשובה אבדה, או שובץ במסך אחר): מה שמוצג הוא מה שקרה
      return load();
    };
    // השורה נעולה עד שהשיבוץ והטעינה מחדש נגמרים: מה שהוקלד בינתיים היה נמחק
    setBusy(true);
    const { plan, keepsSplit } = slotHere;
    // כמות גיליונות שנקבעה בשורה על אותם מקומות נשארת
    const sheets = keepsSplit && one.qty > plan.totalSheets ? { "1": one.qty } : {};
    void applySlotPlan({ data: { woId: one.id, slots: plan.slotsPerSheet, oneLayout: true, cut: one.cut || 1, extra: {}, sheets, auto: true } })
      .then(async (res) => {
      if (!res.ok) return failed(res.error);
      const made = res.data.plan;
      setError("");
      setInfo(`${one.itemCode} שובץ לבד: ${made.rows.map((r) => `${r.slots} × ${r.label}`).join(" + ")} · ${heNum(made.totalSheets)} גיליונות${made.excess ? ` · עודף ${heNum(made.excess)}` : ""}`);
      await load();
      })
      .catch(() => failed("השיבוץ האוטומטי לא הצליח. משבצים במסך השיבוץ"))
      .finally(() => setBusy(false));
    // slotHere ו־one נגזרים מ־autoKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoKey, dirty, busy]);
  const editOf = (row: ReleaseLine): Draft => drafts[row.id] ?? { qty: String(row.qty), perSheet: perSheetText(row), cut: String(row.cut || 1) };
  /** מה לא בסדר בשורה — מסומן עליה, עם הפעולה שפותרת (rules/release-issues) */
  const issuesOf = (row: ReleaseLine) => releaseIssues(row, editOf(row), dirty && dirtyRow === row.id);
  /** בשורה המסומנת חסר / שגוי בתהליך — "הצג תהליך" הוא הפעולה הנדרשת */
  const routeNeeded = Boolean(one && !dirty && issuesOf(one).some((i) => i.action === "route"));
  /** למה שדות הכמות / יח׳ במבלט / חיתוך בשורה נעולים (ריק = פתוחים) */
  function lockWhy(on: boolean): string {
    if (on && selected.length === 1) return "";
    if (!on && selected.length === 0) return "לחיצה מסמנת את השורה ופותחת אותה לעריכה";
    if (!on) return "מסומנת שורה אחרת. כמות, יח׳ במבלט וחיתוך משנים לשורה אחת בכל פעם — מסירים את הסימון מהשורות האחרות";
    return "מסומנות כמה שורות. כדי לשנות כמות, יח׳ במבלט או חיתוך — משאירים מסומנת רק את השורה הזו";
  }
  /** לחיצה על שדה נעול: אין שורה מסומנת — השורה מסומנת ונפתחת; אחרת — ההסבר */
  /** יש שינוי שלא נשמר: הפעולה לא רצה, ונפתח חלון לשמור או לא (בעלים 5.11: "הקפץ הודעה האם לשמור או לא"). next — מה ממשיך אחרי התשובה */
  function blockIfDirty(next: SaveNext = ""): boolean {
    if (!dirty) return false;
    setSaveAsk({ next });
    window.setTimeout(() => document.getElementById(`rel-${dirtyRow}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 30);
    return true;
  }
  /** "לא לשמור": השורה חוזרת למה שנשמר */
  function discardEdit() {
    const row = rows.find((r) => r.id === dirtyRow);
    if (row) setDrafts((cur) => ({ ...cur, [row.id]: { qty: String(row.qty), perSheet: perSheetText(row), cut: String(row.cut || 1) } }));
    setDirty(false);
    setDirtyRow("");
    setNudge(null);
    setError("");
  }
  async function answerSaveAsk(keep: boolean) {
    const next = saveAsk?.next ?? "";
    setSaveAsk(null);
    if (keep && !(await save())) return;
    if (!keep) discardEdit();
    setResume(next);
  }
  function pointAt(id: string, text: string) {
    setError(text);
    setNudge({ id, at: Date.now() });
    window.setTimeout(() => document.getElementById(`rel-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 30);
  }

  /** שדה שנעול כי חסרה תחנה בתהליך: השורה מסומנת (אם אין אחרת), וההסבר מוצג */
  function explainStation(id: string, why: string) {
    if (blockIfDirty()) return;
    if (selected.length === 0) setSelected([id]);
    setError("");
    setInfo(why);
  }

  function pickOnly(id: string) {
    if (blockIfDirty()) return;
    const why = lockWhy(selected.includes(id));
    if (selected.length === 0) {
      setSelected([id]);
      setInfo("");
      return;
    }
    setInfo(why);
  }

  function patch(id: string, field: keyof Draft, value: string, row: ReleaseLine) {
    setDirty(true);
    setDirtyRow(id);
    setDrafts((cur) => {
      const prev = cur[id] ?? { qty: String(row.qty), perSheet: perSheetText(row), cut: String(row.cut || 1) };
      const next = { ...prev, [field]: value };
      if (field === "cut") {
        // חיתוך: המבלט נשאר מספר שלם — מקומות שלא מתחלקים בחיתוך החדש הם מבלט × חיתוך (3 במבלט × 2 = 6), והגיליונות מחושבים מחדש
        const before = Math.max(1, Number(prev.cut) || 1);
        const after = Math.max(1, Number(value) || 1);
        const places = (Number(prev.perSheet) || 1) + row.emptySlots;
        const now = placesForCut(places, after, before);
        if (now !== places) {
          next.perSheet = String(now - row.emptySlots);
          if (row.parts.length > 0) {
            const r = comboForUnits(row.parts, now - row.emptySlots, 0);
            if (r.ok) next.qty = String(r.sheets);
          } else if (row.sheetUps === 0) next.qty = String(qtyForPerSheet(row, next.perSheet, prev.qty));
        }
      } else if (field === "perSheet" && row.parts.length > 0) {
        // פקע מאוחדת: לפי הרכב הגיליון (sheet-plan). ערך לא תואם נשאר בשדה עד שיוצאים ממנו, ואז חוזר לאחרון התקין
        const r = comboForUnits(row.parts, Number(value), 0);
        if (r.ok) {
          next.qty = String(r.sheets);
          next.valid = value;
          next.hint = "";
        } else {
          next.valid = prev.valid ?? prev.perSheet;
          next.hint = r.error;
        }
      } else if (field === "perSheet" && row.sheetUps === 0) {
        next.qty = String(qtyForPerSheet(row, value, prev.qty));
      }
      return { ...cur, [id]: next };
    });
  }

  /** ערך לא תואם ב"יח' בגליון" חוזר לאחרון התקין, עם ההסבר */
  function settlePerSheet(id: string, row: ReleaseLine) {
    setDrafts((cur) => {
      const d = cur[id];
      if (!d?.hint) return cur;
      const valid = d.valid ?? perSheetText(row);
      const r = comboForUnits(row.parts, Number(valid), 0);
      setError(`${d.hint}. חזר ל־${valid}`);
      return { ...cur, [id]: { ...d, perSheet: valid, qty: r.ok ? String(r.sheets) : d.qty, hint: "" } };
    });
  }

  useEffect(() => {
    setNameDraft(one?.description ?? "");
  }, [one?.id, one?.description]);

  async function saveName() {
    if (!one) return;
    setBusy(true);
    const res = await renameCombo({ data: { woId: one.id, name: nameDraft } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(`שם הפקע נשמר: ${res.data.name}`);
    await load();
  }

  async function save(): Promise<boolean> {
    if (!one) return false;
    const edit = drafts[one.id];
    if (edit?.hint) {
      setError(edit.hint);
      return false;
    }
    setBusy(true);
    const res = await saveReleaseLine({
      data: { woId: one.id, qty: Number(edit?.qty), perSheet: Number(edit?.perSheet), cut: Number(edit?.cut ?? one.cut ?? 1) },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return false;
    }
    setDirty(false);
    setDirtyRow("");
    setNudge(null);
    setError("");
    setInfo("הכמות והיחידות במבלט נשמרו");
    await load();
    return true;
  }

  /** הבעלים 15.12 (1003689): בלי שטאנץ — יחידה אחת בגיליון. אותה כמות יחידות, וגם הצד השני של פקע דו צדדית (releaseOneUnit) */
  async function oneUnit(row: ReleaseLine) {
    if (blockIfDirty()) return;
    setBusy(true);
    const res = await releaseOneUnit({ data: { woId: row.id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(t("rel.oneUnit.done", { wos: res.data.woNos.join(", "), units: heNum(res.data.units) }));
    await load();
  }

  /**
   * מחיקת הפקעות המסומנות (רק כאלה שעוד לא דווחו) — שתי בחירות בחלון:
   * החזרה למסך הפתיחה (ברירת המחדל; קומבינציה מתפרקת לשורות), או מחיקה מלאה של ההזמנות — רק אחרי אזהרה ואישור שני.
   */
  async function removeSelected(mode: RemoveMode) {
    setBusy(true);
    setError("");
    const failed: string[] = [];
    const back: string[] = [];
    const toAux: string[] = [];
    const codes: string[] = [];
    for (const id of selected) {
      const res = await removeDraft({ data: { woId: id, mode } });
      if (!res.ok) failed.push(`${rows.find((row) => row.id === id)?.woNo ?? id}: ${res.error}`);
      else {
        back.push(...res.data.rows);
        toAux.push(...res.data.toAux);
        codes.push(res.data.code);
      }
    }
    setBusy(false);
    setRemoveAsk(null);
    setSelected([]);
    if (failed.length) setError(failed.join(" · "));
    else if (mode === "reopen") {
      const combos = codes.filter((c) => c.startsWith("COMB/"));
      setInfo([back.length ? `חזרו למסך הפתיחה: ${back.join(", ")}` : "הטיוטה ירדה", toAux.length ? `עברו לחומר עזר לפי כרטיס הפריט: ${toAux.join(", ")}` : "", combos.length ? `${combos.join(", ")} נשאר בהיסטוריה` : ""].filter(Boolean).join(" · "));
    }
    else setInfo(`נמחקו לגמרי (עם ההזמנות): ${back.join(", ")}`);
    await load();
  }

  /** הוצאת פקע מהאיחוד (בעלים 4.11: איחוד יושב רק במסך הזה): היא חוזרת למסך הפתיחה, השאר נשאר. נשארה אחת: האיחוד מתבטל, ו־COMB נשאר בהיסטוריה */
  async function takeOut(row: ReleaseLine, part: ComboPart) {
    if (blockIfDirty() || !part.orderId) return;
    const where = part.cancelled ? "היא בוטלה בהזמנה, ולכן לא תחזור למסך הפתיחה." : part.archived ? "היא בארכיון, ולכן לא תחזור למסך הפתיחה." : "היא תחזור למסך הפתיחה.";
    if (!window.confirm(`להוציא את פקע ${part.label} מהאיחוד ${row.itemCode}? ${where}${row.partCount <= 2 ? " נשארת רק פקע אחת, אז האיחוד יתבטל." : ""}`)) return;
    setBusy(true);
    setError("");
    const res = await leaveCombo({ data: part.orderId });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    const went = [res.data.back.length ? `חזרו למסך הפתיחה: ${res.data.back.join(", ")}` : "לא חזרה שורה למסך הפתיחה", res.data.toAux.length ? `עברו לחומר עזר לפי כרטיס הפריט: ${res.data.toAux.join(", ")}` : ""].filter(Boolean).join(" · ");
    setInfo(res.data.cancelled ? `פקע ${part.label} יצאה מהאיחוד ${res.data.code}. נשארה פקע אחת, אז האיחוד בוטל. ${went}. ${res.data.code} נשאר בהיסטוריה` : `פקע ${part.label} יצאה מהאיחוד ${res.data.code}. ${went}. השם עכשיו «${res.data.name}»`);
    setMates(null);
    if (res.data.cancelled) setSelected([]);
    await load();
  }

  async function release() {
    // שינוי שלא נשמר — קודם התשובה בחלון; שורה חסומה (בלי תהליך, הרכב לא תואם) — מסומנת עליה
    if (blockIfDirty("release")) return;
    const blocked = rows
      .filter((row) => selected.includes(row.id))
      .map((row) => ({ row, issue: issuesOf(row).find((i) => i.level === "block") }))
      .find((x) => x.issue);
    if (blocked) {
      pointAt(blocked.row.id, `פקע ${blocked.row.woNo}: ${blocked.issue!.text}`);
      return;
    }
    // אישור נוסף לפני שחרור לרצפה
    setReleaseAsk(true);
  }

  // אחרי התשובה בחלון, ברינדור הבא: השורות כבר מעודכנות, והפעולה שנלחצה ממשיכה
  useEffect(() => {
    if (!resume) return;
    setResume("");
    if (resume === "release") void release();
    else if (one) {
      keepPicked(selected);
      void navigate({ to: resume === "route" ? "/route/$woId" : "/traits/$woId", params: { woId: one.id } });
    }
  }, [resume]);

  async function releaseNow() {
    setReleaseAsk(false);
    setBusy(true);
    const res = await releaseWork({ data: selected });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else {
      setInfo(res.data === 1 ? "הפקע שוחררה לרצפה" : `${res.data} פקעות שוחררו לרצפה`);
      setSelected([]);
      await load();
    }
  }

  async function showTogether(id: string) {
    setError("");
    const res = await gilionMates({ data: id });
    if (!res.ok) setError(res.error);
    else if (res.data.length < 2) setInfo("הפקע הזו לא מאוחדת עם פקעות אחרות");
    else setMates(res.data);
  }

  return (
    <Shell
      title="שחרור פקעות לייצור"
      backTo="/floor"
      hint="אחרי פתיחה משנים כאן את הכמות. יחידות במבלט משנות את כמות הייצור. אפשר לסמן כמה פקעות ולתת להן אותו תהליך, בלי לאחד אותן."
      actions={
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
          <BarButton tone="deep" disabled={busy || selected.length === 0} onClick={() => void release()}>
            שחרר
          </BarButton>
          {one && !dirty ? (
            <Link
              to="/route/$woId"
              params={{ woId: one.id }}
              onClick={() => keepPicked(selected)}
              className={`grid h-12 place-items-center rounded-md font-semibold ${routeNeeded ? "bg-action text-title hover:bg-action-deep" : "border border-line bg-card"}`}
            >
              הצג תהליך
            </Link>
          ) : (
            <BarButton tone="ghost" disabled={!one} onClick={() => blockIfDirty("route")}>
              הצג תהליך
            </BarButton>
          )}
          {one && !dirty ? (
            <Link to="/traits/$woId" params={{ woId: one.id }} onClick={() => keepPicked(selected)} className="grid h-12 place-items-center rounded-md border border-line bg-card font-semibold">
              הצג מאפיינים
            </Link>
          ) : (
            <BarButton tone="ghost" disabled={!one} onClick={() => blockIfDirty("traits")}>
              הצג מאפיינים
            </BarButton>
          )}
          {/* שינוי שלא נשמר: שמור בולט (זהב, טקסט כהה), ולידו ההסבר */}
          <BarButton tone={dirty ? "action" : "ghost"} disabled={busy || !one || !dirty} onClick={() => void save()}>
            <span className="grid leading-tight">
              <span>שמור</span>
              {dirty ? <span className="text-xs font-semibold">יש שינוי שלא נשמר</span> : null}
            </span>
          </BarButton>
          <BarButton tone="ghost" disabled={busy || selected.length === 0} onClick={() => setRemoveAsk("choose")}>
            מחיקה
          </BarButton>
          {/* קובץ ההזמנה של הלקוח (הבעלים 16.12): של הפקע המסומנת, גם פקע מאוחדת (ההזמנות של הפריטים שלה) */}
          <OrderFileButton refTo={{ woId: one?.id }} disabled={busy} />
        </div>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error || info} />
        {selected.length > 0 ? (
          <button
            type="button"
            className="h-12 rounded-xl border border-line bg-card px-4 text-right font-semibold"
            onClick={() => setShare(true)}
          >
            תהליך והוראות זהים ל־{selected.length} פקעות
          </button>
        ) : null}
        {selected.length > 1 ? (
          <button
            type="button"
            className="h-12 rounded-xl border-2 border-action/50 bg-card px-4 text-right font-semibold hover:border-action"
            onClick={() => {
              if (blockIfDirty()) return;
              setPlanner(true);
            }}
          >
            תכנון גיליון מאוחד ל־{selected.length} פקעות
            <span className="block text-xs font-normal text-muted">רק לפקעות עם תהליך והוראות זהים. השאלה הראשונה: כמה מקומות בגיליון</span>
          </button>
        ) : null}
        {mates ? <GilionCard mates={mates} onClose={() => setMates(null)} /> : null}
        {one && one.partCount > 1 ? (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="שם הפקע המאוחדת">
            <label className="flex min-w-64 flex-1 items-center gap-2 text-sm font-semibold">
              שם הפקע
              <input className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 font-normal" value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} aria-label="שם הפקע" />
            </label>
            <BarButton tone="ghost" disabled={busy || nameDraft.trim() === one.description} onClick={() => void saveName()}>
              שמירת השם
            </BarButton>
          </div>
        ) : null}
        {one && one.partCount > 1 && one.parts?.length ? (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="הפקעות באיחוד">
            {one.parts.map((part) => (
              <span key={part.orderId || part.label} className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-line bg-card px-2 py-1">
                <span className="font-semibold">{part.label}</span>
                <span className="text-muted">
                  <bdi>{part.item}</bdi> · {heNum(part.ordered)}
                  {part.details ? <> · <bdi title={part.details}>{part.details.length > 42 ? `${part.details.slice(0, 42)}…` : part.details}</bdi></> : null}
                </span>
                {part.cancelled ? <span className="rounded bg-hold px-1.5 text-xs font-semibold">בוטלה בהזמנה</span> : null}
                {one.legacy ? null : (
                  <button type="button" className="font-semibold text-action-ink hover:underline disabled:opacity-50" disabled={busy || !part.orderId} onClick={() => void takeOut(one, part)} aria-label={`הוצאת פקע ${part.label} מהאיחוד`}>
                    הוצאה מהאיחוד
                  </button>
                )}
              </span>
            ))}
          </div>
        ) : null}
        {one && one.partCount > 1 && one.parts?.length && replan !== one.id && (one.slotPlanned || slotHere?.kind === "nothing" || (slotHere?.kind === "apply" && !autoFailed.has(autoKey))) ? (
          <button type="button" className="h-11 justify-self-start rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:border-action" onClick={() => setReplan(one.id)}>
            {slotHere?.kind === "nothing" ? `${one.itemCode} · שיבוץ לפי מקומות` : `${one.itemCode} שובץ לפי מקומות · שיבוץ מחדש`}
          </button>
        ) : one && one.partCount > 1 && one.parts?.length && !oneItem(one.parts) ? (
          <SlotPlanPanel
            key={`${one.id}:${one.parts.map((p) => p.orderId).join()}`}
            woId={one.id}
            code={one.itemCode}
            parts={one.parts}
            slots={one.perSheet + one.emptySlots}
            cut={one.cut}
            onError={setError}
            onDone={(text) => {
              setError("");
              setInfo(text);
              setReplan("");
              setSelected([]);
              void load();
            }}
          />
        ) : null}
        <DataTable fit>
          <thead>
            <tr className="bg-paper text-muted">
              <th className="w-px px-2 py-2 text-right">בחר</th>
              <th className="w-24 px-2 py-2 text-right">פקע</th>
              <th className="px-2 py-2 text-right">מקט</th>
              <th className="px-2 py-2 text-right">תיאור</th>
              <th className="px-2 py-2 text-right">פרטים</th>
              <th className="px-2 py-2 text-right">כ.בפקע</th>
              <th className="px-2 py-2 text-right">יח.בגיליון</th>
              <th className="px-2 py-2 text-right">חיתוך</th>
              <th className="px-2 py-2 text-right">כמות לייצור</th>
              <th className="px-2 py-2 text-right">כ.מוזמנת</th>
              <th className="px-2 py-2 text-right">לקוח</th>
              <th className="px-2 py-2 text-right">הזמנה</th>
              <th className="px-2 py-2 text-right">נדרש</th>
              <th className="px-2 py-2 text-right">סוג</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const on = selected.includes(row.id);
              const edit = editOf(row);
              const issues = issuesOf(row);
              const unsaved = issues.some((i) => i.kind === "unsaved");
              const nudged = nudge?.id === row.id;
              /** שדות הכמות בשורה עם שינוי שלא נשמר — רקע צהוב */
              const pending = unsaved ? "bg-action-tint" : "";
              /** בעיות שמוצגות בפס מתחת לשורה — לא שינוי שלא נשמר (הוא רק הדגשה עדינה של השדות ו"שמור" למטה) */
              const stripIssues = issues.filter((i) => i.kind !== "unsaved");
              // יח׳ במבלט נפתח רק כשבתהליך יש שטאנץ (שם הגיליון מתפצל ליחידות); חיתוך — רק כשיש חיתוך גיליוטינה
              const dieWhy = row.centers.includes("die") ? "" : row.hasRoute ? "יח׳ במבלט נפתח אחרי שמוסיפים שטאנץ לתהליך (הצג תהליך)" : "יח׳ במבלט נפתח אחרי שבוחרים תהליך שכולל שטאנץ (הצג תהליך)";
              const cutWhy = row.centers.includes("cut") ? "" : row.hasRoute ? "חיתוך נפתח אחרי שמוסיפים חיתוך גיליוטינה לתהליך (הצג תהליך)" : "חיתוך נפתח אחרי שבוחרים תהליך שכולל חיתוך גיליוטינה (הצג תהליך)";
              return (
                <Fragment key={row.id}>
                <tr id={`rel-${row.id}`} className={`align-middle ${on ? "bg-action/10" : "even:bg-paper"}`} data-issues={issues.map((i) => i.kind).join(" ") || undefined}>
                  <td className="px-2 py-1">
                    <input
                      type="checkbox"
                      className="size-5"
                      checked={on}
                      aria-label={`בחירת פקע ${row.woNo}`}
                      onChange={() => {
                        if (blockIfDirty()) return;
                        setSelected((cur) => (cur.includes(row.id) ? cur.filter((id) => id !== row.id) : [...cur, row.id]));
                        setInfo("");
                      }}
                    />
                  </td>
                  <td className="w-24 px-2 py-1">
                    {/* פקע מאוחדת (245141+245142+…): המספר הראשון ו"+עוד"; המספר המלא בריחוף ובחלון "תהליך זהה" */}
                    <button type="button" className="block max-w-24 truncate text-right font-semibold text-action-ink" title={row.woNo} onClick={() => void showTogether(row.id)}>
                      {row.woNo.includes("+") ? row.woNo.split("+")[0] : row.woNo}
                    </button>
                    {row.woNo.includes("+") ? <span className="block text-xs text-muted">+{heNum(row.woNo.split("+").length - 1)} פקעות</span> : null}
                    {/* בעיות בשורה — תווית קצרה; הפירוט והפעולה בפס שמתחת לשורה */}
                    {issues
                      .filter((i) => i.kind !== "unsaved" && (i.level === "block" || i.kind === "cutNoStation" || i.kind === "sheetsNoDie"))
                      .map((i) => (
                        <span key={i.kind} className={`mt-0.5 block w-fit rounded px-1.5 text-xs font-semibold ${i.kind === "unsaved" ? "bg-setup text-title" : "bg-late text-late-ink"}`}>
                          {ISSUE_SHORT[i.kind]}
                        </span>
                      ))}
                  </td>
                  <td className="max-w-28 break-words px-2 py-1">{row.itemCode}</td>
                  <td className="max-w-56 px-2 py-1">
                    <Clip text={row.description} />
                  </td>
                  <td className="max-w-56 px-2 py-1 text-muted">
                    <LotTag lot={row.lot} job={row} />
                  </td>
                  <td className={`px-2 py-1 ${pending}`}>
                    <Unlock why={lockWhy(on)} onUnlock={() => pickOnly(row.id)}>
                      {/* ▴▾ בקפיצות של 50 גיליונות; אפשר גם להקליד */}
                      <Stepper
                        value={edit.qty}
                        step={QTY_STEP}
                        label="כ.בפקע"
                        inputLabel={`כ.בפקע ${row.woNo}`}
                        width="w-28"
                        disabled={busy || !on || selected.length !== 1}
                        onChange={(value) => patch(row.id, "qty", value, row)}
                      />
                    </Unlock>
                    {unsaved ? <span className="mt-0.5 block text-xs font-semibold text-action-ink">לא נשמר</span> : null}
                  </td>
                  <td className={`px-2 py-1 ${pending}`}>
                    {/* יח׳ על הגיליון המודפס = (מקומות הפקעות + ריקים) ÷ חיתוך. 20 × חיתוך 2 = 40 מקומות */}
                    <Unlock why={dieWhy || lockWhy(on)} onUnlock={() => (dieWhy ? explainStation(row.id, dieWhy) : pickOnly(row.id))}>
                    <Stepper
                      value={edit.perSheet === "" ? "" : String(Math.max(1, Math.round((Number(edit.perSheet) + row.emptySlots) / Math.max(1, Number(edit.cut) || 1))))}
                      step={comboStep(row, Math.max(1, Number(edit.cut) || 1))}
                      inputLabel={`יח׳ במבלט ${row.woNo}`}
                      disabled={busy || Boolean(dieWhy) || !on || selected.length !== 1}
                      onChange={(value) => patch(row.id, "perSheet", value === "" ? "" : String(Number(value) * Math.max(1, Number(edit.cut) || 1) - row.emptySlots), row)}
                      onBlur={() => settlePerSheet(row.id, row)}
                    />
                    </Unlock>
                    {edit.hint ? <p className="mt-1 max-w-40 text-xs text-hold-ink">{edit.hint}</p> : null}
                  </td>
                  <td className={`px-2 py-1 ${pending}`}>
                    <Unlock why={cutWhy || lockWhy(on)} onUnlock={() => (cutWhy ? explainStation(row.id, cutWhy) : pickOnly(row.id))}>
                    <Stepper
                      value={edit.cut ?? "1"}
                      step={1}
                      label="חיתוך"
                      width="w-16"
                      disabled={busy || Boolean(cutWhy) || !on || selected.length !== 1}
                      onChange={(value) => {
                        // החיתוך לא משנה את המקומות ואת הכמויות — רק כמה יחידות על הגיליון המודפס (40 מקומות, חיתוך 2 = 20 יח׳)
                        patch(row.id, "cut", value === "" ? "" : String(Math.max(1, Math.floor(Number(value) || 1))), row);
                      }}
                    />
                    </Unlock>
                  </td>
                  <td className="px-2 py-1 font-semibold">
                    {/* ביחידות: כ.בפקע (גיליונות) × יח׳ במבלט × חיתוך */}
                    {edit.perSheet === "" ? "—" : heNum(releaseUnits(row, edit.perSheet, edit.qty))}
                    <span className="ms-1 text-xs font-normal text-muted">יחידות</span>
                    {/* הפירוט (הרכב, עודף לכל פקע, מקומות) — רק כשהפקע מסומנת */}
                    {on && (Number(edit.cut) > 1 || row.emptySlots) ? (
                      <span className="block text-xs font-normal text-muted">
                        {heNum(Number(edit.perSheet) + row.emptySlots)} מקומות{Number(edit.cut) > 1 ? ` · חיתוך ×${heNum(Number(edit.cut))}` : ""}{row.emptySlots ? ` · ${heNum(row.emptySlots)} ריק` : ""}
                      </span>
                    ) : null}
                    {on && row.parts.length > 0 ? <ComboGap row={row} perSheet={edit.perSheet} qty={edit.qty} /> : null}
                  </td>
                  <td className={`px-2 py-1 ${row.partCount > 1 ? "rounded-md bg-setup font-bold" : ""}`} title={row.partCount > 1 ? `כמות מאוחדת מ־${row.partCount} פקעות` : undefined}>
                    {heNum(row.qtyOrdered)}
                    {row.partCount > 1 ? <span className="mt-0.5 block text-xs font-semibold">מ־{heNum(row.partCount)} פקעות</span> : null}
                  </td>
                  <td className="max-w-36 px-2 py-1">{row.customer}</td>
                  <td className="max-w-28 break-all px-2 py-1">{row.orderNo}</td>
                  <td className="px-2 py-1">
                    <button
                      type="button"
                      className="rounded-md px-1 text-right underline decoration-dotted underline-offset-4 hover:bg-paper"
                      title="שינוי תאריך אספקה"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSlip(row);
                      }}
                    >
                      <DueText due={row.dueDate} original={row.originalDueDate} waiting={row.dueWaiting} />
                    </button>
                  </td>
                  {/* פקע מאוחדת (COMB): הסוג הוא קומבינציה, גם כשהשדה נשמר "רגיל" */}
                  <td className="px-2 py-1">{row.parts.length > 0 ? (row.jobType === "דו צדדי" ? "קומבינציה · דו צדדי" : "קומבינציה") : row.jobType}</td>
                </tr>
                {stripIssues.length && (on || nudged) ? (
                  <tr>
                    <td colSpan={14} className="px-2 pb-2">
                      <IssueStrip
                        key={nudged ? nudge!.at : 0}
                        woNo={row.woNo}
                        issues={stripIssues}
                        flash={nudged}
                        onSave={one?.id === row.id ? () => void save() : undefined}
                        route={dirty ? undefined : row.id}
                        oneUnit={dirty ? undefined : { sheets: Number(edit.qty) || row.qty, perSheet: Number(edit.perSheet) || row.perSheet, twoSided: row.jobType === "דו צדדי", run: () => void oneUnit(row) }}
                        busy={busy}
                      />
                    </td>
                  </tr>
                ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </DataTable>
        {rows.length === 0 && !error ? (
          <p className="text-sm text-muted">אין פקעות שממתינות לשחרור. פקע חדשה נפתחת במסך הפתיחה ואז מגיעה לכאן.</p>
        ) : null}
      </div>
      {slip ? (
        <DueDateDialog
          target={{ woId: slip.id, label: `פקע ${slip.woNo}`, current: slip.dueDate, original: slip.originalDueDate, waiting: slip.dueWaiting }}
          openCalendar
          onClose={() => setSlip(null)}
          onDone={(text) => {
            setSlip(null);
            setInfo(text);
            void load();
          }}
        />
      ) : null}
      {planner ? (
        <SheetPlanner
          // כמות לייצור ביחידות (גיליונות × יח׳ בגיליון), כמו בעמודה — לא הגיליונות שבשדה (192752+: 1,500 במקום 3,000)
          jobs={rows.filter((row) => selected.includes(row.id)).map((row) => ({ id: row.id, woNo: row.woNo, qty: releaseUnits(row, editOf(row).perSheet, editOf(row).qty), itemCode: row.itemCode, lot: row.lot, dueDate: row.dueDate }))}
          onClose={() => setPlanner(false)}
          onDone={(text) => {
            setPlanner(false);
            setSelected([]);
            setInfo(text);
            void load();
          }}
        />
      ) : null}
      {share ? (
        <SharedProcess
          woIds={selected}
          labels={rows.filter((row) => selected.includes(row.id)).map((row) => row.woNo)}
          busy={busy}
          onClose={() => setShare(false)}
          onApply={async (payload) => {
            const apply = async (childChoice: Record<string, string>) => {
              setBusy(true);
              setError("");
              const res = await applySharedProcess({ data: { ...payload, childChoice } });
              setBusy(false);
              setChildAsk(null);
              if (!res.ok) setError(res.error);
              else {
                setInfo(`התהליך הוחל על ${heNum(res.data.count)} פקעות`);
                setShare(false);
                await load();
              }
            };
            // קומבינציות מבין המסומנות: בנים שלא זוהו מול הבנים במקור — שואלים לפני ההעתקה
            const combos = payload.mode === "job" ? rows.filter((row) => payload.woIds.includes(row.id) && row.sheetUps > 0) : [];
            const unclear: ChildAsk["unclear"] = [];
            let sources: ChildAsk["sources"] = [];
            for (const row of combos) {
              const q = await comboCopyQuestions({ data: { sourceWoId: payload.sourceWoId, parentId: row.id, orderIds: [] } });
              if (q.ok && q.data.unclear.length) {
                unclear.push(...q.data.unclear);
                sources = q.data.sources;
              }
            }
            if (unclear.length) setChildAsk({ unclear, sources, go: (choice) => void apply(choice) });
            else await apply({});
          }}
        />
      ) : null}
      {saveAsk ? <SaveAsk row={rows.find((r) => r.id === dirtyRow)} edit={drafts[dirtyRow]} next={saveAsk.next} busy={busy} onAnswer={(keep) => void answerSaveAsk(keep)} onClose={() => setSaveAsk(null)} /> : null}
      {releaseAsk ? (
        <ReleaseDialog rows={rows.filter((row) => selected.includes(row.id))} busy={busy} onClose={() => setReleaseAsk(false)} onRelease={() => void releaseNow()} />
      ) : null}
      {childAsk ? <ChildAskDialog ask={childAsk} busy={busy} onCancel={() => setChildAsk(null)} onConfirm={(choice) => childAsk.go(choice)} /> : null}
      {removeAsk ? (
        <RemoveDialog
          rows={rows.filter((row) => selected.includes(row.id))}
          stage={removeAsk}
          busy={busy}
          onStage={setRemoveAsk}
          onClose={() => setRemoveAsk(null)}
          onRemove={(mode) => void removeSelected(mode)}
        />
      ) : null}
    </Shell>
  );
}

function GilionCard({ mates, onClose }: { mates: GilionMate[]; onClose: () => void }) {
  const { t } = useT();
  const lead = mates.find((mate) => mate.lead) ?? mates[0];
  const parts = mates.filter((mate) => mate !== lead);
  if (!lead) return null;
  // התיאור המלא גלוי בהמשך כל שורה, בלי תיבה מקופלת (בעלים 14.12.2026) — rules/release-gilion.ts
  const leadFull = gilionFullText(lead);
  return (
    <section className="rounded-xl border border-line bg-card p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{t("rel.gil.title")}</h2>
          <p className="mt-1 text-base font-bold">
            {lead.woNo}
            <span className="ms-2 text-sm font-medium text-muted">
              {t("rel.gil.sheet")} · {lead.itemCode}
            </span>
          </p>
          <p className="text-sm text-muted">
            {lead.customer}
            {lead.orderNo ? ` · ${t("rel.gil.order", { n: lead.orderNo })}` : ""} · {t("rel.gil.sheets", { n: heNum(lead.qty) })}
          </p>
          {leadFull ? (
            <p className="mt-1 whitespace-normal break-words text-sm" title={t("rel.gil.full")}>
              <bdi>{leadFull}</bdi>
            </p>
          ) : null}
          {lead.lot ? <p className="text-sm text-muted">{lead.lot}</p> : null}
        </div>
        <button type="button" className="shrink-0 text-sm font-semibold text-action-ink" onClick={onClose}>
          {t("rel.gil.close")}
        </button>
      </div>
      {parts.length > 0 ? (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {parts.map((part) => {
            const full = gilionFullText(part);
            return (
              <li key={`${part.woNo}-${part.itemCode}`} className="px-3 py-2 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <span className="shrink-0">
                    <span className="font-semibold">{part.woNo}</span>
                    <span className="text-muted"> · {part.itemCode}</span>
                  </span>
                  {/* פרטים, כמו בטבלת השחרור (בעלים 8.11) — שלמים, נשברים לשורה הבאה במקום להיחתך */}
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-muted">
                    <LotTag lot={part.lot} job={part} />
                    {part.details ? <bdi className="whitespace-normal break-words">{part.details}</bdi> : null}
                  </span>
                  <span className="shrink-0 font-semibold">{heNum(part.qty)}</span>
                </div>
                {full ? (
                  <p className="mt-0.5 whitespace-normal break-words text-ink" title={t("rel.gil.full")}>
                    <bdi>{full}</bdi>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

function Clip({ text }: { text: string }) {
  const value = text.trim();
  if (!value) return <>—</>;
  if (value.length <= 42) return <>{value}</>;
  return (
    <details>
      <summary className="cursor-pointer truncate">{value.slice(0, 42)}…</summary>
      <p className="mt-1 max-w-sm whitespace-normal">{value}</p>
    </details>
  );
}

/** קפיצה של החצים ביחידות על הגיליון: בפקע מאוחדת המקומות (יחידות × חיתוך) הם כפולה של ההרכב הבסיסי (3:1 → 4) */
function comboStep(row: ReleaseLine, cut: number): number {
  if (!row.parts.length) return 1;
  // לחלקים עוד אין מקומות (משבצים לסטים) — אין הרכב לקפוץ לפיו
  if (row.parts.every((p) => !(p.ups > 0))) return 1;
  const base = comboForUnits(row.parts, 1).baseTotal;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  return base / gcd(base, Math.max(1, cut));
}

/** יח׳ במבלט בשדה: ריק כשעוד לא נקבעו (פריט אחד באיחוד בלי העתקה) */
function perSheetText(row: ReleaseLine): string {
  if (row.unitsOpen) return "";
  // מבלט שלם (CTO + הבעלים 29.11, COMB/0084 הראה 1.5): מקומות שלא מתחלקים בחיתוך הם מבלט × חיתוך
  const cut = Math.max(1, row.cut || 1);
  return String(placesForCut((row.perSheet || 1) + row.emptySlots, cut) - row.emptySlots);
}

/** פקע מאוחדת: מה ייצא מכל סוג מול מה שהוזמן — עודף או יתרה מסומנים ליד הכמות, לא נחסמים בשקט */
function ComboGap({ row, perSheet, qty }: { row: ReleaseLine; perSheet: string; qty: string }) {
  const r = comboForUnits(row.parts, Number(perSheet), Number(qty) || 0);
  if (!r.ok) return null;
  // פריט אחד: אין הרכב — כמות כוללת ÷ יח׳ במבלט
  if (oneItem(row.parts)) return <span className="mt-0.5 block text-xs font-normal text-muted">{row.parts[0]?.item} · {heNum(row.parts.length)} תאריכים · {heNum(row.qtyOrdered)} יח׳ ÷ {heNum(Number(perSheet))}</span>;
  // ההרכב בלבד — הפער מול ההזמנה (עודף / חסר) מוצג בפס הבעיות שמתחת לשורה
  return (
    <span className="mt-0.5 block text-xs font-normal">
      <span className="text-muted">{row.parts.map((p, i) => `${p.label} ×${r.ups[i]}`).join(" · ")}</span>
    </span>
  );
}

/**
 * שדה שנעול עד שמסמנים את השורה: לחיצה עליו מסמנת את השורה (כשאין שורה אחרת מסומנת), וריחוף / הודעה מסבירים למה הוא כבוי.
 * השדה הכבוי לא מקבל לחיצות (pointer-events) — הן מגיעות לעטיפה.
 */
function Unlock({ why, onUnlock, children }: { why: string; onUnlock: () => void; children: React.ReactNode }) {
  if (!why) return <>{children}</>;
  return (
    <div className="cursor-pointer [&_:disabled]:pointer-events-none" title={why} onClick={onUnlock} data-locked={why}>
      {children}
    </div>
  );
}

function Stepper({
  value,
  disabled,
  onChange,
  step = 1,
  onBlur,
  label = "יחידות במבלט",
  width = "w-24",
  inputLabel,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  step?: number;
  onBlur?: () => void;
  label?: string;
  width?: string;
  /** שם השדה עצמו (לקורא מסך ולבדיקות) */
  inputLabel?: string;
}) {
  function set(next: number) {
    onChange(String(Math.max(step, Math.round(next / step) * step || step)));
  }
  return (
    <div className={`flex h-10 ${width} overflow-hidden rounded-md border border-line bg-card`} dir="ltr">
      <input
        className="w-full bg-transparent px-2 text-center outline-none disabled:opacity-50"
        inputMode="numeric"
        aria-label={inputLabel}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, "") || (step === 1 ? "1" : ""))}
        onBlur={onBlur}
      />
      <div className="flex w-6 shrink-0 flex-col border-s border-line">
        <button type="button" disabled={disabled} className="flex-1 text-[10px] leading-none disabled:opacity-40" onClick={() => set((Number(value) || step) + step)} aria-label={`הגדל ${label}`}>
          ▴
        </button>
        <button type="button" disabled={disabled} className="flex-1 border-t border-line text-[10px] leading-none disabled:opacity-40" onClick={() => set((Number(value) || step) - step)} aria-label={`הקטן ${label}`}>
          ▾
        </button>
      </div>
    </div>
  );
}

function SharedProcess({
  woIds,
  labels,
  busy,
  onClose,
  onApply,
}: {
  woIds: string[];
  labels: string[];
  busy: boolean;
  onClose: () => void;
  onApply: (payload: { woIds: string[]; mode: "new" | "job" | "quote"; sourceWoId: string; sourceQuoteId: string; centers: string[] }) => Promise<void>;
}) {
  const [mode, setMode] = useState<"new" | "job" | "quote">("new");
  // מודול הצעות המחיר כבוי (הבעלים 13.12.2026): אין "מהצעה"
  const quotesOn = moduleActive(useProfile(), "quotes");
  const [centers, setCenters] = useState<string[]>([]);
  /** חלון "הכנס מספר לשינוי תהליך" */
  const [stepAsk, setStepAsk] = useState<StepAsk | null>(null);
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<RepeatSource[]>([]);
  const [quotes, setQuotes] = useState<QuoteCard[]>([]);
  const [sourceWoId, setSourceWoId] = useState("");
  const [sourceQuoteId, setSourceQuoteId] = useState("");

  useEffect(() => {
    if (!quotesOn) return;
    void listQuotes().then((res) => {
      if (res.ok) setQuotes(res.data);
    });
  }, [quotesOn]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void searchCopyJobs({ data: query }).then((res) => {
        if (res.ok) setJobs(res.data);
      });
    }, 200);
    return () => window.clearTimeout(handle);
  }, [query]);

  const shownQuotes = useMemo(() => {
    const q = query.trim();
    if (!q) return quotes;
    return quotes.filter((hit) => [hit.quoteNo, hit.customer, hit.itemCode, hit.description].some((value) => value.includes(q)));
  }, [quotes, query]);

  const route = endAtShip(centers);

  return (
    <div className="fixed inset-0 z-40 overflow-auto bg-ink/40 p-4">
      <section className="mx-auto mt-6 w-full max-w-2xl rounded-xl border border-line bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">תהליך זהה</h2>
            <p className="mt-1 text-sm text-muted">{labels.join(" · ")}. הפקעות נשארות נפרדות.</p>
          </div>
          <button type="button" className="text-sm font-semibold text-action-ink" onClick={onClose}>
            סגור
          </button>
        </div>
        <div className={`mt-3 grid gap-2 ${quotesOn ? "grid-cols-3" : "grid-cols-2"}`}>
          {(
            [
              ["new", "תהליך חדש"],
              ["job", "מפקע"],
              ["quote", "מהצעה"],
            ] as const
          ).filter(([id]) => id !== "quote" || quotesOn).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`h-10 rounded-md border text-sm font-semibold ${mode === id ? "border-header bg-header text-card" : "border-line"}`}
              onClick={() => setMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === "new" ? (
          <div className="mt-3 grid gap-2">
            <p className="text-sm text-muted">סדר — גוררים תחנה למקום אחר, או לוחצים עליה ורושמים מקום:</p>
            <OrderStrip
              route={centers}
              fixed={0}
              locked={false}
              tail={route.slice(centers.length)}
              onMove={(from, pos) => setCenters((cur) => moveStep(cur, from, pos))}
              onAsk={(at) => setStepAsk({ kind: "move", at })}
            />
            {stepAsk ? (
              <StepNumberDialog
                ask={stepAsk}
                route={centers}
                fixed={0}
                onMove={(from, pos) => setCenters((cur) => moveStep(cur, from, pos))}
                onAdd={(id, pos) => setCenters((cur) => insertStep(cur, id, pos))}
                onRemove={(at) => setCenters((cur) => removeStep(cur, at))}
                onClose={() => setStepAsk(null)}
              />
            ) : null}
            <div className="flex flex-wrap gap-2">
              {CENTERS.map((center) => {
                const on = center.id === "ship" || centers.includes(center.id);
                return (
                  <button
                    key={center.id}
                    type="button"
                    disabled={center.id === "ship"}
                    className={`rounded-full px-3 py-1 text-sm ${on ? "bg-header text-card" : "border border-line"}`}
                    onClick={() => setCenters((cur) => (cur.includes(center.id) ? cur.filter((id) => id !== center.id) : [...cur, center.id]))}
                  >
                    {center.name}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="mt-3 grid gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={mode === "job" ? "פרט על הפקע" : "פרט על ההצעה"}
              className="h-12 w-full rounded-lg border border-line bg-card px-3 outline-none focus:border-action"
            />
            <ul className="grid max-h-64 gap-1 overflow-auto">
              {mode === "job"
                ? jobs.map((hit) => (
                    <li key={hit.woId}>
                      <button
                        type="button"
                        className={`w-full rounded-lg border px-3 py-2 text-right text-sm ${sourceWoId === hit.woId ? "border-action bg-action/10" : "border-line"}`}
                        onClick={() => setSourceWoId(hit.woId)}
                      >
                        <span className="font-semibold">פקע {hit.jobNo}</span>
                        {hit.orderNo ? ` · ${hit.orderNo}` : ""} · {hit.customer}
                        <span className="mt-1 block text-muted">{hit.itemCode} · {hit.route.map(centerName).join(" · ") || "בלי ניתוב"}</span>
                      </button>
                    </li>
                  ))
                : shownQuotes.map((hit) => (
                    <li key={hit.id}>
                      <button
                        type="button"
                        className={`w-full rounded-lg border px-3 py-2 text-right text-sm ${sourceQuoteId === hit.id ? "border-action bg-action/10" : "border-line"}`}
                        onClick={() => setSourceQuoteId(hit.id)}
                      >
                        <span className="font-semibold">{hit.quoteNo}</span> · {hit.customer} · {hit.description}
                        <span className="mt-1 block text-muted">
                          {STEPS.filter((step) => hit.input.steps[step.id] && step.centerId).map((step) => step.label).join(" · ") || "בלי תהליך"}
                        </span>
                      </button>
                    </li>
                  ))}
            </ul>
          </div>
        )}
        <div className="mt-4">
          <BarButton
            disabled={busy || (mode === "new" && centers.length === 0) || (mode === "job" && !sourceWoId) || (mode === "quote" && !sourceQuoteId)}
            onClick={() => void onApply({ woIds, mode, sourceWoId, sourceQuoteId, centers })}
          >
            החל על הפקעות
          </BarButton>
        </div>
      </section>
    </div>
  );
}

const COUNT_WORD: Record<number, string> = { 2: "שתי", 3: "שלוש", 4: "ארבע", 5: "חמש", 6: "שש", 7: "שבע", 8: "שמונה", 9: "תשע", 10: "עשר" };

/**
 * מחיקת פקע: שתי בחירות. החזרה למסך הפתיחה — ברירת המחדל (הכפתור הראשי). מחיקה מלאה — לחיצה נפרדת,
 * ואחריה אזהרה עם מספר ההזמנות שיימחקו ואישור שני.
 */
function RemoveDialog({
  rows,
  stage,
  busy,
  onStage,
  onClose,
  onRemove,
}: {
  rows: ReleaseLine[];
  stage: "choose" | "warn";
  busy: boolean;
  onStage: (stage: "choose" | "warn") => void;
  onClose: () => void;
  onRemove: (mode: RemoveMode) => void;
}) {
  const title = rows.length === 1 ? `מחיקת פקע ${rows[0]!.woNo}` : `מחיקת ${rows.length} פקעות`;
  const orders = rows.reduce((n, row) => n + Math.max(1, row.partCount), 0);
  const combos = rows.filter((row) => row.partCount > 1);
  const warning =
    orders === 1
      ? "הפקע וההזמנה יימחקו. לא יהיה אפשר לפתוח אותן שוב ממסך הפתיחה."
      : `${rows.length === 1 ? "הפקע" : "הפקעות"} וההזמנות יימחקו — ${COUNT_WORD[orders] ?? orders} ההזמנות יימחקו. לא יהיה אפשר לפתוח אותן שוב ממסך הפתיחה.`;
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <section className="grid w-full max-w-lg gap-3 rounded-xl border border-line bg-card p-4">
        <h2 className="text-lg font-bold text-title">{title}</h2>
        {stage === "choose" ? (
          <>
            <button
              type="button"
              autoFocus
              disabled={busy}
              onClick={() => onRemove("reopen")}
              className="grid gap-0.5 rounded-xl border-2 border-action bg-action-tint p-3 text-start hover:bg-action/20"
            >
              <span className="font-bold text-title">החזרה למסך הפתיחה</span>
              <span className="text-sm text-ink">
                הטיוטה נמחקת, וההזמנות חוזרות לפתיחה כמו שהיו — בלי תהליך{combos.length ? " ובלי איחוד" : ""}.
                {combos.length
                  ? ` ${combos.map((c) => `${c.itemCode} מתפרק: ${c.parts?.map((p) => p.label).join(", ") || c.woNo} חוזרות כשורות נפרדות`).join(" · ")}; האיחוד נשאר בהיסטוריה.`
                  : ""}
              </span>
            </button>
            <button type="button" disabled={busy} onClick={() => onStage("warn")} className="grid gap-0.5 rounded-xl border border-line p-3 text-start hover:bg-paper">
              <span className="font-bold text-late-ink">מחיקה מלאה…</span>
              <span className="text-sm text-muted">גם ההזמנה עצמה נמחקת, לא רק הטיוטה.</span>
            </button>
            <div className="flex justify-end">
              <BarButton tone="ghost" disabled={busy} onClick={onClose}>
                ביטול
              </BarButton>
            </div>
          </>
        ) : (
          <>
            <p className="rounded-lg bg-late px-3 py-2 font-semibold text-late-ink" role="alert">
              {warning}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => onRemove("delete")} className="h-12 rounded-lg bg-late-ink px-4 font-semibold text-card hover:opacity-90 disabled:opacity-50">
                כן, למחוק לגמרי
              </button>
              {/* גם כאן — הבחירה הבטוחה במקום המחיקה המלאה */}
              <BarButton disabled={busy} onClick={() => onRemove("reopen")}>
                החזרה למסך הפתיחה במקום
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={onClose}>
                ביטול
              </BarButton>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/** קפיצה של ▴▾ בכמות בפקע — 50 גיליונות */
const QTY_STEP = 50;

const ISSUE_SHORT: Record<ReleaseIssue["kind"], string> = {
  unsaved: "לא נשמר",
  noUnits: "יח׳ במבלט לא נקבעו",
  needsSets: "צריך שיבוץ לסטים",
  comboMix: "הרכב לא תואם",
  noRoute: "בלי תהליך",
  cutNoStation: "חיתוך בלי תחנה",
  sheetsNoDie: "בלי שטאנץ",
  notDivisible: "לא מתחלק",
  comboGap: "פער",
};

/**
 * הפס שמתחת לשורה: כל בעיה בשורה, והפעולה שפותרת אותה — שמור / הצג תהליך / תיקון בשורה.
 * flash: נלחץ שחרר / תהליך / מאפיינים לפני שטופלה — הפס מודגש (מוצג שוב עם key חדש).
 */
type OneUnitAsk = { sheets: number; perSheet: number; twoSided: boolean; run: () => void };
function IssueStrip({ woNo, issues, flash, onSave, route, oneUnit, busy }: { woNo: string; issues: ReleaseIssue[]; flash: boolean; onSave?: () => void; route?: string; oneUnit?: OneUnitAsk; busy: boolean }) {
  const { t } = useT();
  const blocking = issues.some((i) => i.level === "block");
  return (
    <div
      role="alert"
      aria-label={`בעיות בפקע ${woNo}`}
      className={`grid gap-1.5 rounded-lg border px-3 py-2 text-sm ${blocking ? "border-late-ink/40 bg-late/60" : "border-risk-ink/30 bg-risk/70"} ${flash ? "ring-2 ring-late-ink" : ""}`}
    >
      {issues.map((i) => (
        <div key={i.kind} className="flex flex-wrap items-center gap-2">
          <span className={`font-semibold ${i.level === "block" ? "text-late-ink" : i.kind === "cutNoStation" || i.kind === "sheetsNoDie" ? "text-late-ink" : "text-risk-ink"}`}>{i.text}</span>
          {i.action === "save" && onSave ? (
            <button type="button" disabled={busy} onClick={onSave} className="h-9 rounded-md bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep">
              שמור
            </button>
          ) : null}
          {i.action === "route" && route ? (
            <Link to="/route/$woId" params={{ woId: route }} onClick={() => keepPicked([route])} className="inline-flex h-9 items-center rounded-md bg-action px-3 text-sm font-semibold text-title hover:bg-action-deep">
              הצג תהליך
            </Link>
          ) : null}
          {i.action === "qty" ? <span className="text-xs text-muted">מתקנים בשורה: כ.בפקע / יח׳ במבלט</span> : null}
          {/* הבעלים 15.12 (1003689): בלי שטאנץ — לשאול אם להפוך ליחידה אחת בגיליון, לצד הוספת שטאנץ בתהליך */}
          {i.offer === "oneUnit" && oneUnit ? (
            <span className="flex w-full flex-wrap items-center gap-2 border-t border-late-ink/20 pt-1.5">
              <span className="font-semibold text-title">
                {t("rel.oneUnit.ask", { units: heNum(oneUnit.sheets * oneUnit.perSheet), sheets: heNum(oneUnit.sheets), per: heNum(oneUnit.perSheet) })}
                {oneUnit.twoSided ? ` ${t("rel.oneUnit.twin")}` : ""}
              </span>
              <button type="button" disabled={busy} onClick={oneUnit.run} className="h-9 rounded-md bg-ink px-3 text-sm font-semibold text-card hover:opacity-90">
                {t("rel.oneUnit.yes")}
              </button>
              {route ? <span className="text-xs text-muted">{t("rel.oneUnit.orDie")}</span> : null}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** "תופיע ראשונה בתחנת הדפסה (נייר מדולג — תחנה אינפורמטיבית)" — לא תחנה שמדלגים עליה */
function firstStation(row: ReleaseLine): string {
  const { center, skipped } = firstFloorCenter(row.centers);
  if (!center) return "לפקע אין תחנה בתהליך שהיא תעצור בה.";
  const skip = skipped.length ? ` (${skipped.map(centerName).join(", ")} — מדולג, תחנה אינפורמטיבית)` : "";
  return `אחרי השחרור הפקע תופיע ראשונה בתחנת ${centerName(center)}${skip}.`;
}

/** אישור לפני שחרור לרצפה: מה משתחרר (פקע, מק״ט, כמות לייצור). ברירת המחדל — ביטול; השחרור בלחיצה נפרדת */
function ReleaseDialog({ rows, busy, onClose, onRelease }: { rows: ReleaseLine[]; busy: boolean; onClose: () => void; onRelease: () => void }) {
  const title = rows.length === 1 ? `לשחרר לרצפה את פקע ${rows[0]!.woNo}?` : `לשחרר לרצפה ${heNum(rows.length)} פקעות?`;
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label="שחרור לרצפה">
      <section className="grid w-full max-w-lg gap-3 rounded-xl border border-line bg-card p-4">
        <h2 className="text-lg font-bold text-title">{title}</h2>
        <ul className="grid max-h-60 gap-1 overflow-auto text-sm">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap justify-between gap-2 rounded-md bg-paper px-2 py-1.5">
              <span className="font-semibold text-title">
                {row.woNo} · {row.itemCode}
              </span>
              <span className="text-muted">
                {row.parts.length > 0 || row.perSheet > 1 ? `${heNum(row.qty)} גיליונות · ` : ""}
                {heNum(releaseUnits(row, String(row.perSheet), String(row.qty)))} יחידות
              </span>
              {rows.length > 1 ? <span className="w-full text-xs text-muted">{firstStation(row)}</span> : null}
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted">
          {rows.length === 1 ? firstStation(rows[0]!) : "כל פקע תופיע ראשונה בתחנה שרשומה לידה."}
        </p>
        <div className="flex flex-wrap gap-2">
          <BarButton tone="deep" disabled={busy} onClick={onRelease}>
            כן, לשחרר לרצפה
          </BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            ביטול
          </BarButton>
        </div>
      </section>
    </div>
  );
}
