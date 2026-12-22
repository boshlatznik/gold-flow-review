/**
 * המתג של המפעל לחתימה בוואטסאפ ללקוחות (docs/specs/whatsapp-sign.md §5): כבוי כברירת מחדל, בעלים בלבד. כל עוד כבוי — לא נוצר קישור
 * ולא יוצאת הודעה ללקוח. כיבוי מבטל את כל הקישורים החיים. מצב ניסיון: ההודעות נרשמות בתור ולא נשלחות.
 */
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { waSignSettings, waSignSettingsSave } from "@/lib/mes/api";
import { TimeInput } from "@/components/date-input";

type S = { enabled: boolean; dryRun: boolean; linkHours: number; batchMinutes: number; quietFrom: string; quietTo: string; perSignerDay: number; canEdit: boolean };
const FIELD = "h-11 w-24 rounded-lg border border-line bg-card px-2 text-base";

export function WaSignSettingsPanel() {
  const { t } = useT();
  const [s, setS] = useState<S | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => void waSignSettings().then((r) => (r.ok ? setS(r.data) : setMsg({ ok: false, text: r.error }))), []);
  if (!s) return msg ? <p className="text-sm text-late-ink">{msg.text}</p> : null;
  const set = (p: Partial<S>) => setS((cur) => (cur ? { ...cur, ...p } : cur));
  const dis = !s.canEdit || busy;

  async function save() {
    if (!s) return;
    setBusy(true);
    setMsg(null);
    const r = await waSignSettingsSave({ data: s }).catch(() => null);
    setBusy(false);
    setMsg(r?.ok ? { ok: true, text: t("ws.set.saved") } : { ok: false, text: r ? r.error : t("wp.failed") });
  }

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={t("ws.set.title")} data-testid="wa-sign-settings">
      <h2 className="text-lg font-bold">{t("ws.set.title")}</h2>
      <label className="flex items-center gap-2 font-semibold">
        <input type="checkbox" className="size-5" disabled={dis} checked={s.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        {t("ws.set.enabled")}
      </label>
      <p className="text-xs text-muted">{t("ws.set.enabledHint")}</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-5" disabled={dis} checked={s.dryRun} onChange={(e) => set({ dryRun: e.target.checked })} />
        {t("ws.set.dry")}
      </label>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="grid gap-1">
          {t("ws.set.hours")}
          <input type="number" min={4} max={72} className={FIELD} disabled={dis} value={s.linkHours} onChange={(e) => set({ linkHours: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1">
          {t("ws.set.batch")}
          <input type="number" min={0} max={60} className={FIELD} disabled={dis} value={s.batchMinutes} onChange={(e) => set({ batchMinutes: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1">
          {t("ws.set.perDay")}
          <input type="number" min={1} max={20} className={FIELD} disabled={dis} value={s.perSignerDay} onChange={(e) => set({ perSignerDay: Number(e.target.value) })} />
        </label>
        <label className="grid gap-1">
          {t("ws.set.quietFrom")}
          <TimeInput className={FIELD} disabled={dis} value={s.quietFrom} onChange={(e) => set({ quietFrom: e.target.value })} />
        </label>
        <label className="grid gap-1">
          {t("ws.set.quietTo")}
          <TimeInput className={FIELD} disabled={dis} value={s.quietTo} onChange={(e) => set({ quietTo: e.target.value })} />
        </label>
      </div>
      {s.canEdit ? (
        <button type="button" className="min-h-11 w-fit rounded-lg bg-action px-4 font-bold text-title disabled:opacity-50" disabled={busy} onClick={() => void save()}>
          {t("ws.set.save")}
        </button>
      ) : (
        <p className="text-sm text-muted">{t("ws.set.ownerOnly")}</p>
      )}
      {msg ? (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-run-ink" : "text-late-ink"}`}>
          {msg.text}
        </p>
      ) : null}
    </section>
  );
}
