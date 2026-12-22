import { createFileRoute } from "@tanstack/react-router";
import { MealsDailyPage } from "@/modules/meals/ui/daily-page";

// מודול הארוחות (src/modules/meals): העבודה היומית (הגדרות חלופה A שלב 5). הקובץ הוא רק הכתובת; המסך ב־modules/meals/ui/daily-page.
// מי פותח: SCREENS "/meals" = MANAGE_TABS.meals (אדמיניסטרציה ובעלים), והמסך של מודול meals (registry screens) — כבוי = לא נפתח (canOpen).
export const Route = createFileRoute("/_app/meals")({ component: MealsDailyPage });
