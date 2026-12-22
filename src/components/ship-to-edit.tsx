/**
 * עריכת כתובת המשלוח בתעודה שכבר הונפקה (CTO 26.11). אדמיניסטרציה והבעלים.
 * בחירה ממקומות האספקה בכרטיס הלקוח, או כתובת חופשית בכמה שורות + Att. משנה רק את התעודה הזו (api/ship-to-edit.ts).
 * אחרי שינוי: "הפקת מקור מתוקנת" — ההדפסה הבאה היא מקור מתוקן + העתק, פעם אחת.
 */
import { useEffect, useMemo, useState } from "react";
import { ShipPlaceFields, BLANK_PLACE, type PlaceValue } from "@/components/delivery-details";
import { BarButton, useProfile } from "@/components/mes-ui";
import { customerSites, editShipTo, type CustomerSites, type DeliveryDoc } from "@/lib/mes/api";
import { hasRole } from "@/lib/mes/rules/roles";
import { shipToEditProblem } from "@/lib/mes/rules/ship-to-edit";
import { shipInfoLine, splitShipInfo } from "@/lib/mes/rules/delivery-pack";
import { asOptions } from "@/lib/mes/suggest";
import { useT } from "@/lib/i18n";

export function ShipToEdit({ doc, onSaved, onReprint }: { doc: DeliveryDoc; onSaved: () => void | Promise<void>; onReprint: () => void }) {
  const { t, server } = useT();
  const profile = useProfile();
  const [open, setOpen] = useState(false);
  const [sites, setSites] = useState<CustomerSites | null>(null);
  const [value, setValue] = useState<PlaceValue>(BLANK_PLACE);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!open) return;
    setValue({ ...BLANK_PLACE, address: doc.shipAddress ?? "", contact: doc.contact ?? "", phone: doc.phone ?? "", ...splitShipInfo(doc.shipInfo ?? ""), savePlace: false });
    void customerSites({ data: { name: doc.customer } }).then((r) => {
      if (r.ok && r.data) setSites(r.data);
    });
  }, [open, doc.customer, doc.shipAddress, doc.contact, doc.phone, doc.shipInfo]);

  const addresses = useMemo(() => asOptions(sites ? sites.locations.map((l) => l.address) : [], t("shipTo.saved"), 0), [sites, t]);

  if (!hasRole(profile, "admin") || shipToEditProblem({ status: doc.status, kind: "note" })) return null;

  async function save() {
    setBusy(true);
    setNote("");
    const res = await editShipTo({ data: { id: doc.id, address: value.address, contact: value.contact, phone: value.phone, info: shipInfoLine(value.hours, value.extra, doc.lang) } });
    setBusy(false);
    if (!res.ok) {
      setNote(server(res.error));
      return;
    }
    setNote(res.data.changed ? t("shipTo.done") : t("shipTo.same"));
    if (res.data.changed) {
      setOpen(false);
      await onSaved();
    }
  }

  return (
    <section className="no-print grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={t("shipTo.title")} data-testid="ship-to-edit">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold">{t("shipTo.title")}</h2>
        {doc.reissued && !doc.printed ? (
          <BarButton onClick={onReprint}>{t("shipTo.reprint")}</BarButton>
        ) : null}
        {open ? null : (
          <BarButton tone="ghost" onClick={() => setOpen(true)}>
            {t("shipTo.edit")}
          </BarButton>
        )}
      </div>
      <p className="text-sm text-muted">{t("shipTo.hint")}</p>
      {open ? (
        <>
          <ShipPlaceFields sites={sites} value={value} addresses={addresses} onChange={(change) => setValue((v) => ({ ...v, ...change, newPlace: false, savePlace: false }))} />
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={busy || !value.address.trim()} onClick={() => void save()}>
              {t("common.save")}
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </BarButton>
          </div>
        </>
      ) : null}
      {note ? (
        <p className="text-sm" role="status">
          {note}
        </p>
      ) : null}
    </section>
  );
}
