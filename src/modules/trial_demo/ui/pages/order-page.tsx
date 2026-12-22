import { Link, getRouteApi } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { Note } from "@/components/mes-ui";
import { FilePick, MachineLabel, stationLabel, useTrial } from "@/modules/trial_demo/ui/trial-ui";
import { PdfButton, sampleSlip, TrialSignSheet, TrialTicketSheet, trialDocText } from "@/modules/trial_demo/ui/trial-docs";
import { confirmTrialOrder, trialPutBack } from "@/lib/mes/api";
import type { PreparedFile } from "@/lib/mes/read-file";
import { exampleOrder, orderFromRead, pickMachine, trialDue, trialRoute, type TrialRead } from "@/modules/trial_demo/rules/trial";
import type { TrialText } from "@/modules/trial_demo/rules/trial-text";
import { DateInput } from "@/components/date-input";

const routeApi = getRouteApi("/trial/order");

/**
 * "Open an order": מסמך הזמנה של לקוח → הקורא של המערכת → פקע לכל שורה, על המכונה של הקונה (גם כשהקריאה נכשלה —
 * ההזמנה לדוגמה). אישור = פתיחת הזמנה של המערכת (openPurchaseOrder) במפעל הניסיון, במספור שלו. הניתוב — רק התחנות שלו,
 * הדפוס בשם שהקליד; אספקה — 20 ימי עבודה באזור הזמן שלו. אחרי האישור הפקע כבר ברצפה האמיתית (api/trial-floor.ts):
 * "Show it on the floor" פותח אותה; פקע שירדה מהרצפה ("חזרה להזמנה") עולה שוב מכאן. ?order=<code> — הזמנה שאושרה, נפתחת מהבית.
 */

/** done / machineId — הזמנה שכבר אושרה (נפתחה מהבית): הפקעות שלה, והמכונה שעליה */
type Opened = { order: TrialRead; fileId: string; file: PreparedFile | null; note: string; error: string; done?: { orderCode: string; jobNos: string[] }; machineId?: string };

export function TrialOrder() {
  const { state, t, lang } = useTrial();
  const { order: fromHome } = routeApi.useSearch();
  const [opened, setOpened] = useState<Opened | null>(() => {
    const rows = fromHome ? state.jobs.filter((j) => j.orderCode === fromHome) : [];
    const head = rows[0];
    if (!head) return null;
    const machine = head.machine ? state.machines[head.machine.n - 1] : undefined;
    return {
      order: { customer: head.customer, orderNo: head.orderNo, lines: rows.map((j) => ({ itemCode: j.itemCode, description: j.description, qty: j.qty, due: j.due })) },
      fileId: "",
      file: null,
      note: t.orderNote(head.orderCode),
      error: "",
      done: { orderCode: head.orderCode, jobNos: rows.map((j) => j.jobNo) },
      machineId: machine?.on ? machine.id : undefined,
    };
  });
  if (!opened) {
    return (
      <>
        <Head t={t} />
        <FilePick
          kind="order"
          hint={t.orderPick}
          onDone={(r) => {
            const example = exampleOrder({ customer: t.exampleCustomer, item: t.exampleItem }, trialDue(state.tz));
            const order = orderFromRead(r.read, example);
            const usable = Boolean(r.read && r.read.lines.some((l) => l.qty > 0));
            const note = usable ? t.readOk : r.fileId ? t.readFailed : t.fromExample;
            const error = usable ? "" : r.fileId ? (lang === "he" ? r.error : "") : r.error;
            setOpened({ order, fileId: r.fileId, file: r.fileId ? r.file : null, note, error });
          }}
        />
      </>
    );
  }
  return <Ticket opened={opened} onAnother={() => setOpened(null)} />;
}

function Head({ t }: { t: TrialText }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-extrabold text-title">{t.orderTitle}</h1>
      <Link to="/trial" className="text-sm font-semibold text-action-ink">
        {t.back}
      </Link>
    </div>
  );
}

const box = "h-11 w-full min-w-0 rounded-lg border border-line bg-card px-3 text-ink outline-none focus:ring-2 focus:ring-action disabled:opacity-60";

type Line = TrialRead["lines"][number];

function Ticket({ opened, onAnother }: { opened: Opened; onAnother: () => void }) {
  const { state, t, lang, reload } = useTrial();
  const machines = state.machines.filter((m) => m.on);
  const [customer, setCustomer] = useState(opened.order.customer);
  const [orderNo, setOrderNo] = useState(opened.order.orderNo);
  const [lines, setLines] = useState<Line[]>(opened.order.lines.map((l) => ({ ...l, due: /^\d{4}-\d{2}-\d{2}$/.test(l.due) ? l.due : trialDue(state.tz) })));
  const [machineId, setMachineId] = useState(opened.machineId ?? pickMachine(state.machines).id);
  const [done, setDone] = useState<{ orderCode: string; jobNos: string[] } | null>(opened.done ?? null);
  const [error, setError] = useState(opened.error);
  const [busy, setBusy] = useState(false);
  const closed = state.locked || Boolean(done);
  const machine = machines.find((m) => m.id === machineId) ?? pickMachine(state.machines);
  const patchLine = (i: number, partial: Partial<Line>) => setLines((cur) => cur.map((l, j) => (j === i ? { ...l, ...partial } : l)));
  const pressName = machine.name || t.machineN(state.machines.indexOf(machine) + 1);
  const route = trialRoute(state.stations, pressName, { prepress: t.prepress, paper: t.paper, ship: t.readyToShip, station: (id) => stationLabel(id, lang) });

  async function confirm() {
    setBusy(true);
    setError("");
    const res = await confirmTrialOrder({
      data: {
        fileId: opened.fileId,
        machineId,
        customer,
        orderNo,
        lines,
        ...(opened.file ? { fileName: opened.file.name, fileMime: opened.file.mime, fileData: opened.file.data } : {}),
      },
    });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setDone(res.data);
    void reload();
  }

  return (
    <>
      <Head t={t} />
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line border-s-4 border-s-action bg-card px-3 py-2 text-sm" role="status">
        <span>{done ? t.confirmed(done.orderCode, done.jobNos.join(", ")) : opened.note}</span>
        <button type="button" className="font-semibold text-action-ink" onClick={onAnother}>
          {t.readAnother}
        </button>
      </div>
      <Note text={error} />
      <section className="grid gap-3 rounded-xl border border-line bg-card p-4 sm:grid-cols-3" aria-label={t.poNo}>
        <Field label={t.customer}>
          <input className={box} value={customer} disabled={closed} onChange={(e) => setCustomer(e.target.value)} />
        </Field>
        <Field label={t.poNo}>
          <input className={box} dir="ltr" value={orderNo} disabled={closed} onChange={(e) => setOrderNo(e.target.value)} />
        </Field>
        <Field label={t.machine}>
          <select className={box} value={machineId} disabled={closed} onChange={(e) => setMachineId(e.target.value)}>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name || t.machineN(state.machines.indexOf(m) + 1)} · {t[m.sheet]}
              </option>
            ))}
          </select>
        </Field>
      </section>
      <p className="text-sm">
        <span className="font-semibold text-title">{t.route}: </span>
        {route.join(lang === "he" ? " ← " : " → ")}
      </p>
      <section className="grid gap-3" aria-label={t.jobTicket}>
        {lines.map((line, i) => (
          <article key={i} className="grid gap-3 rounded-xl border border-line border-s-4 border-s-header bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-extrabold text-title">
                {t.jobTicket} <span dir="ltr">{done?.jobNos[i] ?? `· ${t.jobOnConfirm}`}</span>
              </h2>
              {done?.jobNos[i] ? <FloorLink jobNo={done.jobNos[i]!} orderCode={done.orderCode} onError={setError} /> : null}
              <span className="text-sm text-muted">
                <MachineLabel m={{ name: machine.name, n: state.machines.indexOf(machine) + 1, sheet: machine.sheet }} t={t} />
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-[10rem_1fr_8rem_10rem]">
              <Field label={t.item}>
                <input className={box} dir="ltr" value={line.itemCode} disabled={closed} onChange={(e) => patchLine(i, { itemCode: e.target.value })} />
              </Field>
              <Field label={t.itemDescription}>
                <input className={box} value={line.description} disabled={closed} onChange={(e) => patchLine(i, { description: e.target.value })} />
              </Field>
              <Field label={t.qty}>
                <input className={box} inputMode="numeric" dir="ltr" value={line.qty || ""} disabled={closed} onChange={(e) => patchLine(i, { qty: Number(e.target.value.replace(/[^\d]/g, "")) || 0 })} />
              </Field>
              <Field label={t.due}>
                <DateInput className={box} value={line.due} disabled={closed} onChange={(e) => patchLine(i, { due: e.target.value })} />
              </Field>
            </div>
            {lines.length > 1 && !closed ? (
              <button type="button" className="justify-self-start text-sm font-semibold text-late-ink" onClick={() => setLines((cur) => cur.filter((_, j) => j !== i))}>
                {t.removeLine}
              </button>
            ) : null}
          </article>
        ))}
        {!closed && lines.length < 12 ? (
          <button type="button" className="justify-self-start text-sm font-semibold text-action-ink" onClick={() => setLines((cur) => [...cur, { itemCode: "", description: "", qty: 0, due: trialDue(state.tz) }])}>
            {t.addLine}
          </button>
        ) : null}
      </section>
      {done ? (
        <div className="flex flex-wrap items-center gap-3" aria-label={trialDocText(lang).tickets}>
          <PdfButton
            label={trialDocText(lang).downloadTickets}
            making={trialDocText(lang).making}
            fileName={`${lang === "he" ? "הזמנה" : "Order"} ${done.orderCode.replace(/\//g, "-")}.pdf`}
            selector=".trial-doc"
            render={() => (
              <TrialTicketSheet
                lang={lang}
                plant={state.plantName}
                doc={{
                  orderCode: done.orderCode,
                  date: new Date().toISOString(),
                  customer,
                  orderNo,
                  machine: machine.name || t.machineN(state.machines.indexOf(machine) + 1),
                  lines: lines.map((l, i) => ({ jobNo: done.jobNos[i] ?? "", itemCode: l.itemCode, description: l.description, qty: l.qty, due: l.due })),
                }}
              />
            )}
          />
          {done.jobNos[0] && lines[0] ? (
            <PdfButton
              label={trialDocText(lang).sampleSign}
              making={trialDocText(lang).making}
              fileName={`${lang === "he" ? "שלט משטח" : "Pallet sign"} ${done.jobNos[0]}.pdf`}
              selector=".pallet-sign-page"
              render={() => (
                <TrialSignSheet
                  lang={lang}
                  plant={state.plantName}
                  slip={sampleSlip(lang, {
                    jobNo: done.jobNos[0]!,
                    customer,
                    orderNo,
                    itemCode: lines[0]!.itemCode,
                    description: lines[0]!.description,
                    qty: lines[0]!.qty,
                    machine: machine.name || t.machineN(state.machines.indexOf(machine) + 1),
                    operator: state.contactName,
                  })}
                />
              )}
            />
          ) : null}
        </div>
      ) : (
        <div>
          <button type="button" disabled={busy || closed} onClick={() => void confirm()} className="min-h-12 rounded-lg bg-action px-5 font-semibold text-title hover:bg-action-deep disabled:opacity-50">
            {busy ? t.wait : t.confirmOrder}
          </button>
        </div>
      )}
    </>
  );
}

/** הפקע ברצפה: "Show it on the floor" פותח אותה; ירדה מהרצפה — "Put it on the floor" מעלה אותה שוב באותו מספר */
function FloorLink({ jobNo, orderCode, onError }: { jobNo: string; orderCode: string; onError: (msg: string) => void }) {
  const { state, t, reload } = useTrial();
  const [busy, setBusy] = useState(false);
  const row = state.jobs.find((j) => j.orderCode === orderCode && j.jobNo === jobNo);
  if (!row) return null;
  if (row.woId) {
    return (
      <Link to="/trial/job/$woId" params={{ woId: row.woId }} className="inline-flex min-h-11 items-center rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep">
        {t.showFloor}
      </Link>
    );
  }
  if (row.cancelled) return <span className="text-sm text-muted">{t.cancelled}</span>;
  return (
    <button
      type="button"
      disabled={busy || state.locked}
      className="min-h-11 rounded-lg border border-line bg-card px-4 font-semibold text-title hover:bg-paper disabled:opacity-50"
      onClick={() => {
        setBusy(true);
        void trialPutBack({ data: { orderId: row.orderId } }).then((res) => {
          setBusy(false);
          if (!res.ok) return onError(res.error);
          void reload();
        });
      }}
    >
      {t.putOnFloor}
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      <span className="font-semibold text-title">{label}</span>
      {children}
    </label>
  );
}
