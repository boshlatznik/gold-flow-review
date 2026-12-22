import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { loadBook, makeT, type Lang } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { waSignDoc, waSignProblem, waSignSubmit, waSignView, type DeliveryDoc } from "@/lib/mes/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { WA_REASONS, type WaReason } from "@/lib/mes/rules/wa-sign";
import type { WaPage } from "@/lib/mes/wa-sign.server";

/** התעודה המודפסת נטענת רק כשפותחים אותה */
const DeliverySheet = lazy(() => import("@/components/packing-list").then((m) => ({ default: m.DeliverySheet })));
const A4_PX = 794;

/**
 * /w/<קוד> — הלקוח חותם על תעודות המשלוח שלו מקישור בוואטסאפ (הבעלים 2.12; docs/specs/whatsapp-sign.md §4). בלי התחברות, בלי מחירים.
 * כל התעודות הפתוחות של הלקוח (לא רק אלה שבהודעה), חתימה על אחת או כמה יחד, כמות חלקית לשורה עם סיבה, הערה, שם וחתימה.
 * החתימה עצמה — אותה רשומת POD כמו נהג או קישור (api/wa-sign, wa-sign.server).
 */
export const Route = createFileRoute("/w/$token")({
  component: WaSignPage,
  head: () => ({ meta: [{ title: "אות הזהב · חתימה על תעודות" }, { name: "robots", content: "noindex" }] }),
});

type LineEdit = { received: string; reason: WaReason | "" };
type NoteEdit = { lines: Record<string, LineEdit>; note: string; open: Record<string, boolean> };
const BTN = "min-h-12 rounded-xl border border-line bg-card px-4 font-semibold";
const GOLD = "min-h-12 rounded-xl bg-action px-4 font-semibold text-title disabled:opacity-50";
const num = (n: number) => n.toLocaleString("he-IL");

function useBook(lang: Lang) {
  const [, setLoaded] = useState(0);
  useEffect(() => {
    let live = true;
    void loadBook(lang).then(() => live && setLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, [lang]);
  return makeT(lang).t;
}

function WaSignPage() {
  const { token } = Route.useParams();
  const [page, setPage] = useState<WaPage | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, NoteEdit>>({});
  const [view, setView] = useState<{ kind: "list" } | { kind: "note"; id: string } | { kind: "pad"; ids: string[] } | { kind: "done"; signed: string[]; gaps: number; by: string } | { kind: "problem" } | { kind: "reported" }>({ kind: "list" });
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [sheet, setSheet] = useState<DeliveryDoc | "loading" | null>(null);
  const [width, setWidth] = useState(0);
  const pad = useRef<SignPadHandle>(null);
  const lang: Lang = page?.lang === "en" ? "en" : "he";
  const t = useBook(lang);
  const dir = lang === "en" ? "ltr" : "rtl";

  async function load(first = false) {
    const r = await waSignView({ data: { token } }).catch(() => null);
    if (!r) return setError(t("wp.failed"));
    if (!r.ok) {
      setError(r.error);
      return setPage((p) => (p === undefined ? null : p));
    }
    setPage(r.data);
    if (r.data) {
      const open = r.data.notes.map((n) => n.id);
      setPicked((cur) => (first ? open : cur.filter((id) => open.includes(id))));
      if (first) setName(r.data.signer);
    }
  }
  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const edit = (id: string): NoteEdit => edits[id] ?? { lines: {}, note: "", open: {} };
  const patch = (id: string, f: (e: NoteEdit) => NoteEdit) => setEdits((cur) => ({ ...cur, [id]: f(cur[id] ?? { lines: {}, note: "", open: {} }) }));
  /** השורות שהשתנו בתעודה, כמו שהשרת מקבל אותן */
  const changed = (id: string) =>
    Object.entries(edit(id).lines)
      .filter(([, l]) => l.received !== "")
      .map(([lineId, l]) => ({ lineId, received: Number(l.received), reason: l.reason }));
  const hasPartial = (id: string) => {
    const note = page?.notes.find((n) => n.id === id);
    return changed(id).some((c) => note?.lines.find((l) => l.lineId === c.lineId)?.qty !== c.received);
  };
  const reasonLabel = (r: WaReason | "") => (r ? t(`wp.r.${r}` as MessageKey) : "");

  async function openNote(id: string) {
    setSheet("loading");
    setWidth(Math.min(window.innerWidth, A4_PX));
    const r = await waSignDoc({ data: { token, id } }).catch(() => null);
    if (r?.ok && r.data) return setSheet(r.data);
    setSheet(null);
    setError(r && !r.ok ? r.error : t("wp.dead"));
  }

  async function submit(ids: string[]) {
    setError("");
    if (!ids.length) return setError(t("wp.none"));
    if (!name.trim()) return setError(t("wp.needName"));
    const png = pad.current?.png();
    if (!png) return setError(t("wp.needSign"));
    setBusy(true);
    const notes = ids.map((id) => ({ id, lines: changed(id), note: edit(id).note }));
    const r = await waSignSubmit({ data: { token, signer: name.trim(), png, notes } }).catch(() => null);
    setBusy(false);
    if (!r) return setError(t("wp.failed"));
    if (!r.ok) {
      setError(r.error);
      // משהו השתנה בינתיים (תעודה נסגרה): הרשימה מתעדכנת
      await load();
      return;
    }
    setEdits((cur) => Object.fromEntries(Object.entries(cur).filter(([id]) => !ids.includes(id))));
    setView({ kind: "done", signed: r.data.signed, gaps: r.data.gaps, by: name.trim() });
    await load();
  }

  async function report() {
    if (!problem.trim()) return;
    setBusy(true);
    const r = await waSignProblem({ data: { token, text: problem.trim(), ids: picked } }).catch(() => null);
    setBusy(false);
    if (r?.ok) setView({ kind: "reported" });
    else setError(r && !r.ok ? r.error : t("wp.failed"));
  }

  if (page === undefined) return <main dir="rtl" className="grid min-h-screen place-items-center bg-background p-6 text-sm text-muted">…</main>;
  if (page === null) {
    return (
      <main dir={dir} className="grid min-h-screen place-items-center bg-background p-6 text-center">
        <div className="grid max-w-sm gap-2">
          <h1 className="text-xl font-bold">{t("wp.dead")}</h1>
          <p className="text-sm text-muted">{error && error !== t("wp.dead") ? error : t("wp.deadText")}</p>
        </div>
      </main>
    );
  }

  const header = (
    <header className="bg-header px-4 pb-3 pt-4 text-white">
      <p className="text-xs font-extrabold tracking-wide text-action">GOLD LETTER · אות הזהב</p>
      <h1 className="mt-1 text-lg font-bold text-white">
        {page.customer} · {t("wp.title")}
      </h1>
      <p className="mt-0.5 text-xs opacity-80">{t("wp.to", { who: page.signer, phone: page.phone, until: fmtDateTime(page.expiresAt) })}</p>
    </header>
  );
  const errorLine = error ? (
    <p role="alert" className="font-semibold text-late-ink">
      {error}
    </p>
  ) : null;

  if (view.kind === "reported") {
    return (
      <main dir={dir} className="grid min-h-screen place-items-center bg-background p-6 text-center">
        <h1 className="text-xl font-bold">{t("wp.sent")}</h1>
      </main>
    );
  }

  if (view.kind === "done") {
    const left = page.notes.length;
    return (
      <main dir={dir} className="min-h-screen bg-background">
        {header}
        <section className="grid gap-3 p-4 text-center" role="status">
          <div className="mx-auto grid size-20 place-items-center rounded-full bg-run text-4xl text-run-ink" aria-hidden>
            ✓
          </div>
          <h2 className="text-xl font-bold">{t("wp.doneTitle", { n: view.signed.length })}</h2>
          <p className="text-sm text-muted">{t("wp.doneBy", { who: view.by })}</p>
          <ul className="grid gap-1 rounded-xl border border-line bg-card p-3 text-start" data-testid="wa-done">
            {view.signed.map((no) => (
              <li key={no} className="flex items-center gap-2">
                <span className="rounded-full bg-run px-2 text-xs font-semibold text-run-ink">{t("wp.signedTag")}</span>
                <bdi dir="ltr" className="font-semibold">
                  {no}
                </bdi>
              </li>
            ))}
          </ul>
          {view.gaps ? <p className="text-sm font-semibold text-late-ink">{t("wp.doneGap")}</p> : null}
          {left ? (
            <div className="grid gap-2 rounded-xl border border-action/40 bg-card p-3">
              <b>{t("wp.left", { n: left })}</b>
              <button type="button" className={GOLD} onClick={() => setView({ kind: "list" })}>
                {t("wp.back")}
              </button>
            </div>
          ) : (
            <p className="text-sm text-muted">{t("wp.close")}</p>
          )}
        </section>
      </main>
    );
  }

  if (view.kind === "pad") {
    const ids = view.ids;
    const nos = page.notes.filter((n) => ids.includes(n.id));
    return (
      <main dir={dir} className="min-h-screen bg-background">
        <div className="border-b border-line bg-card px-3 py-2">
          <b>{t("wp.padTitle", { n: ids.length })}</b>
          <p className="text-xs text-muted">
            {nos.map((n) => `${n.docNo}${hasPartial(n.id) ? ` (${t("wp.partialChip")})` : ""}`).join(" · ")}
          </p>
        </div>
        <div className="grid gap-2 p-2">
          <SignPad ref={pad} lang={lang} disabled={busy} />
          <label className="grid gap-1 text-sm font-semibold">
            {t("wp.name")}
            <input className="h-12 rounded-lg border border-line bg-card px-3 text-base" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
          <p className="rounded-lg bg-wait p-2 text-xs">{t("wp.confirm", { n: ids.length })}</p>
          {errorLine}
          <div className="grid grid-cols-[1fr_2fr] gap-2">
            <button type="button" className={BTN} disabled={busy} onClick={() => setView({ kind: "list" })}>
              {t("wp.cancel")}
            </button>
            <button type="button" className={GOLD} disabled={busy} onClick={() => void submit(ids)}>
              {t("wp.ok")}
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (view.kind === "note") {
    const note = page.notes.find((n) => n.id === view.id);
    if (!note) {
      setView({ kind: "list" });
      return null;
    }
    const e = edit(note.id);
    const gaps = note.lines.flatMap((l) => {
      const le = e.lines[l.lineId];
      return le && le.received !== "" && Number(le.received) !== l.qty ? [{ l, le }] : [];
    });
    return (
      <main dir={dir} className="min-h-screen bg-background pb-48">
        <header className="bg-header px-4 pb-3 pt-4 text-white">
          <button type="button" className="text-sm font-bold text-action" onClick={() => setView({ kind: "list" })}>
            {t("wp.back")}
          </button>
          <h1 className="mt-1 text-lg font-bold text-white">
            <bdi dir="ltr">{note.docNo}</bdi> · {fmtDate(note.date)}
          </h1>
          <p className="text-xs opacity-80">
            {page.customer}
            {note.shipTo ? ` · ${note.shipTo}` : ""} ·{" "}
            <button type="button" className="underline" onClick={() => void openNote(note.id)}>
              {t("wp.openNote")}
            </button>
          </p>
        </header>
        <section className="grid gap-3 p-3">
          <ul className="grid gap-0 rounded-xl border border-line bg-card px-3" aria-label={note.docNo}>
            {note.lines.map((l) => {
              const le = e.lines[l.lineId];
              const editing = e.open[l.lineId];
              return (
                <li key={l.lineId} className="grid gap-1 border-t border-line py-3 first:border-t-0">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <b>{l.description || l.item}</b>
                      <p className="text-xs text-muted">{l.item}</p>
                    </div>
                    <b dir="ltr" className={editing ? "text-muted line-through" : ""}>
                      {num(l.qty)}
                    </b>
                  </div>
                  {editing ? (
                    <div className="grid gap-2 rounded-lg bg-late/10 p-2">
                      <label className="grid gap-1 text-sm font-semibold">
                        {t("wp.received")}
                        <span className="flex items-center gap-2">
                          <input
                            inputMode="numeric"
                            dir="ltr"
                            className="h-12 flex-1 rounded-lg border border-line bg-card px-3 text-end text-base font-bold"
                            value={le?.received ?? ""}
                            onChange={(ev) => patch(note.id, (x) => ({ ...x, lines: { ...x.lines, [l.lineId]: { received: ev.target.value.replace(/[^\d]/g, ""), reason: x.lines[l.lineId]?.reason ?? "" } } }))}
                          />
                          <span className="text-sm text-muted">{t("wp.of", { n: num(l.qty) })}</span>
                        </span>
                      </label>
                      <div role="radiogroup" aria-label={t("wp.reason")} className="grid grid-cols-3 gap-2">
                        {WA_REASONS.map((r) => (
                          <button
                            key={r}
                            type="button"
                            role="radio"
                            aria-checked={le?.reason === r}
                            className={`min-h-11 rounded-lg border text-sm font-semibold ${le?.reason === r ? "border-late-ink bg-late/20 text-late-ink" : "border-line bg-card"}`}
                            onClick={() => patch(note.id, (x) => ({ ...x, lines: { ...x.lines, [l.lineId]: { received: x.lines[l.lineId]?.received ?? "", reason: r } } }))}
                          >
                            {reasonLabel(r)}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="justify-self-end text-sm text-muted underline"
                        onClick={() =>
                          patch(note.id, (x) => {
                            const lines = { ...x.lines };
                            delete lines[l.lineId];
                            return { ...x, lines, open: { ...x.open, [l.lineId]: false } };
                          })
                        }
                      >
                        {t("wp.undoChange")}
                      </button>
                    </div>
                  ) : (
                    <p className="text-sm">
                      <span className="font-semibold text-run-ink">✓ {t("wp.fullOk")}</span> ·{" "}
                      <button type="button" className="font-semibold text-action-ink underline" onClick={() => patch(note.id, (x) => ({ ...x, open: { ...x.open, [l.lineId]: true } }))}>
                        {t("wp.other")}
                      </button>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <label className="grid gap-1 text-sm font-semibold">
            {t("wp.noteField")}
            <textarea className="min-h-20 rounded-lg border border-line bg-card p-2 text-base font-normal" maxLength={500} value={e.note} onChange={(ev) => patch(note.id, (x) => ({ ...x, note: ev.target.value }))} />
          </label>
        </section>
        <div className="fixed inset-x-0 bottom-0 grid gap-2 border-t border-line bg-card p-3 shadow-lg">
          {gaps.map(({ l, le }) => (
            <p key={l.lineId} className="text-sm font-semibold text-late-ink">
              {l.description || l.item}: {t("wp.lineGap", { got: num(Number(le.received)), sent: num(l.qty), reason: reasonLabel(le.reason) })}
            </p>
          ))}
          {errorLine}
          <button
            type="button"
            className={GOLD}
            onClick={() => {
              setError("");
              setView({ kind: "pad", ids: [note.id] });
            }}
          >
            {t("wp.signOne")}
          </button>
          <button
            type="button"
            className={BTN}
            onClick={() => {
              setPicked((cur) => (cur.includes(note.id) ? cur : [...cur, note.id]));
              setView({ kind: "list" });
            }}
          >
            {t("wp.saveBack")}
          </button>
        </div>
        {sheet ? <Sheet sheet={sheet} width={width} back={t("wp.back")} onClose={() => setSheet(null)} /> : null}
      </main>
    );
  }

  // הרשימה
  const anyPartial = picked.some(hasPartial);
  return (
    <main dir={dir} className="min-h-screen bg-background pb-36">
      {header}
      <section className="grid gap-2 p-3">
        {page.notes.length ? (
          <div className="flex items-center justify-between gap-2 text-sm">
            <b>{t("wp.count", { n: page.notes.length, m: picked.length })}</b>
            <button type="button" className="font-semibold text-action-ink underline" onClick={() => setPicked(page.notes.map((n) => n.id))}>
              {t("wp.all")}
            </button>
          </div>
        ) : (
          <p className="rounded-xl border border-line bg-card p-4 text-center font-semibold">{t("wp.empty")}</p>
        )}
        <ul className="grid gap-2" data-testid="wa-notes">
          {page.notes.map((n) => {
            const on = picked.includes(n.id);
            return (
              <li key={n.id} className={`grid gap-1 rounded-xl border bg-card p-3 ${on ? "border-action ring-1 ring-action" : "border-line"}`}>
                <div className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    className="size-6 shrink-0"
                    aria-label={n.docNo}
                    checked={on}
                    onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, n.id] : cur.filter((x) => x !== n.id)))}
                  />
                  <div className="min-w-0">
                    <button type="button" className="font-bold text-action-ink underline underline-offset-2" onClick={() => void openNote(n.id)} title={t("wp.openNote")}>
                      <bdi dir="ltr">{n.docNo}</bdi>
                    </button>
                    <p className="text-xs text-muted">
                      {fmtDate(n.date)} · {t("wp.lines", { n: n.lines.length })}
                      {n.pallets ? ` · ${t("wp.pallets", { n: n.pallets })}` : ""}
                    </p>
                  </div>
                  <button type="button" className="ms-auto min-h-11 rounded-lg border border-action bg-action/10 px-4 font-bold text-action-ink" onClick={() => setView({ kind: "note", id: n.id })}>
                    {t("wp.sign")}
                  </button>
                </div>
                {n.shipTo ? <p className="text-xs text-muted">{n.shipTo}</p> : null}
                {hasPartial(n.id) ? <span className="w-fit rounded-full bg-late/15 px-2 text-xs font-bold text-late-ink">{t("wp.partialChip")}</span> : null}
              </li>
            );
          })}
        </ul>
        {page.recent.length ? (
          <>
            <p className="mt-2 text-xs font-semibold text-muted">{t("wp.recent")}</p>
            <ul className="grid gap-1 opacity-60">
              {page.recent.map((r) => (
                <li key={r.docNo + r.at} className="flex items-center gap-2 rounded-lg border border-line bg-card p-2 text-sm">
                  <span className="rounded-full bg-run px-2 text-xs font-semibold text-run-ink">{t("wp.signedTag")}</span>
                  <bdi dir="ltr">{r.docNo}</bdi>
                  <span className="text-xs text-muted">
                    {fmtDateTime(r.at)} · {r.signer}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {view.kind === "problem" ? (
          <div className="grid gap-2 rounded-xl border border-line bg-card p-3">
            <label className="grid gap-1 text-sm font-semibold">
              {t("wp.what")}
              <textarea className="min-h-24 rounded-lg border border-line bg-card p-2 text-base font-normal" value={problem} onChange={(e) => setProblem(e.target.value)} />
            </label>
            <button type="button" className={GOLD} disabled={busy || !problem.trim()} onClick={() => void report()}>
              {t("wp.send")}
            </button>
          </div>
        ) : page.notes.length ? (
          <button type="button" className="mt-2 text-sm font-semibold text-late-ink underline" onClick={() => setView({ kind: "problem" })}>
            {t("wp.problem")}
          </button>
        ) : null}
        {view.kind === "list" || view.kind === "problem" ? errorLine : null}
      </section>
      {page.notes.length ? (
        <div className="fixed inset-x-0 bottom-0 grid gap-1 border-t border-line bg-card p-3 shadow-lg">
          <button
            type="button"
            className={`${GOLD} text-lg`}
            disabled={!picked.length}
            onClick={() => {
              setError("");
              setView({ kind: "pad", ids: page.notes.filter((n) => picked.includes(n.id)).map((n) => n.id) });
            }}
          >
            {t("wp.signMany", { n: picked.length })}
          </button>
          {anyPartial ? <p className="text-center text-xs text-muted">{t("wp.hasPartial")}</p> : null}
        </div>
      ) : null}
      {sheet ? <Sheet sheet={sheet} width={width} back={t("wp.back")} onClose={() => setSheet(null)} /> : null}
    </main>
  );
}

/** התעודה עצמה מעל הדף (העתק, בלי מחירים) */
function Sheet({ sheet, width, back, onClose }: { sheet: DeliveryDoc | "loading"; width: number; back: string; onClose: () => void }) {
  return (
    <div role="dialog" aria-label={sheet === "loading" ? "…" : docLabel(sheet.docNo)} className="fixed inset-0 z-50 overflow-auto bg-background">
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-card p-2">
        <b dir="ltr">{sheet === "loading" ? "…" : docLabel(sheet.docNo)}</b>
        <button type="button" className={BTN} onClick={onClose}>
          {back}
        </button>
      </div>
      {sheet === "loading" ? (
        <p className="p-6 text-center text-sm text-muted">…</p>
      ) : (
        <Suspense fallback={<p className="p-6 text-center text-sm text-muted">…</p>}>
          <div style={{ zoom: width / A4_PX }}>
            <DeliverySheet doc={sheet} mark="העתק" />
          </div>
        </Suspense>
      )}
    </div>
  );
}
