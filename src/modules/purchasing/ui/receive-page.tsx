import { Link } from "@tanstack/react-router";
import { decimalOr } from "@/lib/decimal-text";
import { Camera, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { fmtDate, fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { receiveReadNote, receiveSubmit, receiveToday, type ReceiveToday } from "@/modules/purchasing/api";
import { checkReceipt, recentPo, type OpenPo, type ReceiptNote } from "@/modules/purchasing/rules/receipt";
import { qtyByLine } from "@/modules/purchasing/rules/note-memory";

/**
 * קבלת סחורה (מודול הרכש, חלק 5 — בעלים 12.11: "תמונה שהמחסנאי קולט דרך הטלפון בודק אחד מול השני").
 * בטלפון: בוחרים הזמנה פתוחה, מזינים מה הגיע (ממולא ביתרה), מצלמים את תעודת המשלוח של הספק, ומאשרים. בלי מחירים.
 * חסר או עודף — מוצג לפני האישור, ואחריו נפתחת משימה לאדמיניסטרציה. הבקשות של התחנות ששויכו להזמנה מתעדכנות מיד.
 * מסך מחסן כמו סריקת המשטחים: ארבע השפות (src/routes/_app.tsx WORKER).
 * חלק 6: אחרי הצילום (או PDF סרוק) התעודה נקראת ב־AI — "הגיע" מתמלא לפי התעודה, ומה שהתעודה אומרת אחרת נכנס לאזהרות.
 */
const poKey = (p: OpenPo) => `${p.supplierKey}|${p.number}`;


const RECEIPT_STATE: Record<string, MessageKey> = { "": "rcv.stateWait", file: "rcv.stateFile", verified: "rcv.stateVerified", mismatch: "rcv.stateMismatch" };

export async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("photo"));
      el.src = url;
    });
    // תעודה צריכה להיות קריאה: עד 1600 פיקסלים בצד הארוך
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** PDF סרוק: כמו שהוא, עד 4MB */
export function pdfData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > 3_000_000) return reject(new Error("big"));
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("read"));
    r.readAsDataURL(file);
  });
}

export function ReceivePage() {
  const { t, server, num } = useT();
  const [view, setView] = useState<ReceiveToday | null>(null);
  const [reading, setReading] = useState(false);
  const [search, setSearch] = useState("");
  const [showOld, setShowOld] = useState(false);
  const [picked, setPicked] = useState<string>("");
  const [qty, setQty] = useState<Record<number, string>>({});
  const [photo, setPhoto] = useState("");
  const [noteNumber, setNoteNumber] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ id: string; number: string; warn: string[] } | null>(null);
  const [noteRead, setNoteRead] = useState<ReceiptNote | null>(null);
  // השיוך של כל שורה בתעודה לשורה בהזמנה (null = לא בהזמנה): מוצע מהזיכרון של הספק / מהשם, המחסנאי מתקן
  const [pairs, setPairs] = useState<(number | null)[]>([]);
  const [readState, setReadState] = useState<"" | "reading" | "done" | "failed">("");
  const [readError, setReadError] = useState("");

  const load = useCallback(async (read: boolean) => {
    if (read) setReading(true);
    const res = await receiveToday({ data: { read } });
    if (read) setReading(false);
    if (res.ok) {
      setView(res.data);
      setError("");
    } else setError(res.error);
  }, []);

  useEffect(() => {
    void load(false).then(() => load(true));
  }, [load]);

  const po = view?.pos.find((p) => poKey(p) === picked) ?? null;
  const today = israelYmd();
  const oldCount = useMemo(() => (view?.pos ?? []).filter((p) => !recentPo(p, today)).length, [view, today]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (view?.pos ?? []).filter((p) =>
      q
        ? String(p.number).includes(q) || p.supplierName.toLowerCase().includes(q) || p.lines.some((l) => l.itemKey.toLowerCase().includes(q) || l.itemName.toLowerCase().includes(q))
        : showOld || recentPo(p, today),
    );
  }, [view, search, showOld, today]);

  function pick(p: OpenPo) {
    setPicked(poKey(p));
    setQty(Object.fromEntries(p.lines.map((l) => [l.lineId, String(l.open)])));
    setPhoto("");
    setNoteNumber("");
    setNote("");
    setDone(null);
    setError("");
    setNoteRead(null);
    setPairs([]);
    setReadState("");
    setReadError("");
  }

  /** הצילום / הסריקה נכנסו: קריאת התעודה מול ההזמנה ומילוי מוקדם */
  async function gotPhoto(data: string, p: OpenPo) {
    setPhoto(data);
    setNoteRead(null);
    setReadError("");
    setReadState("reading");
    const res = await receiveReadNote({ data: { photo: data, poNumber: p.number, supplierKey: p.supplierKey } });
    if (!res.ok) {
      setReadState("failed");
      setReadError(res.error);
      return;
    }
    setNoteRead(res.data);
    setPairs((res.data.lines ?? []).map((l) => l.lineId));
    setReadState("done");
    const read = res.data;
    setQty((q) => ({ ...q, ...Object.fromEntries(Object.entries(read.qty).map(([k, v]) => [Number(k), String(v)])) }));
    if (read.noteNumber) setNoteNumber((n) => n || read.noteNumber);
  }

  const input = po ? po.lines.map((l) => ({ lineId: l.lineId, qty: decimalOr(qty[l.lineId] ?? "", 0) })) : [];
  const noteLines = noteRead?.lines ?? [];
  const shownNote =
    noteRead && noteLines.length
      ? {
          ...noteRead,
          qty: qtyByLine(noteLines.map((l, i) => ({ ...l, lineId: pairs[i] ?? null }))),
          extra: noteLines.filter((_, i) => (pairs[i] ?? null) === null).map((d) => [d.code, d.name].filter(Boolean).join(" ") + (d.qty ? ` × ${num(d.qty)}` : "")),
        }
      : noteRead;
  const check = po ? checkReceipt(po, input, Boolean(photo), shownNote) : null;

  /** שורה בתעודה שויכה לשורה אחרת בהזמנה: הכמות שהגיעה מתמלאת מהתעודה */
  function repair(i: number, lineId: number | null) {
    const next = pairs.map((p, k) => (k === i ? lineId : p));
    setPairs(next);
    const q = qtyByLine(noteLines.map((l, k) => ({ ...l, lineId: next[k] ?? null })));
    setQty((cur) => ({ ...cur, ...Object.fromEntries(Object.entries(q).map(([k, v]) => [Number(k), String(v)])) }));
  }

  async function submit() {
    if (!po || !check || check.stop.length) return;
    setBusy(true);
    const res = await receiveSubmit({ data: { poNumber: po.number, supplierKey: po.supplierKey, lines: input.filter((x) => x.qty > 0), noteNumber, photo, note, noteRead, pairs: noteLines.length ? pairs : undefined } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setDone(res.data);
    setPicked("");
    void load(false);
  }

  const hashLine =
    view?.hash.state === "offline" || view?.hash.state === "error"
      ? `${t("rcv.hashDown", { error: server(view.hash.error ?? "") })}${view.at ? ` · ${fmtDateTime(view.at)}` : ""}`
      : view?.at
        ? t("rcv.hashAt", { at: fmtDateTime(view.at) })
        : t("rcv.hashNever");

  return (
    <Shell
      title={t("rcv.title")}
      backTo="/"
      actions={
        <BarButton tone="ghost" disabled={reading} onClick={() => void load(true)}>
          <RefreshCw className={`size-4 ${reading ? "animate-spin" : ""}`} aria-hidden /> {t("rcv.refresh")}
        </BarButton>
      }
    >
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-3 p-3">
        <Link to="/receive/scan" id="scan-receive-link" className="rounded-xl bg-action p-3 text-center font-bold text-title hover:bg-action-deep">
          {t("rs.link")}
        </Link>
        <Link to="/receive/paper" id="paper-receive-link" className="rounded-xl border border-line bg-card p-3 text-center font-bold text-action-ink hover:bg-paper">
          {t("pin.title")} · {t("pin.titleHint")}
        </Link>
        <p className="text-xs text-muted">{hashLine}</p>
        <Note text={server(error)} />
        {done ? (
          <section className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3">
            <p className="text-lg font-bold text-run-ink">{t("rcv.saved", { number: done.number })}</p>
            {done.warn.length ? (
              <ul className="list-inside list-disc text-sm text-late-ink">
                {done.warn.map((w) => (
                  <li key={w}>{server(w)}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t("rcv.allArrived")}</p>
            )}
            {done.warn.length ? <p className="text-xs text-muted">{t("rcv.alertSent")}</p> : null}
            <div className="flex flex-wrap gap-2">
              <BarButton onClick={() => setDone(null)}>{t("rcv.another")}</BarButton>
              <Link to="/receive/$id" params={{ id: done.id }} className="self-center text-sm font-semibold text-action-ink underline">
                {t("rcv.details")}
              </Link>
            </div>
          </section>
        ) : po && check ? (
          <section className="flex flex-col gap-3 rounded-xl border border-line bg-card p-3">
            <div>
              <p className="text-lg font-bold text-title">{po.supplierName || po.supplierKey}</p>
              <p className="text-sm text-muted">
                {t("rcv.po", { number: po.number })}
                {po.date ? ` · ${fmtDate(po.date)}` : ""}
                {po.due ? ` · ${t("rcv.due", { date: fmtDate(po.due) })}` : ""}
              </p>
            </div>
            <ul className="flex flex-col divide-y divide-line">
              {po.lines.map((l) => (
                <li key={l.lineId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0 flex-1">
                    <b className="block text-title">{l.itemName || l.itemKey}</b>
                    <span className="text-xs text-muted">
                      {l.itemKey} · {t("rcv.ordered", { n: num(l.qty) })}
                      {l.received ? ` · ${t("rcv.received", { n: num(l.received) })}` : ""} · {t("rcv.open", { n: num(l.open) })}
                    </span>
                    {shownNote?.qty[l.lineId] !== undefined ? (
                      <span className="mt-0.5 inline-block rounded-full bg-paper px-2 py-0.5 text-xs font-semibold text-title ring-1 ring-line">{t("rcv.inNote", { n: num(shownNote.qty[l.lineId]!) })}</span>
                    ) : null}
                  </span>
                  <label className="flex items-center gap-2 text-sm">
                    {t("rcv.arrived")}
                    <input
                      id={`qty-${l.lineId}`}
                      className="h-12 w-28 rounded-lg border border-line bg-card px-2 text-lg"
                      inputMode="decimal"
                      value={qty[l.lineId] ?? ""}
                      onChange={(e) => setQty((q) => ({ ...q, [l.lineId]: e.target.value }))}
                    />
                  </label>
                </li>
              ))}
            </ul>
            <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line p-4 text-sm text-muted">
              {photo.startsWith("data:application/pdf") ? (
                <span className="font-semibold text-title">{t("rcv.scanAdded")}</span>
              ) : photo ? (
                <img src={photo} alt={t("rcv.photoAlt")} className="max-h-64 rounded-lg" />
              ) : (
                <Camera className="size-8" aria-hidden />
              )}
              {photo ? t("rcv.photoAgain") : t("rcv.photoTake")}
              <input
                id="receipt-photo"
                type="file"
                accept="image/*"
                capture="environment"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void shrink(f).then((d) => gotPhoto(d, po), () => setError(t("rcv.photoFail")));
                }}
              />
            </label>
            <label className="cursor-pointer self-center text-sm font-semibold text-action-ink underline">
              {t("rcv.scanPdf")}
              <input
                id="receipt-pdf"
                type="file"
                accept="application/pdf"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void pdfData(f).then((d) => gotPhoto(d, po), () => setError(t("rcv.photoFail")));
                }}
              />
            </label>
            {readState === "reading" ? <p className="text-sm text-muted">{t("rcv.reading")}</p> : null}
            {readState === "done" && noteRead ? (
              <p className="text-sm text-muted">
                {Object.keys(noteRead.qty).length || noteRead.extra.length ? t("rcv.readDone", { number: noteRead.noteNumber || "—", n: Object.keys(noteRead.qty).length }) : t("rcv.readNone")}
              </p>
            ) : null}
            {readState === "failed" ? <p className="text-sm text-risk-ink">{server(readError)}</p> : null}
            {noteRead?.duplicate ? <p className="text-sm font-semibold text-late-ink">⛔ {t("rcv.duplicate", { what: server(noteRead.duplicate) })}</p> : null}
            {noteLines.length ? (
              <div className="flex flex-col gap-2 rounded-lg border border-line p-2">
                <p className="text-sm font-bold text-title">{t("rcv.noteLines")}</p>
                {noteLines.map((d, i) => (
                  <label key={`${i}-${d.code}-${d.name}`} className="flex flex-col gap-1 text-sm">
                    <span className="text-ink">
                      <bdi>{[d.code, d.name].filter(Boolean).join(" · ")}</bdi> × {num(d.qty)}
                      {d.by === "memory" && pairs[i] === d.lineId ? <span className="ms-2 rounded-full bg-run px-2 py-0.5 text-xs font-bold text-run-ink">{t("rcv.fromMemory")}</span> : null}
                    </span>
                    <select id={`note-line-${i}`} className="h-11 rounded-lg border border-line bg-card px-2" value={pairs[i] ?? ""} onChange={(e) => repair(i, e.target.value ? Number(e.target.value) : null)}>
                      <option value="">{t("rcv.notOnOrder")}</option>
                      {po.lines.map((l) => (
                        <option key={l.lineId} value={l.lineId}>
                          {l.itemKey} · {l.itemName}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            ) : null}
            <label className="flex flex-col gap-1 text-sm">
              {t("rcv.noteNumber")}
              <input id="note-number" className="h-11 rounded-lg border border-line bg-card px-2" dir="ltr" value={noteNumber} onChange={(e) => setNoteNumber(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("rcv.note")}
              <input id="receipt-note" className="h-11 rounded-lg border border-line bg-card px-2" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            {check.stop.length || check.warn.length ? (
              <div className="flex flex-col gap-1 text-sm">
                {check.stop.map((s) => (
                  <p key={s} className="font-semibold text-late-ink">
                    ⛔ {server(s)}
                  </p>
                ))}
                {check.warn.map((s) => (
                  <p key={s} className="text-risk-ink">
                    ⚠ {server(s)}
                  </p>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy || check.stop.length > 0} onClick={() => void submit()}>
                {busy ? t("rcv.saving") : t("rcv.confirm")}
              </BarButton>
              <BarButton tone="ghost" disabled={busy} onClick={() => setPicked("")}>
                {t("rcv.back")}
              </BarButton>
            </div>
          </section>
        ) : (
          <>
            <input id="po-search" className="h-11 rounded-lg border border-line bg-card px-3" placeholder={t("rcv.search")} value={search} onChange={(e) => setSearch(e.target.value)} />
            {!view ? <p className="text-sm text-muted">{t("rcv.loading")}</p> : null}
            {view && !shown.length ? <p className="text-sm text-muted">{search ? t("rcv.noneMatch") : t("rcv.none")}</p> : null}
            <ul className="flex flex-col gap-2">
              {shown.map((p) => (
                <li key={poKey(p)}>
                  <button type="button" onClick={() => pick(p)} className="flex w-full flex-col gap-0.5 rounded-xl border border-line bg-card p-3 text-start hover:bg-paper">
                    <b className="text-title">{p.supplierName || p.supplierKey}</b>
                    <span className="text-sm text-muted">
                      {t("rcv.po", { number: p.number })}
                      {p.due ? ` · ${t("rcv.due", { date: fmtDate(p.due) })}` : ""} · {t("rcv.lines", { n: p.lines.length })}
                    </span>
                    <span className="truncate text-xs text-muted">{[...new Set(p.lines.map((l) => l.itemName || l.itemKey))].join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
            {!search.trim() && oldCount ? (
              <button type="button" className="self-center text-sm font-semibold text-action-ink underline" onClick={() => setShowOld((v) => !v)}>
                {showOld ? t("rcv.oldHide") : t("rcv.oldShow", { n: oldCount })}
              </button>
            ) : null}
          </>
        )}

        {view?.recent.length ? (
          <section className="flex flex-col gap-1">
            <h2 className="text-sm font-bold text-title">{t("rcv.recent")}</h2>
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
              {view.recent.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <Link to="/receive/$id" params={{ id: r.id }} className="font-semibold text-action-ink underline">
                    {r.numberText}
                  </Link>
                  <span className="min-w-0 flex-1 truncate text-muted">
                    {r.supplierName || r.supplierKey} · {t("rcv.po", { number: r.poNumber ?? "—" })} · {fmtDateTime(r.at)} · {r.by}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${r.hashState === "verified" ? "bg-run text-run-ink" : r.hashState === "mismatch" ? "bg-late text-late-ink" : "bg-wait text-ink"}`}>
                    {RECEIPT_STATE[r.hashState] ? t(RECEIPT_STATE[r.hashState]!) : r.hashState}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Shell>
  );
}
