import { createFileRoute } from "@tanstack/react-router";
import {
  BookOpen,
  Download,
  ExternalLink,
  PlayCircle,
  Printer,
} from "lucide-react";
import { Shell, useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { langInfo } from "@/lib/i18n/types";
import {
  cardHref,
  learnFor,
  STATION_CARDS,
  type LearnItem,
} from "@/lib/mes/rules/learn";

export const Route = createFileRoute("/_app/learn")({
  component: LearnPage,
});

/**
 * מרכז ההדרכה (rules/learn): המדריכים של מי שמחובר (מנהל — של התפקידים שלו; בעלים — כולם; עובד, מחסנאי, נהג, ספק, סוכן ומחתים —
 * מדריך השטח שלו בשפה שלו, עם קישור לשאר השפות), כרטיסי התלייה לתחנות (מי שמלמד עובדי תחנה), ספר הקריאה (מנהלים) והסרטונים.
 */
function LearnPage() {
  const profile = useProfile();
  const T = useT();
  const items = learnFor(profile, T.lang);
  // המדריכים (תפקיד ניהול או קהל שטח); ספר קריאה (אטלס האריזה — בלי קהל) — באזור משלו
  const guides = items.filter(
    (i) => i.kind === "guide" && (i.role || i.audience),
  );
  const books = items.filter(
    (i) => i.kind === "guide" && !i.role && !i.audience,
  );
  const videos = items.filter((i) => i.kind === "video");
  const [mine, ...others] = guides;
  // כרטיסי התלייה — למי שמלמד עובדי תחנה (מנהל עם מדריך עובד התחנה)
  const cards =
    profile.role === "manager" && guides.some((g) => g.audience === "worker");
  return (
    <Shell title={T.t("learn.title")} backTo="/" hint={T.t("learn.hint")}>
      <div className="mx-auto grid w-full max-w-6xl gap-6 p-3">
        <section aria-label={T.t("learn.guides")} className="grid gap-3">
          <h2 className="flex items-center gap-2 text-lg font-bold text-title">
            <BookOpen className="size-5" aria-hidden />{" "}
            {guides.length > 1 ? T.t("learn.guides") : T.t("learn.myGuide")}
          </h2>
          {mine ? (
            <GuideCard item={mine} />
          ) : (
            <p className="text-sm text-muted">{T.t("learn.noGuide")}</p>
          )}
          {others.length ? (
            <div className="grid gap-3 md:grid-cols-2">
              {others.map((g) => (
                <GuideCard key={g.id} item={g} compact />
              ))}
            </div>
          ) : null}
        </section>
        {cards ? (
          <section aria-label={T.t("learn.cards")} className="grid gap-2">
            <h2 className="flex items-center gap-2 text-lg font-bold text-title">
              <Printer className="size-5" aria-hidden /> {T.t("learn.cards")}
            </h2>
            <p className="text-sm text-muted">{T.t("learn.cardsHint")}</p>
            <div className="flex flex-wrap gap-2">
              {STATION_CARDS.map((c) => (
                <a
                  key={c}
                  href={cardHref(c, T.lang)}
                  target="_blank"
                  rel="noopener"
                  data-testid={`card-${c}`}
                  className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-line bg-card px-4 font-semibold text-title hover:bg-paper"
                >
                  <Download className="size-4" aria-hidden /> {T.center(c)}
                </a>
              ))}
            </div>
          </section>
        ) : null}
        {books.length ? (
          <section aria-label={T.t("learn.books")} className="grid gap-3">
            <h2 className="flex items-center gap-2 text-lg font-bold text-title">
              <BookOpen className="size-5" aria-hidden /> {T.t("learn.books")}
            </h2>
            {books.map((b) => (
              <GuideCard key={b.id} item={b} />
            ))}
          </section>
        ) : null}
        <section aria-label={T.t("learn.videos")} className="grid gap-3">
          <h2 className="flex items-center gap-2 text-lg font-bold text-title">
            <PlayCircle className="size-5" aria-hidden /> {T.t("learn.videos")}
          </h2>
          <div className="grid gap-4 lg:grid-cols-2">
            {videos.map((v) => (
              <VideoCard key={v.id} item={v} />
            ))}
          </div>
        </section>
      </div>
    </Shell>
  );
}

function GuideCard({
  item,
  compact = false,
}: {
  item: LearnItem;
  compact?: boolean;
}) {
  const T = useT();
  // מדריך שטח: השם, ההסבר והפרקים כבר בשפה של המדריך; meta = מספר הפרקים
  const meta = item.audience
    ? T.t("learn.chapterCount", { n: item.meta })
    : item.meta;
  const otherLangs = (item.langs ?? []).filter((l) => l.lang !== item.lang);
  return (
    <article
      aria-label={item.title}
      data-testid={item.id}
      className={`grid gap-3 rounded-xl border border-line bg-card p-4 ${compact ? "" : "md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"}`}
    >
      <div className="grid content-start gap-2">
        <h3
          className={`${compact ? "text-lg" : "text-xl"} font-extrabold text-title`}
        >
          {item.title}
        </h3>
        <p className="text-sm text-muted">{item.hint}</p>
        <p className="text-xs text-muted">{meta}</p>
        <div className="mt-1 flex flex-wrap gap-2">
          <a
            href={item.href}
            target="_blank"
            rel="noopener"
            className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep"
          >
            <ExternalLink className="size-4" aria-hidden /> {T.t("learn.read")}
          </a>
          {item.download ? (
            <a
              href={item.download}
              download
              className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-line px-4 font-semibold text-title hover:bg-paper"
            >
              <Download className="size-4" aria-hidden /> {T.t("learn.pdf")}
            </a>
          ) : null}
        </div>
        {otherLangs.length ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
            <span>{T.t("learn.otherLangs")}</span>
            {otherLangs.map((l) => (
              <a
                key={l.lang}
                href={l.href}
                target="_blank"
                rel="noopener"
                lang={l.lang}
                className="rounded border border-line px-2 py-0.5 text-title hover:bg-paper"
              >
                {langInfo(l.lang).label}
              </a>
            ))}
          </p>
        ) : null}
      </div>
      {item.chapters?.length && !compact ? (
        <ol
          className="grid content-start gap-1 rounded-lg bg-paper p-3 text-sm sm:grid-cols-2"
          aria-label={T.t("learn.chaptersOf", { title: item.title })}
        >
          {item.chapters.map((c) => (
            <li key={c.href}>
              <a
                href={c.href}
                target="_blank"
                rel="noopener"
                className="block rounded px-2 py-1 text-ink hover:bg-card hover:text-action-ink"
              >
                {c.title}
              </a>
            </li>
          ))}
        </ol>
      ) : null}
    </article>
  );
}

function VideoCard({ item }: { item: LearnItem }) {
  const T = useT();
  // סרט התדמית — בשפה של המסך; סרטון אחר — כמו שנכתב ב־rules/learn
  const film = item.id === "promo-film";
  return (
    <article className="grid content-start gap-2 rounded-xl border border-line bg-card p-3">
      <video
        data-testid={`video-${item.id}`}
        className="aspect-video w-full rounded-lg bg-title"
        src={item.href}
        poster={item.poster}
        controls
        playsInline
        preload="metadata"
      />
      <h3 className="font-bold text-title">
        {film ? T.t("learn.film") : item.title}
      </h3>
      <p className="text-sm text-muted">
        {film ? T.t("learn.filmHint") : item.hint}
      </p>
      <p className="flex flex-wrap items-center gap-3 text-xs text-muted">
        <span>{film ? T.t("learn.filmMeta") : item.meta}</span>
        {item.download ? (
          <a
            href={item.download}
            download
            className="underline hover:text-title"
          >
            {T.t("learn.mp4")}
          </a>
        ) : null}
      </p>
    </article>
  );
}
