/**
 * מסגרת הניהול במחשב (בעלים + Grok, 25.10.2026): פס של 5 אייקונים (64, בלי מילים — השם ב־aria-label ובריחוף) ולוח
 * עם הילדים של הקבוצה (200, במילים). הפריט הפעיל — בועה לבנה. נקודת פליז על «היום» כשיש מה לבדוק (todayDot — נטען
 * עם המסך ופעם בדקה כשהלשונית גלויה, רק כשהמסך רחב). מ־1440 הלוח קבוע; 1100–1439 הלוח צף בלחיצה על אייקון ונסגר
 * בבחירה, ב־Esc או בלחיצה בחוץ; מתחת ל־1100 אין מסגרת (ה־CSS ב־styles.css מחליט לפי הרוחב).
 * נבנית פעם אחת ב־routes/_app.tsx מעל ה־Outlet — מעבר בין מסכים לא בונה אותה מחדש. הכללים: rules/admin-nav.ts.
 */
import { Link } from "@tanstack/react-router";
import { Building2, Factory, FileText, Package, Sun, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BrandMark } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { todayDot } from "@/lib/mes/api";
import type { Profile } from "@/lib/mes/catalog";
import { activeOf, dotOn, itemCount, navFor, NAV_TEXT, type NavGroupId, type NavLang, type ShownGroup, type TodayDot } from "@/lib/mes/rules/admin-nav";
import { readLast, saveLast } from "@/lib/last-seen";
import { startPolling } from "@/lib/poll";
import { useMedia } from "@/lib/use-phone";
import { safeCall } from "@/lib/safe-call";

const ICONS: Record<NavGroupId, LucideIcon> = { today: Sun, jobs: Package, floor: Factory, docs: FileText, plant: Building2 };

/** הנתב מסמן aria-current="page" בקישור פעיל — רק כשזה בדיוק המסך (גם החיפוש): ‎/manage‎ לא "פעיל" ב־‎/manage?tab=price‎ */
const EXACT = { exact: true } as const;

/**
 * קו אחד (בעלים 25.10: "שים לב כל דבר בגובה שונה"): הפס העליון 56 (h-14 ב־Shell) — הסמל, כותרת הלוח והכותרת של המסך
 * באמצע שלו; מתחתיו הכל מתחיל באותו קו: הכרטיס הלבן, האייקון הראשון והפריט הראשון בלוח
 */
const TOP = "h-14";

const BUBBLE = "bg-card shadow-[0_1px_2px_rgb(28_25_23/0.08)]";

export function AdminFrame({ profile, path, search, children }: { profile: Profile; path: string; search: Record<string, unknown>; children: ReactNode }) {
  const T = useT();
  // המסכים עצמם בעברית; המסגרת דו־לשונית — בעברית מימין, בשפה אחרת באנגלית משמאל
  const lang: NavLang = T.lang === "he" ? "he" : "en";
  const groups = useMemo(() => navFor(profile), [profile]);
  const here = activeOf(path, search);
  const wide = useMedia("(min-width: 1100px)");
  const [float, setFloat] = useState<NavGroupId | null>(null);
  const dotKey = `today-dot:${profile.userId}`;
  const [dot, setDot] = useState<TodayDot | null>(() => readLast<TodayDot>(dotKey));

  useEffect(() => {
    if (!wide) return;
    return startPolling(() => {
      void safeCall(() => todayDot(), { label: "todayDot" }).then((res) => {
        if (!res.ok) return;
        setDot(res.data);
        saveLast(dotKey, res.data);
      });
    }, 60_000);
  }, [wide, dotKey]);

  // בחירה בלוח הצף (מעבר מסך) סוגרת אותו; גם Esc
  useEffect(() => setFloat(null), [path]);
  useEffect(() => {
    if (!float) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFloat(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [float]);

  const t = NAV_TEXT[lang];
  const activeGroup = groups.find((g) => g.id === here?.group) ?? groups[0];
  const floatGroup = groups.find((g) => g.id === float);
  const attention = dotOn(dot);

  return (
    <div className="admin-frame" dir={T.dir} lang={lang}>
      <div className="admin-side no-print">
        <nav className="flex w-16 flex-col items-center pb-3" aria-label={t.menu}>
          <Link to={groups[0]?.target ?? "/"} activeOptions={EXACT} aria-label="GOLD FLOW" data-frame-brand className={`grid ${TOP} w-16 shrink-0 place-items-center`}>
            <BrandMark />
          </Link>
          {/* האייקונים — מיד מתחת לפס, בלי רווח מעליהם (הראשון בקו של הכרטיס) */}
          <div className="flex flex-col items-center gap-1.5">
          {groups.map((g) => {
            const Icon = ICONS[g.id];
            const on = here?.group === g.id;
            const label = g.id === "today" && attention ? `${g.label[lang]} · ${t.attention}` : g.label[lang];
            return (
              <Link
                key={g.id}
                to={g.target as never}
                activeOptions={EXACT}
                search={(g.targetSearch ?? {}) as never}
                aria-label={label}
                title={g.label[lang]}
                // הקבוצה של המסך ("true"); כשהמסך הוא בדיוק היעד של האייקון — הנתב שם "page"
                aria-current={on ? "true" : undefined}
                aria-expanded={float === g.id ? true : undefined}
                data-group={g.id}
                className={`relative grid size-11 place-items-center rounded-2xl text-stone ${on || float === g.id ? BUBBLE : "opacity-75 hover:bg-card/60 hover:opacity-100"}`}
                onClick={(e) => {
                  // 1100–1439: הלוח צף — האייקון פותח אותו (הבחירה בתוכו מנווטת). מ־1440 הלוח קבוע והאייקון מנווט
                  if (window.matchMedia("(min-width: 1440px)").matches) return;
                  e.preventDefault();
                  setFloat((cur) => (cur === g.id ? null : g.id));
                }}
              >
                <Icon className="size-[22px]" strokeWidth={1.7} aria-hidden />
                {g.id === "today" && attention ? <span className="absolute end-2 top-2 size-2 rounded-full bg-brass ring-2 ring-sand" data-dot aria-hidden /> : null}
              </Link>
            );
          })}
          </div>
        </nav>
        {activeGroup ? <Panel className="admin-panel" group={activeGroup} here={here} lang={lang} dot={dot} /> : null}
        {floatGroup ? (
          <>
            <div className="admin-scrim fixed inset-0 z-[1] bg-stone/15" onClick={() => setFloat(null)} aria-hidden />
            <Panel className="admin-float absolute start-16 top-0 z-[2] shadow-[0_8px_24px_rgb(28_25_23/0.18)]" group={floatGroup} here={here} lang={lang} dot={dot} />
          </>
        ) : null}
      </div>
      <div className="admin-main">{children}</div>
    </div>
  );
}

function Panel({ className, group, here, lang, dot }: { className: string; group: ShownGroup; here: ReturnType<typeof activeOf>; lang: NavLang; dot: TodayDot | null }) {
  return (
    <aside className={`${className} h-screen w-[200px] overflow-y-auto bg-sand pb-4 pe-2 ps-1.5`} aria-label={group.label[lang]} data-panel={group.id}>
      <Link to={group.target as never} activeOptions={EXACT} search={(group.targetSearch ?? {}) as never} className={`flex ${TOP} items-center px-2.5 text-[16px] font-bold text-stone`}>
        {group.label[lang]}
      </Link>
      <ul className="grid gap-0.5">
        {group.items.map((item) => {
          const on = here?.group === group.id && here.item === item.id;
          const n = itemCount(dot, item.id);
          return (
            <li key={item.id}>
              <Link
                to={item.to as never}
                activeOptions={EXACT}
                search={(item.search ?? {}) as never}
                aria-current={on ? "page" : undefined}
                className={`flex h-9 items-center justify-between gap-2 rounded-[10px] px-2.5 text-[14px] text-stone ${on ? `${BUBBLE} font-semibold` : "hover:bg-card/60"}`}
              >
                <span className="truncate">{item.label[lang]}</span>
                {n ? <span className="shrink-0 text-xs font-bold tabular-nums">{n.toLocaleString(lang === "he" ? "he-IL" : "en-US")}</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
