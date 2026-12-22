/**
 * מדריך בתמונות להתקנה מ־Chrome (הבעלים 2.12.2026: בלי Google Play — אפליקציית הנהג ואפליקציית הטאבלט נשארות APK מהאתר, עם
 * האזהרה החד־פעמית). חמישה שלבים: הורדה ופתיחה, "התקנת אפליקציות לא מוכרות", אישור ל־Chrome, התקנה, ו־Play Protect
 * "התקנה בכל זאת". האיורים מצוירים כאן (מסגרת טלפון ודיאלוג מפושט), לא צילומי מסך של טלפון אמיתי, ובלי שום נתון.
 */
import { INSTALL_GUIDE, SERVER_GUIDE, type GuideStep } from "@/lib/mes/rules/downloads";
import { HASH_COMMAND, INSTALL_COMMAND, TRUST_COMMAND } from "@/lib/mes/rules/gold-server-release";
import { useT, type MessageKey } from "@/lib/i18n";

/** מסגרת מצוירת: טלפון (פס עליון) או חלון Windows (שורת כותרת עם שלושה כפתורים), והדיאלוג שבתוכה: כותרת, הסבר, מתג, והכפתור שלוחצים עליו (מודגש) */
function Mock({ step, frame }: { step: GuideStep; frame: "phone" | "window" }) {
  const { t } = useT();
  const k = (s: string) => t(s as MessageKey);
  const win = frame === "window";
  return (
    <div className={`mx-auto grid shrink-0 grid-rows-[auto_1fr] overflow-hidden border-4 border-ink bg-paper shadow-sm ${win ? "h-52 w-full max-w-xs rounded-md" : "h-64 w-36 rounded-[1.4rem]"}`} aria-hidden data-frame={frame}>
      <div className={`flex h-5 items-center bg-ink ${win ? "justify-end gap-1 px-1.5" : "justify-center"}`}>
        {win ? [0, 1, 2].map((i) => <span key={i} className="size-2 rounded-full bg-paper/40" />) : <span className="h-1.5 w-10 rounded-full bg-paper/40" />}
      </div>
      <div className="grid content-end gap-2 bg-ink/10 p-2">
        <div className="grid gap-1.5 rounded-lg bg-card p-2 text-[10px] leading-snug shadow">
          <b className="text-[11px]">{k(step.mock.title)}</b>
          {step.mock.body ? <span className="text-muted">{k(step.mock.body)}</span> : null}
          {step.mock.toggle ? (
            <span className="flex items-center justify-between gap-1 rounded bg-paper px-1.5 py-1">
              <span>{k(step.mock.toggle)}</span>
              <span className="relative h-3 w-6 rounded-full bg-action">
                <span className="absolute end-0.5 top-0.5 size-2 rounded-full bg-white" />
              </span>
            </span>
          ) : null}
          <span className="flex justify-end gap-1.5">
            {step.mock.other ? <span className="rounded px-1.5 py-0.5 text-muted">{k(step.mock.other)}</span> : null}
            {step.mock.tap ? <span className="rounded bg-action px-1.5 py-0.5 font-bold text-white ring-2 ring-action ring-offset-1">{k(step.mock.tap)}</span> : null}
          </span>
        </div>
      </div>
    </div>
  );
}

export function InstallGuide({ app }: { app: "driver" | "tablet" | "server" }) {
  const { t } = useT();
  const server = app === "server";
  const steps = server ? SERVER_GUIDE : INSTALL_GUIDE;
  return (
    <details className="rounded-lg border border-line bg-paper p-2" data-testid={`install-guide-${app}`}>
      <summary className="cursor-pointer text-sm font-bold">{t(server ? "sgd.title" : "dlg.title")}</summary>
      <p className="mt-1 text-xs text-muted">{t(server ? "sgd.drawn" : "dlg.drawn")}</p>
      <ol className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map((step, i) => (
          <li key={step.caption} className="grid min-w-0 content-start gap-2 rounded-lg border border-line bg-card p-2">
            <Mock step={step} frame={server ? "window" : "phone"} />
            <p className="text-sm">
              <b className="tabular-nums">{i + 1}. </b>
              {t(step.caption as MessageKey)}
            </p>
          </li>
        ))}
      </ol>
      {server ? (
        <div className="mt-2 grid gap-1" dir="ltr">
          {[HASH_COMMAND, TRUST_COMMAND, INSTALL_COMMAND].map((c) => (
            <code key={c} className="max-w-full whitespace-pre-wrap break-all rounded border border-line bg-card px-2 py-1 text-xs">
              {c}
            </code>
          ))}
        </div>
      ) : null}
      <p className="mt-2 rounded-md border border-line border-s-4 border-s-action bg-card px-2 py-1.5 text-sm font-semibold" role="note">
        {t(server ? "sgd.after" : app === "driver" ? "dlg.afterDriver" : "dlg.afterTablet")}
      </p>
    </details>
  );
}
