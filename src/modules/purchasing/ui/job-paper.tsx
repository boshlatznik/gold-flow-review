import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";
import { paperJob } from "@/modules/purchasing/api-paper";
import { poNumberText } from "@/modules/purchasing/rules/order";
import type { JobPaperStatus } from "@/modules/purchasing/server/paper.server";

/**
 * שקע בכרטיס הפקע (components/job-card.tsx, lazy, רק כשמודול הרכש דולק): הנייר של הפקע — יש במלאי / הוזמן / בטיוטה / חסר.
 * פקע שלא צריכה עוד נייר (שלב הנייר הסתיים, או אין שלב נייר) — כלום. נראה גם בחלון שבמסך התחנה: ארבע השפות.
 */
const STATE: Record<Exclude<JobPaperStatus["state"], "none">, { key: MessageKey; tone: string }> = {
  stock: { key: "jp.stock", tone: "bg-run text-run-ink" },
  ordered: { key: "jp.ordered", tone: "bg-wait text-ink" },
  draft: { key: "jp.draft", tone: "bg-risk text-risk-ink" },
  missing: { key: "jp.missing", tone: "bg-late text-late-ink" },
  nodata: { key: "jp.nodata", tone: "bg-hold text-hold-ink" },
};

export function JobPaper({ woId }: { woId: string }) {
  const { t, num } = useT();
  const [s, setS] = useState<JobPaperStatus | null>(null);
  useEffect(() => {
    let live = true;
    void paperJob({ data: woId }).then((r) => {
      if (live && r.ok) setS(r.data);
    });
    return () => {
      live = false;
    };
  }, [woId]);
  if (!s || s.state === "none") return null;
  const st = STATE[s.state];
  const parts = [
    s.fromStock ? t("jp.fromStock", { n: num(s.fromStock) }) : "",
    s.fromOrder ? t("jp.fromOrder", { n: num(s.fromOrder) }) : "",
    s.missing ? t("jp.short", { n: num(s.missing) }) : "",
  ].filter(Boolean);
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" role="status">
      <span className={`rounded-full px-2.5 py-0.5 font-bold ${st.tone}`}>{t(st.key)}</span>
      {s.name ? <span className="font-semibold text-title">{s.name}</span> : null}
      {s.sheets ? <span className="text-ink">{t("jp.sheets", { n: num(s.sheets) })}</span> : null}
      {parts.length ? <span className="text-muted">{parts.join(" · ")}</span> : null}
      {s.orders.map((o) => (
        <Link key={o.id} to="/purchasing/$id" params={{ id: o.id }} className="font-semibold text-action-ink underline">
          {o.number ? t("rcv.po", { number: poNumberText(o.number) }) : t("jp.draftLink")}
        </Link>
      ))}
    </p>
  );
}
