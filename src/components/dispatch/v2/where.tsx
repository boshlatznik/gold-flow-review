/**
 * "איפה המשאית" (the owner 9.12): the line on every truck card, and a panel that works at phone width (the board's side map shows
 * only from xl up). Read only. The reading is rules/truck-where.ts; a click on a line centres that truck on the map.
 */
import { useEffect, useState } from "react";
import { BoardMap, type MapTruck } from "@/components/dispatch/board-map";
import type { TruckLive } from "@/lib/mes/dispatch.server";
import { truckWhere, type TruckWhere, type WhereInput } from "@/lib/mes/rules/truck-where";
import { fmtTime } from "@/lib/mes/rules/dates";
import { wazeLink } from "@/lib/mes/rules/truck-trips";
import { useT } from "@/lib/i18n";

/** re-reads the clock every 30 s so "לפני X דק׳" keeps moving between the board's refreshes */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

function AgeText({ w }: { w: Extract<TruckWhere, { age: unknown }> }) {
  const { t } = useT();
  const text = w.age.unit === "min" ? t("mh.ageMin", { n: w.age.n }) : w.age.unit === "hour" ? t("mh.ageHour", { n: w.age.n }) : w.age.stamp;
  return <>{t("dv2.where.updated", { age: text })}</>;
}

/** onFocus: centre the truck on the board's map. Without it (the warehouse home, the owner 13.12, no map there) the line is plain text with the Waze link */
export function WhereLine({ live, onFocus }: { live: WhereInput | null; onFocus?: () => void }) {
  const { t } = useT();
  const now = useNow();
  if (!live) return null;
  const w = truckWhere(live, now);
  if (w.kind === "none") return <p className="text-xs text-muted" data-testid="where-line" data-state="none">{t("dv2.where.title")}: {t("mh.noLocation")}</p>;
  return (
    <div className="flex items-stretch gap-1">
    {(() => {
      const cls = `flex flex-1 flex-col gap-0.5 rounded-lg px-2 py-1 text-start text-xs font-semibold ${w.kind === "stale" ? "bg-soft text-[#6B7280]" : "bg-[#E8F5EC] text-[#15803D]"}`;
      const body = (
        <>
          <span>📍 {t("dv2.where.title")} · <AgeText w={w} /></span>
          {w.next ? <span className="text-ink">{t("dv2.where.next", { customer: w.next.customer, eta: w.next.eta ? fmtTime(w.next.eta) : "—" })}</span> : null}
          {w.total > 0 ? <span className="text-ink">{t("dv2.where.progress", { done: w.done, left: w.left })}</span> : null}
        </>
      );
      return onFocus ? (
        <button type="button" onClick={onFocus} className={cls} data-testid="where-line" data-state={w.kind} title={t("dv2.where.center")}>
          {body}
        </button>
      ) : (
        <div className={cls} data-testid="where-line" data-state={w.kind}>
          {body}
        </div>
      );
    })()}
    <a className="inline-flex items-center rounded-lg bg-soft px-2 text-xs font-bold text-title" href={wazeLink(w.at.lat, w.at.lng)} target="_blank" rel="noreferrer" data-testid="where-waze">{t("dv2.where.waze")}</a>
    </div>
  );
}

/** the where-panel: every truck with its age, next stop and counts, and the map. Shown below the xl breakpoint (phone, tablet) */
export function WherePanel({ trucks, live, depot, focus, onFocus }: { trucks: MapTruck[]; live: TruckLive[]; depot: [number, number] | null; focus: { id: string; n: number } | null; onFocus: (id: string) => void }) {
  const { t } = useT();
  const now = useNow();
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-2xl border border-line bg-card xl:hidden" aria-label={t("dv2.where.panel")} data-testid="where-panel">
      <button type="button" className="flex min-h-11 w-full items-center gap-2 px-3 text-start text-sm font-bold text-title" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        📍 {t("dv2.where.panel")}
        <span className="ms-auto text-xs text-muted">{open ? t("dv2.mapHide") : t("dv2.mapShow")}</span>
      </button>
      {open ? (
        <div className="flex flex-col gap-2 p-3 pt-0">
          <ul className="flex flex-col">
            {trucks.map((tr) => {
              const l = live.find((x) => x.deviceId === tr.id) ?? null;
              const w = l ? truckWhere(l, now) : null;
              return (
                <li key={tr.id} className="border-b border-line py-1.5 last:border-0">
                  <button type="button" className="flex w-full flex-col gap-0.5 text-start" onClick={() => onFocus(tr.id)} data-state={w?.kind ?? "none"}>
                    <span className="flex items-center gap-2 text-sm font-bold text-title"><i className="inline-block size-2.5 rounded-full" style={{ background: tr.color }} />{tr.name}</span>
                    <span className={`text-xs font-semibold ${w?.kind === "stale" ? "text-[#6B7280]" : "text-[#15803D]"}`}>{w && w.kind !== "none" ? <AgeText w={w} /> : t("mh.noLocation")}</span>
                    {w?.next ? <span className="text-xs text-ink">{t("dv2.where.next", { customer: w.next.customer, eta: w.next.eta ? fmtTime(w.next.eta) : "—" })}</span> : null}
                    {w && w.total > 0 ? <span className="text-xs text-ink">{t("dv2.where.progress", { done: w.done, left: w.left })}</span> : null}
                  </button>
                  {w && w.kind !== "none" ? <a className="text-xs font-bold text-action underline" href={wazeLink(w.at.lat, w.at.lng)} target="_blank" rel="noreferrer">{t("dv2.where.waze")}</a> : null}
                </li>
              );
            })}
          </ul>
          <div className="h-72">
            <BoardMap notes={[]} plans={[]} trucks={trucks} live={live} selected={new Set()} depot={depot} onToggle={() => undefined} doneIds={new Set()} focus={focus} />
          </div>
        </div>
      ) : null}
    </section>
  );
}
