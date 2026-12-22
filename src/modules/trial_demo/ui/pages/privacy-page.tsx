import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { TrialFrame } from "@/modules/trial_demo/ui/trial-ui";
import { trialPrivacy, type PrivacySection } from "@/modules/trial_demo/rules/trial-privacy";
import { trialLangOf, type TrialLang } from "@/modules/trial_demo/rules/trial-lang";
import { trialText } from "@/modules/trial_demo/rules/trial-text";

const routeApi = getRouteApi("/trial_/privacy");

/**
 * /trial/privacy?lang=en|he — תנאי הניסיון והודעת הפרטיות של מפעלי הניסיון (התוכן: rules/trial-privacy.ts).
 * מחוץ למסגרת של /trial: ציבורי, הדלת מקשרת לכאן לפני הפתיחה.
 */

export function PrivacyPage() {
  const { lang: start } = routeApi.useSearch();
  const [lang, setLang] = useState<TrialLang>(start);
  const doc = trialPrivacy(lang);
  const side = (
    <button type="button" onClick={() => setLang(lang === "he" ? "en" : "he")} className="h-9 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-title hover:bg-paper">
      {trialText(lang).language}
    </button>
  );
  return (
    <TrialFrame lang={lang} side={side}>
      <article className="mx-auto grid w-full max-w-3xl gap-6 py-2 leading-relaxed">
        <header className="grid gap-2">
          <h1 className="text-2xl font-extrabold text-title">{doc.title}</h1>
          <p className="text-muted">{doc.intro}</p>
        </header>
        <Sections list={doc.privacy} />
        <h2 className="border-t border-line pt-6 text-xl font-extrabold text-title">{doc.termsTitle}</h2>
        <Sections list={doc.terms} />
        <p className="text-xs text-muted">{doc.version}</p>
      </article>
    </TrialFrame>
  );
}

/** כתובת מייל בטקסט → קישור mailto (משמאל לימין גם בעברית) */
function WithMail({ text }: { text: string }) {
  const parts = text.split(/([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <a key={i} href={`mailto:${part}`} dir="ltr" className="font-semibold text-action-ink underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

function Sections({ list }: { list: PrivacySection[] }) {
  return (
    <>
      {list.map((s) => (
        <section key={s.title} className="grid gap-2">
          <h3 className="text-base font-bold text-title">{s.title}</h3>
          <ul className="grid list-disc gap-1.5 ps-5">
            {s.items.map((item) => (
              <li key={item}>
                <WithMail text={item} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
