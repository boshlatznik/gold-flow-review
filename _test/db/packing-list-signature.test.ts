/**
 * Packing List (אנגלית), תחתית הדף — בעלים 24.11 (P00005/26):
 * "תיישר את שתי השורות", "תוסיף חתימה של AGENTA" מהחשבונית בחשבשבת (Invoice 10343), והברקוד לחתימה באפליקציה בתחתית הדף כמו בעברית.
 * את ה־JSX אי אפשר לרנדר כאן, אז הבדיקה על המקור ועל קובץ החתימה; נבדק גם בעין, ברינדור של טיוטה ושל תעודה מונפקת.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const sheet = () => readFileSync("src/components/packing-list.tsx", "utf8");
const bottom = () => {
  const s = sheet();
  return s.slice(s.indexOf('aria-label="Signatures"'), s.indexOf("</SheetFrame>"));
};

test("Agenta's signature is a transparent PNG, and the Packing List prints it over the company line", () => {
  const file = "public/brand/signature-en.png";
  assert.ok(existsSync(file), "the signature file is in public/brand");
  const png = readFileSync(file);
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  assert.equal(png[25], 6, "RGBA: the paper around the ink is transparent, so the line shows through");
  // בעלים 24.11: "החתימה מפוקסלת - החלף אותה" — מהסריקה החדה (1024 פיקסלים), לא מהתמונה הקטנה שבתוך ה־PDF (459)
  assert.ok(png.readUInt32BE(16) >= 900, `sharp enough to print: ${png.readUInt32BE(16)} px wide`);
  assert.match(bottom(), /<CompanySignature src=\{p\.signatureEnUrl\} center \/>/);
  assert.match(readFileSync("migrations/0351_plant_profile.sql", "utf8"), /'\/brand\/signature-en\.png'/, "the reference plant's row points at it");
});

test("both signature lines are the same height, each with its name under it", () => {
  const b = bottom();
  // the company line is CompanySignature: a 13 mm box with a bottom border; the recipient gets the same box
  assert.match(readFileSync("src/components/delivery-docs.tsx", "utf8"), /relative h-\[13mm\] border-b-\[0\.25mm\] border-black/);
  // הבעלים 2.12: על תעודה חתומה החתימה בתוך אותה תיבה של 13 מ״מ (rules/note-signed.ts); לא חתומה — התיבה ריקה כמו קודם
  assert.match(b, /<div className="flex h-\[13mm\] items-end justify-center overflow-hidden border-b-\[0\.25mm\] border-black">\s*\{signed \? <SignatureImage src=\{signed\.image\} alt="Signature of Recipient" \/> : null\}\s*<\/div>\s*<p className="mt-\[1mm\] font-bold">Signature of Recipient<\/p>/);
  // the company line is the plant's English name (plant_profile.name_en, migration 0351)
  assert.match(b, /<CompanySignature[^>]*\/>\s*<p className="mt-\[1mm\] font-bold italic">\{p\.nameEn\}<\/p>/);
  assert.doesNotMatch(b, /<span>Signature of Recipient<\/span>/, "the old label beside a short line is gone");
});

test("signatures sit at the bottom of the page on every copy; the QR for signing in the app is there whenever the note has a code", () => {
  const s = sheet();
  assert.match(bottom(), /^aria-label="Signatures"/);
  assert.match(s, /<div className="mt-auto flex items-end justify-between[^"]*" aria-label="Signatures">/);
  assert.match(bottom(), /\{qrCode \? <NoteQr code=\{qrCode\} caption="Scan to sign" \/> : null\}/);
  // the code is made at issue (issueDelivery), and a cancelled note has none: as on the Hebrew note (SignedBottom)
  assert.match(s, /const qrCode = cancelled \? "" : doc\.signCode;/);
  assert.match(readFileSync("src/components/delivery-docs.tsx", "utf8"), /<SignedBottom code=\{cancelled \? "" : doc\.signCode\}>/);
});

test("a ship-to address keeps its lines (up to 6), without empty lines or doubled spaces", async () => {
  const { addressOneLine, cleanAddress } = await import("@/lib/mes/rules/delivery-pack");
  const typed = "CUSTOMER TEXTILE SHAMAL EL-SAEED\r\n Insustrial Zone  New El Menia \n\n EGYPT\n";
  assert.equal(cleanAddress(typed), "CUSTOMER TEXTILE SHAMAL EL-SAEED\nInsustrial Zone New El Menia\nEGYPT");
  assert.equal(cleanAddress("a\nb\nc\nd\ne\nf\ng"), "a\nb\nc\nd\ne\nf");
  assert.equal(cleanAddress("x".repeat(300)).length, 200);
  assert.equal(cleanAddress(undefined), "");
  assert.equal(addressOneLine(cleanAddress(typed)), "CUSTOMER TEXTILE SHAMAL EL-SAEED, Insustrial Zone New El Menia, EGYPT");
});

test("the address field has several lines, and the print breaks it inside its own column", () => {
  assert.match(readFileSync("src/components/delivery-details.tsx", "utf8"), /<SuggestInput value=\{value\.address\} options=\{addresses\} onChange=\{\(address\) => onChange\(\{ address \}\)\} rows=\{3\} \/>/);
  const ui = readFileSync("src/components/mes-ui.tsx", "utf8");
  assert.match(ui, /<textarea\s+\{\.\.\.box\}\s+rows=\{rows\}/);
  // Enter makes a new line; it picks a suggestion only after the arrows reached it
  assert.match(ui, /e\.key === "Enter" && shown\[active\] && \(!multi \|\| arrowed\)/);
  // saved with its lines, on create and on edit
  assert.equal(readFileSync("src/lib/mes/api/delivery.ts", "utf8").match(/shipAddress: cleanAddress\(o\.shipAddress\)/g)?.length, 2);
  const s = sheet();
  assert.match(s, /\(doc\.shipAddress \?\? ""\)\.split\("\\n"\)/, "Packing List: one <p> per address line");
  assert.match(s, /grid-cols-\[minmax\(0,1fr\)_minmax\(0,1fr\)_minmax\(0,0\.9fr\)\]/, "columns never grow past their share");
  assert.equal(s.match(/<section className="min-w-0 \[overflow-wrap:anywhere\]">/g)?.length, 2, "To and Ship To break long words");
  const he = readFileSync("src/components/delivery-docs.tsx", "utf8");
  assert.match(he, /addressOneLine\(address\)/, "Hebrew 'פרטי אספקה' line: the lines joined by commas");
  assert.match(readFileSync("src/lib/mes/google-route.server.ts", "utf8"), /encodeURIComponent\(addressOneLine\(address\)\)/, "Google gets one line");
});

test("every consumer that shows or sends the address as one line gets it joined by commas, never a raw \\n (CTO #m8cwth)", () => {
  const uses: [string, RegExp, number][] = [
    ["src/lib/mes/api/delivery.ts", /addressOneLine\(doc\.ship_address/g, 3], // Hashavshevet: row 74 (Ship To) and the address of every line
    ["src/lib/mes/driver-app.server.ts", /addressOneLine\((doc|n)\.ship_address\)/g, 3], // driver app
    ["src/lib/mes/deliveries.server.ts", /addressOneLine\(n\.ship_address\)/g, 2], // deliveries module and the logistics bot
    ["src/lib/mes/truck-plan.server.ts", /addressOneLine\(n\.ship_address\)/g, 1], // truck plan
    ["src/lib/mes/api/truck-plan.ts", /addressOneLine\(n\.ship_address\)/g, 1],
    ["src/lib/mes/api/sign-many.ts", /addressOneLine\(d\.ship_address\)/g, 1], // signing page
    ["src/lib/mes/api/supplier-notes.ts", /addressOneLine\(doc\.ship_address\)/g, 1],
    ["src/lib/mes/api/stop-confirm.ts", /addressOneLine\(d\.ship_address\)/g, 1], // delivery confirmation to the customer
    ["src/routes/_app/ship.tsx", /addressOneLine\(desk\.shipAddress\)/g, 1],
  ];
  for (const [file, re, n] of uses) assert.equal(readFileSync(file, "utf8").match(re)?.length ?? 0, n, file);
});
