/** התזכורות הפתוחות של המשתמש (נוצרות ממייל שמנהל אישר). כל עובד רואה רק את שלו. */
import { Link } from "@tanstack/react-router";
import { BellRing, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { plantTime } from "@/components/job-moves";
import { doneReminder, myReminders, type ReminderCard } from "@/lib/mes/api";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";

export function MyReminders() {
  const [rows, setRows] = useState<ReminderCard[]>([]);
  const { t, server } = useT();
  // תשובה חסרה / רשת / גרסה ישנה: ממשיכים להראות מה שכבר נטען (safeCall), בלי לשבור את המסך
  const load = () => void safeCall(() => myReminders(), { label: "myReminders" }).then((res) => res.ok && setRows(res.data));
  useEffect(load, []);
  if (!rows.length) return null;
  return (
    <section className="grid gap-2 rounded-xl border-2 border-setup bg-card p-3" aria-label={t("rem.title")}>
      <h2 className="flex items-center gap-2 font-semibold">
        <BellRing className="size-4" aria-hidden />
        {t("rem.titleN", { n: rows.length })}
      </h2>
      <ul className="grid gap-2 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start gap-2 rounded-lg bg-paper px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{r.text}</p>
              <p className="text-xs text-muted">
                {r.woNo ? (
                  <>
                    {t("rem.job")}{" "}
                    <Link to="/lookup" search={{ q: r.woNo } as never} className="font-semibold text-action-ink hover:underline">
                      {r.woNo}
                    </Link>{" "}
                    ·{" "}
                  </>
                ) : null}
                {server(r.source)} · {t("rem.by", { by: r.by })} · {plantTime(r.at)}
              </p>
            </div>
            <button type="button" onClick={() => void safeCall(() => doneReminder({ data: r.id }), { label: "doneReminder" }).then(load)} className="inline-flex h-9 items-center gap-1 rounded-lg border border-line bg-card px-3 hover:bg-run/40">
              <Check className="size-4" />
              {t("rem.done")}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
