/**
 * רכבים וטלפונים (בעלים 18.11, 00:04: "vehicles entity separate from phones ... add/edit/deactivate in the UI").
 * רכב: שם, מספר רישוי, משטחים, נגרר (0 = בלי), הטלפון הקבוע שנוהג בו, פעיל/מוסתר. הסידור שייך לרכב.
 * טלפון: כרטיס של טלפון מחובר; אפשר לסמן "זה טלפון" (לא רכב) או להסתיר. שום דבר לא נמחק — ההיסטוריה נשארת.
 */
import { useState } from "react";
import { saveVehicle, setDeviceActive, type TruckRow } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";

const INPUT = "h-11 rounded-lg border border-line bg-card px-2 text-sm";

function VehicleRow({ v, phones, onChange }: { v: TruckRow; phones: TruckRow[]; onChange: () => void }) {
  const { t: say } = useT();
  const [err, setErr] = useState("");
  return (
    <form
      className={`grid gap-2 rounded-lg border p-3 text-sm sm:grid-cols-[1.4fr_1fr_.7fr_.7fr_1.2fr_auto] sm:items-end ${v.active ? "border-line" : "border-dashed border-line opacity-60"}`}
      aria-label={`רכב ${v.name}`}
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const carrier = v.kind === "carrier";
        const r = await saveVehicle({ data: { id: v.id, name: String(f.get("name")), plate: String(f.get("plate")), capacity: Number(f.get("capacity")), trailer: Number(f.get("trailer")), ...(carrier ? { carrier: true } : { defaultPhoneId: String(f.get("phone")) }) } });
        setErr(r.ok ? "" : r.error);
        onChange();
      }}
    >
      <label className="grid gap-1">שם<input name="name" defaultValue={v.name} className={INPUT} /></label>
      <label className="grid gap-1">מספר רישוי<input name="plate" defaultValue={v.plate} dir="ltr" className={INPUT} /></label>
      <label className="grid gap-1">משטחים<input name="capacity" type="number" min={1} defaultValue={v.capacity} className={INPUT} /></label>
      <label className="grid gap-1">נגרר (+)<input name="trailer" type="number" min={0} defaultValue={v.trailer} className={INPUT} /></label>
      {v.kind === "carrier" ? (
        <p className="grid gap-1 self-center text-xs font-semibold text-muted">{say("lx.carrierNoPhone")}</p>
      ) : (
        <label className="grid gap-1">
          {say("lx.veh.fixedPhone")}
          <select name="phone" defaultValue={v.defaultPhoneId} className={INPUT}>
            <option value="">{say("lx.veh.none")}</option>
            {phones.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
      )}
      <span className="flex gap-2">
        <button type="submit" className="h-11 rounded-lg bg-[#15324A] px-3 font-semibold text-white">שמירה</button>
        <button
          type="button"
          className="h-11 rounded-lg border border-line px-3 font-semibold"
          onClick={async () => {
            await setDeviceActive({ data: { id: v.id, active: !v.active } });
            onChange();
          }}
        >
          {v.active ? "הסתרה" : "החזרה"}
        </button>
      </span>
      {err ? <p className="font-semibold text-late-ink sm:col-span-6">{err}</p> : null}
    </form>
  );
}

export function VehiclesCard({ trucks, onChange }: { trucks: TruckRow[]; onChange: () => void }) {
  const { t: say } = useT();
  const [name, setName] = useState("");
  const [carrier, setCarrier] = useState(false);
  const [err, setErr] = useState("");
  // מוביל חיצוני (LOGIX שלב 4) הוא רכב לכל דבר בשיבוץ, בלי טלפון ובלי מעקב
  const vehicles = trucks.filter((t) => t.kind === "vehicle" || t.kind === "carrier");
  const phones = trucks.filter((t) => t.paired && t.active);
  const loosePhones = trucks.filter((t) => t.kind === "phone" || (t.paired && !vehicles.some((v) => v.defaultPhoneId === t.id) && t.kind !== "vehicle" && t.kind !== "carrier"));
  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label="רכבים וטלפונים">
      <h3 className="text-lg font-bold">רכבים</h3>
      <p className="text-sm text-muted">הסידור, המשטחים והמיקום שייכים לרכב. הטלפון הקבוע נוהג בו כל יום; טלפון אחר ליום מסוים בוחרים בכרטיס הרכב בסידור משלוחים.</p>
      <div className="grid gap-2">
        {vehicles.map((v) => (
          <VehicleRow key={`${v.id}-${v.active}-${v.defaultPhoneId}-${v.capacity}-${v.trailer}`} v={v} phones={phones.filter((p) => p.id !== v.id)} onChange={onChange} />
        ))}
      </div>
      <form
        className="flex flex-wrap items-end gap-2 text-sm"
        aria-label="רכב חדש"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await saveVehicle({ data: { name, capacity: 15, trailer: 0, carrier } });
          if (!r.ok) return setErr(r.error);
          setName("");
          setCarrier(false);
          setErr("");
          onChange();
        }}
      >
        <label className="grid gap-1">רכב חדש<input value={name} onChange={(e) => setName(e.target.value)} placeholder="למשל דוקאטו" className={INPUT} /></label>
        <label className="inline-flex h-11 items-center gap-2"><input type="checkbox" className="size-4" checked={carrier} onChange={(e) => setCarrier(e.target.checked)} />{say("lx.veh.carrierCheck")}</label>
        <button type="submit" className="h-11 rounded-lg border border-line px-3 font-semibold">הוספה</button>
        {err ? <span className="font-semibold text-late-ink">{err}</span> : null}
      </form>
      {loosePhones.length ? (
        <>
          <h3 className="mt-2 text-lg font-bold">טלפונים</h3>
          <ul className="grid gap-1 text-sm">
            {loosePhones.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <b>{p.name}</b>
                <span className="text-muted">{p.kind === "phone" ? "טלפון" : "טלפון שמשמש גם כרכב"}{vehicles.some((v) => v.defaultPhoneId === p.id) ? ` · נוהג ב${vehicles.find((v) => v.defaultPhoneId === p.id)!.name}` : ""}</span>
                {p.kind !== "phone" ? (
                  <button type="button" className="min-h-9 rounded-lg border border-line px-2 text-xs font-semibold" onClick={async () => { await setDeviceActive({ data: { id: p.id, active: true, kind: "phone" } }); onChange(); }}>
                    זה טלפון, לא רכב
                  </button>
                ) : null}
                <button type="button" className="min-h-9 rounded-lg border border-line px-2 text-xs font-semibold" onClick={async () => { await setDeviceActive({ data: { id: p.id, active: !p.active } }); onChange(); }}>
                  {p.active ? "הסתרה" : "החזרה"}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
