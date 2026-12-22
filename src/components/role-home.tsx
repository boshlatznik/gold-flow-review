/**
 * מסך הבית לפי תפקיד (api/home roleHome): לכל תפקיד של המנהל — מספרים קצרים עם קישור, ושורות עבודה. במסך הבית, ובמשטח
 * של «היום» במסגרת הניהול במחשב (routes/_app/floor.tsx — Grok, 25.10: "אין דפי סיכום חדשים").
 */
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useProfile } from "@/components/mes-ui";
import { roleHome, type HomeSection } from "@/lib/mes/api";
import { readLast, saveLast } from "@/lib/last-seen";
import { useT } from "@/lib/i18n";
import { safeCall } from "@/lib/safe-call";

/** מסך הבית לפי תפקיד: מספרים קצרים וקישורים, ושורות עבודה. בעלים — סיכום של הכל, וקישור לכל מסך */
export function RoleHome({ owner, allScreens = true }: { owner: boolean; allScreens?: boolean }) {
  const navigate = useNavigate();
  const { t } = useT();
  // המספרים מהפעם הקודמת מיד (המסך לא קופץ כשהם מגיעים), והעדכניים ברקע
  const cacheKey = `home:${useProfile().userId}`;
  const [sections, setSections] = useState<HomeSection[] | null>(() => readLast<HomeSection[]>(cacheKey));
  useEffect(() => {
    void safeCall(() => roleHome(), { label: "roleHome" }).then((res) => {
      setSections(res.ok ? res.data : []);
      if (res.ok) saveLast(cacheKey, res.data);
    });
  }, [cacheKey]);
  if (!sections?.length) return null;
  const go = (to: string, search?: Record<string, string>) => void navigate({ to: to as never, search: (search ?? {}) as never });
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2" aria-label="מסך הבית לפי תפקיד">
      {sections.map((sec) => (
        <div key={sec.role} className="min-w-0 rounded-lg border border-line bg-card p-3">
          <h2 className="mb-2 text-sm font-bold">{sec.title}</h2>
          <div className="flex flex-wrap gap-2">
            {sec.stats.map((st) => (
              <button key={st.label} type="button" onClick={() => go(st.to, st.search)} className="grid min-w-28 rounded-md border border-line bg-paper px-3 py-1.5 text-right hover:border-action">
                <span className="text-xl font-bold tabular-nums">{st.value.toLocaleString("he-IL")}</span>
                <span className="text-xs text-muted">{st.key ? t(st.key as never) : st.label}</span>
              </button>
            ))}
          </div>
          {/* מקום קבוע לשורות (עד 3 לבעלים, עד 8 לשאר — api/home): כשמגיעות יותר שורות ממה שנשמר מהפעם הקודמת,
              הכרטיס לא גדל ולא דוחף את מה שמתחתיו (Speed Insights 18.10, מסך הבית) */}
          <ul className={`mt-2 grid grid-cols-1 content-start gap-1 text-sm ${owner ? "min-h-[5rem]" : "min-h-[13.75rem]"}`}>
              {sec.lines.map((l) => (
                <li key={`${l.text}-${l.sub}`}>
                  <button type="button" onClick={() => go(l.to, l.search)} className="flex w-full justify-between gap-2 rounded px-1 py-0.5 text-right hover:bg-paper">
                    <span className="min-w-0 truncate font-semibold">{l.text}</span>
                    <span className="shrink-0 text-xs text-muted">{l.sub}</span>
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ))}
      {owner && allScreens ? (
        <button type="button" onClick={() => go("/floor")} className="justify-self-start text-sm font-semibold text-action-ink">
          כל המסכים ←
        </button>
      ) : null}
    </section>
  );
}
