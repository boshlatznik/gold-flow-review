/**
 * DISPATCH-V2 — ציר זמן (וריאנט B, מתג בלוח; the owner 1.12): שורה לכל משאית, כל תחנה בלוק מההגעה עד סוף הפריקה, הנסיעה קו ביניהם,
 * חלון הקבלה של תחנה צמודה / מחוץ לחלון כרצועה, וקו "עכשיו". גרירת בלוק בשורה = שינוי סדר לפי השעה שבה משחררים; לשורה אחרת = העברה.
 */
import { useState } from "react";
import type { DayPlan } from "@/lib/mes/api";
import { fmtTime, minuteInIsrael, israelYmd } from "@/lib/mes/rules/dates";
import { windowTone } from "@/lib/mes/rules/board-v2";
import type { MapTruck } from "@/components/dispatch/board-map";
import { useT } from "@/lib/i18n";

const FROM = 6 * 60;
const TO = 18 * 60;
const SPAN = TO - FROM;

const minuteOf = (iso: string) => minuteInIsrael(new Date(iso));
/** אחוז מימין (שעה מוקדמת בימין, כמו הקריאה) */
const pos = (minute: number) => Math.max(0, Math.min(100, ((minute - FROM) / SPAN) * 100));

export function DispatchGantt({
  day,
  plans,
  trucks,
  capacities,
  onMove,
}: {
  day: string;
  plans: DayPlan[];
  trucks: MapTruck[];
  capacities: { id: string; capacity: number; trailer: number }[];
  onMove: (key: string, fromId: string, toId: string, index: number) => void;
}) {
  const { t } = useT();
  const [drag, setDrag] = useState<{ key: string; from: string } | null>(null);
  const nowM = day === israelYmd() ? minuteInIsrael() : null;
  const hours = Array.from({ length: SPAN / 60 }, (_, i) => FROM / 60 + i);
  /** המקום בסדר לפי השעה שבה משחררים: כמה תחנות מגיעות לפניה */
  const indexAt = (plan: DayPlan | undefined, clientX: number, box: DOMRect) => {
    const fromRight = (box.right - clientX) / box.width;
    const minute = FROM + fromRight * SPAN;
    return (plan?.stops ?? []).filter((s) => s.key !== drag?.key && s.eta && minuteOf(s.eta) < minute).length;
  };
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-card" role="table" aria-label={t("dv2.mode.time")}>
      <div className="grid grid-cols-[180px_1fr] border-b border-line text-xs font-bold text-muted" role="row">
        <span className="border-e border-line px-3 py-2" role="columnheader">{t("dv2.truck")}</span>
        <div className="relative grid" style={{ gridTemplateColumns: `repeat(${hours.length}, 1fr)` }} role="columnheader">
          {hours.map((h) => (
            <span key={h} className="border-s border-line px-1 py-2 tabular-nums" dir="ltr">{String(h).padStart(2, "0")}:00</span>
          ))}
        </div>
      </div>
      {trucks.map((x) => {
        const plan = plans.find((p) => p.deviceId === x.id);
        const stops = (plan?.stops ?? []).filter((s) => s.eta && !s.skipped);
        const cap = capacities.find((c) => c.id === x.id);
        let load = stops.reduce((a, s) => a + s.pallets, 0);
        const total = (cap?.capacity ?? 0) + (cap?.trailer ?? 0) || Math.max(1, load);
        const steps: string[] = [];
        const start = plan?.startAt ? minuteOf(plan.startAt) : stops[0] ? minuteOf(stops[0].eta) : FROM;
        steps.push(`${100 - pos(start)},${100 - (load / total) * 100}`);
        for (const s of stops) {
          const m = minuteOf(s.eta);
          steps.push(`${100 - pos(m)},${100 - (load / total) * 100}`);
          load -= s.pallets;
          steps.push(`${100 - pos(m)},${100 - (Math.max(0, load) / total) * 100}`);
        }
        return (
          <div key={x.id} className="grid grid-cols-[180px_1fr] border-b border-line" role="row">
            <div className="flex flex-col justify-center gap-1 border-e border-line px-3 py-2" style={{ borderInlineStart: `5px solid ${x.color}` }} role="rowheader">
              <b className="text-title">{x.name}</b>
              {plan?.trip ? <span className="text-xs font-semibold text-muted">{plan.trip.label}</span> : null}
              <span className="text-xs text-muted">{t("dv2.stopsN", { n: (plan?.stops ?? []).length })}</span>
            </div>
            <div
              className="relative h-40"
              style={{ backgroundImage: "linear-gradient(to left, var(--color-line) 1px, transparent 1px)", backgroundSize: `calc(100% / ${hours.length}) 100%` }}
              onDragOver={(e) => drag && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!drag) return;
                onMove(drag.key, drag.from, x.id, indexAt(plan, e.clientX, e.currentTarget.getBoundingClientRect()));
                setDrag(null);
              }}
              role="cell"
            >
              {stops.map((s, i) => {
                const a = minuteOf(s.eta);
                const tone = windowTone(s);
                const win = (s.windows ?? [])[0];
                return (
                  <div key={s.key}>
                    {win && tone !== "ok" && tone !== "" ? (
                      <span className={`absolute top-2 h-[70px] rounded-lg border border-dashed ${tone === "miss" ? "border-late-ink/50 bg-late/50" : "border-[#93650C]/40 bg-[#FDF4E2]/60"}`} style={{ right: `${pos(win.from)}%`, width: `${pos(win.to) - pos(win.from)}%` }} />
                    ) : null}
                    <span
                      draggable
                      onDragStart={() => setDrag({ key: s.key, from: x.id })}
                      onDragEnd={() => setDrag(null)}
                      title={`${s.customer} · ${fmtTime(s.eta)} · ${s.hours}`}
                      className={`absolute top-4 flex h-14 min-w-[60px] cursor-grab flex-col overflow-hidden rounded-lg px-1.5 py-1 text-[11px] font-bold text-white shadow-sm ${tone === "miss" ? "outline outline-[3px] outline-late-ink" : ""}`}
                      style={{ right: `${pos(a)}%`, width: `${pos(a + s.minutes) - pos(a)}%`, background: x.color }}
                    >
                      <b className="truncate" dir="ltr">{i + 1} · {fmtTime(s.eta)}</b>
                      <span className="truncate">{s.pallets} · {s.customer}</span>
                    </span>
                  </div>
                );
              })}
              <svg className="absolute inset-x-0 bottom-2 h-12 w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <polyline points={steps.join(" ")} fill="none" stroke={x.color} strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
              </svg>
              {nowM !== null && nowM >= FROM && nowM <= TO ? <span className="absolute inset-y-0 w-0.5 bg-late-ink" style={{ right: `${pos(nowM)}%` }} aria-label={t("dv2.now")} /> : null}
            </div>
          </div>
        );
      })}
      <p className="px-3 py-2 text-xs text-muted">{t("dv2.ganttHint")}</p>
    </div>
  );
}
