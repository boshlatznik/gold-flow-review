/**
 * הגופן של השלט (Heebo, רישיון OFL — public/fonts): מודרני ונקי, ונראה אותו דבר בכל מחשב וטאבלט.
 * להדפסה השלט מצויר לתמונה — הגופן מוטמע כ־data URL (fontEmbedCSS של html-to-image), בלי לסרוק גיליונות סגנון חיצוניים.
 */
export const SIGN_FONT = "'SignHeebo', Arial, sans-serif";

const FILES = [
  { url: "/fonts/heebo-hebrew-wght-normal.woff2", range: "U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F" },
  { url: "/fonts/heebo-latin-wght-normal.woff2", range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
];

let cached: Promise<string> | null = null;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** ה־CSS של הגופן עם הקבצים מוטמעים, להעברה ל־html-to-image */
export function signFontCss(): Promise<string> {
  cached ??= (async () => {
    const faces = await Promise.all(
      FILES.map(async (f) => {
        const res = await fetch(f.url);
        if (!res.ok) throw new Error("הגופן של השלט לא נטען");
        const data = toBase64(await res.arrayBuffer());
        return `@font-face{font-family:'SignHeebo';font-style:normal;font-weight:100 900;font-display:block;src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${f.range};}`;
      }),
    );
    // שהגופן יהיה טעון גם במסמך, כדי שהמדידות של השלט יתאימו למה שיצויר
    await Promise.all(["400", "700", "900"].map((w) => document.fonts?.load(`${w} 20px SignHeebo`, "אבג ABC 123").catch(() => [])));
    return faces.join("\n");
  })().catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached;
}
