import { getRouteApi } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Note } from "@/components/mes-ui";
import { TrialFrame } from "@/modules/trial_demo/ui/trial-ui";
import { verifyTrialEmail } from "@/lib/mes/api";
import { trialLangOf, type TrialLang } from "@/modules/trial_demo/rules/trial-lang";
import { trialText } from "@/modules/trial_demo/rules/trial-text";

const routeApi = getRouteApi("/trial_/verify");

/**
 * /trial/verify?token=…&lang=en|he — הקישור מהמייל "אישור המייל" של מפעל ניסיון (mail/trial-mail.server.ts).
 * מחוץ למסגרת של /trial: עובד גם בלי להיות מחובר (למשל בטלפון). האישור קורה בדף (בקשה אחת), לא בפתיחת הקישור עצמו.
 */

export function VerifyPage() {
  const { token, lang: linkLang } = routeApi.useSearch();
  const [lang, setLang] = useState<TrialLang>(linkLang);
  const [state, setState] = useState<"wait" | "done" | "bad">("wait");
  const [error, setError] = useState("");
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    void verifyTrialEmail({ data: { token, lang: linkLang } })
      .then((res) => {
        if (res.ok) {
          setLang(res.data.lang);
          setState("done");
        } else {
          setError(res.error);
          setState("bad");
        }
      })
      .catch(() => {
        setError(trialText(linkLang).verifyBad);
        setState("bad");
      });
  }, [token, linkLang]);
  const t = trialText(lang);
  return (
    <TrialFrame lang={lang}>
      <div className="mx-auto grid w-full max-w-md gap-4 py-6">
        <h1 className="text-2xl font-extrabold text-title">{t.verifyTitle}</h1>
        {state === "wait" ? (
          <p className="text-muted" role="status">
            {t.wait}
          </p>
        ) : (
          <div className="grid gap-3 rounded-xl border border-line bg-card p-4">
            {state === "done" ? <p className="font-semibold">{t.verifyDone}</p> : <Note text={error || t.verifyBad} />}
            <a href="/trial" className="text-sm font-semibold text-action-ink">
              {t.toTrial}
            </a>
          </div>
        )}
      </div>
    </TrialFrame>
  );
}
