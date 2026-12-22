// C.O.C בדפדפן אמיתי (docs/coc.md): מתעודת משלוח → "בלי הדפסה" → ה־C.O.C של השורה, בפורמט המפושט שהבעלים אישר (26.10):
// המוצר · חומר הגלם (עם שורת FSC) · אריזה ומשלוח (עם המשקל הכולל). הדף המלא ו־C.O.C מינימלי — כל אחד עמוד A4 אחד
// בהדפסה, בלי גלישה, בלי קו ריק / "—", והסעיפים ממוספרים לפי מה שיש. הנפקה רושמת מהדורה, חתימה + חותמת רק כשיש.
// node --test _test/e2e/coc.test.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
const COC = "/src/lib/mes/api/coc.ts";
let app;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל בדיקות C.O.C" });
});
after(async () => {
  await app?.close();
});

const PROPS = [
  ["משקל בסיס", "205±6", "g/m²", "ISO 536"],
  ["עובי", "310±10", "µm", "ISO 534"],
  ["קשיחות MD", "6.93", "mN·m", "ISO 2493 · Taber 15°"],
  ["קשיחות CD", "3.30", "mN·m", "ISO 2493 · Taber 15°"],
  ["לחות", "6.5±1.0", "%", "ISO 287"],
  ["חוזק פנימי", "≥100", "J/m²", "TAPPI T833"],
  ["בהירות D65 (טבעי / גבוה)", "80±3 / 90±3", "%", "ISO 2470"],
  ["ברק · צד מודפס", "≥40", "", "ISO 8254"],
  ["חלקות · צד מודפס", "≥100", "s", "ISO 5627"],
  ["חספוס PPS", "≤1.50", "µm", "ISO 8791-4"],
  ["Cobb 60s (מודפס / גב)", "≤45 / ≤60", "g/m²", "ISO 535"],
  ["חוזק פני שטח · קיפול", "≥1.20 · ≥15", "m/s", "ISO 3783 · ISO 5626"],
].map(([label, value, unit, method]) => ({ label, value, unit, method }));

/** קו סכין של יחידה כמו של GOLD-NEST (viewBox = התיבה + 4%): 531 × 306 */
function dieSvg() {
  const pad = 531 * 0.04;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${531 + 2 * pad} ${306 + 2 * pad}"><path d="M0 0H531V306H0Z" fill="#c33" fill-opacity="0.15"/><path d="M0 0H531V306H0Z" class="r-cut"/><path d="M83 0V169M448 0V169M83 37H448M83 132H448" class="r-crease"/></svg>`;
}

/** תעודת משלוח מונפקת לפקע של ההדגמה, ומספר השורה */
async function issuedNote(jobNo, qty) {
  const [ord] = await app.sql`select id from orders where job_no = ${jobNo} order by created_at desc limit 1`;
  const doc = await app.call(API, "createDelivery", { lines: [{ orderId: ord.id, qty }] });
  await app.call(API, "issueDelivery", doc.id);
  return { id: doc.id, orderId: ord.id };
}

/** פותח את ה־C.O.C של התעודה דרך המסך (הדפסה → בלי הדפסה) */
async function openCoc(page, id) {
  await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הדפסה", exact: true }).click();
  await page.getByRole("button", { name: "בלי הדפסה" }).click();
  await page.locator("section[aria-label^='C.O.C'] .coc-sheet").first().waitFor({ timeout: 30_000 });
}

/** מה שהדף מראה: הסעיפים, גלישה, טקסט */
async function sheetFacts(page, root) {
  return root.locator(".coc-sheet").first().evaluate((sheet) => ({
    sections: [...sheet.querySelectorAll("h2")].map((h) => h.textContent.replace(/\s+/g, " ").trim()),
    overflow: sheet.scrollHeight - sheet.clientHeight,
    footerBottom: sheet.querySelector(".foot").getBoundingClientRect().bottom - sheet.getBoundingClientRect().bottom,
    text: sheet.innerText,
    editable: sheet.querySelectorAll("[contenteditable], input, textarea").length,
    images: [...sheet.querySelectorAll(".sign img")].map((i) => i.alt),
    signLines: [...sheet.querySelectorAll(".sign .line")].map((l) => l.textContent.trim()),
    total: sheet.querySelector(".pack .total")?.innerText.replace(/\s+/g, " ").trim() ?? "",
    digital: sheet.querySelector(".sign .digital")?.textContent ?? "",
    // מספרים בשורה עברית: כל רצף LTR מצויר משמאל לימין (התו הראשון משמאל לאחרון) — "1015 × 715" לא מתהפך
    reversed: [...sheet.querySelectorAll("bdi")]
      .filter((b) => b.textContent.trim().length > 1 && b.firstChild?.nodeType === 3)
      .filter((b) => {
        const t = b.firstChild;
        const at = (i) => {
          const r = document.createRange();
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          return r.getBoundingClientRect().left;
        };
        return at(0) > at(t.length - 1);
      })
      .map((b) => b.textContent),
  }));
}

/** מנפיקים ומדפיסים (window.print מוחלף — לא נפתח חלון), ואז PDF של מצב ההדפסה */
async function issueAndPdf(page, line) {
  await page.evaluate(() => {
    window.print = () => {};
  });
  await line.getByRole("button", { name: /הנפקה/ }).click();
  await page.waitForFunction(() => document.querySelectorAll(".coc-print .coc-sheet").length === 1 && document.body.dataset.print === "coc", null, { timeout: 30_000 });
  await page.emulateMedia({ media: "print" });
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
  const printed = await page.locator(".coc-print .coc-sheet").evaluate((s) => ({ overflow: s.scrollHeight - s.clientHeight, text: s.innerText }));
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => {
    document.body.dataset.print = "";
  });
  return { pages: (pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length, a4: /\/MediaBox \[0 0 59[45]\.\d+ 84[12]\.\d+\]/.test(pdf), ...printed };
}

test("C.O.C in the approved simplified format (DOT167203: product, raw material with the FSC line, packing with the total weight): one A4 page in print, nothing overflows, sections 1–3, built-in signature (name, role, time) with the signature image and the stamp", async () => {
  const { page, sql } = app;
  const note = await issuedNote("241101", 100);
  const spec = { material: "StarBlanc", gsm: "205", supplier: "", lengthMm: "364.84", widthMm: "97.22", heightMm: "37", productKind: "קופסת משלוח", sheetW: "1015", sheetL: "715" };
  await sql`update orders set spec = ${JSON.stringify(spec)}, per_sheet = 4, center_traits = ${JSON.stringify({ die: { dot: "DOT167203" }, mount: { type: 'ח"צ חום' }, glue: { glue: "כן" } })} where id = ${note.orderId}`;
  const [{ plant_id: plantId, item_code: item }] = await sql`select plant_id, item_code from orders where id = ${note.orderId}`;
  const layout = { version: "estimate", at: "", by: "", from: "generator", settings: { genStyle: "mailer", genParams: { L: 364.84, W: 97.22, D: 37 } }, ups: 4, metrics: { ups: 4, sheetW: 1015, sheetH: 715, cutM: 8.13, creaseM: 9.34 }, files: { die: dieSvg() } };
  await sql`insert into quotes (id, plant_id, quote_no, customer, item_code, payload, order_id) values (${crypto.randomUUID()}, ${plantId}, ${`Q-${Date.now()}`}, '', ${item}, ${JSON.stringify({ layout })}, ${note.orderId})`;
  const [line] = await sql`select job_no from delivery_lines where delivery_id = ${note.id}`;
  const at = { deliveryId: note.id, jobNo: line.job_no };
  await app.call(COC, "saveCocFacts", { ...at, item: { boardMaker: "IP Sun", boardMakerNote: "Shandong, סין", linerMaker: "אריזות שדרות בע״מ", linerMakerNote: "ייצור קרטון גלי", linerMaterial: "ח״צ חום, גל E", linerCode: "9ZSDH00017", linerSheetW: 715, linerSheetL: 1015, linerSheetKg: 0.1963, linerGlue: "לבן 99431", linerRef: "תעודת התאמה 07.10.2026", linerRefNote: "ת.מ. SH267004047 · הזמנה 14327", unitWeightG: 65 } });
  await app.call(COC, "saveCocFacts", { ...at, spec: { grade: "StarBlanc Ivory Board · High Bulk", revision: "07.2025", makerNote: "Shandong, סין", props: PROPS } });
  await app.call(COC, "saveCocFacts", {
    ...at,
    fsc: {
      rows: [
        { org: "Shandong International Paper & Sun Coated Paperboard Co., Ltd", licence: "FSC-C008391", cert: "SGSHK-COC-006574", standard: "FSC-STD-40-004 V3-1", validUntil: "2029-08-12" },
        { org: "International Paper & Sun Cartonboard Co., Ltd.", licence: "FSC-C007031", cert: "SGSHK-COC-004640", standard: "FSC-STD-40-004 V3-1", validUntil: "2028-05-13" },
      ],
      checkedOn: "2026-10-25",
      address: "No.66 Xiguan Street, Yanzhou, Jining, Shandong, China",
    },
  });
  await app.call(COC, "saveCocFacts", { ...at, pack: { perCarton: 25, cartons: 4, pallets: 1, grossKg: 8.5 }, item: { packNote: "קרטונים סגורים בסרט." } });
  // חתימה וחותמת (PNG קטן)
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const [{ user_id: me }] = await sql`select user_id from members where plant_id = ${plantId} limit 1`;
  await app.call(COC, "setMemberSignature", { userId: me, image: png });
  await app.call(COC, "setPlantStamp", png);

  await openCoc(page, note.id);
  const lineBox = page.locator("section[aria-label^='C.O.C']").first();
  assert.match(await lineBox.innerText(), /כל הנתונים לתעודה קיימים/, "nothing left to ask");
  const shown = await sheetFacts(page, lineBox);
  assert.deepEqual(shown.sections, ["1המוצר Product", "2חומר הגלם Raw material", "3אריזה ומשלוח Packing"]);
  assert.ok(shown.overflow <= 0, `nothing overflows the A4 page (${shown.overflow}px)`);
  assert.ok(shown.footerBottom <= 0.5, "the footer stays on the page");
  assert.equal(shown.editable, 0, "no fill-in fields");
  assert.deepEqual(shown.reversed, [], "numbers read left to right inside Hebrew lines");
  assert.match(shown.text, /האישור שייך ליצרן הקרטון/);
  assert.match(shown.text, /FSC-C008391, FSC-C007031, בתוקף עד 12\.08\.2029/);
  assert.match(shown.text, /מחומר הגלם המפורט בסעיף 2, לפי שרטוט קו הסכין\s*DOT167203 ובהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח/);
  assert.match(shown.text, /קרטון גלי חום, גל E/, "the raw material in general words");
  assert.doesNotMatch(shown.text, /ISO 536|SGSHK|9ZSDH00017|≈270/, "no deep spec details");
  assert.equal(shown.total, "משקל כולל (ברוטו) 8.5 ק״ג משקל המוצר: 6.5 ק״ג (100 × 65 גר׳)");
  assert.match(shown.text, /היחידות מודבקות, ארוזות ב־4 קרטונים של 25 יח׳, על 1 משטח\. קרטונים סגורים בסרט\./);
  assert.match(shown.text, /אות הזהב תעשיות אריזות ודפוס בע״מ/);
  assert.doesNotMatch(shown.text, /zahav@/);
  assert.equal(shown.signLines[1], "בעלים");
  assert.match(shown.signLines[2], /^\d{2}\/\d{2}\/\d{4}$/, "the draft shows the date; the issued one adds the time");
  assert.deepEqual(shown.images, [`חתימה · ${shown.signLines[0]}`, "חותמת המפעל"]);

  const printed = await issueAndPdf(page, lineBox);
  assert.equal(printed.pages, 1, "one page in print");
  assert.ok(printed.a4, "A4 portrait");
  assert.ok(printed.overflow <= 0, `the printed page does not overflow (${printed.overflow}px)`);
  assert.match(printed.text, /מהדורה\s*1/);
  assert.match(printed.text, /\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/, "the issue time is printed with the signer");
  const [row] = await sql`select edition, issued_by_name from coc_issued where delivery_id = ${note.id}`;
  assert.equal(Number(row.edition), 1);
  await lineBox.getByRole("list", { name: "מהדורות שהונפקו" }).getByText("מהדורה 1").waitFor();
});

test("minimal C.O.C (no material, no die, no packing, no signature image or stamp): letterhead, ID strip, product, the quantity, declaration and signature — one page, no empty line, the digital approval line instead of a signature", async () => {
  const { page, sql } = app;
  await sql`update plants set stamp_image = ''`;
  await sql`update members set signature_image = ''`;
  const note = await issuedNote("241107", 10);
  await sql`update orders set spec = ${JSON.stringify({ lengthMm: "220", widthMm: "160", heightMm: "80" })}, center_traits = '{}' where id = ${note.orderId}`;
  await openCoc(page, note.id);
  const lineBox = page.locator("section[aria-label^='C.O.C']").first();
  const shown = await sheetFacts(page, lineBox);
  assert.deepEqual(shown.sections, ["1המוצר Product", "2אריזה ומשלוח Packing"]);
  assert.equal(shown.total, "", "no total weight box without a weight");
  assert.equal(shown.images.length, 0, "no signature image, no stamp");
  assert.match(shown.digital, /^אושר דיגיטלית ע״י .+ · בעלים · \d{2}\/\d{2}\/\d{4}$/);
  assert.doesNotMatch(shown.text, /^\s*—\s*$|: —|_{3,}/m, "no placeholder");
  assert.doesNotMatch(shown.text, /מבלט \(קו סכין\)|הזמנת לקוח\n\s*\n/, "no die row without a die");
  assert.match(shown.text, /יוצר בהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח/);
  const printed = await issueAndPdf(page, lineBox);
  assert.equal(printed.pages, 1, "one page in print");
  assert.match(printed.text, /אושר דיגיטלית ע״י .+ · בעלים · \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/, "issued: with the time");
});
