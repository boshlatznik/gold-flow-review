/**
 * אשף פתיחת פקע — שלב אחר שלב (rules/job-wizard.ts).
 * לקוח ושורה → פריט ומפרט (עם פקע קודמת מההיסטוריה) → כמויות וגיליונות → תהליך → חומרים → סקירה ופתיחה.
 * כל שלב נבדק לפני הבא; הטיוטה נשמרת בדפדפן (לכל משתמש). הפתיחה עצמה — אותן פונקציות כמו מסך הפתיחה והשחרור (runWizard).
 */
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BarButton, Note, Shell, TextInput, useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";
import { advanceOrder, listOpenOrders, saveReleaseLine, saveRoute, suggestCopyJobs } from "@/lib/mes/api";
import { CENTERS, SHIP_STAGE, type OrderRow } from "@/lib/mes/catalog";
import { safeLocal } from "@/lib/safe-storage";
import { hasModule } from "@/modules/registry";
import {
  canReach,
  draftKey,
  emptyDraft,
  grossFromWaste,
  JOB_TYPES,
  lineFromRow,
  nextStep,
  parseDraft,
  prevStep,
  reviewRows,
  runWizard,
  stepErrors,
  withLine,
  withSource,
  wizardQty,
  WIZARD_SPEC_KEYS,
  WIZARD_STEPS,
  type WizardDraft,
  type WizardLine,
  type WizardSource,
  type WizardStep,
} from "@/lib/mes/rules/job-wizard";

export const Route = createFileRoute("/_app/wizard")({ component: WizardScreen });



function WizardScreen() {
  const T = useT();
  const { t } = T;
  const profile = useProfile();
  const navigate = useNavigate();
  const key = draftKey(profile.userId);
  const [draft, setDraft] = useState<WizardDraft>(() => parseDraft(safeLocal.getItem(key)) ?? emptyDraft());
  const [restored] = useState(() => Boolean(parseDraft(safeLocal.getItem(key))?.line));
  const [rows, setRows] = useState<OrderRow[] | null>(null);
  const [hits, setHits] = useState<WizardSource[] | null>(null);
  const [shown, setShown] = useState<MessageKey[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ woId: string; jobNo: string } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const purchasing = hasModule(profile, "purchasing");

  // הטיוטה נשמרת בכל שינוי — יציאה, רענון או מכשיר שנסגר לא מאבדים את מה שהוקלד
  useEffect(() => {
    if (!done) safeLocal.setItem(key, JSON.stringify(draft));
  }, [draft, key, done]);

  useEffect(() => {
    void listOpenOrders().then((r) => setRows(r.ok ? r.data : []), () => setRows([]));
  }, []);

  const lineId = draft.line?.id ?? "";
  useEffect(() => {
    setHits(null);
    if (!lineId) return;
    void suggestCopyJobs({ data: lineId }).then(
      (r) => setHits(r.ok ? r.data.hits.filter((h) => !h.combo).slice(0, 8).map((h) => ({ woId: h.woId, jobNo: h.jobNo, route: h.route, perSheet: h.perSheet, jobType: h.jobType, combo: h.combo, why: h.why ?? "" })) : []),
      () => setHits([]),
    );
  }, [lineId]);

  // שלב חדש: הפוקוס לשדה הראשון, בשביל המקלדת
  useEffect(() => {
    setShown([]);
    const el = body.current?.querySelector<HTMLElement>("input, select, button[data-pick]");
    el?.focus();
  }, [draft.step]);

  const patch = (p: Partial<WizardDraft>) => setDraft((d) => ({ ...d, ...p }));
  const go = (step: WizardStep) => {
    if (canReach(draft, step)) patch({ step });
  };

  function next(e?: FormEvent) {
    e?.preventDefault();
    const errs = stepErrors(draft.step, draft);
    setShown(errs);
    if (errs.length) return;
    if (draft.step === "review") void openJob();
    else patch({ step: nextStep(draft.step) });
  }

  async function openJob() {
    setBusy(true);
    setError("");
    const res = await runWizard(
      {
        advanceOrder: (data) => advanceOrder({ data }),
        saveReleaseLine: (data) => saveReleaseLine({ data }),
        saveRoute: (data) => saveRoute({ data }),
      },
      draft,
    ).catch(() => ({ ok: false as const, error: "wiz.offline" }));
    setBusy(false);
    if (!res.ok) {
      setError(res.error.startsWith("wiz.") ? t(res.error as MessageKey) : T.server(res.error));
      return;
    }
    safeLocal.removeItem(key);
    setDone({ woId: res.data.woId, jobNo: draft.line?.jobNo ?? "" });
  }

  function reset() {
    if (!window.confirm(t("wiz.resetAsk"))) return;
    safeLocal.removeItem(key);
    setDone(null);
    setError("");
    setDraft(emptyDraft());
  }

  // Alt+חץ: שלב קודם / הבא (בכיוון הקריאה של המסך)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      const forward = T.dir === "rtl" ? e.key === "ArrowLeft" : e.key === "ArrowRight";
      e.preventDefault();
      if (forward) next();
      else patch({ step: prevStep(draft.step) });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const idx = WIZARD_STEPS.indexOf(draft.step);

  return (
    <Shell title={t("wiz.title")} backTo="/open" hint={t("wiz.hint")}>
      <div className="mx-auto grid w-full max-w-4xl gap-3 p-3">
        <nav aria-label={t("wiz.title")} className="overflow-x-auto">
          <ol className="flex min-w-max gap-1">
            {WIZARD_STEPS.map((s, i) => {
              const reach = canReach(draft, s);
              const cur = s === draft.step;
              return (
                <li key={s}>
                  <button
                    type="button"
                    onClick={() => go(s)}
                    disabled={!reach}
                    aria-current={cur ? "step" : undefined}
                    className={`flex h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${cur ? "border-action bg-action text-white" : reach ? "border-line bg-card text-ink" : "border-line bg-paper text-muted"}`}
                  >
                    <span className={`grid h-6 w-6 place-items-center rounded-full text-xs ${cur ? "bg-white/20" : "bg-action-tint text-ink"}`}>{i + 1}</span>
                    {t(`wiz.step.${s}` as MessageKey)}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {restored && draft.line && !done ? <Note text={t("wiz.restored")} /> : null}

        {done ? (
          <section className="grid gap-3 rounded-lg border border-line bg-card p-4" role="status">
            <p className="text-lg font-bold text-ink">{t("wiz.done", { job: done.jobNo })}</p>
            <div className="flex flex-wrap gap-2">
              <BarButton onClick={() => void navigate({ to: "/release", search: { wo: done.woId } as never })}>{t("wiz.toRelease")}</BarButton>
              <BarButton tone="ghost" onClick={() => { setDone(null); setDraft(emptyDraft()); }}>{t("wiz.reset")}</BarButton>
            </div>
          </section>
        ) : (
          <form onSubmit={next} className="grid gap-3 rounded-lg border border-line bg-card p-4" aria-labelledby="wiz-step-title">
            <header className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="wiz-step-title" className="text-lg font-bold text-ink">{t(`wiz.step.${draft.step}` as MessageKey)}</h2>
              <span className="text-sm text-muted">{t("wiz.stepOf", { n: idx + 1, total: WIZARD_STEPS.length })}</span>
            </header>
            <div ref={body} className="grid gap-3">
              {draft.step === "line" ? <LineStep draft={draft} rows={rows} onPick={(l) => setDraft((d) => withLine(d, l))} onCustomer={(c) => patch({ customer: c })} /> : null}
              {draft.step === "spec" ? <SpecStep draft={draft} hits={hits} onSource={(s) => setDraft((d) => withSource(d, s))} /> : null}
              {draft.step === "qty" ? <QtyStep draft={draft} patch={patch} /> : null}
              {draft.step === "route" ? <RouteStep draft={draft} patch={patch} /> : null}
              {draft.step === "materials" ? <MaterialsStep draft={draft} purchasing={purchasing} /> : null}
              {draft.step === "review" ? <ReviewStep draft={draft} /> : null}
            </div>
            {shown.length ? (
              <ul className="grid gap-1 rounded-lg border border-danger/40 bg-danger/5 p-3 text-sm text-danger" role="alert" data-wizard-errors>
                {shown.map((k) => (
                  <li key={k}>{t(k)}</li>
                ))}
              </ul>
            ) : null}
            {error ? <p className="rounded-lg border border-danger/40 bg-danger/5 p-3 text-sm text-danger" role="alert">{error}</p> : null}
            <footer className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <BarButton type="submit" disabled={busy}>{draft.step === "review" ? (busy ? t("wiz.opening") : t("wiz.open")) : t("wiz.next")}</BarButton>
              {idx > 0 ? <BarButton tone="ghost" onClick={() => patch({ step: prevStep(draft.step) })}>{t("wiz.back")}</BarButton> : null}
              <span className="flex-1" />
              <span className="hidden text-xs text-muted md:inline">{t("wiz.keys")}</span>
              <BarButton tone="ghost" onClick={reset}>{t("wiz.reset")}</BarButton>
            </footer>
          </form>
        )}
      </div>
    </Shell>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid content-start gap-1 text-sm">
      <span className="font-semibold text-ink">{label}</span>
      {children}
    </label>
  );
}

function LineStep({ draft, rows, onPick, onCustomer }: { draft: WizardDraft; rows: OrderRow[] | null; onPick: (l: WizardLine) => void; onCustomer: (c: string) => void }) {
  const { t, num } = useT();
  const customers = useMemo(() => [...new Set((rows ?? []).filter((r) => !r.aux).map((r) => r.customer))].sort(), [rows]);
  const q = draft.customer.trim();
  const lines = useMemo(() => (rows ?? []).filter((r) => !r.aux && q && r.customer === q), [rows, q]);
  return (
    <>
      <Field label={t("wiz.customer")}>
        <TextInput list="wiz-customers" value={draft.customer} placeholder={t("wiz.customerPh")} onChange={(e) => onCustomer(e.target.value)} autoComplete="off" />
        <datalist id="wiz-customers">
          {customers.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </Field>
      {rows === null ? <p className="text-sm text-muted">{t("wiz.loading")}</p> : null}
      {q && rows ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink">{t("wiz.lines")}</legend>
          {lines.length === 0 ? <p className="text-sm text-muted">{t("wiz.noLines")}</p> : null}
          {lines.map((r) => {
            const on = draft.line?.id === r.id;
            return (
              <button
                type="button"
                key={r.id}
                data-pick
                aria-pressed={on}
                onClick={() => onPick(lineFromRow(r))}
                className={`grid min-w-0 gap-0.5 rounded-lg border p-3 text-start ${on ? "border-action bg-action-tint" : "border-line bg-card hover:bg-paper"}`}
              >
                <span className="font-bold text-ink">
                  {r.jobNo} · {r.itemCode}
                </span>
                <span className="text-sm text-ink [overflow-wrap:anywhere]">{[r.description, r.lot].filter(Boolean).join(" · ")}</span>
                <span className="text-sm text-muted">
                  {num(r.qtyOrdered)} · {t("wiz.due", { date: r.dueDate })}
                </span>
              </button>
            );
          })}
        </fieldset>
      ) : null}
      <p className="text-sm">
        <Link to="/order" className="font-semibold text-action underline underline-offset-2">
          {t("wiz.newOrder")}
        </Link>
      </p>
    </>
  );
}

function SpecStep({ draft, hits, onSource }: { draft: WizardDraft; hits: WizardSource[] | null; onSource: (s: WizardSource | null) => void }) {
  const T = useT();
  const { t } = T;
  const line = draft.line!;
  const specs = WIZARD_SPEC_KEYS.filter((k) => line.spec[k]);
  return (
    <>
      <div className="grid gap-1">
        <p className="font-bold text-ink">
          {line.itemCode} · {line.description}
        </p>
        <p className="text-xs text-muted">{t("wiz.fromOrder")}</p>
        {specs.length ? (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {specs.map((k) => (
              <div key={k} className="rounded-lg border border-line p-2">
                <dt className="text-xs text-muted">{t(`wiz.spec.${k}` as MessageKey)}</dt>
                <dd className="font-semibold text-ink [overflow-wrap:anywhere]">{line.spec[k]}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-semibold text-ink">{t("wiz.history")}</legend>
        {hits === null ? <p className="text-sm text-muted">{t("wiz.loading")}</p> : null}
        {hits && hits.length === 0 ? <p className="text-sm text-muted">{t("wiz.noHistory")}</p> : null}
        <button type="button" data-pick aria-pressed={!draft.copy} onClick={() => onSource(null)} className={`rounded-lg border p-3 text-start ${!draft.copy ? "border-action bg-action-tint" : "border-line"}`}>
          {t("wiz.noCopy")}
        </button>
        {(hits ?? []).map((h) => {
          const on = draft.copy && draft.source?.woId === h.woId;
          return (
            <button type="button" key={h.woId} aria-pressed={on} onClick={() => onSource(h)} className={`grid gap-0.5 rounded-lg border p-3 text-start ${on ? "border-action bg-action-tint" : "border-line hover:bg-paper"}`}>
              <span className="font-bold text-ink">{t("wiz.copyFrom", { job: h.jobNo })}</span>
              <span className="text-sm text-muted [overflow-wrap:anywhere]">{[h.why, h.route.map((c) => T.center(c)).join(" ← ")].filter(Boolean).join(" · ")}</span>
            </button>
          );
        })}
      </fieldset>
    </>
  );
}

const int = (v: string) => (v.trim() === "" ? 0 : Math.round(Number(v)) === Number(v) ? Number(v) : Number.NaN);

function QtyStep({ draft, patch }: { draft: WizardDraft; patch: (p: Partial<WizardDraft>) => void }) {
  const { t, num } = useT();
  const q = wizardQty(draft);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("wiz.f.qty")}>
          <TextInput inputMode="numeric" value={draft.qty || ""} onChange={(e) => patch({ qty: int(e.target.value), gross: grossFromWaste(int(e.target.value) || 0, q.wastePct) })} />
        </Field>
        <Field label={t("wiz.f.waste")}>
          <TextInput inputMode="decimal" key={`w${draft.qty}`} defaultValue={String(q.wastePct)} onChange={(e) => patch({ gross: grossFromWaste(draft.qty, Number(e.target.value)) })} />
        </Field>
        <Field label={t("wiz.f.gross")}>
          <TextInput inputMode="numeric" value={draft.gross || ""} onChange={(e) => patch({ gross: int(e.target.value) })} />
        </Field>
        <Field label={t("wiz.f.jobType")}>
          <select className="h-11 w-full rounded-lg border border-line bg-card px-3 text-ink" value={draft.jobType} onChange={(e) => patch({ jobType: e.target.value })}>
            {JOB_TYPES.map((j) => (
              <option key={j} value={j}>
                {t(j === "רגיל" ? "wiz.jobType.regular" : "wiz.jobType.twoSided")}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("wiz.f.knife")}>
          <TextInput inputMode="numeric" value={draft.knife || ""} onChange={(e) => patch({ knife: int(e.target.value) })} />
        </Field>
        <Field label={t("wiz.f.cut")}>
          <TextInput inputMode="numeric" value={draft.cut || ""} onChange={(e) => patch({ cut: int(e.target.value) })} />
        </Field>
      </div>
      <dl className="grid grid-cols-3 gap-2" aria-live="polite">
        <Stat label={t("wiz.f.places")} value={num(q.places)} />
        <Stat label={t(q.inSheets ? "wiz.f.sheets" : "wiz.f.units")} value={num(q.releaseQty)} />
        <Stat label={t("wiz.f.sheetsGross")} value={num(q.sheetsGross)} />
      </dl>
      <p className="text-xs text-muted">{t("wiz.qtyRule")}</p>
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line bg-paper p-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-xl font-bold text-ink">{value}</dd>
    </div>
  );
}

function RouteStep({ draft, patch }: { draft: WizardDraft; patch: (p: Partial<WizardDraft>) => void }) {
  const T = useT();
  const { t } = T;
  const pick = CENTERS.filter((c) => c.id !== SHIP_STAGE);
  const set = (centers: string[]) => patch({ centers });
  return (
    <>
      {draft.copy && draft.source ? <Note text={t("wiz.routeFromCopy", { job: draft.source.jobNo })} /> : null}
      <ol className="grid gap-1" aria-label={t("wiz.f.route")}>
        {[...draft.centers, SHIP_STAGE].map((c, i) => (
          <li key={`${c}-${i}`} className="flex items-center gap-2 rounded-lg border border-line p-2">
            <span className="grid h-7 w-7 place-items-center rounded-full bg-action-tint text-sm font-bold text-ink">{i + 1}</span>
            <span className="flex-1 font-semibold text-ink">{T.center(c)}</span>
            {c !== SHIP_STAGE ? (
              <>
                {i > 0 ? (
                  <button type="button" className="h-9 rounded-lg border border-line px-2 text-sm" onClick={() => { const n = [...draft.centers]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; set(n); }}>
                    {t("wiz.up")}
                  </button>
                ) : null}
                <button type="button" className="h-9 rounded-lg border border-line px-2 text-sm" onClick={() => set(draft.centers.filter((_, j) => j !== i))}>
                  {t("wiz.remove")}
                </button>
              </>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="text-xs text-muted">{t("wiz.routePick")}</p>
      <div className="flex flex-wrap gap-2">
        {pick.map((c) => (
          <button type="button" data-pick key={c.id} className="h-11 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-ink hover:bg-paper" onClick={() => set([...draft.centers, c.id])}>
            + {T.center(c.id)}
          </button>
        ))}
      </div>
    </>
  );
}

function MaterialsStep({ draft, purchasing }: { draft: WizardDraft; purchasing: boolean }) {
  const { t, num } = useT();
  const line = draft.line!;
  const q = wizardQty(draft);
  const s = line.spec;
  const paperOnRoute = draft.centers.includes("paper");
  const paper = [s.material, s.gsm ? t("wiz.mat.gsm", { n: s.gsm }) : "", s.sheetW && s.sheetL ? `${s.sheetW}×${s.sheetL}` : ""].filter(Boolean).join(" · ");
  const known = Boolean(s.material && s.gsm && s.sheetW && s.sheetL);
  return (
    <>
      <section className="grid gap-1 rounded-lg border border-line p-3">
        <h3 className="font-bold text-ink">{t("wiz.mat.paper")}</h3>
        {!paperOnRoute ? <p className="text-sm text-muted">{t("wiz.mat.noPaper")}</p> : null}
        <p className="text-ink">{known ? t("wiz.mat.need", { sheets: num(q.sheetsGross), paper }) : t("wiz.mat.unknown")}</p>
      </section>
      {/* חוק: הזמנת רכש נפתחת רק במודול הרכש ("נייר לפקעות", עדכון טיוטות). מכאן רק קישור — האשף לא כותב לרכש */}
      {purchasing ? (
        <p className="text-sm text-ink">
          {t("wiz.mat.purchase")}{" "}
          <Link to="/purchasing/paper" className="font-semibold text-action underline underline-offset-2" data-purchase-hook>
            {t("wiz.mat.purchaseLink")}
          </Link>
        </p>
      ) : (
        <p className="text-sm text-muted" data-purchase-hook>
          {t("wiz.mat.noModule")}
        </p>
      )}
    </>
  );
}

function ReviewStep({ draft }: { draft: WizardDraft }) {
  const T = useT();
  const { t } = T;
  const rows = reviewRows(draft, (n) => T.num(n));
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-muted">
              <th className="p-2 text-start">{t("wiz.review.field")}</th>
              <th className="p-2 text-start">{t("wiz.review.value")}</th>
              <th className="p-2 text-start">{t("wiz.review.source")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className="border-b border-line">
                <th className="p-2 text-start font-semibold text-ink">{t(r.label)}</th>
                <td className="p-2 text-ink">{r.value}</td>
                <td className="p-2 text-muted">{t(r.source)}</td>
              </tr>
            ))}
            <tr>
              <th className="p-2 text-start font-semibold text-ink">{t("wiz.step.route")}</th>
              <td className="p-2 text-ink" colSpan={2}>
                {[...draft.centers, SHIP_STAGE].map((c) => T.center(c)).join(" ← ")}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-sm text-muted">{t("wiz.review.after")}</p>
    </>
  );
}
