# C.O.C: תעודת התאמה ומפרט מוצר (owner 25.10.2026)

## Simplified format (owner 26.10.2026) — this is the current one

The owner: "אני רוצה לפשט אותו, צריך תיאור חומר גלם כללי, ותיאור האריזה, לא להיכנס עמוק לתוך המפרטים, משקל האריזה הכללי גם חשוב", then on the hand-made file: "הפורמט שבנית עם החתימה מצוין - תיישם אותו באתר".

**Reference:** `C:\Users\owner\Documents\netiv-test\תעודת-התאמה-COC-DOT167203-מפושט-חתום-2026-10-26.html` (+ `.pdf`). It replaces the page structure below (the 25.10 one with the die-line, the 12 board-property tiles and the full FSC table).

| # | Block | Content |
|---|---|---|
| — | Letterhead, title "תעודת התאמה / Certificate of Conformance", date · edition · reference | as before |
| — | ID strip | customer · project / item · die (+ maker) · customer PO · job · delivery note (the quantity moved to packing) |
| 1 | המוצר | closed-box view + type, L×W×H, unit weight, "ייצור" = the job's route in words (הדפסה, הצמדה לגל, חיתוך בשטאנץ לפי DOT…, הדבקה) |
| 2 | חומר הגלם | cross-section + layer · material in general words (order's material + gsm; "קרטון גלי חום, גל E (ח״צ)") · maker / supplier; one FSC line: the maker's licence(s) and valid-until, "האישור שייך ליצרן הקרטון. תעודות ומפרטי הספקים זמינים לפי בקשה." |
| 3 | אריזה ומשלוח | tiles: quantity · per carton · cartons · pallets · **total (gross) weight** in the gold box, with the product's own weight (qty × unit weight) under it; one packing line from the facts (glued, cartons of N, pallets, "על כל קרטון: מק״ט, כמות ומספר פקע" when container labels were printed) + the item's packing note |
| — | Declaration | "…יוצר מחומר הגלם המפורט בסעיף 2, לפי שרטוט קו הסכין … ובהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח." |
| — | Signature row | אישור איכות · שם / תפקיד / תאריך (+ time when issued) / חתימה וחותמת: the signer's image and the plant stamp in one cell; no image → "אושר דיגיטלית ע״י …" |

Packing source: what was saved for this shipment (`coc_facts` kind `pack`, key `<delivery>|<job>`, migration 0124) → else the delivery note's own pallets / cartons / per carton / weight when the note has one line → else per carton from the job's container labels (or pack traits), cartons = qty ÷ per carton, weight = cartons × the item's carton kg (`pack_weights`). No total weight → the screen asks for it ("אריזה ומשקל כולל"). Rules 1–4 below still hold.

The rest of this file is the 25.10 version, kept for the reasoning (asks, FSC wording, signatures, storage).

The owner had the special-requests session design a new COC for one real job (die DOT167203) and approved it: "בצעת מצויין - זה הבסיס לביצוע ה COC". It replaces the current `CocEditor` sheet in `src/components/delivery-docs.tsx` ("ה COC באתר אינו מושלם").

**Reference (pixel target):** `C:\Users\owner\Documents\netiv-test\תעודת-התאמה-COC-DOT167203-2026-10-25.html` and `.pdf`. The HTML is self-contained; read its CSS and SVG. The source files it was built from are in `C:\Users\owner\Downloads\`: `image2023-09-06-151538.pdf` (Oman Laser die drawing + the E-flute supplier's compliance cert, page 2 upside down), `StarBlanc-bymagai.pdf` (board spec) and the two `FSC-C00*_search-record.pdf`. They are customer/supplier files, so keep them out of git (copy them to a gitignored fixtures folder for tests).

## Owner's rules

1. **The format is the reference.** One A4 page, in Hebrew, with the site's letterhead and footer.
2. **Signatures are built in.** There are no blank signature lines on an issued COC (see "Signatures").
3. **Missing info means the section isn't there.** A field without data is not shown: no empty line, no "—", no placeholder. A section whose fields are all missing is not shown, and its number goes too (the sections are renumbered). The reference has fill-in lines only because it was made by hand without system data.
4. **Ask and upload when needed.** The system may ask who the manufacturer is (the board mill and the corrugated supplier), and the user can upload documents (material spec, supplier COC, FSC record) to fill the material sections.

## Page structure (top to bottom)

| # | Block | Content | Source in GOLD FLOW |
|---|---|---|---|
| — | Letterhead | logo `letter-mark.jpg`, "אות הזהב תעשיות אריזות ודפוס בע״מ" (registered name: תעשיות), address, "Gold Letter Packaging Ind Ltd", gold rule | constants (`LETTERHEAD`) |
| — | Title | "תעודת התאמה ומפרט מוצר" / "Certificate of Conformance & Product Specification", box: date · edition · reference, tag C.O.C | issue date; edition = how many times this COC was reissued; reference = die/item |
| — | ID strip (2×3) | customer · customer project / item code · die (number · maker · date) · customer PO · job (פקע) · qty supplied · delivery note | delivery line (`cocFromLine`), order spec, `dies` store |
| 1 | Product | flat unit die-line (cut red `#c0392b`, crease blue dashed `#2b6cb0`, as `DIE_CSS`) with L / W / H and blank dims + a small closed-box view + data: type, L×W×H, blank, ups per sheet + sheet, knife metres (cut / crease), unit weight | layout `payload.layout` / GOLD-NEST drawing; job spec sizes; die maker's PDF if uploaded; unit weight (new field, see below) |
| 2 | Material build-up | cross-section (printed board / glue / flute / liner — only the layers that exist) + a table per layer: layer · material · maker / supplier · reference document | job spec (paper, gsm, mount / flute trait); suppliers; uploaded documents |
| 3 | Printed-board properties | tiles: value + unit + test method (basis weight, caliper, stiffness MD/CD, moisture, internal bond, brightness, gloss, smoothness, PPS, Cobb, surface strength / folding) | the mill's spec sheet (uploaded, read by AI), column of the job's gsm |
| 4 | FSC of the material maker | organisation · licence · certificate · standard · "בתוקף עד …" + "נבדק במאגר FSC ב־<date>. התעודות שייכות ליצרן הקרטון." | supplier card (new fields) or an uploaded FSC search record |
| — | Declaration | "אנו מאשרים כי המוצר … יוצר מהחומרים המפורטים בסעיפים …, לפי שרטוט קו הסכין … ובהתאם למפרטי הספקים ולמפרט הלקוח, ונבדק לפני המשלוח." (section numbers and die follow what is shown) | — |
| — | Signatures | built in, see below | — |
| — | Footer | phone · office@ · ח.פ. 51-900003-8 · "מסמך ממוחשב · הופק ע״י GOLD FLOW" | `SheetFooter` |

**FSC wording:** never claim the product itself is FSC certified. The certificates are the material maker's; the plant would need its own CoC certificate to claim it.

**Calculated values are marked.** For example, "≈270 גר׳/מ״ר, מחושב" from the sheet weight ÷ sheet area.

## Signatures (built in)

- **Quality approval:** the user who issues the COC (allowed roles: admin / production / owner). Their name and role come from the staff card, plus the date and time of issue.
- **Signature image:** each staff member can upload a signature image once, on their staff card. With no image: "אושר דיגיטלית ע״י <name> · <role> · <date time>".
- **Company stamp:** one image of the plant's stamp, set by the owner (the existing `CompanySignature` slot, `/brand/signature.png`, which is missing today). With no stamp, the block shows only the signer.
- An issued COC is stored: who, when, edition, and the data as printed. A reissue raises the edition and does not overwrite the old one.

## Ask / upload flow

- Opened from a delivery-note line, as today, so the customer, PO, quantity and note are known. Later, from the job card too.
- Before showing the page, the screen lists what each section still lacks, with an action next to each:
  - **Board maker / corrugated supplier:** "מי היצרן?", picked from the suppliers (partners list, supplier role) or typed.
  - **Material documents:** upload a spec sheet, a supplier COC or an FSC search record (PDF / image). The documents are read like order files (AI) and their values filled in.
  - **Unit weight:** a typed field.
  - **Die drawing:** taken from the layout, or an uploaded die-maker PDF.
- Whatever is read and confirmed is saved where it belongs, so the next COC for the same item / supplier needs no questions:
  - the board spec per supplier + grade + gsm;
  - FSC per supplier (licence, certificate, valid until, checked on);
  - the unit weight per item.
- A section the user leaves empty is simply not printed (rule 3).

## Tests

- One page in print (Edge PDF = 1 page) for the reference data and for a minimal COC (no material docs). A minimal COC shows letterhead, ID strip, product, declaration and signatures only, with the sections renumbered.
- No placeholder or empty line in an issued COC. Registered name "תעשיות", email office@ only.
- FSC section only with data, and it carries the "belongs to the material maker" line.
- Signature block: signer name / role / time always; the signature image and the stamp only when they exist.

## Implementation (25.10.2026)

| Part | Where |
|---|---|
| Rules (what is shown, numbering, declaration, asks, FSC record parser, die maker, calculated gsm, blank from the GOLD-NEST unit SVG) | `src/lib/mes/rules/coc.ts` |
| The page (reference CSS / SVG: die-line with blank arrows, closed box, cross-section, tiles, FSC table, built-in signature) | `src/components/coc-sheet.tsx` |
| The screen (asks with an action each, upload → confirm → save, preview, issue + print, earlier editions) | `src/components/coc-panel.tsx`, opened from `/ship/$id` after printing the note ("בלי הדפסה" too) |
| Server (draft, save answers, read a document, issue with edition, reprint, signature, stamp) | `src/lib/mes/api/coc.ts` |
| Reading documents | `src/lib/mes/coc-read.server.ts`: an FSC search record is read from the PDF text without AI; a spec sheet / supplier COC goes to the same `aiFetch` as order files (text layer, or page images for scans); a die drawing = the first page image of a scanned PDF, or an image |
| Storage | migration `0123_coc.sql`: `coc_facts` (kind `item` per item code, `spec` per maker + material + gsm, `fsc` per maker), `coc_issued` (who, when, edition, data as printed), `members.signature_image`, `plants.stamp_image` |
| Signature / stamp | ניהול → עובדים ומנהלים: "חתימה" on a manager's card; "חותמת המפעל" (owner) |
| Tests | `_test/db/coc.test.ts` (rules, no placeholders, FSC from the fixture PDFs, reading, signatures, the ask → save → no-ask flow, editions, rights); `_test/e2e/coc.test.mjs` (reference + minimal: one A4 page, no overflow). Fixture PDFs: `_test/fixtures/coc/` (gitignored, copied from Downloads) |

Where the data comes from: customer / PO / job / qty / note from the delivery line; die number from the job's die trait (else the spec's tool number or the item's DOT), its maker from the number (digits = עומן לייזר, letter + 4 digits = מבלט) and its date from the die store (arrived); sizes from the order spec, else the layout's generator sizes; the drawing, ups, sheet and knife metres from the quote's layout (the quote the order came from, else the newest quote of the item with a layout); the liner from the mount trait (+ flute from the quote); the board maker defaults to the spec's supplier.
