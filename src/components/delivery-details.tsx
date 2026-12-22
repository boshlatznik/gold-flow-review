/**
 * פרטי התעודה שנערכים במסך: מקום האספקה ופירוט האריזה.
 *
 * • ShipPlaceFields, PackFields: אותם שדות בהפקת תעודה חדשה (routes/_app/ship.tsx) ובטיוטה.
 * • DraftDetails: הטיוטה לפני ההנפקה (בעלים 5.11: "אין אופציה בהפקת התעודה לבחירת כמות ארגזים משקל ארגז", "אין אפשרות לבחירת כתובת למשלוח").
 *   saveRef: ההנפקה שומרת קודם מה שעוד לא נשמר, כדי שלא תצא תעודה בלי מה שהוקלד.
 */
import { NoteHideBoxes } from "./note-hide-boxes";
import type { NoteHideKey } from "@/lib/mes/rules/packing-list";
import { HoursPicker } from "@/components/hours-picker";
import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { ShipPlacePicker, type ShipPlace } from "@/components/customer-sites";
import { BarButton, SuggestInput, TextInput } from "@/components/mes-ui";
import { customerSites, MAX_SHIP_LOCATIONS, removeDraftItem, updateDeliveryDraft, type CustomerSites, type DeliveryDoc, type DraftPallet } from "@/lib/mes/api";
import { heNum } from "@/lib/mes/catalog";
import { cleanPalletNo, INCOTERMS, lineAfterEdit, numberPallets, packCounts, packTotals, palletNosText, shipInfoLine, splitShipInfo } from "@/lib/mes/rules/delivery-pack";
import { asOptions, CITIES, SHIP_NOTES } from "@/lib/mes/suggest";

export type PlaceValue = ShipPlace & { newPlace: boolean; savePlace: boolean };
export const BLANK_PLACE: PlaceValue = { address: "", contact: "", phone: "", hours: "", extra: "", newPlace: false, savePlace: true };

/** פרטי אספקה (בעלים 3.11): בחירה ממקומות האספקה בכרטיס הלקוח, או מקום חדש שנכנס גם לכרטיס */
export function ShipPlaceFields({
  sites,
  value,
  addresses,
  onChange,
}: {
  sites: CustomerSites | null;
  value: PlaceValue;
  addresses: Parameters<typeof SuggestInput>[0]["options"];
  onChange: (change: Partial<PlaceValue>) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <fieldset className="grid min-w-0 gap-2 rounded-lg border border-line p-2 sm:col-span-2" aria-label="פרטי אספקה">
      <legend className="px-1 text-sm font-bold">פרטי אספקה</legend>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-semibold text-action-ink">
        {sites && sites.locations.length ? (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {sites.locations.length + 1} אפשרויות — בחירה
          </button>
        ) : null}
        {sites ? (
          <button
            type="button"
            onClick={() => {
              onChange({ ...BLANK_PLACE, newPlace: true });
              setOpen(false);
            }}
          >
            + מקום אספקה חדש
          </button>
        ) : null}
      </div>
      {open && sites ? (
        <ShipPlacePicker
          sites={sites}
          onPick={(place) => {
            onChange({ ...place, newPlace: false });
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="grid gap-1 text-sm">
          כתובת
          <SuggestInput value={value.address} options={addresses} onChange={(address) => onChange({ address })} rows={3} />
        </div>
        <label className="grid gap-1 text-sm">
          איש קשר
          <TextInput value={value.contact} onChange={(e) => onChange({ contact: e.target.value })} placeholder={value.newPlace ? "" : sites?.contact} />
        </label>
        <label className="grid gap-1 text-sm">
          טלפון
          <TextInput value={value.phone} onChange={(e) => onChange({ phone: e.target.value })} inputMode="tel" placeholder={value.newPlace ? "" : sites?.phone} />
        </label>
        <div className="grid gap-1 text-sm">
          <span>שעות אספקה</span>
          <HoursPicker value={value.hours} onChange={(hours) => onChange({ hours })} name="שעות אספקה" />
        </div>
      </div>
      {value.extra ? <p className="text-xs text-muted">{value.extra}</p> : null}
      {value.newPlace ? (
        sites && sites.locations.length >= MAX_SHIP_LOCATIONS ? (
          <p className="text-xs text-muted">בכרטיס הלקוח כבר יש {MAX_SHIP_LOCATIONS} מקומות אספקה: המקום הזה יישמר רק בתעודה.</p>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-5" checked={value.savePlace} onChange={(e) => onChange({ savePlace: e.target.checked })} />
            לשמור בכרטיס הלקוח
          </label>
        )
      ) : null}
    </fieldset>
  );
}

export type PackEdit = { pallets?: string; palletNo?: string; perCarton?: string; cartonKg?: string };
export type PackRow = { key: string; suggestedNo?: string; jobNo: string; itemCode: string; description: string; qty: number; palletText: string; palletNo: string; perText: string; kgText: string; cartons: number; split: string };

const PACK_INPUT = "h-10 w-full min-w-0 rounded-md border border-line bg-card px-2 disabled:bg-paper disabled:text-muted";

/** הסרה מהטיוטה (בעלים 5.11): הפריט כולו, ובטיוטה בסריקה גם כל משטח לבד, עם מה שעוצר אותו מלצאת */
function RowRemoval({ row, pallets, busy, lastItem, lastPallet, onItem, onPallet }: { row: PackRow; pallets: DraftPallet[]; busy: boolean; lastItem: boolean; lastPallet: boolean; onItem: () => void; onPallet: (pallet: DraftPallet) => void }) {
  if (lastItem && lastPallet) return null;
  return (
    <div className="col-span-full grid min-w-0 gap-1 border-t border-line pt-2">
      {pallets.map((pallet) => (
        <p key={pallet.woId} className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
          <bdi className="font-semibold">{pallet.woNo}</bdi>
          <span className="text-muted">{heNum(pallet.qty)} יח׳</span>
          {pallet.problem ? <span className="font-semibold text-late-ink">{pallet.problem}</span> : null}
          <button type="button" disabled={busy} className="ms-auto h-11 rounded-md px-2 font-semibold text-action-ink disabled:text-muted" onClick={() => onPallet(pallet)} aria-label={`הסרת משטח ${pallet.woNo} מהטיוטה`}>
            הסרת המשטח
          </button>
        </p>
      ))}
      {lastItem ? null : (
        <button type="button" disabled={busy} className="h-11 justify-self-start rounded-md px-2 text-sm font-semibold text-[#b42318] disabled:text-muted" onClick={onItem} aria-label={`הסרת ${row.itemCode} מהטיוטה`}>
          הסרת הפריט מהתעודה
        </button>
      )}
    </div>
  );
}

/** פירוט לכל שורה, בלי סיכום בין שורות (בעלים 2.11). הקרטונים מחושבים, לא מוקלדים. palletsLocked: בסריקה מספר המשטחים הוא מה שנסרק. rowEnd: מה שמתחת לשורה, בטיוטה */
export function PackFields({ rows, weightKg, palletsLocked, onEdit, rowEnd }: { rows: PackRow[]; weightKg: number; palletsLocked?: boolean; onEdit: (key: string, change: PackEdit) => void; rowEnd?: (row: PackRow) => ReactNode }) {
  return (
    <fieldset className="grid min-w-0 gap-2 rounded-lg border border-line p-2 sm:col-span-2" aria-label="פירוט האריזה">
      <legend className="px-1 text-sm font-bold">פירוט האריזה</legend>
      {/* ממלא 1 בשדה של כל שורה, גם בטיוטה בסריקה (#infppd): מספר שהוקלד מודפס כמו שהוא */}
      {rows.length > 1 ? (
        <button type="button" className="justify-self-start text-sm font-semibold text-action-ink" onClick={() => rows.forEach((row) => onEdit(row.key, { palletNo: "1" }))}>
          כל השורות על משטח מספר 1
        </button>
      ) : null}
      {/* לפי רוחב הטופס, לא המסך: בטיוטה (ברוחב הדף) הפריט בשורה משלו, במסך ההפקה הרחב הכל בשורה אחת */}
      <div className="@container grid min-w-0 gap-2">
      {rows.map((line) => (
        <div key={line.key} className="grid min-w-0 grid-cols-2 items-end gap-2 rounded-md bg-paper p-2 @xl:grid-cols-[5rem_5.5rem_6rem_7rem_minmax(0,1fr)] @3xl:grid-cols-[minmax(0,1fr)_5rem_5.5rem_6rem_7rem_minmax(0,12rem)]">
          <p className="col-span-2 min-w-0 self-center text-sm @xl:col-span-full @3xl:col-span-1">
            <bdi className="font-semibold">{line.itemCode}</bdi> · {heNum(line.qty)} יח׳
            <span className="block truncate text-xs text-muted">{line.description}</span>
          </p>
          <label className="grid gap-1 text-sm">
            משטחים
            <input
              className={PACK_INPUT}
              inputMode="numeric"
              value={line.palletText}
              disabled={palletsLocked}
              title={palletsLocked ? "כמה משטחים נסרקו" : undefined}
              onChange={(e) => onEdit(line.key, { pallets: e.target.value.replace(/\D/g, "") })}
              aria-label={`משטחים לפקע ${line.jobNo}`}
            />
          </label>
          <label className="grid gap-1 text-sm">
            מספר משטח
            <input className={PACK_INPUT} value={line.palletNo} placeholder={line.suggestedNo || "1"} onChange={(e) => onEdit(line.key, { palletNo: cleanPalletNo(e.target.value) })} aria-label={`מספר משטח לפקע ${line.jobNo}`} />
          </label>
          <label className="grid gap-1 text-sm">
            יח׳ בקרטון
            <input className={PACK_INPUT} inputMode="numeric" value={line.perText} onChange={(e) => onEdit(line.key, { perCarton: e.target.value.replace(/\D/g, "") })} aria-label={`יח׳ בקרטון לפקע ${line.jobNo}`} />
          </label>
          <label className="grid gap-1 text-sm">
            משקל קרטון (ק״ג)
            <input className={PACK_INPUT} inputMode="decimal" value={line.kgText} onChange={(e) => onEdit(line.key, { cartonKg: e.target.value.replace(/[^\d.]/g, "") })} aria-label={`משקל קרטון לפקע ${line.jobNo}`} />
          </label>
          <p className="col-span-2 flex min-h-10 flex-wrap items-center gap-x-2 text-sm @xl:col-span-1" aria-label={`פירוט קרטונים לפקע ${line.jobNo}`}>
            {line.split ? (
              <span className="font-bold tabular-nums">
                <bdi dir="ltr">{line.split.replaceAll("\n", " · ")}</bdi>
              </span>
            ) : null}
            {line.cartons > 0 ? <span className="text-muted">{packCounts({ cartons: line.cartons, pallets: 0 }, "he")}</span> : <span className="text-muted">חסר יח׳ בקרטון</span>}
          </p>
          {rowEnd?.(line)}
        </div>
      ))}
      </div>
      <div className="flex items-center gap-2 text-sm">
        משקל כללי
        <span className="flex h-10 items-center font-bold" aria-label="משקל כללי">
          {weightKg ? `${heNum(weightKg)} ק״ג` : <span className="font-normal text-muted">{rows.every((line) => line.cartons) ? "מה משקל קרטון?" : "—"}</span>}
        </span>
      </div>
    </fieldset>
  );
}

function placeOf(doc: DeliveryDoc): PlaceValue {
  return { ...BLANK_PLACE, address: doc.shipAddress, contact: doc.contact, phone: doc.phone, ...splitShipInfo(doc.shipInfo) };
}

/** מה שנשמר בכותרת, להשוואה: יש מה לשמור? */
function headText(place: PlaceValue, note: string, incoterms: string, noteHide: readonly string[] = []): string {
  return JSON.stringify([place.address, place.contact, place.phone, place.hours, place.extra, note, incoterms, noteHide]);
}

/** הטיוטה לפני ההנפקה: מה שנשמר כאן נכנס לתעודה שמתחת */
export function DraftDetails({ doc, saveRef, onSaved }: { doc: DeliveryDoc; saveRef: RefObject<(() => Promise<boolean>) | null>; onSaved: () => Promise<unknown> }) {
  const [place, setPlace] = useState(() => placeOf(doc));
  const [note, setNote] = useState(doc.shipNote);
  const [incoterms, setIncoterms] = useState(doc.incoterms);
  const [edits, setEdits] = useState<Record<string, PackEdit>>({});
  const [noteHide, setNoteHide] = useState<NoteHideKey[]>(doc.noteHide);
  const [baseline, setBaseline] = useState(() => headText(placeOf(doc), doc.shipNote, doc.incoterms, doc.noteHide));
  const [sites, setSites] = useState<CustomerSites | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void customerSites({ data: { name: doc.customer } }).then((r) => {
      if (r.ok && r.data) setSites(r.data);
    });
  }, [doc.customer]);

  const addresses = useMemo(() => {
    const known = sites ? [[sites.address, sites.city].filter(Boolean).join(", "), ...sites.locations.map((l) => l.address)] : [];
    return [...asOptions(known, "כתובות שמורות", 0), ...asOptions(CITIES, "ערים", 1)];
  }, [sites]);

  // מספר המשטח שייכנס לשורה אם לא יוקלד אחר: רצף לפי סדר השורות, ושני משטחים באותה שורה — 1-2 (בעלים 24.11)
  const suggested = numberPallets(doc.lines.map((line) => ({ palletNo: edits[line.orderId]?.palletNo ?? line.palletNo, count: line.palletRows.length })));
  const rows = doc.lines.map((line, index) => {
    const edit = edits[line.orderId] ?? {};
    const palletText = edit.pallets ?? (line.pallets ? String(line.pallets) : "");
    const perText = edit.perCarton ?? (line.perCarton ? String(line.perCarton) : "");
    const kgText = edit.cartonKg ?? (line.cartonKg ? String(line.cartonKg) : "");
    const packed = lineAfterEdit({ qty: line.qty, perCarton: line.perCarton, cartons: line.cartons, split: line.packSplit }, Number(perText) || 0, Number(kgText) || 0);
    return { key: line.orderId, suggestedNo: palletNosText(suggested[index] ?? []), jobNo: line.jobNo, itemCode: line.itemCode, description: line.description, qty: line.qty, palletText, palletNo: edit.palletNo ?? line.palletNo, perText, kgText, ...packed, pallets: Number(palletText) || 0, cartonKg: Number(kgText) || 0 };
  });
  const head = headText(place, note, incoterms, noteHide);
  const dirty = head !== baseline || Object.keys(edits).length > 0;

  async function save(): Promise<boolean> {
    if (!dirty) return true;
    setBusy(true);
    setError("");
    const res = await updateDeliveryDraft({
      data: {
        id: doc.id,
        shipAddress: place.address,
        shipNote: note,
        shipContact: place.contact,
        shipPhone: place.phone,
        shipInfo: shipInfoLine(place.hours, place.extra, doc.lang),
        savePlace: place.newPlace && place.savePlace && Boolean(place.address.trim()),
        placeHours: place.hours.trim(),
        incoterms,
        ...(doc.lang === "en" ? { noteHide } : {}),
        lines: rows.map((row) => ({ orderId: row.key, pallets: row.pallets, palletNo: row.palletNo, perCarton: Number(row.perText) || 0, cartonKg: row.cartonKg })),
      },
    });
    if (!res.ok) {
      setBusy(false);
      setError(res.error);
      return false;
    }
    await onSaved();
    setEdits({});
    setBaseline(head);
    setPlace((cur) => ({ ...cur, newPlace: false }));
    setBusy(false);
    return true;
  }

  useEffect(() => {
    saveRef.current = save;
    return () => {
      saveRef.current = null;
    };
  });

  /** הסרה נשמרת מיד, בלי "שמירת הפרטים". מה שהוקלד בשורות האחרות נשאר בטופס */
  async function remove(what: { woId: string } | { orderId: string }, question: string) {
    if (!window.confirm(question)) return;
    setBusy(true);
    setError("");
    const res = await removeDraftItem({ data: { id: doc.id, ...what } });
    if (res.ok) {
      await onSaved();
      if ("orderId" in what) {
        setEdits(({ [what.orderId]: _gone, ...rest }) => rest);
      }
    } else {
      setError(res.error);
      await onSaved();
    }
    setBusy(false);
  }

  return (
    <section className="no-print grid min-w-0 grid-cols-1 gap-2 rounded-xl border border-line border-s-4 border-s-action bg-card p-3 sm:grid-cols-2" aria-label="פרטי הטיוטה">
      <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
        <p className="text-sm">
          <span className="font-bold">טיוטה.</span> עדיין לא הונפקה. מה שנשמר כאן נכנס לתעודה שמתחת.
        </p>
        <BarButton tone="deep" disabled={busy || !dirty} onClick={() => void save()}>
          {busy ? "שומר…" : "שמירת הפרטים"}
        </BarButton>
      </div>
      {error ? (
        <p className="text-sm font-semibold text-late-ink sm:col-span-2" role="alert">
          {error}
        </p>
      ) : null}
      <ShipPlaceFields sites={sites} value={place} addresses={addresses} onChange={(change) => setPlace((cur) => ({ ...cur, ...change }))} />
      <label className="text-sm">
        הערת משלוח
        <div className="mt-1">
          <SuggestInput value={note} options={asOptions(SHIP_NOTES, "הערות נפוצות", 0)} onChange={setNote} />
        </div>
      </label>
      {doc.lang === "en" ? (
        <label className="text-sm">
          Inco Terms
          <select className="mt-1 h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2" value={incoterms} onChange={(e) => setIncoterms(e.target.value)}>
            <option value="">—</option>
            {INCOTERMS.map((term) => (
              <option key={term}>{term}</option>
            ))}
          </select>
        </label>
      ) : null}
      {doc.lang === "en" ? <NoteHideBoxes hide={noteHide} onChange={setNoteHide} hint="nh.hint" /> : null}
      <PackFields
        rows={rows}
        weightKg={packTotals(rows).weightKg}
        palletsLocked={Boolean(doc.scanning)}
        onEdit={(key, change) => setEdits((cur) => ({ ...cur, [key]: { ...cur[key], ...change } }))}
        rowEnd={(row) => (
          <RowRemoval
            row={row}
            pallets={doc.scanPallets.filter((pallet) => pallet.orderId === row.key)}
            busy={busy}
            lastItem={rows.length === 1}
            lastPallet={doc.scanPallets.length <= 1}
            onItem={() => void remove({ orderId: row.key }, `להסיר את ${row.itemCode} מהתעודה?`)}
            onPallet={(pallet) => void remove({ woId: pallet.woId }, `להסיר את משטח ${pallet.woNo} מהטיוטה?`)}
          />
        )}
      />
    </section>
  );
}
