import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useT, type MessageKey } from "@/lib/i18n";
import { purchaseItemCreate, purchaseSimilarItems, purchaseSupplierCreate } from "@/modules/purchasing/api-v2";

/**
 * PURCHASING-V2 (docs/specs/purchasing-v2.md §5.3): פריט חדש וספק חדש במקום — מגירה, בלי מעבר מסך. בלי מפתח מחשבשבת:
 * פריט מקבל מק״ט זמני NEW-…, ספק נשמר כ"חדש · ממתין לפתיחה בחשבשבת". שום דבר לא נכתב לחשבשבת. בעלים ואדמיניסטרציה.
 */
function Drawer({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="close" className="flex-1 bg-title/30" onClick={onClose} />
      <aside className="flex h-full w-full max-w-[560px] flex-col bg-card shadow-2xl">
        <header className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="text-lg font-bold text-title">{title}</h2>
          <button type="button" className="ms-auto rounded-lg p-1 text-muted hover:text-title" onClick={onClose} aria-label="close">
            <X size={20} />
          </button>
        </header>
        <div className="grid flex-1 content-start gap-3 overflow-y-auto px-4 py-3">{children}</div>
        <footer className="flex gap-2 border-t border-line px-4 py-3">{footer}</footer>
      </aside>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-xs font-bold text-muted">
      {label}
      {children}
    </label>
  );
}
const input = "h-10 rounded-lg border border-line bg-card px-2 text-sm text-title";

const FAMILIES = ["board", "paper", "ink", "glue", "film", "carton", "pallet", "plate", "foil", "other"] as const;

export type SupplierChoice = { key: string; cardId: string | null; name: string };

export function ItemDrawer({ suppliers, initialSupplier, onClose, onDone }: { suppliers: SupplierChoice[]; initialSupplier?: SupplierChoice; onClose: () => void; onDone: (itemKey: string) => void }) {
  const { t, server } = useT();
  const [f, setF] = useState({ name: "", unit: "גיליון", family: "board", itemKey: "", packQty: "", minQty: "" });
  const [sup, setSup] = useState({ ref: initialSupplier ? initialSupplier.key || `card:${initialSupplier.cardId}` : "", code: "", price: "", lead: "", preferred: true });
  const [similar, setSimilar] = useState<{ itemKey: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (f.name.trim().length < 3) return setSimilar([]);
    const h = setTimeout(() => void purchaseSimilarItems({ data: f.name }).then((r) => r.ok && setSimilar(r.data)), 350);
    return () => clearTimeout(h);
  }, [f.name]);
  const n = (v: string) => (v.trim() ? Number(v.replace(/,/g, "")) : null);
  const save = async () => {
    setBusy(true);
    setError("");
    const chosen = suppliers.find((s) => (s.key || `card:${s.cardId}`) === sup.ref);
    const r = await purchaseItemCreate({
      data: {
        name: f.name,
        unit: f.unit,
        family: f.family,
        itemKey: f.itemKey,
        packQty: n(f.packQty),
        minQty: n(f.minQty),
        reorderPoint: null,
        materialKey: "",
        suppliers: chosen ? [{ supplierKey: chosen.key, cardId: chosen.cardId ?? undefined, supplierCode: sup.code, price: n(sup.price), leadDays: n(sup.lead), preferred: sup.preferred }] : [],
      },
    });
    setBusy(false);
    if (!r.ok) return setError(server(r.error));
    onDone(r.data.itemKey);
  };
  return (
    <Drawer
      title={t("pv2.item.title")}
      onClose={onClose}
      footer={
        <>
          <button type="button" disabled={busy || f.name.trim().length < 2} className="rounded-lg bg-action px-4 py-2 font-bold text-title disabled:opacity-50" onClick={() => void save()}>
            {t("pv2.save")}
          </button>
          <button type="button" className="ms-auto rounded-lg px-3 py-2 font-bold text-muted" onClick={onClose}>
            {t("pv2.cancel")}
          </button>
        </>
      }
    >
      <Field label={t("pv2.item.name")}>
        <input className={input} value={f.name} maxLength={100} autoFocus onChange={(e) => setF({ ...f, name: e.target.value })} />
      </Field>
      {similar.length ? <p className="rounded-lg bg-risk px-3 py-2 text-sm text-risk-ink">{t("pv2.item.similar", { list: similar.map((s) => `${s.itemKey} ${s.name}`).join(" · ") })}</p> : null}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("pv2.item.family")}>
          <select className={input} value={f.family} onChange={(e) => setF({ ...f, family: e.target.value })}>
            {FAMILIES.map((x) => (
              <option key={x} value={x}>
                {t(`pv2.fam.${x}` as MessageKey)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("pv2.item.unit")}>
          <input className={input} value={f.unit} maxLength={20} onChange={(e) => setF({ ...f, unit: e.target.value })} />
        </Field>
        <Field label={t("pv2.card.i.pack")}>
          <input className={input} inputMode="numeric" value={f.packQty} onChange={(e) => setF({ ...f, packQty: e.target.value })} />
        </Field>
        <Field label={t("pv2.card.i.min")}>
          <input className={input} inputMode="numeric" value={f.minQty} onChange={(e) => setF({ ...f, minQty: e.target.value })} />
        </Field>
      </div>
      <Field label={t("pv2.item.key")}>
        <input className={input} dir="ltr" value={f.itemKey} maxLength={20} onChange={(e) => setF({ ...f, itemKey: e.target.value })} />
      </Field>
      <p className="rounded-lg bg-paper px-3 py-2 text-sm text-ink ring-1 ring-line">{t("pv2.item.keyHint")}</p>
      <div className="grid gap-3 rounded-xl border border-line p-3">
        <Field label={t("pv2.item.supplier")}>
          <select className={input} value={sup.ref} onChange={(e) => setSup({ ...sup, ref: e.target.value })}>
            <option value="">{t("pv2.dash")}</option>
            {suppliers.map((s) => (
              <option key={s.key || s.cardId!} value={s.key || `card:${s.cardId}`}>
                {s.name}
                {s.key ? ` · ${s.key}` : ""}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label={t("pv2.card.i.code")}>
            <input className={input} dir="ltr" value={sup.code} maxLength={40} onChange={(e) => setSup({ ...sup, code: e.target.value })} />
          </Field>
          <Field label={t("pv2.item.price")}>
            <input className={input} inputMode="decimal" value={sup.price} onChange={(e) => setSup({ ...sup, price: e.target.value })} />
          </Field>
          <Field label={t("pv2.card.i.lead")}>
            <input className={input} inputMode="numeric" value={sup.lead} onChange={(e) => setSup({ ...sup, lead: e.target.value })} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold text-title">
          <input type="checkbox" checked={sup.preferred} onChange={(e) => setSup({ ...sup, preferred: e.target.checked })} />
          {t("pv2.item.preferred")}
        </label>
      </div>
      {error ? <p className="text-sm font-bold text-late-ink">{error}</p> : null}
    </Drawer>
  );
}

export function SupplierDrawer({ onClose, onDone }: { onClose: () => void; onDone: (r: { id: string; supplierKey: string }) => void }) {
  const { t, server } = useT();
  const [f, setF] = useState({ name: "", supplierKey: "", taxId: "", phone: "", contact: "", email: "", sendPref: "mail", leadDays: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setBusy(true);
    setError("");
    const r = await purchaseSupplierCreate({ data: { ...f, leadDays: f.leadDays.trim() ? Number(f.leadDays) : null } });
    setBusy(false);
    if (!r.ok) return setError(server(r.error));
    onDone(r.data);
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Drawer
      title={t("pv2.supn.title")}
      onClose={onClose}
      footer={
        <>
          <button type="button" disabled={busy || f.name.trim().length < 2} className="rounded-lg bg-action px-4 py-2 font-bold text-title disabled:opacity-50" onClick={() => void save()}>
            {t("pv2.save")}
          </button>
          <button type="button" className="ms-auto rounded-lg px-3 py-2 font-bold text-muted" onClick={onClose}>
            {t("pv2.cancel")}
          </button>
        </>
      }
    >
      <Field label={t("pv2.supn.name")}>
        <input className={input} value={f.name} maxLength={80} autoFocus onChange={set("name")} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("pv2.supn.key")}>
          <input className={input} dir="ltr" value={f.supplierKey} maxLength={15} onChange={set("supplierKey")} />
        </Field>
        <Field label={t("pv2.supn.taxId")}>
          <input className={input} dir="ltr" value={f.taxId} maxLength={20} onChange={set("taxId")} />
        </Field>
        <Field label={t("pv2.supn.phone")}>
          <input className={input} dir="ltr" value={f.phone} maxLength={30} onChange={set("phone")} />
        </Field>
        <Field label={t("pv2.supn.contact")}>
          <input className={input} value={f.contact} maxLength={80} onChange={set("contact")} />
        </Field>
        <Field label={t("pv2.supn.email")}>
          <input className={input} dir="ltr" value={f.email} maxLength={300} onChange={set("email")} />
        </Field>
        <Field label={t("pv2.supn.lead")}>
          <input className={input} inputMode="numeric" value={f.leadDays} onChange={set("leadDays")} />
        </Field>
        <Field label={t("pv2.supn.send")}>
          <select className={input} value={f.sendPref} onChange={set("sendPref")}>
            {(["mail", "phone", "whatsapp"] as const).map((x) => (
              <option key={x} value={x}>
                {t(`pv2.send.${x}`)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="rounded-lg bg-paper px-3 py-2 text-sm text-ink ring-1 ring-line">{t("pv2.supn.hint")}</p>
      {error ? <p className="text-sm font-bold text-late-ink">{error}</p> : null}
    </Drawer>
  );
}
