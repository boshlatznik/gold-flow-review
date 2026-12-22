import { Link, Outlet } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { usePlantState, Note } from "@/components/mes-ui";
import { Door, TrialApp, TrialFrame, guessTrialLang } from "@/modules/trial_demo/ui/trial-ui";
import { signOut } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { trialText, type TrialLang } from "@/modules/trial_demo/rules/trial-text";

/**
 * /trial — מפעל ניסיון לקונה מבחוץ. אורח: הדלת (פתיחת מפעל ניסיון או כניסה). קונה שנכנס: המכונות ושני הכרטיסים
 * (trial.index), "Price a pack" (trial.pack), "Open an order" (trial.order). משתמש של מפעל (אות הזהב) — לא כאן.
 */

export function TrialLayout() {
  const { user, isPending } = useCurrentUserState();
  const plant = usePlantState();
  const [mounted, setMounted] = useState(false);
  const [lang, setLang] = useState<TrialLang>("en");
  useEffect(() => {
    setMounted(true);
    setLang(guessTrialLang());
  }, []);
  const t = trialText(lang);
  if (!mounted || isPending || (user && !plant.profile && !plant.error)) {
    return (
      <TrialFrame lang={lang}>
        <p className="min-h-[60vh] py-10 text-center text-muted">{t.wait}</p>
      </TrialFrame>
    );
  }
  if (!user) return <Door />;
  if (plant.profile && !plant.profile.trial) {
    return (
      <TrialFrame lang={lang}>
        <div className="grid gap-3 py-10 text-center">
          <p>{t.notForPlant}</p>
          <Link to="/" className="font-semibold text-action-ink">
            {t.toPlant}
          </Link>
        </div>
      </TrialFrame>
    );
  }
  if (!plant.profile) {
    return (
      <TrialFrame lang={lang}>
        <div className="grid gap-3 py-10">
          <Note text={plant.error || t.tryAgain} />
          <button type="button" className="font-semibold text-action-ink" onClick={() => void signOut("/trial").catch(() => undefined)}>
            {t.signOut}
          </button>
        </div>
      </TrialFrame>
    );
  }
  return (
    <TrialApp>
      <Outlet />
    </TrialApp>
  );
}
