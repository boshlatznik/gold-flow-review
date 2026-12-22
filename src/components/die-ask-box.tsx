/**
 * שאלות המבלט בתחנת השטאנץ (die-asks.ts):
 * • KnifeAskBox — מידה סכין שונה בפקעות עם ה־DOT: בוחרים אחת (או מודדים וכותבים); חלה על כל הפקעות עם ה־DOT.
 * • DieLocationDialog — בסיום השטאנץ, כשלמבלט אין מיקום או שהוא רשום ביותר ממקום אחד: איפה הוא.
 *   "אחר כך" ממשיך בלי לענות — השאלה חוזרת בסיום הבא עם ה־DOT.
 */
import { useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { answerDieKnife, answerDieLocationAtStation, type KnifeAsk, type LocationAsk } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";

const INPUT = "h-11 rounded-lg border border-line bg-card px-3 text-base";

export function KnifeAskBox({ woId, ask, onDone }: { woId: string; ask: KnifeAsk; onDone: (text: string, saved: boolean) => void }) {
  const { t, server } = useT();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(v: string) {
    if (!v.trim()) return;
    setBusy(true);
    const res = await answerDieKnife({ data: { woId, value: v } });
    setBusy(false);
    if (!res.ok) return onDone(server(res.error), false);
    onDone(t("dk.saved", { value: v.trim(), n: res.data.jobs }), true);
  }
  return (
    <div className="grid gap-2 border-b border-line bg-setup/20 px-4 py-3" role="alert" aria-label={t("dk.title", { dot: ask.dot })}>
      <p className="font-bold">{t("dk.title", { dot: ask.dot })}</p>
      <p className="text-sm">{t("dk.why")}</p>
      <div className="flex flex-wrap gap-2">
        {ask.options.map((o) => (
          <BarButton key={o.value} tone="ghost" disabled={busy} onClick={() => void save(o.value)}>
            <span className="font-bold">{o.value}</span>
            <span className="ms-2 text-xs font-normal text-muted">{t("dk.jobs", { jobs: o.jobs.join(", ") || "—", last: o.last || "—" })}</span>
          </BarButton>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input className={INPUT} value={value} placeholder={t("dk.other")} aria-label={t("dk.other")} onChange={(e) => setValue(e.target.value)} />
        <BarButton disabled={busy || !value.trim()} onClick={() => void save(value)}>
          {t("dk.save")}
        </BarButton>
      </div>
    </div>
  );
}

export function DieLocationDialog({
  woId,
  ask,
  onDone,
  onLater,
  onCancel,
}: {
  woId: string;
  ask: LocationAsk;
  onDone: (text: string) => void;
  onLater: () => void;
  onCancel: () => void;
}) {
  const { t, server } = useT();
  const [place, setPlace] = useState("");
  const [strip, setStrip] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function save() {
    if (!place.trim() && !strip.trim()) return setNote(t("dl.pick"));
    setBusy(true);
    const res = await answerDieLocationAtStation({ data: { woId, place, stripPlace: strip } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    onDone(t("dl.saved", { place: [place.trim(), strip.trim()].filter(Boolean).join(" · ") }));
  }
  const pick = (list: LocationAsk["die"], chosen: string, set: (v: string) => void) =>
    list.length ? (
      <div className="flex flex-wrap gap-2">
        {list.map((p) => (
          <BarButton key={p.place} tone={chosen === p.place ? "action" : "ghost"} disabled={busy} onClick={() => set(p.place)}>
            {p.place}
            {p.checked ? <span className="ms-2 text-xs font-normal">{p.checked}</span> : null}
          </BarButton>
        ))}
      </div>
    ) : null;
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="dialog" aria-label={t("dl.title", { dot: ask.dot })}>
      <div className="grid w-full max-w-md gap-3 rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 className="text-lg font-bold">{t("dl.title", { dot: ask.dot })}</h2>
        <p className="text-sm text-muted">{ask.missing ? t("dl.missing") : t("dl.several")}</p>
        {ask.missing || ask.die.length ? (
          <label className="grid gap-1 text-sm font-semibold">
            {t("dl.place")}
            {pick(ask.die, place, setPlace)}
            <input className={INPUT} list="die-places" value={place} onChange={(e) => setPlace(e.target.value)} />
          </label>
        ) : null}
        {ask.strip.length ? (
          <label className="grid gap-1 text-sm font-semibold">
            {t("dl.strip")}
            {pick(ask.strip, strip, setStrip)}
            <input className={INPUT} list="die-places" value={strip} onChange={(e) => setStrip(e.target.value)} />
          </label>
        ) : null}
        <datalist id="die-places">
          {ask.places.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        {note ? <p className="text-sm font-semibold text-hold-ink">{note}</p> : null}
        <div className="flex flex-wrap gap-2">
          <BarButton disabled={busy} onClick={() => void save()}>
            {t("dl.save")}
          </BarButton>
          {/* בלי מיקום בכלל אין "אחר כך" (בעלים 10.11) */}
          {ask.missing ? null : (
            <BarButton tone="ghost" disabled={busy} onClick={onLater}>
              {t("dl.later")}
            </BarButton>
          )}
          <BarButton tone="ghost" disabled={busy} onClick={onCancel}>
            {t("common.cancel")}
          </BarButton>
        </div>
      </div>
    </div>
  );
}
