/**
 * /start/verify?token=… — הקישור מהמייל של פתיחת המפעל (api/onboarding.ts verifyOnboardingEmail). לשימוש אחד, 48 שעות.
 * לא צריך להיות מחובר: הקישור הוא ההוכחה. אחרי האישור — חזרה לאשף, שם "פתיחת המפעל" נפתחת.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Brand, Note } from "@/components/mes-ui";
import { GuestLangProvider, useT } from "@/lib/i18n";
import type { Lang } from "@/lib/i18n/types";
import { verifyOnboardingEmail } from "@/lib/mes/api";
import { startLangOf } from "@/lib/mes/rules/onboarding";

export const Route = createFileRoute("/start_/verify")({
  validateSearch: (search: Record<string, unknown>): { token?: string; lang?: string } => ({
    token: typeof search.token === "string" ? search.token.slice(0, 200) : undefined,
    lang: typeof search.lang === "string" ? search.lang.slice(0, 4) : undefined,
  }),
  component: () => (
    <GuestLangProvider>
      <VerifyPage />
    </GuestLangProvider>
  ),
});

function VerifyPage() {
  const { t, dir, chosen, setLang } = useT();
  const { token, lang } = Route.useSearch();
  const [state, setState] = useState<"checking" | "ok" | "bad">("checking");
  const sent = useRef(false);
  useEffect(() => {
    if (lang && startLangOf(lang) === lang && lang !== chosen) setLang(lang as Lang);
    // רק בטעינה
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    if (!token) return setState("bad");
    void verifyOnboardingEmail({ data: { token } })
      .then((res) => setState(res.ok ? "ok" : "bad"))
      .catch(() => setState("bad"));
  }, [token]);
  return (
    <div dir={dir} lang={chosen} className="min-h-screen bg-paper text-ink">
      <header className="border-b border-line bg-card">
        <div className="mx-auto max-w-3xl px-4 py-3">
          <Brand />
        </div>
      </header>
      <main className="mx-auto grid max-w-3xl gap-4 px-4 py-8">
        <h1 className="text-2xl font-extrabold text-title">{t("start.title")}</h1>
        {state === "checking" ? <p className="text-muted">{t("start.verify.checking")}</p> : null}
        {state === "ok" ? <Note text={t("start.verify.ok")} /> : null}
        {state === "bad" ? <Note text={t("start.err.verifyBad")} /> : null}
        {state !== "checking" ? (
          <a href="/start" className="font-semibold text-action-ink">
            {t("start.verify.back")}
          </a>
        ) : null}
      </main>
    </div>
  );
}
