/**
 * The warehouse pickup in one flow (approved design "הזמנה אחת, שני יעדים", steps 1–4): scan or type the order or one pallet → mark what the
 * customer takes (nothing is marked in advance; what can't go now is greyed with its reason) → the receiver's name → issue → the receiver
 * signs on this phone, with the customer's other open notes offered for the same signature (up to 20). A worker screen (he / en / th / hi):
 * no day, truck or address field — the dispatcher decides those.
 */
import { useRef, useState } from "react";
import { CameraScan } from "@/components/camera-scan";
import { SignPad, type SignPadHandle } from "@/components/sign-pad";
import { pickupIssue, pickupPick, signNotesTogether } from "@/lib/mes/api";
import type { PickupIssued, PickupPick } from "@/lib/mes/pickup-flow.server";
import { buzz } from "@/lib/mes/rules/ship-claim";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";

type Done = Extract<PickupIssued, { kind: "done" }>;
type Need = Extract<PickupIssued, { kind: "need" }>;
const nf = (n: number) => n.toLocaleString("en-US");

export function PickupFlow({ onClose }: { onClose: () => void }) {
  const { t, server } = useT();
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const [pick, setPick] = useState<PickupPick | null>(null);
  const [marked, setMarked] = useState<string[]>([]);
  const [receiver, setReceiver] = useState("");
  const [need, setNeed] = useState<Need | null>(null);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [hs, setHs] = useState("");
  const [issued, setIssued] = useState<Done | null>(null);
  const [also, setAlso] = useState<string[]>([]);
  const [signed, setSigned] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pad = useRef<SignPadHandle>(null);

  const fail = (text: string) => {
    setError(server(text));
    buzz("bad");
  };
  const find = async (c: string) => {
    if (!c.trim()) return;
    setBusy(true);
    const r = await safeCall(() => pickupPick({ data: { code: c } }), { label: "pickupPick" });
    setBusy(false);
    if (!r.ok) return fail(r.error);
    setError("");
    setCode(c);
    setPick(r.data);
    setMarked([]);
    buzz("ok");
  };
  const issue = async () => {
    if (!pick) return;
    setBusy(true);
    const w = Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, Number(v)]));
    const r = await safeCall(() => pickupIssue({ data: { code, woNos: marked, receiver, weights: w, hsCode: hs } }), { label: "pickupIssue" });
    setBusy(false);
    if (!r.ok) return fail(r.error);
    setError("");
    if (r.data.kind === "need") return setNeed(r.data);
    setNeed(null);
    setIssued(r.data);
    setAlso([]);
  };
  const sign = async () => {
    if (!issued) return;
    const png = pad.current?.png();
    if (!png) return fail(t("pkf.signFirst"));
    setBusy(true);
    const ids = [issued.deliveryId, ...also];
    const r = await safeCall(() => signNotesTogether({ data: { ids, signer: issued.receiver, png } }), { label: "signNotesTogether" });
    setBusy(false);
    if (!r.ok) return fail(r.error);
    setSigned(ids.length);
    buzz("ok");
  };

  if (signed) {
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="rounded-xl bg-ok px-3 py-3 text-lg font-bold text-ok-ink">{t("pkf.delivered", { n: signed, doc: issued?.docNo ?? "" })}</p>
        <button type="button" className="h-12 rounded-xl bg-action font-bold text-action-on" onClick={onClose}>{t("pkf.close")}</button>
      </div>
    );
  }
  if (issued) {
    return (
      <div className="flex flex-col gap-3" data-step="sign">
        <h2 className="text-xl font-extrabold text-title">{t("pkf.signTitle")}</h2>
        <div className="rounded-xl border border-line bg-card p-3">
          <b dir="ltr">{issued.docNo}</b>
          <p className="text-sm text-muted">{t("pkf.signer", { name: issued.receiver })}</p>
        </div>
        {issued.others.length ? (
          <fieldset className="flex flex-col gap-1 rounded-xl border border-line bg-card p-3">
            <legend className="px-1 text-sm font-bold text-title">{t("pkf.otherNotes", { n: issued.others.length })}</legend>
            {issued.others.map((o) => (
              <label key={o.id} className="flex items-center gap-2 py-1">
                <input type="checkbox" className="size-5" checked={also.includes(o.id)} onChange={(e) => setAlso((a) => (e.target.checked ? [...a, o.id] : a.filter((x) => x !== o.id)))} />
                <bdi dir="ltr" className="font-semibold">{o.docNo}</bdi>
              </label>
            ))}
          </fieldset>
        ) : null}
        <SignPad ref={pad} />
        {error ? <p role="alert" className="rounded-xl bg-late px-3 py-2 text-sm font-bold text-late-ink">{error}</p> : null}
        <button type="button" disabled={busy} className="h-12 rounded-xl bg-action font-extrabold text-action-on" onClick={() => void sign()}>{t("pkf.confirm", { n: 1 + also.length })}</button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-step={pick ? "pick" : "scan"}>
      <div className="flex items-center gap-2">
        <h2 className="text-xl font-extrabold text-title">{t("pkf.title")}</h2>
        <button type="button" className="ms-auto text-sm font-semibold text-muted underline" onClick={onClose}>{t("pkf.cancel")}</button>
      </div>
      {!pick ? (
        <>
          <CameraScan onCode={(c) => void find(c)} paused={busy} />
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void find(typed); }}>
            <input className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-card px-3 text-lg" dir="ltr" aria-label={t("pkf.typeCode")} placeholder="4821 · 245360/2" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <button type="submit" disabled={busy} className="h-12 rounded-xl bg-action px-4 font-bold text-action-on">{t("pkf.find")}</button>
          </form>
        </>
      ) : (
        <>
          <p className="text-sm font-semibold text-muted">{t("pkf.whatTaken", { customer: pick.customer, m: marked.length, n: pick.pallets.length })}</p>
          <ul className="flex flex-col gap-2">
            {pick.pallets.map((p) => (
              <li key={p.woNo}>
                <label className="flex items-center gap-3 rounded-xl border border-line bg-card p-3">
                  <input type="checkbox" className="size-6" checked={marked.includes(p.woNo)} onChange={(e) => setMarked((m) => (e.target.checked ? [...m, p.woNo] : m.filter((x) => x !== p.woNo)))} />
                  <span className="flex min-w-0 flex-col">
                    <b dir="ltr" className="tabular-nums">{p.woNo}</b>
                    <span className="text-xs text-muted">{p.item} · {t("pkf.units", { n: nf(p.qty) })}</span>
                  </span>
                </label>
              </li>
            ))}
            {pick.blocked.map((b) => (
              <li key={`b${b.jobNo}`} aria-disabled className="flex items-center gap-3 rounded-xl border border-line bg-soft p-3 opacity-70">
                <input type="checkbox" className="size-6" disabled />
                <span className="flex min-w-0 flex-col">
                  <b className="break-words">{b.item || b.jobNo}</b>
                  <span className="text-xs text-muted">{[b.inProduction ? t("pkf.inProduction") : t("pkf.readyN", { n: b.ready }), b.truck ? t("pkf.forTruck", { truck: b.truck }) : ""].filter(Boolean).join(" · ")}</span>
                </span>
              </li>
            ))}
          </ul>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-bold text-title">{t("pkf.receiver")}</span>
            <input className="h-12 rounded-xl border border-line bg-card px-3 text-lg" autoComplete="off" value={receiver} onChange={(e) => setReceiver(e.target.value)} />
          </label>
          {need ? (
            <fieldset className="flex flex-col gap-2 rounded-xl border-2 border-[#D99A1E] bg-card p-3">
              <legend className="px-1 text-sm font-bold">{t("pkf.needWeights")}</legend>
              {need.weights.map((w) => (
                <label key={w.itemCode} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 break-words">{w.description || w.itemCode}</span>
                  <input className="h-10 w-24 rounded-lg border border-line px-2" inputMode="decimal" dir="ltr" value={weights[w.itemCode] ?? ""} onChange={(e) => setWeights((x) => ({ ...x, [w.itemCode]: e.target.value }))} />
                </label>
              ))}
              {need.hsCode ? (
                <label className="flex items-center gap-2 text-sm">
                  <span className="flex-1">HS CODE</span>
                  <input className="h-10 w-28 rounded-lg border border-line px-2" dir="ltr" value={hs} onChange={(e) => setHs(e.target.value)} />
                </label>
              ) : null}
            </fieldset>
          ) : null}
          {error ? <p role="alert" className="rounded-xl bg-late px-3 py-2 text-sm font-bold text-late-ink">{error}</p> : null}
          <button type="button" disabled={busy || !marked.length || !receiver.trim()} className="h-12 rounded-xl bg-action font-extrabold text-action-on disabled:opacity-50" onClick={() => void issue()}>{t("pkf.issue", { n: marked.length })}</button>
        </>
      )}
    </div>
  );
}
