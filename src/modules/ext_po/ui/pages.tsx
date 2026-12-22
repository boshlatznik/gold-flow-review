import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell, useProfile } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { useA4Print } from "@/lib/print-page";
import { printAfterPaint } from "@/lib/next-paint";
import {
  extJobAck,
  extJobApprove,
  extJobCancel,
  extJobOrder,
  extJobOrders,
  extJobPdf,
  extJobSend,
  extSaveSettings,
  extSetStageSupplier,
  extStageSuppliers,
} from "@/modules/ext_po/api";
import type { JobOrderRow, JobOrderView, StageSupplierRow } from "@/modules/ext_po/server/job-po.server";
import type { JobPoLine } from "@/modules/ext_po/rules/job-po";

/**
 * עבודה אצל ספקים (מודול ext_po): רשימת הזמנות העבודה לספקים, הספק הקבוע לכל שלב, והזמנה אחת כדף A4 (הדפסה דרך lib/print-page.ts,
 * PDF — אותו PDF של הזמנת הרכש). אישור ושליחה — בעלים / אדמיניסטרציה. מסך מנהל: עברית ואנגלית.
 */
const STATUS: Record<JobOrderRow["status"], MessageKey> = { draft: "ejpo.st.draft", approved: "ejpo.st.approved", cancelled: "ejpo.st.cancelled" };
const TONE: Record<JobOrderRow["status"], string> = { draft: "bg-wait text-ink", approved: "bg-run text-run-ink", cancelled: "bg-paper text-muted" };
const UNIT: Record<JobPoLine["unit"], MessageKey> = { sheets: "ejpo.unit.sheets", units: "ejpo.unit.units" };

function downloadBase64(base64: string, filename: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function StageSuppliers() {
  const { t } = useT();
  const profile = useProfile();
  const [data, setData] = useState<{ rows: StageSupplierRow[]; suppliers: { id: string; name: string }[]; showCustomer: boolean; mailOn: boolean } | null>(null);
  const [error, setError] = useState("");
  const canEdit = hasRole(profile, "admin", "production");
  const owner = hasRole(profile, "owner");
  const load = useCallback(async () => {
    const r = await extStageSuppliers();
    if (r.ok) setData(r.data);
    else setError(r.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return error ? <Note text={error} /> : null;
  return (
    <section className="rounded-xl border border-line bg-card p-3" data-ext-stages>
      <h2 className="text-base font-bold text-title">{t("ejpo.stages.title")}</h2>
      <p className="mt-1 text-sm text-muted">{t("ejpo.stages.help")}</p>
      {data.rows.length ? (
        <div className="mt-3 grid gap-2">
          {data.rows.map((r) => (
            <label key={r.centerId} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-2 text-sm">
              <span className="font-semibold text-ink">{r.name}</span>
              <select
                className="h-11 min-w-0 max-w-full rounded-lg border border-line bg-card px-2"
                value={r.partnerId}
                disabled={!canEdit}
                onChange={async (e) => {
                  const res = await extSetStageSupplier({ data: { centerId: r.centerId, partnerId: e.target.value } });
                  if (!res.ok) setError(res.error);
                  await load();
                }}
              >
                <option value="">{t("ejpo.stages.none")}</option>
                {data.suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted">{t("ejpo.stages.empty")}</p>
      )}
      {owner ? (
        <div className="mt-3 flex flex-wrap gap-4 border-t border-line pt-3 text-sm">
          {(["showCustomer", "mailOn"] as const).map((k) => (
            <label key={k} className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-5"
                checked={data[k]}
                onChange={async (e) => {
                  const res = await extSaveSettings({ data: { showCustomer: data.showCustomer, mailOn: data.mailOn, [k]: e.target.checked } });
                  if (!res.ok) setError(res.error);
                  await load();
                }}
              />
              {t(k === "showCustomer" ? "ejpo.set.customer" : "ejpo.set.mail")}
            </label>
          ))}
        </div>
      ) : null}
      {error ? <p className="mt-2 text-sm text-late-ink">{error}</p> : null}
    </section>
  );
}

export function ExtPoListPage() {
  const { t, num } = useT();
  const [rows, setRows] = useState<JobOrderRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void extJobOrders({ data: {} }).then((r) => (r.ok ? setRows(r.data) : setError(r.error)));
  }, []);
  return (
    <Shell title={t("ejpo.title")} backTo="/floor">
      <div className="grid gap-3 p-3">
        <StageSuppliers />
        <section className="rounded-xl border border-line bg-card p-3">
          <h2 className="text-base font-bold text-title">{t("ejpo.list.title")}</h2>
          {error ? <Note text={error} /> : null}
          {rows === null ? (
            <p className="min-h-40 text-sm text-muted">{t("ejpo.loading")}</p>
          ) : rows.length ? (
            <ul className="mt-2 grid gap-2">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link to="/ext-po/$id" params={{ id: r.id }} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-lg border border-line px-3 py-2 hover:bg-paper sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]" data-ext-order={r.id}>
                    <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${TONE[r.status]}`}>{t(STATUS[r.status])}</span>
                    <span className="min-w-0 truncate font-semibold text-ink">
                      {r.supplierName} · {t("ejpo.wo", { n: r.woNo })}
                    </span>
                    <span className="text-sm text-muted">
                      {r.number || t("ejpo.noNumber")} · {t("ejpo.lines", { n: num(r.lines) })}
                    </span>
                    <span className="text-sm text-muted">
                      {r.revisions ? <span className="me-2 rounded bg-risk px-1.5 text-risk-ink">{t("ejpo.revs", { n: num(r.revisions) })}</span> : null}
                      {r.sent ? t("ejpo.sent") : r.dueDate ? t("ejpo.due", { d: fmtDate(r.dueDate) }) : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">{t("ejpo.list.empty")}</p>
          )}
        </section>
      </div>
    </Shell>
  );
}

/** דף ה־A4: הכותרת, הספק, ושורה לכל שלב עם ההוראות. גם במסך וגם בהדפסה */
export function JobOrderSheet({ o }: { o: JobOrderView }) {
  const { t, num } = useT();
  return (
    <article className="ext-po-sheet mx-auto w-full max-w-[210mm] bg-white p-3 sm:p-6 text-ink shadow-sm print:shadow-none" style={{ minHeight: "297mm" }} data-ext-sheet>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-ink pb-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold">{t("ejpo.sheet.title")}</h1>
          <p className="text-sm">{o.supplierName}</p>
        </div>
        <div className="rounded-lg border border-ink px-3 py-2 text-end">
          <div className="text-lg font-bold" dir="ltr">
            {o.number || t("ejpo.noNumber")}
          </div>
          <div className="text-sm">{o.docDate ? fmtDate(o.docDate) : t("ejpo.st.draft")}</div>
        </div>
      </header>
      <pre className="mt-3 whitespace-pre-wrap font-sans text-sm leading-6 [overflow-wrap:anywhere]">{o.note}</pre>
      <table className="mt-4 w-full table-fixed border-collapse text-sm">
        <thead>
          <tr className="border-b border-ink text-start">
            <th className="w-9 py-1 text-start sm:w-16">{t("ejpo.col.step")}</th>
            <th className="w-20 py-1 text-start sm:w-28">{t("ejpo.col.stage")}</th>
            <th className="w-20 py-1 text-start sm:w-24">{t("ejpo.col.qty")}</th>
            <th className="py-1 text-start">{t("ejpo.col.instructions")}</th>
          </tr>
        </thead>
        <tbody>
          {o.lines.map((l) => (
            <tr key={`${l.centerId}-${l.stepNo}`} className="border-b border-line align-top">
              <td className="py-2 font-bold">{l.stepNo}</td>
              <td className="py-2 font-semibold [overflow-wrap:anywhere]">{l.stageName}</td>
              <td className="py-2">
                {num(l.qty)} {t(UNIT[l.unit])}
              </td>
              <td className="py-2 [overflow-wrap:anywhere]">
                {l.instructions.length || l.ref ? (
                  <ul className="grid gap-0.5">
                    {l.instructions.map((i) => (
                      <li key={i.label}>
                        <b>{i.label}:</b> {i.value}
                      </li>
                    ))}
                    {l.ref ? <li className="font-semibold">{l.ref}</li> : null}
                  </ul>
                ) : (
                  <span className="text-muted">{t("ejpo.noInstr")}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {o.approvedBy ? <p className="mt-6 text-sm">{t("ejpo.approvedBy", { name: o.approvedBy })}</p> : null}
    </article>
  );
}

export function ExtPoOrderPage({ id }: { id: string }) {
  const { t } = useT();
  const navigate = useNavigate();
  useA4Print();
  const [o, setO] = useState<(JobOrderView & { canApprove: boolean }) | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [emails, setEmails] = useState("");
  const [portal, setPortal] = useState(true);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const r = await extJobOrder({ data: id });
    if (r.ok) {
      setO(r.data);
      setEmails((e) => e || r.data.emails);
    } else setError(r.error);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, done?: string) => {
    setBusy(true);
    setError("");
    const r = await fn();
    setBusy(false);
    if (!r.ok) setError(r.error ?? "");
    else if (done) setMsg(done);
    await load();
  };
  if (!o) return <Shell title={t("ejpo.title")} backTo="/ext-po">{error ? <Note text={error} /> : <p className="min-h-dvh p-3 text-sm text-muted">{t("ejpo.loading")}</p>}</Shell>;
  const openRevs = o.revisions.length > 0 && o.status === "approved";
  return (
    <Shell title={`${t("ejpo.sheet.title")} ${o.number}`.trim()} backTo="/ext-po">
      <div className="grid gap-3 p-3 print:p-0">
        <div className="flex flex-wrap gap-2 print:hidden" data-ext-actions>
          <BarButton tone="ghost" onClick={() => printAfterPaint()}>{t("ejpo.print")}</BarButton>
          {o.status === "approved" ? (
            <BarButton
              tone="ghost"
              onClick={async () => {
                const r = await extJobPdf({ data: o.id });
                if (r.ok) downloadBase64(r.data.base64, r.data.filename);
                else setError(r.error);
              }}
            >
              PDF
            </BarButton>
          ) : null}
          <Link to="/lookup" search={{ wo: o.woId } as never} className="inline-flex h-11 items-center rounded-lg border border-line bg-card px-4 text-sm font-semibold">
            {t("ejpo.wo", { n: o.woNo })}
          </Link>
          {o.canApprove && o.status === "draft" ? (
            <BarButton tone="action" disabled={busy} onClick={() => run(() => extJobApprove({ data: { id: o.id } }), t("ejpo.approved"))}>
              {t("ejpo.approve")}
            </BarButton>
          ) : null}
        </div>
        {error ? <Note text={error} /> : null}
        {msg ? <Note text={msg} /> : null}
        {o.status === "draft" ? <Note text={t("ejpo.draftHint")} /> : null}
        {openRevs ? (
          <section className="rounded-xl border border-risk bg-risk/30 p-3 print:hidden" data-ext-revisions>
            <h2 className="font-bold text-title">{t("ejpo.rev.title")}</h2>
            <ul className="mt-1 grid gap-1 text-sm">
              {o.revisions.map((r) => (
                <li key={r.at}>
                  <span className="text-muted">{fmtDateTime(r.at)}</span> · {r.text}
                </li>
              ))}
            </ul>
            {o.canApprove ? (
              <BarButton tone="ghost" disabled={busy} onClick={() => run(() => extJobAck({ data: { id: o.id } }), t("ejpo.rev.acked"))}>
                {t("ejpo.rev.ack")}
              </BarButton>
            ) : null}
          </section>
        ) : null}
        {o.canApprove && o.status === "approved" ? (
          <section className="grid gap-2 rounded-xl border border-line bg-card p-3 print:hidden" data-ext-send>
            <h2 className="font-bold text-title">{t("ejpo.send.title")}</h2>
            {o.sentAt || o.portalAt ? <p className="text-sm text-run-ink">{t("ejpo.send.done", { when: fmtDateTime(o.sentAt || o.portalAt), to: o.sentTo })}</p> : null}
            <label className="grid gap-1 text-sm">
              {t("ejpo.send.emails")}
              <input className="h-11 rounded-lg border border-line px-2" dir="ltr" value={emails} onChange={(e) => setEmails(e.target.value)} />
            </label>
            {!o.mailOn ? <p className="text-sm text-muted">{t("ejpo.send.mailOff")}</p> : null}
            {o.supplierUsers ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-5" checked={portal} onChange={(e) => setPortal(e.target.checked)} />
                {t("ejpo.send.portal")}
              </label>
            ) : null}
            <BarButton tone="action" disabled={busy} onClick={() => run(() => extJobSend({ data: { id: o.id, emails, portal: portal && o.supplierUsers > 0 } }), t("ejpo.send.ok"))}>
              {t("ejpo.send.go")}
            </BarButton>
          </section>
        ) : null}
        <JobOrderSheet o={o} />
        {o.canApprove && o.status !== "cancelled" ? (
          <section className="grid gap-2 rounded-xl border border-line bg-card p-3 print:hidden">
            <label className="grid gap-1 text-sm">
              {t("ejpo.cancel.reason")}
              <input className="h-11 rounded-lg border border-line px-2" value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <BarButton
              tone="ghost"
              disabled={busy || !reason.trim()}
              onClick={() =>
                run(async () => {
                  const r = await extJobCancel({ data: { id: o.id, reason } });
                  if (r.ok) void navigate({ to: "/ext-po" });
                  return r;
                })
              }
            >
              {t("ejpo.cancel")}
            </BarButton>
          </section>
        ) : null}
      </div>
    </Shell>
  );
}
