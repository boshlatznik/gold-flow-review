/**
 * הצעדים הבאים של מפעל שנפתח ב־/start (api/onboarding.ts pilotChecklist): פקע ראשונה, פרטי החברה, קליטת לקוחות (/setup/import),
 * מדפסות (עמוד ההורדות — GOLD FLOW Server), וחשבשבת: "שולחים לנו קובץ קליטה לדוגמה" (החלטה D-2). רק לבעלים של מפעל כזה —
 * אחרת השרת מחזיר null והרכיב לא מציג כלום (אות הזהב לא רואה אותו).
 */
import { useEffect, useState } from "react";
import { CheckCircle2, Circle } from "lucide-react";
import { useT, type MessageKey } from "@/lib/i18n";
import { pilotChecklist, type PilotChecklist as Data } from "@/lib/mes/api";
import { useProfile } from "@/components/mes-ui";
import { safeSession } from "@/lib/safe-storage";

/**
 * הרשימה מהשרת (pilotChecklist) — גם לפס "הקמת המפעל N / M" במסך ההגדרות (rules/manage-nav.ts setupProgress). רק בעלים שואל;
 * מפעל שאינו חדש (התשובה null) — לא שואלים שוב באותו סשן (כל קריאה לשרת נספרת)
 */
export function usePilotChecklist(): Data {
  const profile = useProfile();
  const [data, setData] = useState<Data>(null);
  const owner = profile.role === "manager" && profile.roles.includes("owner");
  const key = `gf-pilot-none:${profile.userId}`;
  useEffect(() => {
    if (!owner || safeSession.getItem(key)) return;
    let live = true;
    void pilotChecklist()
      .then((res) => {
        if (!live || !res.ok) return;
        if (!res.data) safeSession.setItem(key, "1");
        setData(res.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [owner, key]);
  return data;
}

export function PilotChecklist() {
  const { t } = useT();
  const data = usePilotChecklist();
  if (!data) return null;
  return (
    <section className="grid gap-2 rounded-xl border border-line border-s-4 border-s-action bg-card p-3" aria-label={t("pilot.title")}>
      <h2 className="font-bold text-title">{t("pilot.title")}</h2>
      <ul className="grid gap-1">
        {data.items.map((item) => (
          <li key={item.id} className={`flex items-center gap-2 text-sm ${item.urgent ? "rounded-md border border-late bg-late/10 px-2 font-semibold text-late-ink" : ""}`}>
            {item.done ? <CheckCircle2 className="size-5 shrink-0 text-run" aria-label={t("pilot.done")} /> : <Circle className="size-5 shrink-0 text-muted" aria-hidden />}
            <span className="min-w-0 flex-1">
              <b className={item.done ? "text-muted line-through" : ""}>{t(`pilot.${item.id}` as MessageKey)}</b>
              <span className="text-muted"> — {t(`pilot.${item.id}Hint` as MessageKey)}</span>
              {item.optional ? <span className="text-xs text-muted"> ({t("pilot.optional")})</span> : null}
              {/* שרת שלא מחובר: "חסר", ואם בחרו להמשיך בלעדיו — למה (שלב 5 באשף) */}
              {item.missing && !item.done ? <span className="ms-1 rounded-full border border-late px-2 text-xs font-bold" data-testid="pilot-missing">{t("pilot.missing")}</span> : null}
              {item.missing && item.note ? <span className="block text-xs text-muted">{t(item.note === "noPc" ? "pilot.serverNoPc" : "pilot.serverLater")}</span> : null}
            </span>
            {item.to && !item.done ? (
              <a href={item.to} className="inline-flex min-h-11 shrink-0 items-center rounded-md border border-line px-3 text-xs font-semibold">
                {t("pilot.go")}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
