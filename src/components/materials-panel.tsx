/**
 * חומרי עזר לתחנה — נפתח מכותרת התחנה (ליד חיפוש הפקעות). כל עובד בתחנה מבקש:
 * מהרשימה של התחנה (רק כמות; הצילום מהפעם הראשונה מצורף שוב) או חומר חדש (שם + צילום + כמות) שנכנס לרשימה.
 * נשלח במייל; ההיסטוריה משותפת לכל מכונות התחנה: "נשלח בתאריך", הפריט והרכש האחרון. ספק ומחיר רק לבעלים ולאדמיניסטרציה. מייל שלא יצא — "לא נשלח · לשלוח שוב".
 * הזמנה חוזרת (בעלים 30.11: "דף הזמנה חוזרת נוח, משופר"): מה שהעובד עצמו ביקש קודם, חיפוש לפי שם או מק"ט, כמות בכפתורים גדולים,
 * אישור אחד בתוך השורה, "נשלח" ברור, ו"הבקשות שלי". לבעלים ולאדמיניסטרציה: "לא זוהו" בהיסטוריה, תיקון בלחיצה על אפשרות,
 * ואחוז הזיהוי בלי תיקון ב־30 הימים האחרונים (התיקון נכנס לזיכרון של הצילום הבא, rules/material-memory).
 */
import { Camera, CircleCheck, Images, Minus, Package, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  findMaterialItem,
  listMaterials,
  handleItemTypo,
  lockItemForMaterial,
  requestMaterial,
  resendMaterial,
  type MaterialsView,
} from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { purchasedLine, type MaterialItemResult, type StationItem } from "@/lib/mes/rules/material-match";
import { accuracyPct } from "@/lib/mes/rules/material-memory";
import { searchRows, workerOrder } from "@/lib/mes/rules/material-reorder";
import { PurchaseStatus } from "@/modules/purchasing/ui/station-status";

/** צילום מהמצלמה / קובץ → JPEG מוקטן (צלע ארוכה עד 1280) כ־data URL */
async function shrinkPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("photo"));
      el.src = url;
    });
    const scale = Math.min(
      1,
      1280 / Math.max(img.naturalWidth, img.naturalHeight, 1),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Stepper({
  value,
  onChange,
  label,
}: {
  value: number;
  onChange: (n: number) => void;
  label: string;
}) {
  const { t } = useT();
  return (
    // כפתורים גדולים לאצבע בטלפון (בעלים 30.11: "דף הזמנה חוזרת נוח")
    <div className="flex h-14 w-fit items-stretch overflow-hidden rounded-xl border border-line bg-card">
      <button
        type="button"
        className="grid w-14 place-items-center bg-paper text-title active:bg-wait"
        aria-label={t("mat.less")}
        onClick={() => onChange(Math.max(1, value - 1))}
      >
        <Minus className="size-6" />
      </button>
      <input
        inputMode="numeric"
        aria-label={label}
        value={value}
        onChange={(e) =>
          onChange(
            Math.max(
              0,
              Math.min(100000, Number(e.target.value.replace(/\D/g, "")) || 0),
            ),
          )
        }
        className="w-16 bg-transparent text-center text-xl font-bold text-title outline-none"
      />
      <button
        type="button"
        className="grid w-14 place-items-center bg-paper text-title active:bg-wait"
        aria-label={t("mat.more")}
        onClick={() => onChange(Math.min(100000, value + 1))}
      >
        <Plus className="size-6" />
      </button>
    </div>
  );
}

function Thumb({ src, size = "size-16" }: { src: string; size?: string }) {
  return (
    <span
      className={`grid ${size} shrink-0 place-items-center overflow-hidden rounded-lg bg-wait`}
    >
      {src ? (
        <img src={src} alt="" className="size-full object-cover" />
      ) : (
        <Package className="size-6 text-muted" aria-hidden />
      )}
    </span>
  );
}

/** מה שכל מכונה בתחנה רואה: הפריט והרכש האחרון, בלי ספק ומחיר */
function OrderLine({ order }: { order: StationItem }) {
  const { t } = useT();
  const last = [order.number, order.date ? fmtDate(order.date) : ""].filter(Boolean).join(" · ");
  return (
    <span className="mt-1 block text-xs text-muted">
      <span className="block">
        {order.itemName} ({order.itemKey})
      </span>
      <span className="block">
        {t("mat.orderLast", { order: last })}
        {order.due ? ` · ${t("mat.orderDue", { date: fmtDate(order.due) })}` : ""}
        {order.unsure ? <b className="ms-1 text-hold-ink">{t("mat.orderCheck")}</b> : null}
      </span>
      {order.typo ? <b className="block text-hold-ink">{t("mat.typo", { label: order.typo.labelCode, item: order.typo.itemKey })}</b> : null}
    </span>
  );
}

/** מה נמצא בחשבשבת (בעלים ואדמיניסטרציה בלבד, ולכן בעברית): הפריט וההזמנה האחרונה, או למה לא, עם ניסיון נוסף */
function ItemLine({ item, busy, onLocate, onLock, onHandled }: { item: MaterialItemResult | null; busy: boolean; onLocate: () => void; onLock: (key: string) => void; onHandled: () => void }) {
  const { t } = useT();
  // התיקון בלחיצה אחת מהמקרה שלא זוהה (בעלים 30.11): כל אפשרות היא כפתור שנועל, והנעילה נכנסת לזיכרון של הצילום הבא
  const options = item && item.status !== "found" ? item.candidates.filter((c) => c.itemKey !== item.item?.itemKey).slice(0, 4) : [];
  const line = item?.item ? purchasedLine(item.item, fmtDate) : "";
  const unsure = item?.status === "maybe";
  const [other, setOther] = useState("");
  return (
    <span className="mt-1 block text-xs text-muted">
      {line ? (
        <span className="block">
          בחשבשבת: {line}
          {unsure ? <b className="ms-1 text-hold-ink">לבדיקה</b> : null}
          {item?.note ? ` · ${item.note}` : ""}
        </span>
      ) : item ? (
        <span className="block">
          {item.status === "failed" ? "האיתור בחשבשבת לא הושלם" : item.candidates.length ? "לא ברור איזה פריט, האפשרויות במייל" : "לא נמצא פריט מתאים"}
          {item.note ? ` · ${item.note}` : ""}
        </span>
      ) : null}
      {item?.typo ? (
        <span className="mt-0.5 block font-semibold text-hold-ink">
          {t("mat.typo", { label: item.typo.labelCode, item: item.typo.itemKey })}
          <button type="button" disabled={busy} onClick={onHandled} className="ms-2 font-semibold text-action-ink underline disabled:opacity-50">
            {t("mat.typoDone")}
          </button>
        </span>
      ) : null}
      <span className="mt-0.5 flex flex-wrap items-center gap-2">
        {options.map((c) => (
          <button key={c.itemKey} type="button" disabled={busy} onClick={() => onLock(c.itemKey)} className="rounded-full border border-line bg-card px-2 py-1 font-semibold text-action-ink disabled:opacity-50">
            {t("mat.thisOne", { item: `${c.itemName} (${c.itemKey})` })}
          </button>
        ))}
        {item?.status === "found" && !item.note ? null : (
          <button type="button" disabled={busy} onClick={onLocate} className="font-semibold text-action-ink underline disabled:opacity-50">
            {busy ? "מאתר…" : "איתור בחשבשבת"}
          </button>
        )}
        {unsure && item?.item ? (
          <button type="button" disabled={busy} onClick={() => onLock(item.item!.itemKey)} className="font-semibold text-action-ink underline disabled:opacity-50">
            נכון, לנעול
          </button>
        ) : null}
        <input value={other} onChange={(e) => setOther(e.target.value)} aria-label='מק"ט אחר' placeholder='מק"ט אחר' className="w-24 rounded border border-line bg-card px-1 py-0.5" />
        {other.trim() ? (
          <button type="button" disabled={busy} onClick={() => onLock(other.trim())} className="font-semibold text-action-ink underline disabled:opacity-50">
            לנעול
          </button>
        ) : null}
      </span>
    </span>
  );
}

export function MaterialsPanel({
  centerId,
  onClose,
}: {
  centerId: string;
  onClose: () => void;
}) {
  const { t, center, server, num, lang } = useT();
  const [view, setView] = useState<MaterialsView | null>(null);
  const [tab, setTab] = useState<"request" | "history">("request");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ name: string; qty: number; text: string } | null>(null);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<"all" | "mine" | "open">("all");
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [name, setName] = useState("");
  const [photo, setPhoto] = useState("");
  const [newQty, setNewQty] = useState(1);
  const fileRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const station = center(centerId);

  useEffect(() => {
    let live = true;
    listMaterials({ data: centerId })
      .then((res) => {
        if (!live) return;
        if (!res.ok) setError(server(res.error));
        else setView(res.data);
      })
      .catch(() => live && setError(t("mat.loadFail")));
    return () => {
      live = false;
    };
  }, [centerId]);

  const materials = view?.materials ?? [];
  const history = view?.history ?? [];
  // ההזמנה החוזרת של העובד: מה שהוא ביקש קודם, ואז התחנה; החיפוש בתוך מה שכבר נטען
  const shown = useMemo(() => searchRows(workerOrder(materials), query), [materials, query]);
  const mine = useMemo(() => history.filter((h) => h.mine), [history]);
  // מה שלא זוהה (או לבדיקה): התיקון בלחיצה אחת, לבעלים ולאדמיניסטרציה
  const openCases = useMemo(() => history.filter((h) => h.item && h.item.status !== "found"), [history]);
  const listed = show === "mine" ? mine : show === "open" ? openCases : history;
  const accuracy = view?.lookup ? accuracyPct(view.lookup) : null;
  const qtyOf = (id: string) =>
    qtys[id] ?? materials.find((m) => m.id === id)?.lastQty ?? 1;

  const send = async (
    input: {
      materialId: string;
      name: string;
      photo: string;
      qty: number;
    },
    shownName: string,
  ) => {
    setBusy(true);
    setError("");
    setSent(null);
    try {
      const res = await requestMaterial({ data: { centerId, ...input } });
      if (!res.ok) {
        setError(server(res.error));
        return false;
      }
      setView(res.data.view);
      setPicked("");
      if (res.data.sent)
        setSent({
          name: shownName,
          qty: input.qty,
          text: t("mat.sent", {
            // כתובת מייל משמאל לימין בתוך משפט בעברית (בלי זה הנקודות והתאריך מתערבבים)
            to: res.data.to
              .map((a) => `⁦${a}⁩`)
              .join(lang === "he" ? " ו־" : ", "),
            date: fmtDateTime(res.data.sentAt),
          }),
        });
      else if (res.data.tasked) setSent({ name: shownName, qty: input.qty, text: t("mat.toTasks") });
      else setError(t("mat.notSent", { error: server(res.data.error) }));
      return true;
    } catch {
      setError(t("mat.loadFail"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const resend = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await resendMaterial({ data: id });
      if (!res.ok) setError(server(res.error));
      else {
        setView(res.data.view);
        if (!res.data.sent)
          setError(t("mat.notSent", { error: server(res.data.error) }));
      }
    } catch {
      setError(t("mat.loadFail"));
    } finally {
      setBusy(false);
    }
  };

  const locate = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await findMaterialItem({ data: id });
      if (!res.ok) setError(server(res.error));
      else setView(res.data.view);
    } catch {
      setError(t("mat.loadFail"));
    } finally {
      setBusy(false);
    }
  };

  const lock = async (requestId: string, itemKey: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await lockItemForMaterial({ data: { requestId, itemKey } });
      if (!res.ok) setError(server(res.error));
      else setView(res.data.view);
    } catch {
      setError(t("mat.loadFail"));
    } finally {
      setBusy(false);
    }
  };

  const handled = async (requestId: string, itemKey: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await handleItemTypo({ data: { requestId, itemKey } });
      if (!res.ok) setError(server(res.error));
      else setView(res.data.view);
    } catch {
      setError(t("mat.loadFail"));
    } finally {
      setBusy(false);
    }
  };

  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPhoto(await shrinkPhoto(file));
    } catch {
      setError(t("mat.photoFail"));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-2 sm:p-4"
      role="dialog"
      aria-label={t("mat.title", { center: station })}
    >
      <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-paper">
        <div className="flex items-center gap-2 border-b border-line bg-card px-4 py-3">
          <Package className="size-5 text-muted" aria-hidden />
          <h2 className="flex-1 font-bold text-title">
            {t("mat.title", { center: station })}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="grid size-10 place-items-center rounded-lg border border-line"
            aria-label={t("common.closeIcon")}
          >
            <X className="size-5" />
          </button>
        </div>
        <div className="grid gap-3 overflow-y-auto p-4">
          <div className="flex gap-2" role="tablist">
            {(
              [
                ["request", t("mat.tabRequest")],
                ["history", t("mat.tabHistory", { n: num(history.length) })],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`h-10 rounded-full border px-4 text-sm font-semibold ${tab === id ? "border-header bg-header text-card" : "border-line bg-card text-title"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {error ? (
            <p
              className="rounded-lg border border-line border-s-4 border-s-hold-ink bg-card px-3 py-2 text-sm text-hold-ink"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          {tab === "request" ? (
            <>
              {sent ? (
                <div className="grid justify-items-center gap-2 rounded-xl border border-line border-s-4 border-s-run-ink bg-run px-4 py-5 text-center text-run-ink" role="status">
                  <CircleCheck className="size-12" aria-hidden />
                  <b className="text-xl">{t("mat.sentTitle")}</b>
                  <span className="text-lg font-bold">
                    {sent.name} × {num(sent.qty)}
                  </span>
                  <span className="text-sm">{sent.text}</span>
                  <button type="button" onClick={() => setSent(null)} className="mt-1 min-h-12 rounded-lg border border-line bg-card px-5 font-bold text-title">
                    {t("mat.another")}
                  </button>
                </div>
              ) : null}
              <h3 className="text-sm font-bold text-muted">
                {t("mat.listTitle", { center: station })}
              </h3>
              {materials.length > 4 ? (
                <label className="flex h-12 items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-action">
                  <Search className="size-5 shrink-0 text-muted" aria-hidden />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("mat.search")}
                    aria-label={t("mat.search")}
                    className="h-full min-w-0 flex-1 bg-transparent text-base outline-none"
                  />
                </label>
              ) : null}
              {materials.length ? (
                shown.length ? (
                  <ul className="overflow-hidden rounded-xl border border-line bg-card">
                    {shown.map((m) => (
                      <li
                        key={m.id}
                        className={`border-t border-line first:border-t-0 ${picked === m.id ? "bg-action-tint outline outline-2 -outline-offset-2 outline-action" : ""}`}
                      >
                        <button
                          type="button"
                          onClick={() => setPicked(picked === m.id ? "" : m.id)}
                          className="grid w-full grid-cols-[auto_1fr] items-center gap-3 px-3 py-2.5 text-start"
                          aria-label={m.name}
                          aria-pressed={picked === m.id}
                        >
                          <Thumb src={m.photo} />
                          <span className="min-w-0">
                            <span className="block text-base font-bold text-title">
                              {m.name}
                              {m.itemKey ? <span className="ms-1 text-xs font-normal text-muted">({m.itemKey})</span> : null}
                            </span>
                            {m.mineAt ? (
                              <span className="block text-xs font-semibold text-action-ink">{t("mat.mine", { date: fmtDate(m.mineAt) })}</span>
                            ) : null}
                            {m.lastAt ? (
                              <span className="block text-xs text-muted">
                                {t("mat.last", {
                                  qty: num(m.lastQty ?? 0),
                                  date: fmtDate(m.lastAt),
                                  by: m.lastBy || "—",
                                })}
                              </span>
                            ) : null}
                          </span>
                        </button>
                        {picked === m.id ? (
                          // אישור אחד: הכמות והשליחה באותה שורה, בלי מסך נוסף
                          <div className="flex flex-wrap items-center gap-3 px-3 pb-3">
                            <Stepper
                              value={qtyOf(m.id)}
                              label={`${t("mat.qty")} · ${m.name}`}
                              onChange={(n) => setQtys((q) => ({ ...q, [m.id]: n }))}
                            />
                            <button
                              type="button"
                              disabled={busy || qtyOf(m.id) < 1}
                              onClick={() =>
                                void send(
                                  {
                                    materialId: m.id,
                                    name: "",
                                    photo: "",
                                    qty: qtyOf(m.id),
                                  },
                                  m.name,
                                )
                              }
                              className="min-h-14 flex-1 rounded-xl bg-action px-4 text-lg font-bold text-title hover:bg-action-deep disabled:opacity-50"
                            >
                              {busy
                                ? t("mat.sending")
                                : t("mat.sendOne", {
                                    name: m.name,
                                    qty: num(qtyOf(m.id)),
                                  })}
                            </button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">{t("mat.noMatch")}</p>
                )
              ) : (
                <p className="text-sm text-muted">{t("mat.empty")}</p>
              )}

              <h3 className="mt-2 text-sm font-bold text-muted">{t("mat.myRequests")}</h3>
              {mine.length ? (
                <ul className="overflow-hidden rounded-xl border border-line bg-card">
                  {mine.slice(0, 5).map((h) => (
                    <li key={h.id} className="grid grid-cols-[auto_1fr] items-center gap-3 border-t border-line px-3 py-2 first:border-t-0">
                      <Thumb src={h.photo} size="size-10" />
                      <span className="min-w-0 text-sm text-title">
                        <b>
                          {h.name} × {num(h.qty)}
                        </b>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                          <span className={`rounded-full px-2 py-0.5 font-bold ${h.sentAt ? "bg-run text-run-ink" : "bg-hold text-hold-ink"}`}>
                            {h.sentAt ? t("mat.pillSent") : view?.mail === false ? t("mat.pillTasked") : t("mat.pillFailed")}
                          </span>
                          {fmtDateTime(h.sentAt || h.createdAt)}
                          {h.purchase ? <PurchaseStatus p={h.purchase} /> : null}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">{t("mat.noMine")}</p>
              )}

              <h3 className="mt-2 text-sm font-bold text-muted">
                {t("mat.newTitle")}
              </h3>
              <div className="grid gap-3 rounded-xl border border-line bg-card p-3">
                <label className="grid gap-1.5 text-sm font-semibold text-title">
                  {t("mat.name")}
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t("mat.namePh")}
                    className="h-11 rounded-lg border border-line bg-card px-3 text-base font-normal text-ink outline-none focus:border-action"
                  />
                </label>
                {/* שני קלטים: capture פותח רק את המצלמה (בטלפון אין בו גלריה — בעלים 19.11: "פותחת רק מצלמה, לא פותחת גלריה");
                    הקלט בלי capture פותח את הגלריה או הקבצים. באפליקציה, tablet-camera תופס רק את הקלט עם capture. */}
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  aria-label={t("mat.camera")}
                  onChange={(e) => void onPhoto(e.target.files?.[0]).finally(() => (e.target.value = ""))}
                />
                <input
                  ref={galleryRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  aria-label={t("mat.gallery")}
                  onChange={(e) => void onPhoto(e.target.files?.[0]).finally(() => (e.target.value = ""))}
                />
                <div className="grid gap-2 rounded-xl border-[1.5px] border-dashed border-line bg-card p-3 text-sm text-muted">
                  {photo ? (
                    <div className="flex items-center justify-center gap-3">
                      <Thumb src={photo} size="size-24" />
                      <span>{t("mat.photoChange")}</span>
                    </div>
                  ) : (
                    <span className="grid justify-items-center gap-1 text-center">
                      {t("mat.photo")}
                      <span className="text-xs">{t("mat.photoHint")}</span>
                    </span>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      className="flex min-h-14 items-center justify-center gap-2 rounded-lg border border-line bg-card px-3 font-semibold text-title hover:border-action"
                    >
                      <Camera className="size-6" aria-hidden />
                      {t("mat.camera")}
                    </button>
                    <button
                      type="button"
                      onClick={() => galleryRef.current?.click()}
                      className="flex min-h-14 items-center justify-center gap-2 rounded-lg border border-line bg-card px-3 font-semibold text-title hover:border-action"
                    >
                      <Images className="size-6" aria-hidden />
                      {t("mat.gallery")}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="grid gap-1.5 text-sm font-semibold text-title">
                    {t("mat.qty")}
                    <Stepper
                      value={newQty}
                      label={t("mat.qty")}
                      onChange={setNewQty}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || !name.trim() || newQty < 1}
                    onClick={async () => {
                      if (
                        await send(
                          {
                            materialId: "",
                            name: name.trim(),
                            photo,
                            qty: newQty,
                          },
                          name.trim(),
                        )
                      ) {
                        setName("");
                        setPhoto("");
                        setNewQty(1);
                      }
                    }}
                    className="min-h-11 flex-1 rounded-lg bg-action px-4 font-bold text-title hover:bg-action-deep disabled:opacity-50"
                  >
                    {busy ? t("mat.sending") : t("mat.send")}
                  </button>
                </div>
              </div>
            </>
          ) : history.length ? (
            <div className="overflow-x-auto rounded-xl border border-line bg-card">
              <div className="flex flex-wrap gap-2 px-2 pt-2">
                {(
                  [
                    ["all", t("mat.allStation")],
                    ["mine", t("mat.myRequests")],
                    ...(view?.canLocate ? [["open", t("mat.unidentified", { n: num(openCases.length) })] as const] : []),
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={show === id}
                    onClick={() => setShow(id)}
                    className={`h-9 rounded-full border px-3 text-xs font-semibold ${show === id ? "border-header bg-header text-card" : "border-line bg-card text-title"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {accuracy !== null && view?.lookup ? (
                <p className="px-2 pt-1.5 text-sm font-bold text-title" aria-label={t("mat.accuracy", { pct: num(accuracy), days: num(view.lookup.days) })}>
                  {t("mat.accuracy", { pct: num(accuracy), days: num(view.lookup.days) })}
                </p>
              ) : null}
              {view?.lookup?.total ? (
                <p className="px-2 py-1.5 text-xs text-muted" aria-label="איתור בחשבשבת במספרים">
                  איתור ב־{num(view.lookup.days)} הימים האחרונים: {num(view.lookup.total)} בקשות · {num(view.lookup.noAi)} בלי AI · {num(view.lookup.withAi)} עם AI · {num(view.lookup.missed)} לא זוהו · {num(view.lookup.corrected)} תוקנו ביד
                </p>
              ) : null}
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-paper text-xs text-muted">
                    <th className="px-2 py-2" />
                    <th className="px-2 py-2 text-start font-semibold">
                      {t("mat.colMaterial")}
                    </th>
                    <th className="px-2 py-2 text-start font-semibold">
                      {t("mat.colQty")}
                    </th>
                    <th className="px-2 py-2 text-start font-semibold">
                      {t("mat.colSent")}
                    </th>
                    {view?.purchasing ? (
                      <th className="px-2 py-2 text-start font-semibold">
                        {t("mat.colStatus")}
                      </th>
                    ) : null}
                    <th className="whitespace-nowrap px-2 py-2 text-start font-semibold">
                      {t("mat.colBy")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {listed.map((h) => (
                    <tr key={h.id} className="border-t border-line text-title">
                      <td className="w-12 px-2 py-2">
                        <Thumb src={h.photo} size="size-9" />
                      </td>
                      <td className="px-2 py-2">
                        {h.name}
                        {view?.canLocate ? <ItemLine item={h.item} busy={busy} onLocate={() => void locate(h.id)} onLock={(key) => void lock(h.id, key)} onHandled={() => void handled(h.id, h.item?.typo?.itemKey ?? "")} /> : h.order ? <OrderLine order={h.order} /> : null}
                      </td>
                      <td className="px-2 py-2">{num(h.qty)}</td>
                      <td className="px-2 py-2">
                        {h.sentAt ? (
                          <span className="whitespace-nowrap">
                            <span className="rounded-full bg-run px-2 py-0.5 text-xs font-bold text-run-ink">
                              {t("mat.pillSent")}
                            </span>{" "}
                            {fmtDateTime(h.sentAt)}
                          </span>
                        ) : view?.mail === false ? (
                          <span className="rounded-full bg-paper px-2 py-0.5 text-xs font-bold text-muted">{t("mat.pillTasked")}</span>
                        ) : (
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="rounded-full bg-hold px-2 py-0.5 text-xs font-bold text-hold-ink"
                              title={h.error ? server(h.error) : undefined}
                            >
                              {t("mat.pillFailed")}
                            </span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void resend(h.id)}
                              className="text-xs font-semibold text-action-ink underline disabled:opacity-50"
                            >
                              {t("mat.resend")}
                            </button>
                          </span>
                        )}
                      </td>
                      {h.purchase ? (
                        <td className="px-2 py-2">
                          <PurchaseStatus p={h.purchase} />
                        </td>
                      ) : view?.purchasing ? (
                        <td />
                      ) : null}
                      <td className="px-2 py-2">{h.by}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">{t("mat.noHistory")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
