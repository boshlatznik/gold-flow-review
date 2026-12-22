// HTML של מדריכי השטח וכרטיסי התלייה (בלי דפדפן — build.mjs מדפיס ל־PDF; field.test.mjs בודק). טהור.

const RTL = new Set(["he"]);
const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** שם כפתור כמו במסך: בלי החלק שמשתנה ("סיימתי, שלח למשרד · {n} משטחים" → "סיימתי, שלח למשרד") */
export function cleanLabel(value) {
  return String(value)
    .split(/ · \{/)[0]
    .replace(/\{[^}]+\}/g, "…")
    .trim();
}

/** המילים של המסך בשפה הזו, ועברית כשאין תרגום (כמו באתר עצמו) */
export function labelsFor(books, he, lang) {
  const book = books[lang] ?? he;
  return (key) => {
    const v = book.ui?.[key] ?? he.ui?.[key];
    if (v == null) throw new Error(`מדריך השטח: אין במסך מפתח ${key}`);
    return cleanLabel(v);
  };
}

/** טקסט של המדריך → HTML: [[key]] = שם הכפתור, «…» = מילה מהמסך */
export function inline(text, L) {
  return esc(text)
    .replace(
      /\[\[([a-zA-Z0-9_.]+)\]\]/g,
      (_, key) => `<span class="ui">${esc(L(key))}</span>`,
    )
    .replace(/«([^»]+)»/g, (_, w) => `<span class="ui">${w}</span>`);
}

/** כל המפתחות [[key]] בתוכן (לבדיקה שכולם קיימים במסך) */
export function keysIn(value, out = new Set()) {
  if (typeof value === "string")
    for (const m of value.matchAll(/\[\[([a-zA-Z0-9_.]+)\]\]/g)) out.add(m[1]);
  else if (Array.isArray(value)) value.forEach((v) => keysIn(v, out));
  else if (value && typeof value === "object")
    Object.values(value).forEach((v) => keysIn(v, out));
  return out;
}

const UI_TEXT = {
  toc: { he: "תוכן עניינים", en: "Contents", th: "สารบัญ", hi: "विषय-सूची" },
  back: {
    he: "← למרכז ההדרכה",
    en: "← Training center",
    th: "← ศูนย์ฝึกอบรม",
    hi: "← प्रशिक्षण केंद्र",
  },
  pdf: {
    he: "הורדת PDF",
    en: "Download PDF",
    th: "ดาวน์โหลด PDF",
    hi: "PDF डाउनलोड",
  },
  rules: {
    he: "חשוב לדעת",
    en: "Good to know",
    th: "ควรรู้",
    hi: "जानना ज़रूरी",
  },
  problem: {
    he: "מה רואים",
    en: "What you see",
    th: "สิ่งที่เห็น",
    hi: "क्या दिखता है",
  },
  fix: { he: "מה עושים", en: "What to do", th: "ต้องทำอะไร", hi: "क्या करें" },
  langs: { he: "שפות", en: "Languages", th: "ภาษา", hi: "भाषाएँ" },
  eyebrow: {
    he: "GOLD FLOW · מדריך",
    en: "GOLD FLOW · Guide",
    th: "GOLD FLOW · คู่มือ",
    hi: "GOLD FLOW · गाइड",
  },
};
const LANG_NAME = { he: "עברית", en: "English", th: "ไทย", hi: "हिन्दी" };
const EXTRA_CSS = `
body { font-family: "Heebo", "Segoe UI", "Noto Sans Thai", "Tlwg Typo", "Garuda", "Noto Sans Devanagari", "FreeSans", "FreeSerif", Arial, sans-serif; }
[dir=ltr] th, [dir=ltr] td { text-align: left; }
.langs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; }
.langs a { padding: 3px 12px; border-radius: 99px; background: rgba(255,255,255,.12); color: #fff; text-decoration: none; font-size: 14px; }
.langs a[aria-current] { background: var(--gold); color: var(--title); font-weight: 800; }
`;

function page({ lang, title, css, body, aud }) {
  const dir = RTL.has(lang) ? "rtl" : "ltr";
  const t = (k) => UI_TEXT[k][lang] ?? UI_TEXT[k].en;
  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · GOLD FLOW</title>
<link rel="icon" href="/favicon.svg">
<style>
${css}${EXTRA_CSS}</style>
</head>
<body>
${
  aud
    ? `<header class="top">
  <span class="mark">GF</span>
  <b>${esc(title)}</b><span class="hide-sm" style="color:var(--muted)">· GOLD FLOW</span>
  <span class="sp"></span>
  <a class="btn" href="/learn">${t("back")}</a>
  <a class="btn gold" href="/guide/${aud}.${lang}.pdf" download>${t("pdf")}</a>
</header>`
    : ""
}
${body}
</body>
</html>
`;
}

/** מדריך אחד בשפה אחת. מחזיר את ה־HTML, הכיוון והפרקים (id + כותרת) */
export function renderGuide({ aud, g, lang, L, css, img }) {
  const t = (k) => UI_TEXT[k][lang] ?? UI_TEXT[k].en;
  const tx = (o) => (o ? inline(o[lang] ?? o.he, L) : "");
  const chapters = g.chapters.map((c) => ({
    id: c.id,
    title: (c.title[lang] ?? c.title.he).replace(/\[\[[^\]]+\]\]/g, ""),
  }));
  const toc = chapters
    .map((c) => `<li><a href="#${c.id}">${esc(c.title)}</a></li>`)
    .join("");
  const sections = g.chapters
    .map((c, i) => {
      const parts = [
        `<section class="ch" id="${c.id}">`,
        `<div class="keep"><h2><span class="num">${i + 1}</span>${tx(c.title)}</h2>`,
        `<p class="lead">${tx(c.lead)}</p></div>`,
      ];
      const pic = img?.(c.img);
      if (pic)
        parts.push(
          `<figure${["punch-gate", "ship-scan", "warehouse", "receive", "meal"].includes(c.img) ? ' class="phone"' : ""}><img src="${pic}" alt="${esc(chapters[i].title)}"></figure>`,
        );
      if (c.steps?.length)
        parts.push(
          `<ol class="steps">${c.steps.map((s) => `<li>${tx(s)}</li>`).join("")}</ol>`,
        );
      if (c.rules?.length)
        parts.push(
          `<div class="box note"><b>${t("rules")}</b><ul>${c.rules.map((r) => `<li>${tx(r)}</li>`).join("")}</ul></div>`,
        );
      if (c.trouble?.length)
        parts.push(
          `<table><thead><tr><th>${t("problem")}</th><th>${t("fix")}</th></tr></thead><tbody>${c.trouble.map(([p, f]) => `<tr><td>${tx(p)}</td><td>${tx(f)}</td></tr>`).join("")}</tbody></table>`,
        );
      parts.push("</section>");
      return parts.join("\n");
    })
    .join("\n");
  const langLinks = g.langs
    .map(
      (l) =>
        `<a href="/guide/${aud}.${l}.html"${l === lang ? ' aria-current="page"' : ""}>${LANG_NAME[l]}</a>`,
    )
    .join("");
  const cover = `<div class="cover"><div class="eyebrow">${t("eyebrow")}</div><h1>${esc(g.name[lang])}</h1><p>${tx(g.hint)}</p>${g.langs.length > 1 ? `<nav class="langs" aria-label="${t("langs")}">${langLinks}</nav>` : ""}</div>`;
  const body = `<div class="wrap">
<nav class="toc" aria-label="${t("toc")}"><h2>${t("toc")}</h2><ol>${toc}</ol></nav>
<main>
${cover}
${sections}
</main>
</div>`;
  return {
    html: page({ lang, title: g.name[lang], css, body, aud }),
    dir: RTL.has(lang) ? "rtl" : "ltr",
    chapters,
  };
}

/** כרטיס תלייה לתחנה: עמוד A4 אחד, אותיות גדולות, חמשת הצעדים + הצעד של התחנה + QR למדריך */
export function renderCard({
  center,
  card,
  steps,
  foot,
  lang,
  L,
  css,
  qr,
  centerName,
}) {
  const tx = (o) => inline(o[lang] ?? o.he, L);
  // אריזה: אין SETUP — הצעד של SETUP יוצא, והצעד המיוחד של התחנה מסביר מה במקומו
  const rest = card.noSetup ? steps.slice(3) : steps.slice(2);
  const all = [...steps.slice(0, 2), card.extra, ...rest];
  const body = `<main class="card" data-center="${esc(center)}">
<style>
.card { padding: 6mm 4mm; }
.card h1 { margin: 0 0 4mm; font-size: 30pt; color: var(--title); }
.card .steps > li { font-size: 17pt; line-height: 1.45; padding-block: 4mm; padding-inline-start: 19mm; }
.card .steps > li::before { width: 11mm; height: 11mm; font-size: 16pt; inset-inline-start: 4mm; top: 4mm; }
.card .foot { display: flex; align-items: center; gap: 8mm; margin-top: 8mm; font-size: 14pt; font-weight: 700; color: var(--title); }
.card .foot svg { width: 34mm; height: 34mm; flex: none; }
@media print { .card .steps > li { break-inside: avoid; } }
</style>
<h1>${esc(centerName)} · GOLD FLOW</h1>
<ol class="steps">${all.map((s) => `<li>${tx(s)}</li>`).join("")}</ol>
<div class="foot">${qr}<span>${tx(foot)}</span></div>
</main>`;
  return page({ lang, title: centerName, css, body, aud: null });
}
