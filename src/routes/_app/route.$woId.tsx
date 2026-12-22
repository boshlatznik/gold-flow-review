import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { getWo, saveRoute, type FloorPlan } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { CENTERS, centerName, endAtShip, heNum, type WoDetail } from "@/lib/mes/catalog";
import { sideBRoute, sideOf } from "@/lib/mes/rules/two-sided";
import { notedCenters } from "@/lib/mes/note-ai";
import { activeCutPlace, canRework, CUT_CENTER, cutEffect, cutMarkFrozen, cutPassOf, cutPassOnClick, cutPlacesOf, passes, splitPassOf, SPLIT_CENTER } from "@/lib/mes/rules/rework";
import { routeLock } from "@/lib/mes/rules/route-lock";
import { insertAt as insertStep, moveTo as moveStep, ownPartRoute, removeAt as removeStep, shipLast } from "@/lib/mes/rules/route-order";
import { OrderStrip, STEP_GRID, StepNumberDialog, type StepAsk } from "@/components/route-order";
import { stepUnit, unitJobOf } from "@/lib/mes/rules/qty-unit";

export const Route = createFileRoute("/_app/route/$woId")({
  component: RoutePage,
});

function RoutePage() {
  const { woId } = Route.useParams();
  const navigate = useNavigate();
  const { t } = useT();
  const [wo, setWo] = useState<WoDetail | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  // באיזה מעבר בשטאנץ מתבצע הפיצול (כשהשטאנץ מופיע יותר מפעם אחת)
  const [splitPass, setSplitPass] = useState(1);
  // באיזה מעבר בחיתוך הכמות מוכפלת בחיתוך (כשהחיתוך מופיע יותר מפעם אחת)
  const [cutPass, setCutPass] = useState(1);
  const [after, setAfter] = useState<Record<string, string[]>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({ main: true });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  /** חלון "הכנס מספר לשינוי תהליך" */
  const [ask, setAsk] = useState<StepAsk | null>(null);
  /** פקע ברצפה: מה ישתנה בשמירה (מי עוברת, אילו פקעות מהמשפחה), לפני שמירה */
  const [plan, setPlan] = useState<FloorPlan | null>(null);
  /** צד B שנשלח ללקוח בעצמו (the owner 7.12): בחירה מפורשת, לא ברירת המחדל. הניתוב נגמר בממתין למשלוח ולא בהצמדה */
  const [ships, setShips] = useState(false);

  useEffect(() => {
    let live = true;
    getWo({ data: woId })
      .then((res) => {
        if (!live) return;
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setWo(res.data);
        const current = [...res.data.steps].sort((a, b) => a.seq - b.seq).map((s) => s.centerId);
        const combo = res.data.sheetUps > 0;
        const b = sideOf(res.data) === "b";
        // פקע מאוחדת: השלבים שלה נגמרים בשטאנץ, והמשך התהליך שנבחר שמור בנפרד (afterRoute) — מציגים את הכל יחד
        let next = current.length > 0 ? [...current, ...res.data.afterRoute.filter((id) => !current.includes(id))] : notedCenters(res.data.stationNotes);
        if (combo && !next.includes("die")) next = [...next, "die"];
        const bShips = b && current.includes("ship");
        setShips(bShips);
        setSelected(combo ? shipLast(next) : b && !bShips ? sideBRoute(next) : next.filter((id) => id !== "ship"));
        setSplitPass(splitPassOf(res.data.steps));
        setCutPass(cutPassOf(res.data.steps));
        // חלק שהניתוב שלו זהה להמשך המשותף — "כמו הפקע המאוחדת" (רשימה ריקה = יורש)
        const shared = JSON.stringify(res.data.afterRoute);
        const routes: Record<string, string[]> = {};
        for (const part of res.data.parts) routes[part.id] = JSON.stringify(part.after) === shared ? [] : part.after;
        setAfter(routes);
      })
      .catch(() => {
        if (live) setError("לא הצלחתי לטעון את הפקע");
      });
    return () => {
      live = false;
    };
  }, [woId]);

  // ברצפה: רק קדימה. התחנות שעברו (והתחנה שעובדים בה עכשיו) נעולות בראש הסדר
  const lock = wo ? routeLock(wo.status, wo.steps, wo.activeStarted) : { fixed: [], frozen: false, why: "" };
  const fixedN = lock.fixed.length;

  /** במאוחדת ממתין למשלוח בסדר, ותמיד אחרון (בעלים 11.11). צד B נגמר בהצמדה, בלי ממתין למשלוח (בעלים 11.11, 1003323D) */
  const norm = (list: string[]) => (combo ? shipLast(list) : sideB && !ships ? sideBRoute(list) : list);

  /** צד B נשלח ללקוח: רק אחרי אישור מפורש. כיבוי מחזיר אותו להצמדה (מה שאחרי ההצמדה יורד) */
  function setSideBShips(on: boolean) {
    if (lock.frozen || on === ships) return;
    if (on && !window.confirm(t("rt.sideBShipsAsk"))) return;
    setShips(on);
    if (!on) setSelected((cur) => sideBRoute(cur));
  }

  function toggle(id: string) {
    if (lock.frozen || (id === "ship" && !combo)) return;
    setSelected((cur) => {
      if (!cur.includes(id)) return norm([...cur, id]);
      // מסירים רק מעבר שעוד לא נעול
      const next = cur.filter((x, i) => i < fixedN || x !== id);
      return next.length === cur.length ? cur : next;
    });
  }

  /** מעבר נוסף (Rework): אותה תחנה שוב, בסוף הסדר הנוכחי — גם מיד אחרי עצמה (פעמיים ברצף) */
  function addPass(id: string) {
    if (lock.frozen || !canRework(id)) return;
    setSelected((cur) => norm([...cur, id]));
  }

  /** הסרת מקום אחד בסדר (מעבר אחד), בלי להסיר את התחנה כולה */
  function removeAt(index: number) {
    if (lock.frozen || index < fixedN) return;
    setSelected((cur) => removeStep(cur, index, fixedN));
  }

  /** שינוי סדר: מקום אחד למספר שהוזן (או נגרר); השאר זזות */
  function moveAt(from: number, pos: number) {
    if (lock.frozen) return;
    setSelected((cur) => norm(moveStep(cur, from, pos, fixedN)));
  }

  /** תחנה שלא בתהליך — נכנסת למקום שהוזן */
  function insertAtPos(id: string, pos: number) {
    if (lock.frozen) return;
    setSelected((cur) => norm(insertStep(cur, id, pos, fixedN)));
  }

  function togglePart(partId: string, centerId: string) {
    // בניתוב משלה ממתין למשלוח נוסף לבד בסוף (ownPartRoute); לבד = ישר למשלוח
    if (lock.frozen) return;
    setAfter((cur) => {
      const list = cur[partId] ?? [];
      return { ...cur, [partId]: list.includes(centerId) ? list.filter((id) => id !== centerId) : [...list, centerId] };
    });
  }

  /** הבקשה לשמירה; פקע ברצפה עוברת קודם בדיקה (preview), ואם משהו זז או משתנה במשפחה — חלון אישור */
  const request = (extra: { preview?: boolean; moveOthers?: boolean }) =>
    saveRoute({
      data: {
        ...extra,
        splitPass: Math.min(splitPass, Math.max(1, selected.filter((id) => id === SPLIT_CENTER).length)),
        cutPass: Math.max(1, Math.min(cutPass, selected.filter((id) => id === CUT_CENTER).length)),
        woId,
        sideBShips: sideB && ships,
        // במאוחדת נשלח גם "ממתין למשלוח" אם סומן: הוא חלק מההמשך שעובר לבנים
        centers: combo ? selected : selected.filter((id) => id !== "ship"),
        parts: (wo?.parts ?? []).map((part) => ({ id: part.id, after: after[part.id] ?? [] })),
      },
    });

  async function confirm(answer?: { moveOthers?: boolean }) {
    setBusy(true);
    setError("");
    if (!answer && wo?.status === "released" && !combo) {
      const check = await request({ preview: true });
      if (!check.ok) {
        setBusy(false);
        setError(check.error);
        return;
      }
      const p = check.data.plan;
      if (p && (p.main.from || p.ahead.length || p.atStep.length || p.skipped.length)) {
        setBusy(false);
        setPlan(p);
        return;
      }
    }
    const res = await request(answer ?? {});
    setBusy(false);
    if (!res.ok) {
      setPlan(null);
      setError(res.error);
      return;
    }
    setPlan(null);
    // הפקע נשארת מסומנת ברשימת השחרור
    if (res.data.draft) void navigate({ to: "/release", search: { wo: woId } });
    // פקע ברצפה: חזרה לכרטיס שלה בשאילתא (בעלים 2.11.2026), לא לתור של התחנה הראשונה במסלול
    else void navigate({ to: "/lookup", search: { wo: woId } });
  }

  const combo = (wo?.sheetUps ?? 0) > 0;
  const sideB = wo ? sideOf(wo) === "b" : false;
  const route = combo ? selected : sideB && !ships ? sideBRoute(selected) : endAtShip(selected);
  const dieAt = selected.indexOf("die");
  const tail = combo && dieAt >= 0 ? selected.slice(dieAt + 1) : [];
  const tailText = tail.map((id) => centerName(id)).join(" ← ");
  const cutFrozen = wo ? cutMarkFrozen(wo.steps, fixedN, wo.cutStepId) : "";
  const marks = routeMarks(selected, splitPass, cutPass, { combo, fixed: fixedN, frozen: Boolean(cutFrozen) || lock.frozen });
  const effect = wo && !combo && marks.cutAt >= 0
    ? cutEffect({ qty: wo.qty, perSheet: wo.perSheet, sheetCut: wo.sheetCut, qtyInSheets: wo.qtyInSheets, step: marks.cutAt + 1, after: marks.cutAfterSplit })
    : "";
  const passMarks = (
    <PassMarks
      selected={selected}
      locked={lock.frozen}
      marks={marks}
      onSplit={setSplitPass}
      onCut={setCutPass}
      sheetCut={wo?.sheetCut ?? 1}
      combo={combo}
      cutFrozen={cutFrozen}
      effect={effect}
    />
  );
  const boardPasses = {
    fixed: fixedN,
    onAddPass: addPass,
    onRemoveAt: removeAt,
    onAsk: (next: StepAsk) => !lock.frozen && setAsk(next),
    // סימון על האריח רק כשיש בחירה (כמה מעברים) או הכפלה בפועל
    splitAt: marks.diePasses > 1 ? marks.splitAt : -1,
    // סימון ההכפלה על האריח: כשיש חיתוך (×N) או כשיש כמה מעברים בחיתוך לבחור ביניהם
    cutAt: (wo?.sheetCut ?? 1) > 1 || marks.cutPlaces.length > 1 ? marks.cutAt : -1,
    sheetCut: wo?.sheetCut ?? 1,
  };

  return (
    <Shell
      title="בחר ניתוב לתהליך"
      // בלי מסך קודם (כניסה מקישור): פקע ברצפה חוזרת לכרטיס שלה בשאילתא, כמו אחרי אישור. במסך השחרור אין אותה
      backTo={wo && wo.status !== "draft" ? "/lookup" : "/release"}
      backSearch={{ wo: woId }}
      hint={
        combo
          ? "בוחרים פעם אחת את כל התהליך. הפקע המאוחדת נגמרת בשטאנץ ונסגרת, ומה שסומן אחרי השטאנץ ממשיך בכל פקעות הבנים. ממתין למשלוח לא נוסף לבד — סמנו אותו אם החלקים מגיעים למשלוח."
          : sideB && ships
            ? t("rt.sideBShipsHint")
            : sideB
            ? "צד B: לוחצים על תחנות לפי סדר העבודה. צד B נגמר בהצמדה ומתחבר שם לצד A — אין לו ממתין למשלוח, ותחנה אחרי ההצמדה שייכת לצד A."
            : "לוחצים על תחנות לפי סדר העבודה. בשמירה ממתין למשלוח נוסף אוטומטית בסוף."
      }
      actions={
        <div className="grid grid-cols-2 gap-2">
          <BarButton tone="ghost" onClick={() => setSelected((cur) => cur.slice(0, fixedN))} disabled={lock.frozen || busy}>
            נקה
          </BarButton>
          <BarButton onClick={() => void confirm()} disabled={busy || selected.length === 0 || lock.frozen}>
            אישור
          </BarButton>
        </div>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        {wo ? (
          <div className="grid gap-2 rounded-md border border-line bg-card p-3 text-sm sm:grid-cols-5">
            <Meta k="פקע" v={wo.woNo} />
            <Meta k="לקוח" v={wo.customer} />
            <Meta k="הזמנה" v={wo.orderNo} />
            <Meta k="מקט" v={wo.itemCode} />
            <Meta k="תיאור" v={wo.description} />
            {/* הבעלים 2.12: היחידה מהכלל המשותף (rules/qty-unit.ts), גם בקומבינציה של כמה פקעות */}
            <Meta k={stepUnit(unitJobOf(wo), (wo.steps.find((s) => s.status === "active") ?? wo.steps[0])?.seq ?? 0) === "sheets" ? "גיליונות" : "כמות"} v={heNum(wo.qty)} />
            {wo.sheetUps > 0 ? <Meta k="על הגיליון" v={heNum(wo.sheetUps)} /> : null}
          </div>
        ) : null}
        <Note text={error} />
        {lock.why ? <Note text={lock.why} /> : null}
        {sideB && !combo ? (
          <label className={`flex min-h-12 items-start gap-3 rounded-md border p-3 text-sm ${ships ? "border-action bg-card" : "border-line bg-card"}`}>
            <input
              type="checkbox"
              className="mt-0.5 size-5 shrink-0"
              checked={ships}
              disabled={lock.frozen || busy}
              onChange={(e) => setSideBShips(e.target.checked)}
            />
            <span className="grid gap-0.5">
              <span className="font-semibold">{t("rt.sideBShips")}</span>
              <span className="text-muted">{t("rt.sideBShipsHint")}</span>
            </span>
          </label>
        ) : null}
        {route.length > 0 ? (
          <div className="grid gap-1">
            <p className="text-sm text-muted">
              סדר — גוררים תחנה למקום אחר, או לוחצים על המספר שלה ורושמים מקום:
              {passes(route).some((p) => p.rework) ? ` (${passes(route).filter((p) => p.rework).map((p) => `${centerName(p.centerId)} מעבר ${p.pass}`).join(", ")})` : ""}
            </p>
            {/* הגובה שמור: אחרי "נקה" הפס ריק, והלוח שמתחת לא זז */}
            <div className="min-h-10">
              <OrderStrip
                route={selected}
                fixed={fixedN}
                locked={lock.frozen}
                tail={combo ? [] : route.slice(selected.length)}
                onMove={moveAt}
                onAsk={(at) => setAsk({ kind: "move", at })}
              />
            </div>
          </div>
        ) : null}
        {plan ? <FloorConfirm plan={plan} busy={busy} onAnswer={(moveOthers) => void confirm({ moveOthers })} onClose={() => setPlan(null)} /> : null}
        {ask ? (
          <StepNumberDialog ask={ask} route={selected} fixed={fixedN} onMove={moveAt} onAdd={insertAtPos} onRemove={removeAt} onClose={() => setAsk(null)} />
        ) : null}
        {wo && wo.stationNotes.length > 0 ? (
          <ul className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
            {wo.stationNotes.map((note) => (
              <li key={`${note.centerId}-${note.text}`}>
                <span className="font-semibold">{centerName(note.centerId)}: </span>
                {note.text}
              </li>
            ))}
          </ul>
        ) : null}
        {wo && wo.parts.length > 0 ? (
          <p className="text-sm text-muted">
            {tail.length
              ? `אחרי השטאנץ הפקע המאוחדת נסגרת, וכל פקעות הבנים ממשיכות: ${tailText}. פקע שצריכה תהליך אחר — פתחו אותה למטה ובחרו לה ניתוב משלה.`
              : "סמנו את השלבים שאחרי השטאנץ (למשל הדבקה ← ממתין למשלוח). הם יעברו לכל פקעות הבנים. אפשר גם לבחור לכל פקע ניתוב משלה למטה."}
          </p>
        ) : null}
        {combo && wo ? (
          <Fold
            title={`פקע ${wo.woNo} · כל התהליך (אחרי השטאנץ ממשיך בפקעות הבנים)`}
            summary={route.map((id, i) => `${i + 1}. ${centerName(id)}`).join("  ←  ") || "עדיין בלי ניתוב"}
            open={open.main !== false}
            onToggle={() => setOpen((cur) => ({ ...cur, main: cur.main === false }))}
          >
            <FlowBoard selected={selected} locked={lock.frozen} forceShip={false} compact onToggle={toggle} passes={boardPasses} />
            {passMarks}
          </Fold>
        ) : (
          <>
            <FlowBoard selected={selected} locked={lock.frozen} forceShip={!sideB || ships} sideB={sideB && !ships} onToggle={toggle} onShipAsk={sideB ? () => setSideBShips(true) : undefined} passes={boardPasses} />
            {passMarks}
          </>
        )}
        {wo?.parts.map((part) => {
          // ניתוב משלה נגמר בממתין למשלוח (בעלים 11.11)
          const chosen = ownPartRoute(after[part.id] ?? []);
          const summary = chosen.length
            ? `ניתוב משלה: ${chosen.map((id, i) => `${i + 1}. ${centerName(id)}`).join("  ←  ")}`
            : tail.length
              ? `כמו הפקע המאוחדת: ${tailText}`
              : "עדיין בלי ניתוב";
          return (
            <Fold
              key={part.id}
              // בעלים 4.11: "לא ניתן לזהות כל פקע שתיהן ניראות זהות מהתיאור". מספר הפקע והפרטים. ×0 (פריט אחד, בלי מקומות לשורה) לא אומר כלום
              title={[part.childNo, `${part.ups > 0 ? `${heNum(part.ups)}× ` : ""}${part.description}`].filter(Boolean).join(" · ")}
              detail={part.details}
              summary={summary}
              open={open[part.id] === true}
              onToggle={() => setOpen((cur) => ({ ...cur, [part.id]: !cur[part.id] }))}
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
                <span>
                  {part.itemCode} · {heNum(part.qty)} יח׳ ·{" "}
                  {chosen.length ? "ניתוב משלה · ממתין למשלוח בסוף" : tail.length ? "ממשיכה בתהליך של הפקע המאוחדת. סימון כאן יוצר לה ניתוב משלה, וממתין למשלוח עובר אליה" : "בחרו ניתוב"}
                </span>
                {chosen.length && tail.length && !lock.frozen ? (
                  <button type="button" className="font-semibold text-action-ink hover:underline" onClick={() => setAfter((cur) => ({ ...cur, [part.id]: [] }))}>
                    חזרה לתהליך המשותף
                  </button>
                ) : null}
              </div>
              <FlowBoard
                selected={chosen}
                locked={lock.frozen}
                forceShip={false}
                compact
                onToggle={(centerId) => togglePart(part.id, centerId)}
              />
            </Fold>
          );
        })}
      </div>
    </Shell>
  );
}

/** חלון "מה ישתנה בשמירה" לפקע ברצפה (api/route-floor): מי עוברת, אילו פקעות מהמשפחה מקבלות את השינוי, ושאלה על מי שנמצאת בשלב */
function FloorConfirm({ plan, busy, onAnswer, onClose }: { plan: FloorPlan; busy: boolean; onAnswer: (moveOthers: boolean) => void; onClose: () => void }) {
  const { t, center, server } = useT();
  const open = plan.atStep.filter((j) => !j.block);
  const blocked = plan.atStep.filter((j) => j.block);
  const first = open[0];
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="route-floor-title" className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4 text-sm">
        <h2 id="route-floor-title" className="text-lg font-bold">
          {t("rf.title")}
        </h2>
        {plan.main.from ? <p className="font-semibold">{t("rf.moves", { job: plan.main.woNo, from: center(plan.main.from), to: center(plan.main.to ?? "") })}</p> : null}
        {plan.ahead.length ? (
          <p>
            {t("rf.family")} <bdi>{plan.ahead.map((j) => j.woNo).join(", ")}</bdi>
          </p>
        ) : null}
        {first ? <p className="font-semibold">{t("rf.atStep", { from: center(first.from ?? ""), to: center(first.to ?? ""), jobs: open.map((j) => j.woNo).join(", ") })}</p> : null}
        {blocked.length ? (
          <div>
            <p className="text-muted">{t("rf.blocked")}</p>
            <ul className="grid gap-0.5">
              {blocked.map((j) => (
                <li key={j.woId}>
                  <bdi>{j.woNo}</bdi>: {server(j.block ?? "")}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {plan.skipped.length ? (
          <div>
            <p className="text-muted">{t("rf.skipped")}</p>
            <ul className="grid gap-0.5">
              {plan.skipped.map((j) => (
                <li key={j.woNo}>
                  <bdi>{j.woNo}</bdi>: {server(j.why)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <BarButton tone="ghost" disabled={busy} onClick={onClose}>
            {t("rf.cancel")}
          </BarButton>
          {first ? (
            <>
              <BarButton tone="ghost" disabled={busy} onClick={() => onAnswer(false)}>
                {t("rf.leave")}
              </BarButton>
              <BarButton disabled={busy} onClick={() => onAnswer(true)}>
                {t("rf.moveToo")}
              </BarButton>
            </>
          ) : (
            <BarButton disabled={busy} onClick={() => onAnswer(false)}>
              {t("rf.save")}
            </BarButton>
          )}
        </div>
      </section>
    </div>
  );
}

function Meta({ k, v }: { k: string; v: string }) {
  return (
    <p>
      <span className="text-muted">{k}: </span>
      <span className="font-semibold">{v}</span>
    </p>
  );
}

function Fold({
  title,
  detail,
  summary,
  open,
  onToggle,
  children,
}: {
  title: string;
  /** עמודת "פרטים" של הפקע */
  detail?: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-line bg-card">
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 px-3 py-3 text-right" aria-expanded={open}>
        <span className="grid size-8 shrink-0 place-items-center rounded-md border border-line text-lg">{open ? "▾" : "◂"}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{title}</span>
          {/* סיכום מפרט יכול להגיע ל־800 תווים: שתי שורות, והמלא בריחוף */}
          {detail ? <span className="line-clamp-2 text-sm" title={detail}>פרטים: <bdi>{detail}</bdi></span> : null}
          <span className="block truncate text-sm text-muted">{summary}</span>
        </span>
      </button>
      {open ? <div className="border-t border-line p-3">{children}</div> : null}
    </section>
  );
}

/** מעברים חוזרים (Rework) על לוח התחנות: מספרי המעברים על האריח, "+" למעבר נוסף, לחיצה על מעבר נוסף מסירה אותו */
type Passes = {
  /** כמה מראש הסדר נעולים (התחנות שעברו) */
  fixed: number;
  onAddPass: (id: string) => void;
  onRemoveAt: (index: number) => void;
  /** לחיצה על מספר / ריבוע ריק: חלון "הכנס מספר לשינוי תהליך" */
  onAsk?: (ask: StepAsk) => void;
  /** המקום בסדר של הפיצול (שטאנץ) ושל ההכפלה (חיתוך), כשיש בחירה */
  splitAt: number;
  cutAt: number;
  sheetCut: number;
};

/** איפה בסדר הפיצול וההכפלה: הפיצול במעבר השטאנץ שנבחר; ההכפלה במעבר החיתוך שנבחר (בפקע מאוחדת רק עד הפיצול, היא נסגרת בשטאנץ) */
function routeMarks(selected: string[], splitPass: number, cutPass: number, cutRule: { combo: boolean; fixed: number; frozen: boolean }) {
  const marked = passes(selected);
  const diePasses = marked.filter((p) => p.centerId === SPLIT_CENTER).length;
  const activeSplit = Math.min(splitPass, Math.max(1, diePasses));
  const splitAt = diePasses ? marked.findIndex((p) => p.centerId === SPLIT_CENTER && p.pass === activeSplit) : selected.length;
  const diePlaces = marked.map((p, i) => ({ ...p, i })).filter((p) => p.centerId === SPLIT_CENTER);
  const cutPlaces = cutPlacesOf(selected, splitAt, cutRule);
  const cut = activeCutPlace(cutPlaces, cutPass, cutRule.combo);
  return { diePasses, activeSplit, splitAt: diePasses ? splitAt : -1, cutAt: cut?.i ?? -1, activeCut: cut?.pass ?? 0, cutAfterSplit: cut?.after ?? false, diePlaces, cutPlaces };
}

/** כמה מקומות שמורים לשלבים מעל הלוח הקבוע: שלוש שורות */
const RESERVED_STEPS = 9;

function FlowBoard({
  selected,
  locked,
  forceShip,
  onToggle,
  passes: rework,
  compact,
  sideB,
  onShipAsk,
}: {
  selected: string[];
  locked: boolean;
  forceShip: boolean;
  /** צד B של פקע דו צדדית: הלוח נגמר בהצמדה, וממתין למשלוח לא נבחר */
  sideB?: boolean;
  /** צד B: לחיצה על ממתין למשלוח שואלת אם לשלוח את צד B ללקוח (the owner 7.12) */
  onShipAsk?: () => void;
  onToggle: (id: string) => void;
  passes?: Passes;
  /** לוחות של איחוד: בלי שורות שמורות, ובלי תחנות נבחרות אין מעל הלוח כלום (בעלים 4.11: "לצמצם את כל האיזור הריק"). המחיר: הלוח יורד שורה בתחנה 1, 4 ו־7 */
  compact?: boolean;
}) {
  const { t } = useT();
  const route = sideB ? sideBRoute(selected) : forceShip ? endAtShip(selected) : selected;
  // התחנות שבתהליך לפי המספרים, כמו במסך המאפיינים (כל מעבר אריח משלו).
  // מתחתיהן כל התחנות במקום קבוע, בעמודות שהמפעל קבע (בעלים 2.11: "עדיף קבוע"): תחנה שנבחרה נשארת במקומה מעומעמת, ואף תחנה לא זזה
  const columns = [0, 1, 2].map((col) => CENTERS.filter((center) => center.column === col));
  return (
    <div className="grid gap-3">
      {compact && !route.length ? null : <div className={STEP_GRID}>
        {route.map((id, at) => {
          const name = centerName(id);
          const ship = forceShip && id === "ship";
          const extra = route.indexOf(id) !== at;
          const fixedHere = locked || Boolean(rework && at < rework.fixed);
          // ה־+ פעם אחת לתחנה: על המעבר האחרון שלה
          const canAdd = Boolean(rework) && !ship && !locked && canRework(id) && route.lastIndexOf(id) === at;
          const mark = rework && at === rework.splitAt ? "פיצול" : rework && at === rework.cutAt ? (rework.sheetCut > 1 ? `×${rework.sheetCut}` : "הכפלה") : "";
          const label = `${at + 1}${mark ? ` · ${mark}` : ""}`;
          const chip = `grid h-9 min-w-9 shrink-0 place-items-center rounded-full px-2 text-sm font-bold ${extra ? "border-2 border-dashed border-setup text-card" : "bg-setup text-ink"}`;
          return (
            <div key={`${id}-${at}`} className="flex min-h-16 items-center gap-2 rounded-lg border border-header bg-header ps-3 pe-1 text-card">
              {/* לחיצה על המספר: "הכנס מספר לשינוי תהליך" (העברה / הסרה של המופע הזה) */}
              {rework?.onAsk && !ship && !fixedHere ? (
                <button
                  type="button"
                  onClick={() => rework.onAsk!({ kind: "move", at })}
                  title={`מקום ${at + 1} — לחיצה: העברה למקום אחר או הסרה`}
                  aria-label={`${name} במקום ${at + 1} — שינוי מקום`}
                  className={`${chip} hover:ring-2 hover:ring-card`}
                >
                  {label}
                </button>
              ) : (
                <span title={extra ? "מעבר נוסף (Rework)" : undefined} className={chip}>
                  {label}
                </span>
              )}
              <button
                type="button"
                disabled={fixedHere || ship}
                onClick={() => (rework ? rework.onRemoveAt(at) : onToggle(id))}
                className="min-w-0 flex-1 self-stretch text-right text-lg font-semibold disabled:cursor-default"
                title={extra ? "הסרת המעבר הזה" : "הסרה מהתהליך"}
              >
                {name}
              </button>
              {canAdd ? (
                <button
                  type="button"
                  onClick={() => rework!.onAddPass(id)}
                  title="מעבר נוסף (Rework) — נכנס בסוף הסדר"
                  aria-label={`מעבר נוסף ב${name}`}
                  className="grid size-8 shrink-0 place-items-center rounded-full border border-card/60 text-lg font-bold leading-none hover:bg-card/20"
                >
                  +
                </button>
              ) : null}
            </div>
          );
        })}
        {/* שלוש שורות שמורות: הלוח שמתחת לא יורד כשנוספת תחנה (עד 9 שלבים) */}
        {Array.from({ length: compact ? 0 : Math.max(0, RESERVED_STEPS - route.length) }, (_, n) => (
          <div key={`room-${n}`} aria-hidden className="invisible hidden min-h-16 rounded-lg border sm:block" />
        ))}
      </div>}
      <p className="text-sm text-muted">כל התחנות, כל אחת במקום קבוע — לחיצה מוסיפה בסוף הסדר, ולחיצה על תחנה מעומעמת מסירה אותה:</p>
      <div className={STEP_GRID}>
        {columns.map((column, col) => (
          <div key={col} className="grid content-start gap-2">
            {column.map((center) => {
              const numbers = route.flatMap((id, at) => (id === center.id ? [at + 1] : []));
              if (sideB && center.id === "ship") {
                // ברירת המחדל: צד B מתחבר לצד A. לחיצה שואלת אם לשלוח אותו ללקוח (בחירה מפורשת)
                return (
                  <button
                    key={center.id}
                    type="button"
                    disabled={locked || !onShipAsk}
                    onClick={() => onShipAsk?.()}
                    title={t("rt.sideBShips")}
                    className="flex min-h-12 items-center gap-2 rounded-lg border border-dashed border-line bg-paper ps-3 pe-1 text-right text-muted disabled:cursor-default"
                  >
                    <span className="size-9 shrink-0" />
                    <span className="min-w-0 flex-1 text-base font-semibold">{t("rt.sideBJoinTile", { name: center.name })}</span>
                  </button>
                );
              }
              if (numbers.length) {
                const free = !locked && !(forceShip && center.id === "ship") && numbers.some((n) => n > (rework?.fixed ?? 0));
                return (
                  <button
                    key={center.id}
                    type="button"
                    disabled={!free}
                    onClick={() => onToggle(center.id)}
                    aria-label={`${center.name} — בתהליך במקום ${numbers.join(", ")}${free ? ", לחיצה מסירה" : ""}`}
                    title={free ? "הסרת התחנה (המעברים שעוד לא עברו)" : undefined}
                    className="flex min-h-12 items-center gap-2 rounded-lg border border-dashed border-line bg-paper ps-3 pe-1 text-right text-muted disabled:cursor-default"
                  >
                    <span className="grid h-9 min-w-9 shrink-0 place-items-center text-sm font-bold">{numbers.join(", ")}</span>
                    <span className="min-w-0 flex-1 text-base font-semibold">{center.name}</span>
                  </button>
                );
              }
              return (
                <div key={center.id} className="flex min-h-12 items-center gap-2 rounded-lg border border-line bg-card ps-3 pe-1 text-title hover:border-muted/40">
                  {rework?.onAsk && !locked ? (
                    <button
                      type="button"
                      onClick={() => rework.onAsk!({ kind: "add", id: center.id })}
                      title="הוספה במקום מסוים בתהליך"
                      aria-label={`הוספת ${center.name} במקום מסוים`}
                      className="size-9 shrink-0 rounded-md border border-line hover:border-action"
                    />
                  ) : (
                    <span className="size-9 shrink-0 rounded-md border border-line" />
                  )}
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onToggle(center.id)}
                    className="min-w-0 flex-1 self-stretch text-right text-base font-semibold disabled:cursor-default"
                    title="הוספת התחנה לסוף הסדר"
                  >
                    {center.name}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** מתחת ללוח: באיזה מעבר הפיצול (כשיש כמה בשטאנץ) ובאיזה ההכפלה בחיתוך — רק כשיש מה לבחור */
function PassMarks({
  selected,
  locked,
  marks: m,
  onSplit,
  onCut,
  sheetCut,
  combo,
  cutFrozen,
  effect,
}: {
  selected: string[];
  locked: boolean;
  marks: ReturnType<typeof routeMarks>;
  onSplit: (pass: number) => void;
  onCut: (pass: number) => void;
  sheetCut: number;
  combo: boolean;
  /** למה אי אפשר להזיז את ההכפלה ("" = אפשר) */
  cutFrozen: string;
  /** מה הבחירה הנוכחית עושה לכמויות */
  effect: string;
}) {
  const hasRework = passes(selected).some((p) => p.rework);
  const pick = (on: boolean) =>
    `rounded-md px-2.5 py-1 text-sm font-semibold ${on ? "bg-header text-card" : "border border-line bg-card text-ink hover:bg-paper"} disabled:opacity-60`;
  const cutChoice = m.cutPlaces.length > 1;
  if (!hasRework && m.diePasses < 2 && !cutChoice) return null;
  return (
    <div className="grid gap-2 rounded-lg border border-line bg-paper p-3 text-sm">
      {m.diePasses > 1 ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">הפיצול בשטאנץ:</span>
          {m.diePlaces.map((p) => (
            <button key={p.i} type="button" disabled={locked} className={pick(p.pass === m.activeSplit)} onClick={() => onSplit(p.pass)}>
              מעבר {p.pass} · שלב {p.i + 1}
            </button>
          ))}
        </p>
      ) : null}
      {cutChoice ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">ההכפלה בחיתוך{sheetCut > 1 ? ` ×${sheetCut}` : ""}:</span>
          {m.cutPlaces.map((p) => {
            const on = p.pass === m.activeCut;
            // לחיצה על המסומן מעבירה למעבר הבא; כשאין לאן, הכפתור כבוי
            const next = cutPassOnClick(m.cutPlaces, m.activeCut, p.pass);
            const target = m.cutPlaces.find((x) => x.pass === next);
            const title = cutFrozen
              ? cutFrozen
              : combo && p.after
                ? "פקע מאוחדת נסגרת בשטאנץ, ואחריו הבנים כבר ביחידות"
                : next === m.activeCut
                  ? on
                    ? "אין מעבר אחר שאפשר לסמן"
                    : "המעבר הזה כבר עבר"
                  : `לחיצה מעבירה את ההכפלה לשלב ${(target?.i ?? p.i) + 1}`;
            return (
              <button key={p.i} type="button" disabled={locked || next === m.activeCut} aria-pressed={on} className={pick(on)} onClick={() => onCut(next)} title={title}>
                מעבר {p.pass} · שלב {p.i + 1}
                {p.after ? " · אחרי הפיצול" : ""}
              </button>
            );
          })}
        </p>
      ) : null}
      {cutChoice && (cutFrozen || effect) ? <p className="text-muted">{cutFrozen || effect}</p> : null}
      {hasRework ? (
        <p className="text-muted">
          <span className="font-semibold text-ink">+</span> על התחנה מוסיף מעבר נוסף (Rework) בסוף הסדר, גם מיד אחרי אותה תחנה · מספר מקווקו = מעבר נוסף, לחיצה על השם שלו מסירה אותו.
        </p>
      ) : null}
    </div>
  );
}
