/**
 * מרכז ההדרכה (משתמש, 16.10.2026: "בניהול איזור שבו יש את כל החומרים כמו המדריך וסרטונים, סרטון התדמית").
 * • מדריך לכל סוג מנהל ("כל מנהל יראה את המדריך שרלוונטי אליו"): public/guide/<role>.html + .pdf, נבנים מ־
 *   scripts/guide/master.html ב־scripts/guide/build.mjs, שכותב גם את guides.json (השם והפרקים של כל מדריך).
 *   מנהל רואה את המדריכים של התפקידים שלו; בעלים — את כולם.
 * • מדריכי השטח (הבעלים 16.12.2026: "לעדכן את הוראות ההפעלה של האתר, לכל התפקידים הקיימים ... לפי שימוש אמיתי יומיומי"): עובד תחנה,
 *   מחסן ומשלוחים, נהג, ספק חיצוני, סוכן שטח ומחתים בלבד — public/guide/<audience>.<lang>.html + .pdf בשפות העובדים, נבנים מ־
 *   scripts/guide/field/content.mjs ב־scripts/guide/field/build.mjs, שכותב את field-guides.json. כל אחד רואה את המדריך של מה שהוא עושה.
 * • כפתור "איך עושים את זה" בכל מסך (helpHref): הפרק של המסך הזה במדריך של מי שמחובר, בשפה שלו. SCREEN_HELP = המסך → הפרק לכל מדריך;
 *   מסך שעוד אין לו פרק — PENDING_HELP (נכתב בשלב 2, מדריכי המנהלים). learn.test.ts בודק שכל מסך באתר באחת משתי הרשימות, ושכל פרק קיים.
 * • סרטונים: שורה כאן + הקובץ ב־public.
 * • "אטלס האריזה" (בעלים, 21.10.2026: "חוברת לימוד כללית… ספר קריאה מעניין"): ספר הקריאה של GOLD-NEST על תחום האריזות —
 *   public/guide/atlas.html + .pdf והפרקים ב־atlas.json (מועתקים ב־scripts/sync-gold-nest.mjs). לכל מנהל.
 */
import { canScanPallets, hasRole, isPartner, MANAGER_ROLES, type ManagerRole, type Who } from "./roles";
import manifest from "./guides.json" with { type: "json" };
import fieldManifest from "./field-guides.json" with { type: "json" };
import atlas from "./atlas.json" with { type: "json" };
import qualityBook from "./quality-book.json" with { type: "json" };

/** מדריכי השטח: מי שעובד בתחנה, במחסן, בנהיגה, אצל ספק, בשטח המכירות, או רק מחתים שעון; ומדריך הקמת המפעל (בעלים ואדמיניסטרציה) */
export type FieldAudience = "worker" | "warehouse" | "driver" | "supplier" | "agent" | "punch" | "setup";
export const FIELD_AUDIENCES: FieldAudience[] = ["worker", "warehouse", "punch", "driver", "supplier", "agent", "setup"];
/** מדריך אחד = קהל אחד: תפקיד ניהול או קהל שטח */
export type Audience = ManagerRole | FieldAudience;
export type GuideLang = "he" | "en" | "th" | "hi";

export type LearnItem = {
  id: string;
  kind: "guide" | "video";
  title: string;
  hint: string;
  /** לקריאה / לצפייה */
  href: string;
  /** להורדה (PDF / MP4) */
  download?: string;
  poster?: string;
  /** "10 פרקים · אתר ו־PDF" / "3:23" (מדריך שטח: מספר הפרקים בלבד — המסך מוסיף את המילה בשפה) */
  meta: string;
  /** פרקים במדריך — קישור ישיר */
  chapters?: { title: string; href: string }[];
  /** המדריך של התפקיד הזה (סרטון — לכולם) */
  role?: ManagerRole;
  /** מדריך שטח: הקהל, והמדריך בכל שפה שלו */
  audience?: FieldAudience;
  langs?: { lang: GuideLang; href: string; download: string }[];
  /** המדריך בשפה הזו (מדריך שטח) */
  lang?: GuideLang;
};

/** מה שמחובר: התפקיד, המכונות שלו (תחנת "ממתין למשלוח" = מחסן), והחתמת השעון */
export type LearnWho = Who & { roles?: ManagerRole[]; machines?: { centerId: string }[]; clockPunch?: boolean };

const HINT: Record<string, string> = {
  owner: "כל המסכים, ומה שרק בעלים עושה: תפקידים, מדפסות, שלבים (גם קדם דפוס), מערכת ישנה ולוח בקרה",
  admin: "פתיחת הזמנות, מיילים לאישור, תעודות וסידור משלוחים, רכש, נוכחות, ארוחות, לקוחות ואנשים",
  production: "פתיחת פקע (גם באשף), שחרור, תורים, גאנט, מבלטים, רכש, סידור משלוחים, ואיך ללמד עובד בתחנה",
  print: "מחסן הצבע, הפנטונים, תחנת ההדפסה, דרישות רכש, ואיך ללמד מדפיס",
  prepress: "פתיחת פקע (העתקה, דו צדדי, איחוד), מבלטים, מחסן הצבע, הוראות לפקע, שלבי הייצור וקידום לרצפה",
  sales: "הצעות מחיר, המחירון, הלקוחות שלך ותשובה מהירה ללקוח",
};

type Manifest = Record<string, { name: string; chapters: { id: string; title: string }[] }>;
type FieldManifest = Partial<Record<FieldAudience, Partial<Record<GuideLang, { name: string; hint: string; chapters: { id: string; title: string }[] }>>>>;
const FIELD_MANIFEST = fieldManifest as FieldManifest;

export const GUIDE_ITEMS: LearnItem[] = Object.entries(manifest as Manifest).map(([role, g]) => ({
  id: `guide-${role}`,
  kind: "guide",
  role: role as ManagerRole,
  title: g.name,
  hint: HINT[role] ?? "",
  href: `/guide/${role}.html`,
  download: `/guide/${role}.pdf`,
  meta: `${g.chapters.length} פרקים · אתר ו־PDF`,
  chapters: g.chapters.filter((c) => c.id !== "start").map((c) => ({ title: c.title, href: `/guide/${role}.html#${c.id}` })),
}));

/** השפות שבהן נבנה מדריך השטח הזה (עברית תמיד ראשונה) */
export function fieldLangs(audience: FieldAudience): GuideLang[] {
  return Object.keys(FIELD_MANIFEST[audience] ?? {}) as GuideLang[];
}

/** מדריך שטח בשפה שנבחרה; מדריך שאין לו את השפה — בעברית */
export function fieldItem(audience: FieldAudience, lang: GuideLang = "he"): LearnItem | null {
  const langs = fieldLangs(audience);
  if (!langs.length) return null;
  const l = langs.includes(lang) ? lang : "he";
  const g = FIELD_MANIFEST[audience]![l]!;
  const href = `/guide/${audience}.${l}.html`;
  return {
    id: `field-${audience}`,
    kind: "guide",
    audience,
    lang: l,
    title: g.name,
    hint: g.hint,
    href,
    download: `/guide/${audience}.${l}.pdf`,
    meta: String(g.chapters.length),
    chapters: g.chapters.map((c) => ({ title: c.title, href: `${href}#${c.id}` })),
    langs: langs.map((x) => ({ lang: x, href: `/guide/${audience}.${x}.html`, download: `/guide/${audience}.${x}.pdf` })),
  };
}

/** כרטיסי התלייה לתחנות (A4 אחד ליד המכונה) — מזהה התחנה, בשפות של מדריך העובד */
export const STATION_CARDS = ["print", "die", "glue", "pack"] as const;
export const cardHref = (center: string, lang: GuideLang) => `/guide/card-${center}.${fieldLangs("worker").includes(lang) ? lang : "he"}.pdf`;

export const PROMO_FILM: LearnItem = {
  id: "promo-film",
  kind: "video",
  title: "סרט התדמית · GOLD FLOW",
  hint: "מהמייל ועד המשאית בשלוש דקות — באנגלית, עם קריינות וכתוביות. מתאים ללקוחות ולעובדים חדשים",
  href: "/film/gold-flow-film.mp4",
  download: "/film/gold-flow-film.mp4",
  poster: "/film/poster.jpg",
  meta: "3:23 · אנגלית",
};

/** ספר הקריאה על תחום האריזות — לכל מנהל (בלי פרק המקורות ברשימה; הוא בסוף הספר) */
const atlasBook = atlas as { name: string; chapters: { id: string; title: string }[] };
const atlasChapters = atlasBook.chapters.filter((c) => c.id !== "sources");
export const PACKAGING_ATLAS: LearnItem = {
  id: "packaging-atlas",
  kind: "guide",
  title: atlasBook.name,
  hint: "ספר קריאה על תחום האריזות: סכינים, חומרים, קיפול, מידות, כל משפחות הקופסאות והסגנונות שלנו",
  href: "/guide/atlas.html",
  download: "/guide/atlas.pdf",
  meta: `${atlasChapters.length} פרקים · אתר ו־PDF`,
  chapters: atlasChapters.map((c) => ({ title: c.title, href: `/guide/atlas.html#${c.id}` })),
};

/**
 * ספר האיכות (הבעלים 16.12.2026: "ספר איכות … תסקיר שלם שמכין למבדק מכון התקנים"): מערכת ניהול האיכות לפי ISO 9001:2026,
 * בקרות לכל תחנה, שילוט, משטחים, ניקיון והכנה למבדק. לכל מנהל. נבנה מ־scripts/guide/quality ב־scripts/guide/build-quality.mjs
 * (בלי פרק המקורות ברשימה; הוא בסוף הספר)
 */
const qualityChapters = (qualityBook as { name: string; chapters: { id: string; title: string }[] }).chapters.filter((c) => c.id !== "sources");
export const QUALITY_BOOK: LearnItem = {
  id: "quality-book",
  kind: "guide",
  title: (qualityBook as { name: string }).name,
  hint: "מערכת ניהול האיכות של המפעל: בדיקות בכל תחנה, מעבר בין עבודות, שילוט, משטחים, ניקיון, תלונות והכנה למבדק מכון התקנים",
  href: "/guide/quality.html",
  download: "/guide/quality.pdf",
  meta: `${qualityChapters.length} פרקים · אתר ו־PDF`,
  chapters: qualityChapters.map((c) => ({ title: c.title, href: `/guide/quality.html#${c.id}` })),
};

/** כל החומרים, לפי הסדר במסך (מדריכי השטח — בעברית) */
export const LEARN_ITEMS: LearnItem[] = [...GUIDE_ITEMS, ...FIELD_AUDIENCES.map((a) => fieldItem(a)).filter((i): i is LearnItem => Boolean(i)), QUALITY_BOOK, PACKAGING_ATLAS, PROMO_FILM];

/** עובד שרק מחתים שעון (src/modules/attendance/rules/punch-only.ts, אותו כלל) */
function punchOnly(who: LearnWho): boolean {
  return who.role === "operator" && who.clockPunch === true && !who.roles?.length && !who.machines?.length && !who.grants?.length && !who.salesAgent && !who.partnerId && !who.trial;
}

/**
 * המדריכים של מי שמחובר, בסדר שבו הוא צריך אותם (הראשון = "המדריך שלך"):
 * • בעלים — מדריך הבעלים, שאר המנהלים, ואחריהם כל מדריכי השטח (הוא מלמד את כולם).
 * • מנהל — המדריכים של התפקידים שלו, ואחריהם מדריכי השטח של מי שהוא מלמד: ייצור והדפסה — עובד תחנה; ייצור ואדמיניסטרציה (מנהלי
 *   המחסן והסדרנים) — מחסן ונהג; אדמיניסטרציה (נוכחות) — מחתים בלבד. מנהל שסומן סוכן — גם סוכן שטח.
 * • ספק חיצוני — מדריך הספק בלבד. עובד שרק מחתים — מדריך ההחתמה בלבד.
 * • עובד — עובד תחנה (מכונה שאינה בממתין למשלוח), מחסן (מכונה בממתין למשלוח או מחסנאי), סוכן (סומן סוכן).
 */
export function audiencesOf(who: LearnWho): Audience[] {
  if (who.trial) return [];
  if (isPartner(who)) return ["supplier"];
  const machines = who.machines ?? [];
  if (who.role === "manager") {
    if (hasRole(who, "owner")) return [...MANAGER_ROLES.filter((r) => r === "owner"), ...(Object.keys(manifest) as ManagerRole[]).filter((r) => r !== "owner"), ...FIELD_AUDIENCES];
    const mine = (Object.keys(manifest) as ManagerRole[]).filter((r) => (who.roles ?? []).includes(r));
    const field = new Set<FieldAudience>();
    if (hasRole(who, "production", "print")) field.add("worker");
    if (hasRole(who, "production", "admin")) {
      field.add("warehouse");
      field.add("driver");
    }
    if (hasRole(who, "admin")) {
      field.add("punch");
      // הקמת מפעל (שלב 3): ההורדות, הייבוא והמספור הם של הבעלים והאדמיניסטרציה
      field.add("setup");
    }
    if (hasRole(who, "sales") || who.salesAgent) field.add("agent");
    return [...mine, ...FIELD_AUDIENCES.filter((a) => field.has(a))];
  }
  if (punchOnly(who)) return ["punch"];
  const out: FieldAudience[] = [];
  if (machines.some((m) => m.centerId !== "ship")) out.push("worker");
  if (canScanPallets(who, machines) || (who.grants ?? []).includes("purchasing.receive")) out.push("warehouse");
  if (who.salesAgent) out.push("agent");
  return out.length ? out : ["worker"];
}

const isField = (a: Audience): a is FieldAudience => (FIELD_AUDIENCES as string[]).includes(a);

/** מה מי שמחובר רואה במרכז ההדרכה: המדריכים שלו (מדריכי השטח בשפה שלו), ואז האטלס (מנהלים) והסרטונים */
export function learnFor(who: LearnWho, lang: GuideLang = "he"): LearnItem[] {
  const guides = audiencesOf(who)
    .map((a) => (isField(a) ? fieldItem(a, lang) : (GUIDE_ITEMS.find((g) => g.role === a) ?? null)))
    .filter((i): i is LearnItem => Boolean(i));
  return [...guides, ...(who.role === "manager" ? [QUALITY_BOOK, PACKAGING_ATLAS] : []), PROMO_FILM];
}

/**
 * המסך → הפרק שמסביר אותו, לכל מדריך שבו הוא מוסבר (הקידומת הארוכה נבחרת קודם, helpHref ממיין). מדריך המנהלים: הפרקים של master.html; מדריכי השטח:
 * scripts/guide/field/content.mjs. מסך שאין לו כאן שורה — ב־PENDING_HELP.
 */
export const SCREEN_HELP: [string, Partial<Record<Audience, string>>][] = [
  ["/", { owner: "basics", admin: "basics", production: "basics", print: "basics", prepress: "basics", sales: "basics", worker: "start", warehouse: "start" }],
  ["/floor", { owner: "basics", admin: "basics", production: "basics", print: "basics", prepress: "basics", sales: "basics" }],
  ["/tasks", { owner: "time", admin: "time", production: "time", print: "time", prepress: "time", sales: "time" }],
  ["/punch", { punch: "punch", worker: "punch", warehouse: "punch" }],
  ["/centers", { worker: "queue", supplier: "station", owner: "teach", production: "teach", print: "teach", prepress: "teach" }],
  ["/queue", { worker: "queue", supplier: "station", owner: "teach", production: "teach", print: "teach", prepress: "teach" }],
  ["/station", { worker: "station", supplier: "station", owner: "teach", production: "teach", print: "print", prepress: "prepress" }],
  ["/trace", { worker: "qr", warehouse: "qr" }],
  ["/f", { worker: "qr", warehouse: "qr" }],
  ["/lookup", { owner: "lookup", admin: "lookup", production: "lookup", print: "lookup", prepress: "lookup", sales: "lookup" }],
  ["/chart", { owner: "chart", production: "chart" }],
  ["/receive", { warehouse: "receive", owner: "purchasing", admin: "purchasing", production: "purchasing" }],
  ["/dies", { owner: "dies", production: "dies", prepress: "dies" }],
  ["/release", { owner: "release", production: "release" }],
  ["/route", { owner: "release", production: "release" }],
  ["/sheet", { owner: "release", production: "release" }],
  ["/open", { owner: "open", production: "open", prepress: "open" }],
  ["/traits", { owner: "open", production: "open", prepress: "prepress" }],
  ["/inks", { owner: "inks", print: "inks", prepress: "inks" }],
  ["/quote", { owner: "sales", sales: "sales", agent: "quote" }],
  ["/die-layout", { owner: "prepress", prepress: "prepress" }],
  ["/customers", { owner: "ship", admin: "ship", sales: "sales" }],
  ["/order-print", { owner: "orders", admin: "orders" }],
  ["/order", { owner: "orders", admin: "orders" }],
  ["/approvals", { owner: "mail", admin: "mail" }],
  ["/ship-scan", { warehouse: "scan", supplier: "scan" }],
  ["/ship-sign", { warehouse: "sign" }],
  ["/ship", { owner: "ship", admin: "ship" }],
  ["/supplier-sign", { supplier: "sign" }],
  ["/m/warehouse", { warehouse: "load" }],
  ["/m/queue", { warehouse: "load" }],
  ["/hash", { agent: "hash" }],
  ["/learn", { owner: "start", admin: "start", production: "start", print: "start", prepress: "start", sales: "start" }],
  ["/live", { owner: "time", admin: "time", production: "time", print: "time", prepress: "time", sales: "time" }],
  ["/brief", { owner: "time", admin: "time", production: "time" }],
  ["/gantt", { owner: "time", production: "time" }],
  ["/hours", { owner: "hours", admin: "hours" }],
  ["/purchasing/requisitions", { owner: "purchasing", admin: "purchasing", production: "purchasing", print: "purchasing" }],
  ["/purchasing/suppliers", { owner: "purchasing", admin: "purchasing", production: "purchasing", print: "purchasing" }],
  ["/purchasing", { owner: "purchasing", admin: "purchasing", production: "purchasing" }],
  ["/ext-po", { owner: "purchasing", admin: "purchasing", production: "purchasing" }],
  ["/wizard", { owner: "wizard", admin: "wizard", production: "wizard", prepress: "wizard" }],
  ["/orders", { owner: "lists", admin: "lists" }],
  ["/printed", { owner: "lists", admin: "lists", production: "lists" }],
  ["/items", { owner: "lists", admin: "lists", production: "lists", prepress: "lists", sales: "lists" }],
  ["/meals", { owner: "meals", admin: "meals" }],
  ["/ops", { owner: "ops", admin: "ops" }],
  ["/incidents", { owner: "ops", admin: "ops" }],
  ["/downloads", { owner: "install", admin: "install" }],
  ["/setup/import", { owner: "install", admin: "install" }],
  ["/setup/numbering", { owner: "install", admin: "install" }],
  ["/dispatch", { owner: "dispatch", admin: "dispatch", production: "dispatch" }],
  ["/m", { owner: "dispatch", admin: "dispatch", production: "dispatch", prepress: "basics", sales: "basics" }],
  ["/manage", { owner: "people", admin: "people", prepress: "stages" }],
];

/** מסכים שעוד אין להם פרק (מסך חדש בלי פרק — שורה כאן, עד שנכתב לו פרק). שלב 2 (16.12.2026) כתב פרק לכל מסך באתר */
export const PENDING_HELP: string[] = [];

/** האם לפרק הזה יש עוגן במדריך שנבנה */
export function hasChapter(audience: Audience, chapter: string): boolean {
  if (isField(audience)) return Boolean(FIELD_MANIFEST[audience]?.he?.chapters.some((c) => c.id === chapter));
  return Boolean((manifest as Manifest)[audience]?.chapters.some((c) => c.id === chapter));
}

/** הכתובת של הפרק: מדריך שטח בשפה (או בעברית כשאין לו אותה), מדריך מנהל בעברית */
export function chapterHref(audience: Audience, chapter: string, lang: GuideLang = "he"): string {
  if (!isField(audience)) return `/guide/${audience}.html#${chapter}`;
  const l = fieldLangs(audience).includes(lang) ? lang : "he";
  return `/guide/${audience}.${l}.html#${chapter}`;
}

/** כפתור "איך עושים את זה": הפרק של המסך הזה במדריך הראשון של מי שמחובר שמסביר אותו. אין — null (הכפתור לא מוצג) */
export function helpHref(who: LearnWho, path: string, lang: GuideLang = "he"): string | null {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  const hit = [...SCREEN_HELP].sort((a, b) => b[0].length - a[0].length).find(([p]) => (p === "/" ? clean === "/" : clean === p || clean.startsWith(`${p}/`)));
  if (!hit) return null;
  for (const a of audiencesOf(who)) {
    const chapter = hit[1][a];
    if (chapter && hasChapter(a, chapter)) return chapterHref(a, chapter, lang);
  }
  return null;
}

/** אשף פתיחת המפעל (/start): השלב → הפרק במדריך הקמת המפעל (0 = לפני שמתחילים). עברית או אנגלית */
const SETUP_CHAPTER_OF_STEP = ["before", "plant", "plant", "plant", "plant", "server", "data", "data", "data", "data", "team", "team"];
export function setupGuideHref(step: number, lang: string): string {
  const l = lang === "he" ? "he" : "en";
  return `/guide/setup.${l}.html#${SETUP_CHAPTER_OF_STEP[step] ?? "before"}`;
}
