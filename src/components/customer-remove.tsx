/**
 * מחיקת לקוח, בכרטיס ובעריכת הלקוח (בעלים או אדמיניסטרטיבי). לקוח בלי היסטוריה — מחיקה אחרי אישור.
 * לקוח עם היסטוריה (למשל כפילות בכתיב אחר) — אומרים מה מחזיק אותו ומציעים מיזוג אל לקוח אחר.
 */
import { useState } from "react";
import { BarButton, TextInput } from "@/components/mes-ui";
import { customerUsage, deleteCustomer, listCustomers, mergeCustomer } from "@/lib/mes/api";
import { usesText, type CustomerUse } from "@/lib/mes/rules/customer-refs";

type Other = { id: string; name: string };

export function CustomerRemove({ customerId, onDone }: { customerId: string; onDone: (text: string) => void }) {
  const [state, setState] = useState<{ name: string; uses: CustomerUse[] } | null>(null);
  const [others, setOthers] = useState<Other[]>([]);
  const [target, setTarget] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function open() {
    setError("");
    const [usage, list] = await Promise.all([customerUsage({ data: { id: customerId } }), listCustomers()]);
    if (!usage.ok) return setError(usage.error);
    setState(usage.data);
    if (list.ok) setOthers(list.data.filter((c) => c.id !== customerId).map((c) => ({ id: c.id, name: c.name })));
  }

  async function remove() {
    setBusy(true);
    setError("");
    const res = await deleteCustomer({ data: { id: customerId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onDone(`הלקוח ${res.data} נמחק`);
  }

  const into = others.find((c) => c.name === target.trim());

  async function merge() {
    if (!into) return;
    setBusy(true);
    setError("");
    const res = await mergeCustomer({ data: { fromId: customerId, intoId: into.id } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    onDone(`${res.data.from} מוזג אל ${res.data.into}${res.data.moved.length ? `: ${usesText(res.data.moved)}` : ""}`);
  }

  const failure = error ? (
    <p className="text-sm font-semibold text-late-ink" role="alert">
      {error}
    </p>
  ) : null;

  if (!state) {
    return (
      <div className="grid justify-items-start gap-1">
        <BarButton tone="ghost" onClick={() => void open()}>
          מחיקת לקוח
        </BarButton>
        {failure}
      </div>
    );
  }

  return (
    <section className="grid gap-2 rounded-lg border border-line p-2" aria-label="מחיקת לקוח">
      {state.uses.length === 0 ? (
        <>
          <p className="text-sm font-semibold">למחוק את {state.name}? אין לו היסטוריה במערכת. המחיקה סופית.</p>
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={busy} onClick={() => void remove()}>
              מחיקה סופית
            </BarButton>
            <BarButton tone="ghost" onClick={() => setState(null)}>
              ביטול
            </BarButton>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm">
            אי אפשר למחוק את <b>{state.name}</b>: יש לו {usesText(state.uses)}. אם זו כפילות, ממזגים אותו אל הלקוח הנכון: כל ההיסטוריה עוברת אליו, והכרטיס הזה נמחק.
          </p>
          <label className="grid gap-1 text-sm">
            מיזוג אל
            <TextInput
              list="merge-customer-options"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setConfirming(false);
              }}
            />
            <datalist id="merge-customer-options">
              {others.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
          </label>
          {confirming && into ? <p className="text-sm font-semibold">למזג את {state.name} אל {into.name}? אי אפשר לבטל אחרי זה.</p> : null}
          <div className="flex flex-wrap gap-2">
            {confirming ? (
              <BarButton disabled={busy || !into} onClick={() => void merge()}>
                כן, למזג
              </BarButton>
            ) : (
              <BarButton disabled={!into} onClick={() => setConfirming(true)}>
                מיזוג
              </BarButton>
            )}
            <BarButton tone="ghost" onClick={() => setState(null)}>
              ביטול
            </BarButton>
          </div>
        </>
      )}
      {failure}
    </section>
  );
}
