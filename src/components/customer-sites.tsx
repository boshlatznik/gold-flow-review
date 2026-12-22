/**
 * כרטיס לקוח — מקומות אספקה (עד 9), כתובת למשלוח מסמכים ומיילים לקבלת תעודות משלוח. לכל מקום: שם קצר, כתובת, איש קשר, טלפון, שעות קבלה,
 * תיאום מראש (כמה שעות לפני), ואם מסופק עם תעודה של הלקוח.
 * ShipPlacePicker — בתעודת משלוח: הכתובת הראשית ומקומות האספקה, בחירה ממלאת את התעודה.
 */
import { PAYMENT_TERMS } from "@/lib/mes/rules/payment-terms";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { NoteHideBoxes } from "./note-hide-boxes";
import type { NoteHideKey } from "@/lib/mes/rules/packing-list";
import { BarButton, PlaceSearchBox, TextInput, WazeLink } from "@/components/mes-ui";
import { applyCustomerDeliveryMethod, customerSites, saveCustomerSites, setCustomerDeliveryDefault, shipInfoText, type CustomerSites, type ShipLocation } from "@/lib/mes/api";
import { CURRENCIES, INCOTERMS } from "@/lib/mes/rules/delivery-pack";
import { CustomerRemove } from "@/components/customer-remove";
import { HoursPicker } from "@/components/hours-picker";
import { placeAddressText } from "@/lib/mes/rules/place-search";
import { WaSignCard } from "@/components/wa-sign-card";

const MAX = 9;
const emptyPlace = (): ShipLocation => ({ id: "", label: "", address: "", contactName: "", contactPhone: "", hours: "", needsCoord: false, coordHours: 0, customerDoc: false, unloadEquipment: "unknown", ramp: "unknown", maxVehicle: "", accessNotes: "", unloadMinutes: null, coordPhone: "" });

export function CustomerSitesDialog({ customerId, canRemove, onClose, onSaved, onRemoved }: { customerId: string; canRemove?: boolean; onClose: () => void; onSaved: (text: string) => void; onRemoved?: (text: string) => void }) {
  const { t } = useT();
  const [card, setCard] = useState<CustomerSites | null>(null);
  const [pickup, setPickup] = useState(false);
  const [applied, setApplied] = useState("");
  const [docs, setDocs] = useState("");
  const [docsEmails, setDocsEmails] = useState("");
  const [autoMail, setAutoMail] = useState(false);
  const [places, setPlaces] = useState<ShipLocation[]>([]);
  const [foreign, setForeign] = useState<{ foreign: boolean; hsCode: string; currency: string; incoterms: string; docLang: string; paymentTerms: string; addressPick: boolean; noteHide: NoteHideKey[] }>({ foreign: false, hsCode: "", currency: "", incoterms: "", docLang: "", paymentTerms: "", addressPick: false, noteHide: [] });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void customerSites({ data: { id: customerId } }).then((r) => {
      if (!r.ok || !r.data) return setError(r.ok ? "הלקוח לא נמצא" : r.error);
      setCard(r.data);
      setDocs(r.data.docsAddress);
      setDocsEmails(r.data.docsEmails);
      setAutoMail(r.data.autoMail);
      setPickup(r.data.defaultDelivery === "pickup");
      setPlaces(r.data.locations);
      setForeign({ foreign: r.data.foreign, hsCode: r.data.hsCode, currency: r.data.currency, incoterms: r.data.incoterms, docLang: r.data.docLang, paymentTerms: r.data.paymentTerms, addressPick: r.data.addressPick, noteHide: r.data.noteHide });
    });
  }, [customerId]);
  const set = (i: number, patch: Partial<ShipLocation>) => setPlaces((cur) => cur.map((p, n) => (n === i ? { ...p, ...patch } : p)));
  /** "איסוף עצמי כברירת מחדל": נשמר מיד (מנהל בלבד); משפיע על הזמנות חדשות. הפתוחות — בכפתור "להחיל" */
  async function togglePickup(on: boolean) {
    const r = await setCustomerDeliveryDefault({ data: { customerId, method: on ? "pickup" : "delivery" } });
    if (!r.ok) return setError(r.error);
    setError("");
    setPickup(on);
  }
  async function applyOpen() {
    if (!window.confirm(t("cd.applyConfirm"))) return;
    setBusy(true);
    const r = await applyCustomerDeliveryMethod({ data: { customerId } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setError("");
    setApplied(t("cd.applied", { orders: r.data.orders, notes: r.data.notes, plans: r.data.removedFromPlans }));
  }
  async function save() {
    if (!card) return;
    setBusy(true);
    const r = await saveCustomerSites({ data: { customerId: card.customerId, docsAddress: docs, docsEmails, autoMail, locations: places, ...foreign } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onSaved(`נשמרו ${places.filter((p) => p.address.trim()).length} מקומות אספקה ל${card.name}`);
  }
  return (
    <div className="no-print fixed inset-0 z-40 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label="כרטיס לקוח">
      <section className="grid max-h-[92vh] w-full max-w-3xl gap-3 overflow-auto rounded-2xl bg-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">{card ? `כרטיס לקוח · ${card.name}` : "כרטיס לקוח"}</h2>
          <button type="button" className="font-semibold text-action-ink" onClick={onClose}>
            סגור
          </button>
        </div>
        {card ? (
          <>
            <p className="text-sm text-muted">
              כתובת ראשית (ברירת המחדל בתעודה): {[card.address, card.city].filter(Boolean).join(", ") || "—"}
              {card.contact || card.phone ? ` · ${[card.contact, card.phone].filter(Boolean).join(" · ")}` : ""}
            </p>
            <label className="grid gap-1 text-sm font-semibold">
              כתובת למשלוח מסמכים (אם שונה)
              <TextInput value={docs} onChange={(e) => setDocs(e.target.value)} placeholder="למשל ת.ד. / הנהלת חשבונות" />
            </label>
            {/* 30.11: לקוח שכל העבודות שלו איסוף עצמי — ברירת מחדל להזמנות חדשות, והחלה על הפתוחות */}
            <div className="grid gap-2 rounded-xl border border-line p-3">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" className="size-5" checked={pickup} onChange={(e) => void togglePickup(e.target.checked)} />
                {t("cd.pickupDefault")}
              </label>
              <p className="text-xs text-muted">{t("cd.pickupDefaultHint")}</p>
              <div className="flex flex-wrap items-center gap-2">
                <BarButton onClick={() => void applyOpen()} disabled={busy}>
                  {t("cd.applyOpen")}
                </BarButton>
                {applied ? <span role="status" className="text-sm font-semibold text-ok">{applied}</span> : null}
              </div>
            </div>
            {/* בעלים 16.11: "בשליחה אוטומטית הוא יקבל קישור לחתימה"; "אם מדליקים נפתחת תיבה להוספת כתובת מייל" */}
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" className="size-5" checked={autoMail} onChange={(e) => setAutoMail(e.target.checked)} />
              שליחת תעודת משלוח אוטומטית במייל, עם קישור לחתימה
            </label>
            {autoMail || docsEmails.trim() ? (
              <label className="grid gap-1 text-sm font-semibold">
                מיילים לקבלת תעודות משלוח (כמה: מופרדים בפסיק)
                <TextInput dir="ltr" value={docsEmails} onChange={(e) => setDocsEmails(e.target.value)} placeholder="user5@example.com, user6@example.com" autoFocus={autoMail && !docsEmails.trim()} />
              </label>
            ) : null}
            {/* "חותם בוואטסאפ" (הבעלים 2.12): נשמר לבד, בתיבה שלו */}
            {card ? <WaSignCard customer={card.name} /> : null}
            {/* שפת המסמכים של הלקוח: ההזמנה החדשה שלו נפתחת בה (שלטים, תוויות, אישור הזמנה, תעודה) */}
            <label className="grid gap-1 text-sm">
              שפת מסמכים
              <select className="h-12 rounded-lg border border-line bg-card px-2" value={foreign.docLang} onChange={(e) => setForeign((cur) => ({ ...cur, docLang: e.target.value }))} aria-label="שפת מסמכים">
                <option value="">אוטומטי — {foreign.foreign ? "English (לקוח חו״ל)" : "עברית"}</option>
                <option value="he">עברית</option>
                <option value="en">English</option>
              </select>
            </label>
            {/* תנאי תשלום: הצעת מחיר ללקוח הזה לוקחת אותם, אלא אם בוחרים אחרת בהצעה */}
            <label className="grid gap-1 text-sm">
              תנאי תשלום
              <TextInput list="payment-terms" value={foreign.paymentTerms} onChange={(e) => setForeign((cur) => ({ ...cur, paymentTerms: e.target.value }))} placeholder="למשל שוטף + 60" aria-label="תנאי תשלום" />
              <datalist id="payment-terms">
                {PAYMENT_TERMS.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={foreign.addressPick} onChange={(e) => setForeign((cur) => ({ ...cur, addressPick: e.target.checked }))} />
              {t("cs.addressPick")}
            </label>
            <p className="-mt-1 text-xs text-muted">{t("cs.addressPickHint")}</p>
            <fieldset className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-2" aria-label="לקוח חו״ל">
              <legend className="px-1 text-sm font-bold">לקוח חו״ל</legend>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" className="size-5" checked={foreign.foreign} onChange={(e) => setForeign((cur) => ({ ...cur, foreign: e.target.checked }))} />
                לקוח חו״ל — הזמנות בלי מע״מ, תעודת משלוח באנגלית (Packing List)
              </label>
              <label className="grid gap-1 text-sm">
                HS CODE{foreign.foreign ? " (חובה)" : ""}
                <TextInput dir="ltr" value={foreign.hsCode} onChange={(e) => setForeign((cur) => ({ ...cur, hsCode: e.target.value }))} placeholder="49090000/8" />
              </label>
              {foreign.foreign ? (
                <>
                  <label className="grid gap-1 text-sm">
                    מטבע
                    <select className="h-12 rounded-lg border border-line bg-card px-2" value={foreign.currency} onChange={(e) => setForeign((cur) => ({ ...cur, currency: e.target.value }))}>
                      <option value="">—</option>
                      {CURRENCIES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">
                    תנאי מכר (Incoterms)
                    <select className="h-12 rounded-lg border border-line bg-card px-2" value={foreign.incoterms} onChange={(e) => setForeign((cur) => ({ ...cur, incoterms: e.target.value }))}>
                      <option value="">—</option>
                      {INCOTERMS.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <div className="sm:col-span-2">
                    <NoteHideBoxes hide={foreign.noteHide} onChange={(noteHide) => setForeign((cur) => ({ ...cur, noteHide }))} hint="nh.cardHint" />
                  </div>
                </>
              ) : null}
            </fieldset>
            <h3 className="font-bold">מקומות אספקה ({places.length} מתוך {MAX})</h3>
            {places.map((p, i) => (
              <fieldset key={i} className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-2" aria-label={`מקום אספקה ${i + 1}`}>
                <legend className="px-1 text-sm font-bold">מקום {i + 1}</legend>
                <label className="grid gap-1 text-sm">
                  שם קצר
                  <TextInput value={p.label} onChange={(e) => set(i, { label: e.target.value })} placeholder="למשל מחסן אשדוד" />
                </label>
                <div className="grid gap-1 text-sm sm:col-span-2">
                  <PlaceSearchBox
                    onPick={(f) => {
                      const address = placeAddressText(f.address) || f.address;
                      set(i, { address, ...(p.label.trim() ? {} : { label: f.name.slice(0, 60) }), lat: f.lat, lng: f.lng });
                    }}
                  />
                  {p.address.trim() ? <WazeLink name={p.label} address={p.address} className="inline-flex min-h-9 w-fit items-center rounded-lg px-1 text-xs font-semibold text-muted underline" /> : null}
                </div>
                <label className="grid gap-1 text-sm">
                  כתובת
                  {/* כמה שורות (CTO 26.11): כתובת בחו״ל, כמו בתעודה. בתעודה כל שורה בשורה משלה; בגוגל ובחשבשבת — שורה אחת עם פסיקים */}
                  <textarea
                    rows={3}
                    value={p.address}
                    onChange={(e) => set(i, { address: e.target.value, lat: undefined, lng: undefined })}
                    className="w-full rounded-lg border border-line bg-card px-3 py-2 text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint"
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  איש קשר
                  <TextInput value={p.contactName} onChange={(e) => set(i, { contactName: e.target.value })} />
                </label>
                <label className="grid gap-1 text-sm">
                  טלפון איש קשר
                  <TextInput value={p.contactPhone} onChange={(e) => set(i, { contactPhone: e.target.value })} inputMode="tel" />
                </label>
                <div className="grid gap-1 text-sm">
                  <span>שעות קבלה</span>
                  <HoursPicker value={p.hours} onChange={(hours) => set(i, { hours })} name={`שעות קבלה במקום ${i + 1}`} />
                </div>
                <div className="grid gap-1 text-sm">
                  <span>נדרש תיאום מוקדם?</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <select className="h-12 rounded-lg border border-line bg-card px-2" value={p.needsCoord ? "yes" : "no"} onChange={(e) => set(i, { needsCoord: e.target.value === "yes" })} aria-label={`תיאום מוקדם במקום ${i + 1}`}>
                      <option value="no">לא</option>
                      <option value="yes">כן</option>
                    </select>
                    {p.needsCoord ? (
                      <label className="flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          className="h-12 w-20 rounded-lg border border-line bg-card px-2"
                          value={p.coordHours || ""}
                          onChange={(e) => set(i, { coordHours: Number(e.target.value) || 0 })}
                          aria-label={`כמה שעות לפני — מקום ${i + 1}`}
                        />
                        שעות לפני ההגעה
                      </label>
                    ) : null}
                  </span>
                </div>
                <label className="grid gap-1 text-sm">
                  איך פורקים
                  <select className="h-12 rounded-lg border border-line bg-card px-2" value={p.unloadEquipment ?? "unknown"} onChange={(e) => set(i, { unloadEquipment: e.target.value })} aria-label={`איך פורקים, מקום ${i + 1}`}>
                    <option value="unknown">לא ידוע</option>
                    <option value="forklift">מלגזה</option>
                    <option value="ramp">רמפה</option>
                    <option value="pallet_jack">עגלה בלבד (בלי נגרר)</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  רמפה
                  <select className="h-12 rounded-lg border border-line bg-card px-2" value={p.ramp ?? "unknown"} onChange={(e) => set(i, { ramp: e.target.value })} aria-label={`רמפה, מקום ${i + 1}`}>
                    <option value="unknown">לא ידוע</option>
                    <option value="yes">יש</option>
                    <option value="no">אין</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  מגבלת רכב
                  <TextInput value={p.maxVehicle ?? ""} onChange={(e) => set(i, { maxVehicle: e.target.value })} placeholder="למשל בלי נגרר, עד 12 מ׳" />
                </label>
                <label className="grid gap-1 text-sm">
                  זמן פריקה קבוע (דק׳)
                  <TextInput value={p.unloadMinutes ? String(p.unloadMinutes) : ""} onChange={(e) => set(i, { unloadMinutes: Number(e.target.value) || null })} inputMode="numeric" placeholder="ריק = נלמד" />
                </label>
                <label className="grid gap-1 text-sm">
                  טלפון לתיאום
                  <TextInput value={p.coordPhone ?? ""} onChange={(e) => set(i, { coordPhone: e.target.value })} inputMode="tel" />
                </label>
                <label className="grid gap-1 text-sm sm:col-span-2">
                  הערות גישה
                  <TextInput value={p.accessNotes ?? ""} onChange={(e) => set(i, { accessNotes: e.target.value })} placeholder="שער, גובה, שעות ברחוב" />
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-5" checked={p.customerDoc} onChange={(e) => set(i, { customerDoc: e.target.checked })} />
                  מסופק עם תעודה של הלקוח
                </label>
                <div className="flex items-center justify-end">
                  <button type="button" className="text-sm font-semibold text-late-ink" onClick={() => setPlaces((cur) => cur.filter((_, n) => n !== i))}>
                    הסרת המקום
                  </button>
                </div>
              </fieldset>
            ))}
            {places.length < MAX ? (
              <button type="button" className="justify-self-start text-sm font-semibold text-action-ink" onClick={() => setPlaces((cur) => [...cur, emptyPlace()])}>
                + הוספת מקום אספקה
              </button>
            ) : (
              <p className="text-sm text-muted">אפשר עד {MAX} מקומות אספקה ללקוח.</p>
            )}
          </>
        ) : null}
        {error ? (
          <p className="text-sm font-semibold text-late-ink" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <BarButton disabled={busy || !card} onClick={() => void save()}>
            שמירה
          </BarButton>
          <BarButton tone="ghost" onClick={onClose}>
            ביטול
          </BarButton>
        </div>
        {canRemove && onRemoved ? <CustomerRemove customerId={customerId} onDone={onRemoved} /> : null}
      </section>
    </div>
  );
}

export type ShipPlace = { address: string; contact: string; phone: string; hours: string; /** תיאום מראש, תעודה של הלקוח */ extra: string };

/** בתעודת משלוח: הכתובת הראשית ומקומות האספקה של הלקוח — בחירה ממלאת כתובת, איש קשר, טלפון ושעות */
export function ShipPlacePicker({ sites, onPick, onClose }: { sites: CustomerSites; onPick: (place: ShipPlace) => void; onClose: () => void }) {
  const main: ShipPlace = { address: [sites.address, sites.city].filter(Boolean).join(", "), contact: sites.contact, phone: sites.phone, hours: "", extra: "" };
  return (
    <div className="grid gap-1 rounded-lg border border-line bg-card p-2" role="listbox" aria-label="מקומות אספקה">
      <button type="button" role="option" aria-selected={false} className="rounded-md px-2 py-2 text-right text-sm hover:bg-paper" onClick={() => onPick(main)}>
        <span className="font-semibold">כתובת ראשית</span> · {main.address || "—"}
        {main.contact || main.phone ? <span className="text-muted"> · {[main.contact, main.phone].filter(Boolean).join(" · ")}</span> : null}
      </button>
      {sites.locations.map((l) => (
        <button
          key={l.id}
          type="button"
          role="option"
          aria-selected={false}
          className="rounded-md px-2 py-2 text-right text-sm hover:bg-paper"
          onClick={() => onPick({ address: l.address, contact: l.contactName, phone: l.contactPhone, hours: l.hours, extra: shipInfoText({ ...l, hours: "" }) })}
        >
          <span className="font-semibold">{l.label || l.address}</span>
          {l.label ? ` · ${l.address}` : ""}
          {l.contactName || l.contactPhone ? <span className="text-muted"> · {[l.contactName, l.contactPhone].filter(Boolean).join(" · ")}</span> : null}
          {shipInfoText(l) ? <span className="block text-xs text-muted">{shipInfoText(l)}</span> : null}
        </button>
      ))}
      <button type="button" className="justify-self-start px-2 text-xs font-semibold text-action-ink" onClick={onClose}>
        סגירה
      </button>
    </div>
  );
}
