import { Link } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Shell, useProfile } from "@/components/mes-ui";
import { canTab } from "@/lib/mes/rules/roles";
import { useT } from "@/lib/i18n";

// ארוחות — העבודה היומית (הבעלים 14.12.2026, הגדרות חלופה A שלב 5): ההזמנות של היום (ספירה, לפי עובד, PDF למסעדה, הזמנה בשם עובד, אורח),
// ארוחות אחרי סגירה והדוח החודשי — יצאו מהגדרות ← ארוחות למסך משלהן (‎/meals‎), שנפתח גם בטלפון (rules/phone PHONE_SCREENS).
// התפריט, הבוט, הפקס, האוטומציה, שעת הסגירה ומי מזמין — נשארו בהגדרות (‎/manage?tab=meals‎). אותם רכיבים, בלי שינוי בהם.
// המסך של המודול עצמו: קובץ הנתיב routes/_app/meals.tsx הוא רק הכתובת (שקע רשום ב־scripts/module-boundary.test.mjs).
const MealsToday = lazy(() => import("./today").then((m) => ({ default: m.MealsToday })));
const LateMeals = lazy(() => import("./late").then((m) => ({ default: m.LateMeals })));
const MealsMonth = lazy(() => import("./month").then((m) => ({ default: m.MealsMonth })));

export function MealsDailyPage() {
  const { t } = useT();
  const profile = useProfile();
  return (
    <Shell title={t("mealsd.title")} backTo="/floor" hint={t("mealsd.hint")}>
      <div className="meals-page mx-auto flex w-full max-w-5xl flex-1 flex-col gap-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm text-muted">{t("mealsd.hint")}</p>
          {canTab(profile, "meals") ? (
            <Link to="/manage" search={{ tab: "meals" }} className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper">
              {t("mealsd.settings")}
            </Link>
          ) : null}
        </div>
        <Suspense fallback={<p className="text-sm text-muted">{t("disp.set.loading")}</p>}>
          <MealsToday />
          <LateMeals />
          <MealsMonth />
        </Suspense>
      </div>
    </Shell>
  );
}
