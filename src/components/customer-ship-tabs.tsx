/**
 * מקומות האספקה בכרטיס הלקוח, טאב לכל מקום (הבעלים 15.12.2026: "בכרטיס הלקוח צריך להיות טאבים נוספים לכתובות אספקה נוספות - הוספת כתובת נוספת למשלוחים").
 * הטאב הראשון = ברירת המחדל (בהזמנה ובתעודה). "+ כתובת נוספת" פותח טאב ריק, עד MAX_PLACES. הכול נשמר עם "שמירת הלקוח" (api/customer-intake, places).
 */
import { useState } from "react";
import { useT } from "@/lib/i18n";
import { HoursPicker } from "@/components/hours-picker";
import { PlaceSearchBox, WazeLink } from "@/components/mes-ui";
import { placeAddressText } from "@/lib/mes/rules/place-search";
import { MAX_PLACES, type IntakePlace } from "@/lib/mes/rules/customer-intake";

export const emptyPlace = (): IntakePlace => ({ id: "", label: "", address: "", contactName: "", contactPhone: "", hours: "", needsCoord: false, coordHours: 24, customerDoc: false });

/** הראשון הופך לברירת מחדל: המקום עובר לראש הרשימה, והשאר נשארים בסדר שלהם */
export function makeDefault(places: IntakePlace[], i: number): IntakePlace[] {
  if (i <= 0 || i >= places.length) return places;
  return [places[i]!, ...places.slice(0, i), ...places.slice(i + 1)];
}

const FIELD = "h-11 w-full rounded-xl border-[1.5px] border-[#e7e2d6] bg-white px-3 text-[15px] text-[#111] outline-none focus:border-[#c39540]";
const LABEL = "grid gap-1 text-[12px] font-semibold text-[#6b6458]";

export function CustomerShipTabs({ places, onChange }: { places: IntakePlace[]; onChange: (next: IntakePlace[]) => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(0);
  const at = Math.min(open, places.length - 1);
  const p = places[at]!;
  const set = (patch: Partial<IntakePlace>) => onChange(places.map((x, n) => (n === at ? { ...x, ...patch } : x)));
  const title = (x: IntakePlace, n: number) => x.label.trim() || (n === 0 ? t("cship.main") : t("cship.place", { n: n + 1 }));
  const full = places.length >= MAX_PLACES;

  return (
    <div className="grid gap-3">
      <div role="tablist" aria-label={t("cship.tabsLabel")} className="flex flex-wrap gap-1.5 border-b-2 border-[#eee]">
        {places.map((x, n) => (
          <button
            key={n}
            type="button"
            role="tab"
            aria-selected={n === at}
            className={`-mb-0.5 flex items-center gap-2 rounded-t-xl border-[1.5px] border-b-0 px-4 py-2 text-[14px] font-semibold ${n === at ? "border-[#111] bg-[#111] text-white" : "border-[#e7e2d6] bg-[#f7f6f3] text-[#555]"}`}
            onClick={() => setOpen(n)}
          >
            {title(x, n)}
            {n === 0 ? <span className="rounded-lg bg-[#d4a33a] px-1.5 text-[11px] text-[#111]">{t("cship.default")}</span> : null}
          </button>
        ))}
        <button
          type="button"
          disabled={full}
          title={full ? t("cship.full", { max: MAX_PLACES }) : undefined}
          className="-mb-0.5 rounded-t-xl border-[1.5px] border-dashed border-[#d4a33a] bg-white px-4 py-2 text-[14px] font-semibold text-[#a97a12] disabled:opacity-40"
          onClick={() => {
            onChange([...places, emptyPlace()]);
            setOpen(places.length);
          }}
        >
          {t("cship.add")}
        </button>
      </div>
      {full ? <p className="text-[12px] text-[#6b6458]">{t("cship.full", { max: MAX_PLACES })}</p> : null}

      <div role="tabpanel" aria-label={title(p, at)} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={LABEL}>
            {t("cship.label")}
            <input className={FIELD} value={p.label} placeholder={at === 0 ? t("cship.main") : t("cship.labelHint")} onChange={(e) => set({ label: e.target.value })} />
          </label>
          <div className={`${LABEL} sm:col-span-2`}>
            <span>{at === 0 ? t("cship.mainAddress") : t("cship.address")}</span>
            <PlaceSearchBox
              key={`search-${at}`}
              onPick={(f) => {
                const address = placeAddressText(f.address) || f.address;
                set({ address, ...(p.label.trim() ? {} : { label: f.name.slice(0, 60) }), lat: f.lat, lng: f.lng });
              }}
            />
            <input className={FIELD} value={p.address} aria-label={t("cship.address")} onChange={(e) => set({ address: e.target.value, lat: undefined, lng: undefined })} />
            {p.address.trim() ? <WazeLink name={p.label} address={p.address} lat={p.lat} lng={p.lng} className="inline-flex min-h-9 w-fit items-center rounded-lg px-1 text-xs font-semibold text-[#6b6458] underline" /> : null}
          </div>
          <label className={LABEL}>
            {t("cship.contact")}
            <input className={FIELD} value={p.contactName} onChange={(e) => set({ contactName: e.target.value })} />
          </label>
          <label className={LABEL}>
            {t("cship.phone")}
            <input className={FIELD} dir="ltr" inputMode="tel" value={p.contactPhone} onChange={(e) => set({ contactPhone: e.target.value })} />
          </label>
          <div className={LABEL}>
            <span>{t("cship.hours")}</span>
            <HoursPicker key={`hours-${at}`} value={p.hours} onChange={(hours) => set({ hours })} name={`${t("cship.hours")} — ${title(p, at)}`} />
          </div>
          <label className={LABEL}>
            {t("cship.unload")}
            <select className={FIELD} value={p.unloadEquipment ?? "unknown"} onChange={(e) => set({ unloadEquipment: e.target.value })}>
              <option value="unknown">{t("cship.unloadUnknown")}</option>
              <option value="forklift">{t("cship.unloadForklift")}</option>
              <option value="ramp">{t("cship.unloadRamp")}</option>
              <option value="pallet_jack">{t("cship.unloadJack")}</option>
            </select>
          </label>
          <label className={LABEL}>
            {t("cship.ramp")}
            <select className={FIELD} value={p.ramp ?? "unknown"} onChange={(e) => set({ ramp: e.target.value })}>
              <option value="unknown">{t("cship.unloadUnknown")}</option>
              <option value="yes">{t("cship.rampYes")}</option>
              <option value="no">{t("cship.rampNo")}</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[14px] font-medium">
          <label className="flex items-center gap-2">
            <input type="checkbox" className="h-5 w-5 accent-[#111]" checked={p.needsCoord} onChange={(e) => set({ needsCoord: e.target.checked, coordHours: p.coordHours || 24 })} />
            {t("cship.coord")}
          </label>
          {p.needsCoord ? (
            <label className="flex items-center gap-2">
              <input className={`${FIELD} w-24`} inputMode="numeric" value={p.coordHours || ""} aria-label={t("cship.coordHoursAria")} onChange={(e) => set({ coordHours: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} />
              {t("cship.coordHours")}
            </label>
          ) : null}
          <label className="flex items-center gap-2">
            <input type="checkbox" className="h-5 w-5 accent-[#111]" checked={p.customerDoc} onChange={(e) => set({ customerDoc: e.target.checked })} />
            {t("cship.customerDoc")}
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-[#eee] pt-3 text-[14px]">
          {at > 0 ? (
            <button type="button" className="font-semibold text-[#a97a12]" onClick={() => (onChange(makeDefault(places, at)), setOpen(0))}>
              {t("cship.makeDefault")}
            </button>
          ) : null}
          {at > 0 ? (
            <button
              type="button"
              className="font-semibold text-[#a97a12]"
              onClick={() => {
                const main = places[0]!;
                set({ hours: main.hours, needsCoord: main.needsCoord, coordHours: main.coordHours, contactName: p.contactName || main.contactName, contactPhone: p.contactPhone || main.contactPhone });
              }}
            >
              {t("cship.copyMain")}
            </button>
          ) : null}
          <span className="text-[12px] text-[#8a8274]">{t("cship.saveNote", { max: MAX_PLACES })}</span>
          {places.length > 1 ? (
            <button
              type="button"
              className="ms-auto font-semibold text-[#b42318]"
              onClick={() => {
                if (!window.confirm(t("cship.removeAsk", { name: title(p, at) }))) return;
                onChange(places.filter((_, n) => n !== at));
                setOpen(Math.max(0, at - 1));
              }}
            >
              {t("cship.remove")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
