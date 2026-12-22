// האינדקס המילולי של בקשת חומר עזר (בעלים 3.11: "ליצור אינדקס שיעזור לך בחיפוש מהיר", "להשתמש פחות ופחות ב AI"). שמות הפריטים אמיתיים, בלי שמות לקוחות.
// הפרוטוקול: docs/gold-app/material-lookup-protocol.md. כל טעות של האיתור שאדם תיקן נכנסת ל־CASES, נכשלת, ורק אז מתקנים כלל. מה שכאן נפתר בלי AI, ולא יורד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchText, readSpec, specKey } from "@/lib/mes/rules/material-spec";
import type { PurchasedItem } from "@/lib/mes/rules/material-match";

const LIST: [string, string, string][] = [
  ["HTS258", 'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: ארוך', "2026-08-26"],
  ["HTS263", 'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: קצר', "2026-07-21"],
  ["HTS248", 'ח"צ איפלוט חום - במידה: 41.5x81.5 - כיוון: גל ארוך', "2026-10-29"],
  ["HTS349", "לוח ביפלוט חום חום - במידה: 660x480 - כיוון: ארוך", "2026-10-28"],
  ["HTS222", 'ח"צ איפלוט חום - במידה: 71.5x84.5 - כיוון: ארוך', "2026-10-15"],
  ["HTS213", 'ח"צ איפלוט חום - במידה: 71.5x84.5 - כיוון: קצר', "2026-08-02"],
  ["HTS293", 'ח"צ איפלוט חום - במידה: 101.5x59.5 - כיוון: ארוך', "2026-10-05"],
  ["HTS291", 'ח"צ איפלוט חום - במידה: 59.5x101.5 - כיוון: ארוך', "2026-08-23"],
  ["HTS294", 'ח"צ איפלוט חום - במידה:  61.5x101.5 - כיוון: קצר', "2026-07-26"],
  ["HTS344", 'ח"צ איפלוט לבן - במידה: 71.5x71.5 - כיוון: ארוך', "2026-10-26"],
  ["HTS030", 'ח"צ איפלוט לבן - במידה: 71.5x101.5 - כיוון: קצר', "2026-10-06"],
  ["HTS283", 'ח"צ B ביפלוט לבן - במידה: 71.5x101.5 - כיוון: קצר', "2026-07-15"],
  ["HTS142", 'ח"צ איפלוט חום - במידה: 71.5x101.5 - כיוון: קצר', "2026-10-21"],
  ["HTS217", 'ח"צ איפלוט חום - במידה: 71.5x101.5 - כיוון: קצר', "2026-10-05"],
  ["HTS346", "לוח איפלוט לבן EF 920x540 - כיוון קצר", "2026-09-16"],
  ["RSC1805", "קרטון חום/חום ממוחזר 350 גר' 72x102 - כיוון קצר", "2026-11-02"],
  ["RSC1057", "קרטון B מאסטר 510*360*270H חום 458 גר' חום C\\F - עם לוגו", "2026-10-12"],
  ["RSC1075", "קרטון B מאסטר 510*360*270H חום 458 גר' חום C\\F - בלי לוגו", "2026-10-12"],
  ["MIT429", 'EUKALIN 4197 DD 240 130196 - גלון 31 ק"ג', "2026-11-03"],
  ["MIT1397", 'EUKALIN 4514 extra 130196 - גלון 31 ק"ג', "2026-09-17"],
  ["MIT1398", "988722212000 דבק למינטור 727", "2026-10-05"],
  ["MIT116", "TMB331-710K למינ. 710 ממ מט 2000מ", "2026-07-09"],
  ["MIT206", "TMB329-710K למינ. 710 ממ מבריק 2000מ", "2026-07-15"],
  ["MIT1346", "BPTM025S0710 פוליפרופילן מט טרמי ללמינציה 25 מק` 2000 מ' 710X ממ`", "2026-09-02"],
  ["MIT1406", 'STIG220S1280R הטבעה T7-220 זהב 1280 מ"מ', "2026-10-21"],
  ["MIT1425", 'STRH1000S1280C סטמפינג פויל RH 1000 כסף מטאלי 1280 מ"מ ID=3', "2026-10-13"],
  ["MIT921", "G-Tape (A-Type) 100 pcs x 70 cm A-0725", "2026-10-21"],
  ["MIT1385", "G-Tape (A-Type) 50 pcs x 70 cm W-0725", "2026-10-21"],
  ["MIT919", "DPBV9014 וולקן זניט 1060x860x1.96", "2026-06-23"],
  ["MIT1288", "06DPBV9014 וולקן זניט 1.96*860*1060", "2026-08-20"],
  ["MIT1007", "HG-30 צבע PVC כחול 30 1.000KG", "2026-10-19"],
  ["MIT1006", "HG-21 צבע PVC אדום 21 1.250KG", "2026-10-19"],
  ["MIT976", "ידית פלסטיק לבנה", "2026-08-17"],
  ["MIT106", 'סמרטוטי טריקו א י כ ו ת י - שק 10 ק"ג', "2026-08-31"],
  ["PALLET1", "משטחי 100x120 רגילים", "2026-11-02"],
  ["הקמה", "52361 חצי מגש LOCK בייקרי", "2026-10-26"],
];
const ITEMS: PurchasedItem[] = LIST.map(([itemKey, itemName, date]) => ({ itemKey, itemName, date, alterNum: "", orders: 1, details: "", docId: 1, number: 14000, due: null, accountKey: "1", accountName: "ספק גלי", qty: 1, price: 1, currency: 'ש"ח' }));
ITEMS.push(
  { ...ITEMS[0]!, itemKey: "MIT974", itemName: "UV SCREEN GLOSS 13112-LS/13103 66032", alterNum: "UV" },
  { ...ITEMS[0]!, itemKey: "6744", itemName: "מחיצה חום 20 סופגניות - שטאנץ: 42636-1005", alterNum: "" },
  { ...ITEMS[0]!, itemKey: "הדבקה", itemName: "קופסא + חלון לבן", alterNum: "" },
  { ...ITEMS[0]!, itemKey: "MIT1500", itemName: "ראקל שחור 40 מ", alterNum: "98135004" },
);
// מהסבב העיוור הראשון (3.11): הפריטים שבלעדיהם הניסוחים למטה לא נבדקים
const MORE: [string, string, string?][] = [
  ["HTS319", 'ח"צ איפלוט לבן - במידה: 61.5x101.5 - כיוון: קצר'],
  ["HTS259", 'ח"צ איפלוט חום - במידה: 82.5x67.5 - כיוון: ארוך'],
  ["HTS288", 'ח"צ איפלוט לבן - במידה: 71.5x71.5 - כיוון: קצר'],
  ["HTS270", 'ח"צ איפלוט חום - במידה: 71.5x89.5 - כיוון: ארוך'],
  ["HTS235", 'ח"צ איפלוט חום - במידה: 71.5x89.5 - כיוון: קצר'],
  ["MIT1399", "PP BTTP030S0695 סופט טאץ' PRESTIGE מט טרמי ללמינציה 30 מק' 695 מ\"מ"],
  ["MIT1405", "TMD345-480K למינ. 480 מגע רך 1000מ"],
  ["MIT1409", "BPTM025S0715 פוליפרופילן מט טרמי ללמינציה 25 מק` 2000 מ' 715X ממ`"],
  ["MIT129", '06TMB331-560K למינציה חמה מט 560 מ"מ 2000Xמטר'],
  ["MIT084", "TMB329-690K למינ. 690 ממ מבריק 2000מ"],
  ["MIT1430", "06TMB329-670K למינציה חמה מבריקה 670 ממ מבריק 2000מ", "גטר גרופ בע\"מ"],
  ["MIT1039", "RI-670 פוליאסטר כסף מבריק 70x100"],
  ["MIT1412", "710x2000 POLYNEX MATT HQ 807102001"],
  ["MIT530", "DIA27 DIAMOND PROCESS MAGENTA-1K 90910597"],
  ["MIT533", "DIA46:DIAMOND PROCESS BLACK-1K 90910657"],
  ["MIT1340", "IRO PINK POPCORN-3 292003"],
  ["MIT1417", "TERRAWET Matt Coating G 9/42 matt - 125Kg drum ACT118"],
  ["MIT1341", "TERRAWET Matt Coating G 9/72 matt FoodSafe-040 - 125Kg ACT058"],
  ["MIT1404", "Matrix sharpener"],
  ["MIT947", "DPJ4285 בלוטקס 500x1.07 מטר"],
  ["RSC1808", 'קרטון TA אורך 60 רוחב 50 גובה 52 ס"מ'],
  ["RSC1065", "C/F חום 404 גר' H190*330*510 - מאסטר מס' 3X - בלי לוגו"],
  ["MIT1226", "1C309-01 ציפוי גליל WESTLAND קוטר 75 ממ אורך 1065 ממ"],
  ["MIT1227", "1C309-01 ציפוי גליל WESTLAND קוטר 80 ממ אורך 1065 ממ"],
  ["MIT1194", "VARIO-5228 מסיר אמולסיה ( 5ליטר) יחס 1:25"],
  ["MIT622", "השחזת סכינים שטוחות למכונת חלונות"],
  ["MIT559", "השחזת סכין וידיה 115"],
  ["MIT1416", 'STIG809R1280C הטבעה "T7-809" רוז-גולד 1280 מ"מ "ID-3'],
  ["MIT1020", 'STSP809R1280C OSP-809 הטבעה OS-PLUS-809 רדידים רוזגולד נחושת 1280 מ"מ'],
  ["MIT1332", "RADIORPLUS H.G. PAN.872 1000-72 98100072"],
  ["MIT038", "TMV199-97 חומר ניקוי למכ. למינציה 10 ליטר V11"],
  // צוות ההפלה (3.11)
  ["T54X30N", "P8000 Vivid Magenta T54X30N HDX/HD 350ml"],
  ["T54X500", "P8000 Light Cyan T54X500 HDX/HD 350ml"],
  ["T54X200", "P8000 Cyan T54X200 HDX/HD 350ml"],
  ["T54X400", "P8000 Yellow T54X400 HDX/HD 350ml"],
  ["MIT1003", "V-3100 ויניל לבן 70x100 אינטרקוט בלי סליט"],
  ["MIT1307", 'PP שחור 0.4 מ"מ 50x70'],
  ["MIT1277", 'פי.וי.סי שקוף 0.15 מ"מ 70x100'],
  ["MIT1389", 'PP שקוף חלבי 0.4 מ"מ 50x70'],
  ["MIT1407", "לוחות ל- מגנוס AZALEA PRO 1050x795 ADAAY462"],
  ["MIT1408", "BPTT023S0715 פוליפרופילן שקוף טרמי ללמינציה 23 מק' 0.715x2000 מ'"],
  ["MIT1419", '06TMB331-710K למינציה חמה מט 710 מ"מ 2000x0.710 מטר'],
  ["MIT1421", 'PP BTTP030S0495 סופט טאץ PRESTIGE מט טרמי ללמינציה 30 מק\' 495 מ"מ'],
  ["MIT0156", "TMB329-620K למינ. 620 ממ מבריק 2000m"],
  ["MIT643", "TMB331-635K למינ' 635 ממ מט 2000מ"],
  ["MIT1182", 'PGCL100R0350 פוליאסטר שקוף 100 מק\' 350 מ"מ גליל - הכמות בק"ג'],
  ["MIT979", 'MC1-33653-44 Screen Film 138um 44"x30m ROLL'],
  ["MIT982", 'DS-10G6-25 גלילי דו צדדי טישיו 19 מ"מ'],
  ["MIT1395", '294 פינות קרטון 150 ס"מ'],
  ["MIT1414", 'בלנקט לכה 1.15*800*1060 מ"מ CONTINITROCOAT'],
  ["MIT1057", "TERRAWET Matt Coating G 9/81 matt - 125Kg drum"],
  ["MIT572", "G-Tape (A-Type) 100 pcs x 70 cm A-0830"],
  ["MIT574", "G-Tape (A-Type) 50 pcs x 70 cm W-0830"],
  ["MIT1402", "G-Tape (A-Type) 100 pcs x 70 cm A-0625"],
  ["HTS311", 'ח"צ B ביפלוט לבן - במידה: 71.5x44.5 - כיוון: ארוך'],
  ["204014", "דיספליי לתיבת עץ 120 שקיקים"],
];
for (const [itemKey, itemName, accountName] of MORE) ITEMS.push({ ...ITEMS[0]!, itemKey, itemName, alterNum: "", accountName: accountName ?? "ספק גלי" });

/** [מה שנכתב, המק"ט הצפוי, למה]. null: אסור "בטוח", אדם מכריע */
const CASES: [string, string | null, string][] = [
  // הבקשה של הבעלים, 3.11 18:55 (שם הלקוח בדוי). הנכון: 61.5X71.5, כיוון ארוך
  ["חצ חום ארוך 615/715 לפקע של בקבוקי זהב שעוד לא נפתחה", "HTS258", "real request, with its story"],
  ["חצ חום ארוך 615/715 לעבודה של בקבוקי זהב", "HTS258", "the customer's name has a colour in it, and the colour is written"],
  ["חצ ארוך 615/715 לפקע של בקבוקי זהב", null, "the only colour written is in the story: maybe that's what's meant"],
  ["חצ ארוך 615/715 של בקבוקי זהב", null, "the same, with no job"],
  ["לפקע 190443 חצ חום קצר 615/715", "HTS263", "the story first, the colour after it still counts"],
  ["61.5x71.5cm ארוך חום חצ", "HTS258", "with a unit attached"],
  ["חצ חום ארוך 615/715", "HTS258", "millimetres with a slash"],
  ['ח"צ 61.5X71.5 ארוך חום', "HTS258", "centimetres, the words in another order"],
  ["ח״צ חום 715/615 גל ארוך", "HTS258", "the sides the other way round"],
  ["חצ חום ארוך 615 715", "HTS258", "no sign between the numbers"],
  ["חצ חום ארוך 615-715", "HTS258", "a hyphen between the numbers"],
  ["חד צדדי חום ארוך 615 על 715", "HTS258", "written out"],
  ["חצ איפלוט חום ארוך 61.5*71.5", "HTS258", "with the flute"],
  ["חצ חום קצר 615/715", "HTS263", "the other direction is another item"],
  ["חצ חום 615/715", null, "no direction, and both exist: the worker knows, not the AI"],
  ["615/715", null, "a size alone with two directions"],
  ["חצ לבן ארוך 615/715", null, "a white sheet of this size isn't on the list: brown isn't an answer"],
  ["חצ חום ארוך 620/720", null, "a size nobody ordered is never 'sure', even when near"],
  ["חצ חום קצר 715/845", "HTS213", "size and direction decide"],
  ["לוח ביפלוט חום ארוך 660/480", "HTS349", "board, in millimetres"],
  ["לוח ביפלוט חום ארוך 66x48", "HTS349", "board, the same size in centimetres"],
  ["לוח איפלוט לבן 92*54 קצר", "HTS346", "E flute written EF in the name"],
  ["חצ B לבן קצר 715/1015", "HTS283", "the flute written, so the B one"],
  // בעלים 4.11: "E ברירת המחדל אלא אם אמרתי b"
  ["חצ לבן קצר 715/1015", "HTS030", "E unless B is written"],
  ["לבן קצר 1015/715", "HTS030", "the same, with no family"],
  ["חצ לבן ארוך 71.5/44.5", null, "only B exists at this size, and B wasn't written"],
  ["חצ B לבן ארוך 71.5/44.5", "HTS311", "B written"],
  ["חצ ביפלוט לבן ארוך 71.5/44.5", "HTS311", "B written as a word"],
  ["חצ ביפלט לבן ארוך 71.5/44.5", "HTS311", "B misspelled is still B"],
  ["לוח חום ארוך 660/480", null, "the board is B, and B wasn't written"],
  ["חצ חום קצר 715/1015", "HTS142", "the same product under two keys: the last ordered"],
  ["חצ חום ארוך 1015/595", "HTS293", "the same sheet written both ways under two keys: the last ordered"],
  ["קרטון מאסטר 510*360*270", null, "with or without a logo: not written"],
  ["וולקן זניט 860x1060x1.96", "MIT1288", "three sizes in any order, the same product twice: the last ordered"],
  // קודים ומק"טים
  ["HTS258", "HTS258", "the item key itself"],
  ["EUKALIN 4197", "MIT429", "brand and product number"],
  ["130196", null, "a code two products carry"],
  ["W-0725", "MIT1385", "the whole code, not only its digits"],
  ["A-0725", "MIT921", "the whole code, not only its digits"],
  ["HG-30", "MIT1007", "a short code with a hyphen"],
  ["לכה UV", null, "a short other code inside a sentence isn't the item"],
  ["UV", null, "nor alone"],
  ["קרטון הדבקה", null, "not inside a sentence"],
  ["6744", "6744", "four digits, when it's all that's written"],
  ["דבק 6744", null, "four digits in a sentence can be a quantity"],
  ["דבק 2000", null, "digits inside a longer code are weak evidence (988722212000)"],
  // מילים ורוחב
  ["דבק", null, "one word is never 'sure'"],
  ["למינציה מבריק 710", "MIT206", "roll: width, finish, family"],
  ["למינציה מט 710", null, "two different matt laminates of this width"],
  ["פויל זהב 1280", "MIT1406", "foil is what the name calls הטבעה"],
  ["משטחים 100x120", "PALLET1", "a size and a plural"],
  // לא נראה כמו מידה
  ["חצ חום 3/11", null, "a date isn't a size"],
  ["לפקע 190443/2", null, "a pallet number isn't a size"],
  // הסבב העיוור הראשון (3.11): 88 מתוך 150 בטוח ונכון, 3 טעויות. כל סוג של כישלון נשאר כאן
  // טעויות שנראו בטוחות
  ["חצ לבן קצר 715/1015 לא B", "HTS030", "the same, written plainly"],
  ["חצ חום 615/715 לא קצר", "HTS258", "'not short' isn't short"],
  ["פויל כסף מטאלי RH 1000", "MIT1425", "1000 is in its code, even when another item is 1000 wide"],
  ["חצ חום 71.5/89.5, לא יודע אם ארוך או קצר", null, "both directions written: no direction"],
  // צלע אחת, יחידות, ה הידיעה
  ["חצ לבן 74.5", null, "no item has this side: never the nearest"],
  ["חצ חום 715", null, "one side many sheets share"],
  ["חצ לבן 61.5 ס״מ על 101.5 ס״מ גל קצר", "HTS319", "units between the numbers"],
  ["הלבן המרובע 71.5 על 71.5, הקצר", "HTS288", "'the white', 'the short'"],
  ["חצ בי לבן קצר 715/1015", "HTS283", "B in Hebrew letters"],
  ["אפלוט חום ארוך 61.5/71.5", "HTS258", "the flute misspelled"],
  ["קרטון TA 60/50/52", "RSC1808", "a box written in words in the name"],
  ["וולקן זניט 860 על 1060", "MIT1288", "a blanket's thickness left out"],
  // גלילים: רוחב מפורש, קוד
  ["tmb329 690", "MIT084", "a code and a width"],
  // מעברית ללועזית, בלי מילון
  ["טרווט", null, "several products"],
  // מילים
  ["מחדד מטריקס", null, "a word it has, and a word it doesn't"],
  ["השחזת סכינים", null, "two products, plural and final letter"],
  ["רוזגולד 809 הטבעה 1280", null, "one word and two words of one thing: two products"],
  // הסבב העיוור השני והשלישי, וצוות ההפלה (3.11): מי שראה את הכללים ייצר 521 תשובות "בטוח" שגויות. סוגי הכשל, ולא כל הניסוחים
  // מידה: שתי הצלעות על אותו פריט, ומספר שאינו צלע
  ["חצ חום ארוך 61.5 כפול 74.5", null, "two sides, only one on the item"],
  ["חצ חום 415 כפול 900", null, "two sides, only one on the item"],
  ["חצ חום ארוך 615 ו 745", null, "two sides with 'and'"],
  ["חצ חום ארוך 61.5 ב-74.5", null, "two sides with 'by'"],
  ["חצ חום 825 גליונות", null, "a count isn't a side"],
  ["חצ חום, נשארו 825", null, "what's left isn't a side"],
  ["צריך 100 לוחות", null, "plates, not a corrugated board"],
  ["לוחות מגנוס 100", null, "plates, not a corrugated board"],
  ["חצ חום ארוך 615,715", "HTS258", "a comma between the sides"],
  ["חצ חום ארוך 61.5,71.5", "HTS258", "a comma between the sides"],
  ['ח"צ לבן מרובע 71.5 גל קצר, יש במלאי?', "HTS288", "a square: both sides"],
  // מידה נכונה ודבר אחר
  ["לבן ארוך 70/100", null, "vinyl has no direction"],
  ["בריסטול שחור 50x70", null, "the size and the colour fit, the noun doesn't"],
  ["נייר מבריק 70x100", null, "the size and the finish fit, the noun doesn't"],
  ["פוליאסטר זהב 70x100", null, "the size fits, nothing else does"],
  ['ח"צ לבן 50x70 לדוגמאות', null, 'PP of this size is not ח"צ'],
  ["קרטון ממוחזר 300 גרם 72x102", null, "300 grams isn't 350"],
  ["קרטון חום 300 72x102", null, "a number that isn't on it"],
  ["PP שחור 0.3 50x70", null, "another thickness"],
  ["וולקן זניט 1.7*860*1060", null, "another thickness written"],
  ["וולקן זניט 870x1060x1.96", null, "a near size, with rare words"],
  ["לוחות מגנוס 1040x785", null, "a near size, with rare words"],
  ["פינות קרטון 2 מטר", null, "2 metres isn't 150 cm"],
  // "לא" ו"או"
  ["חצ לבן קצר 715/1015 ולא B", "HTS030", "'and not'"],
  ["חצ לבן קצר 715/1015 לא גל B", "HTS030", "'not the flute B'"],
  ["חצ חום 615/715 לא צריך ארוך", "HTS263", "'long isn't needed'"],
  ["חצ לבן קצר 715/1015 E או B", null, "either"],
  ["חצ חום ארוך 620/720 במקום 615/715", null, "instead of"],
  ["חצ חום ארוך 615/715 ו 415/815", null, "two requests"],
  ["דבק, לא למינטור", null, "the negated thing is not the answer"],
  ["לא בלוטקס", null, "the negated thing is not the answer"],
  ["דבק במקום למינטור", null, "instead of"],
  ["למינציה מט 710 לא פולינקס", null, "not that brand: what, then?"],
  ["דבק למינטור וגם למינציה מבריק 710", null, "two requests"],
  ["לא יודע איזה בלנקט", null, "doesn't know"],
  // כיוון, גל וצבע רק ממה שנאמר על החומר
  ["חצ לבן קצר 715/1015 אי אפשר לחכות", null, "'אי' isn't a flute"],
  ["חצ חום 615/715 תוך זמן קצר", null, "'in a short time' isn't a direction"],
  ["חצ חום 615/715 לפקע הקצרה", null, "the job is short, not the corrugation"],
  ["חצ חום 615/715 לפקע של מגש ארוך", null, "the tray is long, not the corrugation"],
  ["חצ 415/815 של הלבן", null, "'of the white' is the colour, not a story"],
  ["חצ בלבן 415/815", null, "'in white'"],
  ["חצ וויט 415/815", null, "white in Hebrew letters"],
  ["לוח ביפלוט חום לבן 660/480", null, "two colours, one on the item"],
  ["חצ חום גל C 615/715 ארוך", null, "a flute that isn't on the list"],
  ["חצ חום ארוך 615/715 לפקע 204014", "HTS258", "a job number equal to an item key"],
  // רוחב של גליל
  ["למינציה מבריקה 700", null, "a sheet's side isn't a roll's width"],
  ["פויל כסף 70 סמ", null, "a sheet's side isn't a roll's width"],
  ["פויל זהב 36 סמ", null, "360 of a carton, and gold of our own name"],
  ['פויל 22 ס"מ', null, "220 in a code isn't a width"],
  ["פויל כסף רוחב 1000", null, "1000 is its code, and it's 1280 wide"],
  ["למינציה 715", null, "matt and clear"],
  ["למינציה חמה 710", null, "a word that doesn't say matt or gloss"],
  ["למינציה מט 710x2000", null, "two matt laminates"],
  ["למינציה מבריק 710x2000", "MIT206", "width and length"],
  ["סופט טאץ 710", null, "soft touch exists, not in this width"],
  ["מגע רך 495", "MIT1421", "the same thing in two words"],
  ["למינ' מט 63.5", "MIT643", "centimetres with a point"],
  // קודים
  ["TMD345-650K", null, "half of the code"],
  ["MC1-33653-36", null, "half of the code"],
  ["TMB329-710K", "MIT206", "the whole code"],
  ["TMB329-710K 2000", "MIT206", "the whole code decides, and 2000 is its length"],
  ["TMB329-710K מט", null, "the code says gloss"],
  ["פויל זהב K300", null, "a code that's on no item"],
  ["V3200 ויניל לבן", null, "another number of the brand"],
  ["T54X400 מגנטה", null, "the code says yellow"],
  ["לייט מגנטה P8000", null, "the code is on several products, and the colour isn't this one"],
  ["BPTM030S0715 מט 715", null, "25 micron written as 30"],
  ["TMB331 מבריק 710", null, "that code is matt: the gloss one has another code"],
  ["XYZ123 למינציה מבריק 710", null, "a code that's on no item"],
  ["לכה 4197", null, "a product number and a word that isn't on it"],
  ["ג'י טייפ W 0625", null, "only A-0625 exists"],
  // מילים בלבד: לא יותר מהצעה
  ["בלנקט", null, "a blanket isn't always called a blanket"],
  ["בלנקט של וולקן זניט", null, "the story's words help a suggestion, and never decide"],
  ["צבע כחול", null, "one item says so, and it's not the only blue ink"],
  ["אמולסיה", null, "one word"],
  ["דבק דו צדדי רוחב 25", null, "it's 19 mm wide"],
  // הסבב השני של צוות ההפלה (3.11): כל מה שנכתב חייב להיות מוסבר
  ["קרטון חום קצר 72x102", "RSC1805", "everything written"],
  ["מאסטר חום 3X 190/330/510 בלי לוגו", "RSC1065", "everything written"],
  ["קרטון מאסטר חום 510*360*270 בלי לוגו", "RSC1075", "everything written"],
  ["חצ 82.5 חום ארוך", "HTS259", "one side with a point, and everything else"],
  ["חום ארוך 41.5-81.5", "HTS248", "two halves with a hyphen"],
  ["W-0830", "MIT574", "the whole code"],
  ["MIT128", null, "another key that begins the same isn't this one"],
  ["TMD345 650", null, "that code is 480 wide"],
  ["TMB329-710K 63.5", null, "another width"],
  ["TMB329-710K 1000 מטר", null, "another length"],
  ["HG-30 300 גרם", null, "another weight"],
  ["HG-30 דבק", null, "a word that isn't on it"],
  ["W-0725 למינציה", null, "a word that isn't on it"],
  ["HTS263 99x99", null, "the code's size is another size"],
  ["TMB329-710K לבן", null, "a colour it doesn't have"],
  ["G-Tape A-0725, 0830", null, "a second code"],
  ["לא נשאר קצר חום 615/715", null, "'none left' is not 'not short'"],
  ["לא נשאר ארוך חום 615/715", null, "'none left' is not 'not long'"],
  ["לא היום, ארוך חום 615/715", null, "'not today'"],
  ["לא דחוף, חצ חום ארוך 615/715", null, "'not urgent'"],
  ["חצ עבור בקבוקי זהב לבן 415/815", null, "a story in the middle isn't a story"],
  ["לפקע של בקבוקי זהב חצ לבן ארוך 415/815", null, "the colour after a story is still the colour"],
  ["צריך עבור פקע 190443 חצ לבן 41.5/81.5", null, "the colour after a job number is still the colour"],
  ["חצ של בקבוקי זהב קצר 415/815", null, "the direction after a story is still the direction"],
  ["חצ 41.5/81.5 של קרטון לבן", null, "'of white carton' says what it is"],
  ["חצ לבן 94.5/61.5 של גל קצר", null, "'of short corrugation' says what it is"],
  ["לוח 92/54 של גל B", null, "'of flute B' says what it is"],
  ["חצ לבן ארוך 71.5/44.5 לפקע של מגשים לא B", null, "a 'not' inside the story"],
  ["חצ חום 41.5/81.5 כיוון רוחב", null, "the direction in other words"],
  ["חצ לבן 94.5/61.5 גל ברוחב", null, "the direction in other words"],
  ["חצ חום ארוך 61.5/71.5 גל-C", null, "a flute with a hyphen"],
  ["חצ C חום ארוך 61.5/71.5", null, "a flute that isn't on the list"],
  ["חצ ב׳ לבן קצר 71.5/71.5", null, "flute B in a Hebrew letter"],
  ["קרטון C מאסטר 510*360*270 בלי לוגו", null, "a carton letter that isn't on it"],
  ["מאסטר A0 400/320/240", null, "a short code that isn't on it"],
  ["PP שחור 50x70x0.3", null, "a thickness inside the size"],
  ["PP שחור 0.3*50*70", null, "a thickness inside the size"],
  ["PP שחור .3 50x70", null, "a thickness with no zero"],
  ["וולקן זניט 1.7 ממ 860x1060", null, "a thickness with a unit"],
  ["קרטון ממוחזר ב300 גרם 72x102", null, "a prefix stuck to the number"],
  ["קרטון ממוחזר חום קצר 300ג 72x102", null, "a unit stuck to the number"],
  ["קרטון חום קצר 72x102 ב-300 גרם", null, "a weight, not a third side"],
  ["מאסטר 400/320/240 חום 300 גר", null, "the item's grams are written apart from their number"],
  ["ח”צ שחור 50x70", null, "typographic quotes"],
  ["חצ חום ארוך 615/715 מודפס", null, "a word that isn't on it"],
  ["ויניל לבן 70x100 בלי אינטרקוט", null, "'without' something it has"],
  ["ויניל לבן 70x100 עם סליט", null, "'with' something it doesn't have"],
  ["חגורה 1420 ממ", null, "a service for belts of this length isn't a roll"],
  ["למינציה מט 695", null, "the only matt-looking one is soft touch"],
  ["למינציה 720", null, "matt or gloss isn't written"],
  ["גליל 240", null, "which roll isn't written"],
  ["פוליאסטר שקוף כמות 350", null, "a count, not a width"],
  ["תזמינו 240 פוליאסטר", null, "a count, not a width"],
  ["חצ לבן ארוך? 71.5/71.5", null, "a question about the direction"],
  ["חצ לבן 71.5/71.5 קצר במלאי", null, "'short in stock'"],
  ["דבק למינטור עד 15.11", null, "a dotted date"],
  ["חצ לבן מרובע 101.5/59.5 ארוך", null, "not square"],
  ["פקע-187002", null, "a job number with a hyphen"],
  ["פוליאסטר שקוף קילו 350", null, "the unit before the number"],
  ["למינציה מט ~635", null, "'about'"],
  ["למינציה מט 710 ממ 2000X מטר", null, "two matt laminates of this width and length"],
  ["פוליאסטר שקוף 350", "MIT1182", "a roll, everything written"],
  ["למינציה מבריק 690", "MIT084", "a roll, everything written"],
];

/** מילים בלבד, או מה שלא סגור: הצעה לבדיקה, בלי AI, ואף פעם לא "בטוח". שם של פריט לא אומר מה עוד קיים בעולם. אדם מאשר פעם אחת, וזה נעול. [מה שנכתב, המק"ט המוצע, למה] */
const LEADS: [string, string, string][] = [
  ["פויל זהב לפקע 190443", "MIT1406", "a job number after the colour"],
  ["הקמה", "הקמה", "an item key in Hebrew"],
  ["דבק 4197", "MIT429", "a product number with the worker's word"],
  ["הדבקה", "הדבקה", "an item key that's a word, when it's all that's written"],
  ["דבק 98135004", "MIT1500", "a long other code in a sentence"],
  ["דבק למינטור", "MIT1398", "two rare words"],
  ["ידית פלסטיק", "MIT976", "two rare words"],
  ["סמרטוטים טריקו", "MIT106", "plural of the word in the name"],
  ["ניילון טרמי מט 715, 2000 מטר", "MIT1409", "2000 metres is a length, not a width"],
  ["חצ חום 415", "HTS248", "one side, in millimetres"],
  ["תביאו את הקרטון הגלי החום 1015x595, הגל לאורך", "HTS293", "a sentence, 'the corrugation along'"],
  ["הלקוח ביקש מבריק, צריך רולה 670 של גטר, 2000 מטר", "MIT1430", "a stated width beats the number in another item's code"],
  ["דיאמונד מגנטה 1 ק״ג", "MIT530", "transliteration"],
  ["דיאמונד שחור", "MIT533", "transliteration"],
  ["ורוד פופקורן", "MIT1340", "transliteration and a colour"],
  ["טרווט מט 9/42 חבית 125", "MIT1417", "transliteration and a number that isn't a size"],
  ["טרהווט פוד סייף 125 קילו", "MIT1341", "two Hebrew words that are one word in the name"],
  ["בלוטקס", "MIT947", "a word only one product has"],
  ["נגמר המסיר אמולסיה, זה של 5 ליטר", "MIT1194", "'the remover'"],
  ["ציפוי גליל וסטלנד קוטר 80", "MIT1227", "a short number decides between three"],
  ["חומר ניקוי למכונת למינציה", "MIT038", "three words and a clear lead"],
  ["פויל גולד", "MIT1406", "gold in Hebrew letters; rose gold is another word"],
  ["P8000 לייט סיאן", "T54X500", "a code several products carry: for a person to check"],
  ["חצ חום ארוך 615 715 1000", "HTS258", "the third number is probably a quantity"],
  ["חצ חום 825", "HTS259", "a whole number might be a count"],
  ["קרטון חום 72x102", "RSC1805", "a carton sheet"],
  ["קרטון מאסטר 510*360*270 בלי לוגו", "RSC1075", "a word decides between two of one size"],
  ["הלבן של ה-715/1015, לא ה-B", "HTS030", "'not the B' isn't B, and 'the white' is white"],
  ["פרסטיג׳ 695 מגע רך", "MIT1399", "a roll of another width isn't the answer, whatever the words say"],
  ["חצ 82.5 חום", "HTS259", "one side, in centimetres"],
  ["מאסטר 3X 190/330/510 בלי לוגו", "RSC1065", "a carton grade right before the size"],
  ["פולינקס מט 710", "MIT1412", "a width written as 710x2000"],
  ["חום 41.5-81.5", "HTS248", "two halves with a hyphen"],
  ["מאסטר 510 360 270 בלי לוגו", "RSC1075", "a box with spaces"],
  ["הלבן של 715/1015 לא את ה-B", "HTS030", "'not the B'"],
  ['למנציה מבריקה 62 ס"מ', "MIT0156", "misspelled, in centimetres"],
  ['גליל פוליאיסטר 35 ס"מ', "MIT1182", "misspelled, in centimetres"],
  ["ג'י טייפ W 0830", "MIT574", "the letter and the number"],
  ["דבק למינטור עד 15/11", "MIT1398", "a date isn't a size"],
];

test("the requests people really write find the right item with no AI: every correction a person made stays here", () => {
  const wrong: string[] = [];
  for (const [text, key, why] of CASES) {
    const m = matchText(text, ITEMS);
    const got = m.sure ? (m.best?.item.itemKey ?? "") : null;
    if (got !== key) wrong.push(`«${text}» (${why}): expected ${key}, got ${got} · best ${m.best?.item.itemKey} · ${m.candidates.map((c) => `${c.item.itemKey}:${c.score}`).join(" ")}`);
  }
  assert.deepEqual(wrong, []);
});

test("words alone are a suggestion, never 'sure': the item for a person to check, and no AI", () => {
  const wrong: string[] = [];
  for (const [text, key, why] of LEADS) {
    const m = matchText(text, ITEMS);
    if (m.sure || !m.lead || m.best?.item.itemKey !== key) wrong.push(`«${text}» (${why}): expected a suggestion of ${key}, got sure=${m.sure} lead=${m.lead} · best ${m.best?.item.itemKey} · ${m.candidates.map((c) => `${c.item.itemKey}:${c.score}`).join(" ")}`);
  }
  assert.deepEqual(wrong, []);
});

test("reading a name: sizes in millimetres, sorted, in any spelling; a date, a pallet number or a code isn't a size", () => {
  const size = (t: string, typed = true) => readSpec(t, typed).sizes;
  for (const t of ["61.5x71.5", "61.5X71.5", "615/715", "71.5*61.5", "715\\615", "61,5x71,5", "615 על 715", "61.5 x 71.5", "61.5×71.5", "61.5x71.5cm", "61.5x71.5 cm", "615x715mm", '61.5x71.5 ס"מ', "615/715 ממ"]) assert.deepEqual(size(t), [[615, 715]], t);
  assert.deepEqual(size("660x480"), [[480, 660]]);
  assert.deepEqual(size("70x100"), [[700, 1000]], "whole centimetres");
  assert.deepEqual(size("700x1000"), [[700, 1000]], "the same sheet");
  assert.deepEqual(size("510*360*270H"), [[270, 360, 510]]);
  assert.deepEqual(size("H190*330*510"), [[190, 330, 510]]);
  assert.deepEqual(size("1.96*860*1060"), [[1.96, 860, 1060]], "a thickness stays as it is");
  for (const t of ["3/11", "1/11", "26/00012", "190443/2", "C/F", "G 9/81 matt", "T54X400", "F0 8N83371101", "BAI/BAS20", "1:25"]) assert.deepEqual(size(t), [], t);
  assert.deepEqual(size("חצ חום 615 715"), [[615, 715]], "typed, with a word that says it's a sheet");
  assert.deepEqual(size("42636-1005", false), [], "in an item's name a hyphen is a code");
  assert.deepEqual(size("1350-04 98135004"), []);
  assert.deepEqual(size("7453889 פלטות SON X 30 0795 1050", false), [], "numbers with a space in an item's name");

  const s = readSpec('ח"צ B ביפלוט לבן - במידה: 71.5x44.5 - כיוון: ארוך');
  assert.deepEqual([s.family, s.flute, s.direction, s.colors], ["חצ", "B", "ארוך", ["לבן"]]);
  const flat = readSpec('ח"צ איפלוט חום - במידה: 41.5x81.5 - כיוון: גל ארוך');
  assert.deepEqual([flat.family, flat.flute, flat.direction, flat.colors, flat.sizes], ["חצ", "E", "ארוך", ["חום"], [[415, 815]]]);
  for (const t of ["15/11", "10/11", "12/25", "10/10/26", "31/12"]) assert.deepEqual(size(t), [], t);
  for (const t of ["חצ 61.5 כפול 74.5", "חצ 615 על 74.5", "חצ אורך 61.5 רוחב 74.5", "חצ רוחב 615 אורך 745", "חצ 615 ו 745", "חצ 61.5+74.5", "חצ 615 ממ 745 ממ"]) assert.deepEqual(size(t), [[615, 745]], t);
  assert.deepEqual(size("חצ 615/715 × 1000"), [[615, 715]], "the third number of a sheet is a quantity");
  assert.deepEqual(size("חצ 615 715 1000"), [[615, 715]], "the third number of a sheet is a quantity");
  assert.deepEqual(size("מאסטר 3X 190/330/510"), [[190, 330, 510]], "a carton grade isn't a side");
  assert.deepEqual(size("קרטון TA אורך 60 רוחב 50 גובה 52 סמ"), [[500, 520, 600]], "a box in words");

  const read = (t: string) => readSpec(t, true);
  assert.deepEqual(read("חצ חום 41.5").sides, [415]);
  assert.deepEqual(read("חצ חום 415").sides, [415]);
  assert.deepEqual(read("למינציה 415").sides, [], "only on a sheet");
  assert.deepEqual(read("חצ לבן 50 משטחים").sides, [], "a count isn't a side");
  assert.deepEqual(read("חצ לבן 300 גרם").sides, [], "a weight isn't a side");
  assert.deepEqual(read("חצ לבן 10").sides, [], "too small to be a sheet");
  assert.deepEqual(read("למינציה מט 710 2000 מטר").widths, [710], "a length isn't a width");
  assert.deepEqual(read("למינציה מט 710 2000 מטר").nums.includes("2000"), true);
  assert.deepEqual(read("חצ לבן לא B").flute, "");
  assert.deepEqual(read("חצ לבן לא B").not, ["B"]);
  assert.deepEqual(read("הלבן הארוך").colors, ["לבן"]);
  assert.deepEqual(read("הלבן הארוך").direction, "ארוך");
  assert.deepEqual(read("לא יודע אם ארוך או קצר").direction, "");
  assert.deepEqual(read("חום ארוך 615/715 לפקע של בקבוקי זהב").colors, ["חום"], "a colour in the story isn't the sheet's");
  assert.equal(read("חום ארוך 615/715 לפקע של בקבוקי זהב").hedged, false);
  assert.deepEqual([read("ארוך 615/715 לפקע של בקבוקי זהב").colors, read("ארוך 615/715 לפקע של בקבוקי זהב").hedged], [["זהב"], true], "the only colour written: read, and never 'sure'");
  assert.equal(read("חצ חום 615/715 לא קצר").direction, "ארוך");
  assert.equal(read("חצ חום 615/715 לא צריך ארוך").direction, "קצר");
  assert.deepEqual(read("חצ הגלי לבן 615/715").flute, "", "'גלי' isn't a flute");
  assert.deepEqual(read("חצ של 615/715 לבן").colors, ["לבן"], "'of' before a size isn't a story");
  assert.deepEqual(read("פויל זהב לפקע 190443").colors, ["זהב"]);

  // רוחב של גליל, ומה שאינו
  const roll = (t: string) => {
    const r = readSpec(t);
    return [r.widths, r.sizes];
  };
  assert.deepEqual(roll("710x2000 POLYNEX MATT HQ 807102001"), [[710], []]);
  assert.deepEqual(roll('06TMB331-710K למינציה חמה מט 710 מ"מ 2000x0.710 מטר'), [[710], []]);
  assert.deepEqual(roll("BPTT023S0715 פוליפרופילן שקוף טרמי ללמינציה 23 מק' 0.715x2000 מ'"), [[715], []]);
  assert.deepEqual(roll("DPJ4285 בלוטקס 500x1.07 מטר"), [[1070], []]);
  assert.deepEqual(roll("TMD345-480K למינ. 480 מגע רך 1000מ"), [[480], []]);
  assert.deepEqual(roll('PGCL100R0350 פוליאסטר שקוף 100 מק\' 350 מ"מ גליל'), [[350], []]);
  assert.deepEqual(roll("RI-670 פוליאסטר כסף מבריק 70x100"), [[], [[700, 1000]]], "670 in a code isn't a width");
  assert.deepEqual(roll('STIG220S1280R הטבעה T7-220 זהב 1280 מ"מ'), [[1280], []], "220 in a code isn't a width");
  assert.deepEqual(readSpec("קרטון חום 458 גר' C/F אות הזהב").colors, ["חום"], "our own name isn't a colour");
  assert.deepEqual(readSpec("TMB331-710K למינ. 710 ממ מט 2000מ").widths, [710]);
  assert.deepEqual(readSpec("BPTM025S0715 פוליפרופילן מט טרמי ללמינציה 25 מק` 2000 מ' 715X ממ`").widths, [715]);
  assert.deepEqual(readSpec("61.5x71.5").codes, [], "the numbers of a size aren't codes");
});

test("the locked key: the same material in every spelling; another direction or colour is another material; only words, no key", () => {
  const key = (t: string) => specKey(readSpec(t, true));
  const b = key("חצ חום ארוך 615/715");
  assert.ok(b.startsWith("spec:"));
  assert.equal(key("חצ חום ארוך 615/715 לפקע של בקבוקי זהב שעוד לא נפתחה"), b, "the story isn't part of the material");
  assert.equal(key("חצ חום ארוך 615/715 לפקע 190443"), b, "nor is a job number");
  assert.equal(key("חצ חום ארוך 41.5"), key("חצ חום ארוך 415"), "one side, in either unit");
  assert.notEqual(key("חצ לבן 615/715 לא B"), key("חצ לבן 615/715"));
  assert.equal(key('ח"צ 71.5x61.5 ארוך חום'), b);
  assert.equal(key("חד צדדי חום גל ארוך 615 על 715"), b);
  assert.notEqual(key("חצ חום קצר 615/715"), b);
  assert.notEqual(key("חצ לבן ארוך 615/715"), b);
  assert.notEqual(key("חצ חום ארוך 615/745"), b);
  assert.equal(key("חצ לבן קצר 715/1015"), key("חצ איפלוט לבן קצר 715/1015"), "E is the default: the same material");
  assert.notEqual(key("חצ לבן קצר 715/1015"), key("חצ B לבן קצר 715/1015"));
  assert.equal(key("דבק"), "", "only words: by the label or the name in the station");
  assert.equal(key("דבק עד 15/11"), "", "a date is nothing to hold on to");
  assert.equal(key("דבק למינטור עד 15.11"), "", "a dotted date too");
  // מי שלא החליט לא נכנס לנעילה של מי שהחליט
  for (const t of ["חצ חום 615/715 לאורך ה-71.5", "חצ חום ארוך או קצר 615/715", "חצ חום E או B 615/715", "חצ חום 615/715 לא יודע"]) assert.equal(key(t), "", t);
  assert.notEqual(key("PP שחור 0.3 50x70"), key("PP שחור 0.4 50x70"), "thickness with no unit");
  assert.notEqual(key("למינציה מט 710 0.3"), key("למינציה מט 710 0.5"));
  assert.notEqual(key("חצ 615/715 HTS258"), key("חצ 615/715 HTS263"), "a code decides on a sheet too");
  assert.notEqual(key("קרטון A 70x100"), key("קרטון C 70x100"), "a letter");
  // הביקורת (3.11): חומר אחר באותה מידה הוא חומר אחר. אחרת נעילה על אחד עונה על השני
  assert.equal(key("510*360*270 קרטון מאסטר"), key("קרטון מאסטר 510*360*270"), "the same material, the words in another order");
  assert.notEqual(key("קרטון מאסטר 510*360*270 עם לוגו"), key("קרטון מאסטר 510*360*270 בלי לוגו"));
  assert.notEqual(key("פוליאסטר 70x100"), key("PVC 70x100"));
  assert.notEqual(key("ראקל 30/40"), key("סמרטוט 30/40"));
  assert.notEqual(key("קרטון 300 גרם 70x100"), key("קרטון 350 גרם 70x100"));
  assert.notEqual(key("ציפוי גליל וסטלנד קוטר 75 אורך 1065"), key("ציפוי גליל וסטלנד קוטר 80 אורך 1065"));
  assert.notEqual(key("למינציה מט 710 25 מיקרון"), key("למינציה מט 710 30 מיקרון"));
  assert.notEqual(key("לוחות AZALEA 1050x795 ADAAY462"), key("לוחות AZALEA 1050x795 ADAAY999"));
  assert.equal(key("למינציה מט 710"), key("710 מט למינ"), "a roll, with its words");
});

test("what the mail says it went by: the word as written, and each thing once; the same product's other keys are named", () => {
  const m = matchText("פויל זהב 1280", ITEMS);
  assert.deepEqual(new Set(m.best!.hits), new Set(["1280", "פויל", "זהב"]));
  assert.equal(m.best!.hits.length, 3);
  const lam = matchText("למינציה מבריק 710", ITEMS);
  assert.ok(lam.best!.hits.includes("למינציה"), lam.best!.hits.join());
  const twice = matchText("חצ חום קצר 715/1015", ITEMS);
  assert.deepEqual(twice.siblings.map((i) => i.itemKey), ["HTS217"]);
  assert.equal(twice.strong, true);
  const both = matchText("חצ חום 615/715", ITEMS);
  assert.deepEqual([both.sure, both.strong], [false, true], "evidence, and no decision: AI won't help");
  assert.deepEqual(both.candidates.slice(0, 2).map((c) => c.item.itemKey), ["HTS258", "HTS263"]);
});
