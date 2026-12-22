# תכנית: קליטה אוטומטית של הזמנות רכש (מסמך 34) + חיזוק מסלול התעודות + התאמת דיו

מקור: בקשת בוט הארכיטקטורה (crosswalk #owm9c4, 18.11), אושרה ע״י הבעלים דרך MoonQast Bot ב־21.11.2026 10:21 ("אני מאשר").
מסמך תכנון בלבד — לא שונה קוד, מסד, הגדרות Vercel או שרת. נבדק מול `main` ב־8b91674.

## 1. מפת הקוד הקיים (קובץ:שורה)

### 1.1 תעודות משלוח → חשבשבת (Masofon2)
1. **הדגל "יש מה לשלוח"** — `src/lib/mes/hash-sync-flag.ts`: `wantHashSync` (זיכרון Runtime Cache + צלצול ntfy), `hashSyncTaken`, `hashSyncWanted`. אין מסד.
2. **מי מרים את הדגל:** הנפקת תעודה, החזרה לממתינות, שינוי מצב, וגם:
   - `src/lib/mes/api/aux-items.ts:281` — `await wantHashSync(member.plantId);` אחרי "חיוב בלי תעודה" (מסמך A). **הטענה אומתה.**
   - `src/lib/mes/hash-sync.server.ts:207` — `if (mode === "live" && notes.length < sendable.length) await wantHashSync(plantId);` (תעודות מהסוג השני — מקומי/חו״ל — מחכות לריצה הבאה). **הטענה אומתה.**
3. **ממתינות:** `hash-sync.server.ts:65-107` `pendingHashNotes` — `status in ('issued','shipped') and hash_sent_at is null`, בלי נעילה (`for update`).
4. **בניית הקבצים:** `hash-sync.server.ts:155-287` `buildHashFiles` — שערי בנק ישראל (139), בדיקה `guardNote` (188-203, `guard_mode` warn/block), סוג אחד לקובץ (204-207), מפתחות לקוח חדשים (208-245), כרטיסי פריט (249-256), HESHIN/ITEMIN/IMOVEIN (270-284).
5. **סימון "נשלחה":** `hash-sync.server.ts:257-261` — `update deliveries set hash_sent_at = now(), hash_status = 'sent' … where id in (…)` **בלי `and hash_sent_at is null`** — לא אטומי מול ריצה מקבילה.
6. **דיווח:** `hash-sync.server.ts:299-340` `applyHashReport` (imported/failed); נקודות קצה `hello/pending/files/report/error` ב־389-404; `last_seen` מתעדכן ב־389.
7. **מצב (off/dry/live)** — `src/lib/mes/api/hash-export.ts:339-342`, בעלים בלבד. `guard_mode` — 356-362, בעלים.
8. **ייצוא ידני** — `hash-export.ts:66-95` (ממתינות `hash_sent_at is null`, אצוות).
9. **הסקריפט בשרת** — `public/hashavshevet/hash-sync.ps1`:
   - `waiting.json` ב־`%ProgramData%\GoldFlow` (77); יציאה אם הוא וה־DOC קיימים (78). תוכן: `batch, notes, before, maxStockId` (206) — **בלי סוג קובץ ובלי מזהים מפורשים מעבר ל־notes**.
   - בדיקת כפילות לפני שליחה: `s.Status = 1` (182). בדיקה אחרי קליטה: `isnull(Status, 1) <> 0` (85). **שני כללים שונים.**
   - כתיבה: `Put` (199-204) כותב DAT ואז PRM; סדר HESHIN → ITEMIN → IMOVEIN (207-209). **ה־DOC נכתב לפני ה־PRM שלו**, ו־HESHIN/ITEMIN נכתבים גם ריקים (0 בתים).
   - בלי `gold-flow-import.bat` מחכה עד 8 דקות למחשב של איש ה־IT לשעבר (218-221); "המחשב של איש ה־IT לשעבר עוד לא קלט" נכתב **רק ללוג בשרת** (220), לא לאתר.
10. **המחשב של איש ה־IT לשעבר** — `public/hashavshevet/gil-import.vbs`: כל 2 דקות, DOC בן 20 שניות ומעלה (45-46), מריץ `C:\Hash7\goldflow.bat`, מחכה 5 דק׳, ואז **מעביר רק את IMOVEIN.DOC ל־done גם כשהקליטה נכשלה** (71-77). PRM/HESHIN/ITEMIN נשארים.
11. **`auto_hash`** — לא קיים בקוד (grep ריק). ייווצר.

### 1.2 הזמנות רכש (מסמך 34) — היום ידני בלבד
1. קובץ: `src/modules/purchasing/rules/po-file.ts` (`buildPoFile`, 513 תווים), `server/orders.server.ts:379-399` `orderFile` (מסמן `file_at`, `hash_state='file'`).
2. נעילות: `saveOrder` 265, `cancelOrder` 344, `orderFile` 382 — כולן נועלות רק כש־`inHash` (verified/mismatch, שורה 52). אחרי הורדת קובץ (`file`) עוד אפשר לשמור (חוזר לטיוטה, 272), לבטל ולהוריד שוב.
3. קריאה חוזרת: `server/apply.server.ts:221-262` `verifyOrders`; `compareLines` (265…) משווה **לפי מיקום** (שורה i מול i).
4. `supplier_sku_map` — לא קיים (grep ריק). אישור (`approveOrder` 301) לא בודק שספק/פריט קיימים בחשבשבת.

### 1.3 התאמת דיו
- `src/lib/mes/rules/material-spec.ts:89` `JOINED` (`[A-Z]{1,3}[-\s]+\d+`), `codeTokens` 411-424, מפתח 641 (`^\d{2}(?=[A-Z])`). **לא מצאתי במאגר ביטוי שתופס MIT533 / USTR09 כ"פיצול קוד"** — המיקום המדויק נשאר שאלה לבוט המלאי.
- `po_due` נכתב ב־`orders.server.ts:331` (`l.due ?? o.head.due`) וב־`apply.server.ts:292` (מחשבשבת).

## 2. חלוקה ל־PR (קטנים, כל אחד עם בדיקה שנכשלת לפני ועוברת אחרי)

| # | תיקון | קבצים | הבדיקה שמוכיחה | לא אפשרי מהמאגר בלבד |
|---|---|---|---|---|
| PR1 | 4 — כפילות ו־`hash_sent_at` אטומי | `hash-sync.server.ts` (65-74 `for update skip locked`; 259 `and hash_sent_at is null returning id`, רק מה שחזר נכנס לקובץ), `hash-sync.ps1:182` → `isnull(Status,1)<>0` | `_test/db/hash-sync.test.ts`: שתי קריאות `files` מקבילות — תעודה בקובץ אחד בלבד; סקריפט: בדיקת טקסט שהשאילתות ב־85 וב־182 זהות | ריצה אמיתית מול Stock ב־MAIN_SERVER |
| PR2 | 2+3 — waiting.json עם סוג ומזהים; PRM לפני DOC; HESHIN/ITEMIN ריקים לא נכתבים | `hash-sync.ps1` (199-209: PRM קודם, DOC אחרון; קובץ ריק → מחיקת ישן), `waiting.json` = `{type:"note", batch, ids[], files[], before, maxStockId}` | בדיקת סקריפט (Pester/פרסר PS ב־`print-agent-check.yml` הקיים כדוגמה) על סדר הכתיבה; בדיקת `files` שמחזירה `type` | הסקריפט לא מעדכן את עצמו — התקנה מחדש בשרת ע״י הבעלים |
| PR3 | 1 — סוג קובץ אחד לריצה | `hash-sync.server.ts:204-207` + endpoint `files` מחזיר `type` (note / po34); הסקריפט מסרב לכתוב אם `waiting.json` מסוג אחר | DB test: ממתינות מקומי+חו״ל+PO → קובץ אחד מסוג אחד, השאר בדגל | — |
| PR4 | 10 — סטטוסים sent/imported/failed גם ל־PO | מיגרציה מוסיפה בלבד: `purchase_orders.hash_status` (nullable) ; `apply.server.ts` | DB test: מעבר sent→imported ו־sent→failed | — |
| PR5 | 5 — נעילה אחרי שליחה | `orders.server.ts` 265/344/382: לנעול גם ב־`sent` (לא רק `inHash`) | DB test: save/cancel/orderFile נכשלים ב־sent | — |
| PR6 | 6 — ספק ופריטים קיימים בחשבשבת | `apply.server.ts` / `rules/order.ts checkOrder`: stop כשמפתח ספק לא בקריאה האחרונה, או שורה בלי מק״ט שנמצא (רק שורות "מאומתות"; אין `supplier_sku_map`) | DB test עם snapshot מזויף | רשימת החשבונות/פריטים האמיתית — רק מסוכן ה־hash-query |
| PR7 | 7 — PRM של מסמך 34 | `po-file.ts` כבר נפרד; לחבר ל־hash-sync עם PRM משלו | בדיקה שה־PRM זהה בבתים לקובץ שנקלט ב־15–16.11 (קיימת) + שלא מתערבב עם PRM תעודה | **איזה PRM `-6` קורא ואם `-6` בכלל קולט 34** — רק במחשב של איש ה־IT לשעבר |
| PR8 | 8 — מתג `auto_hash` לבעלים בלבד | מיגרציה `purchase_settings.auto_hash boolean default false`; `api.ts` `purchaseSettingsSave` עם `requireRole(owner)` (כמו `hash-export.ts:339`) | DB test: admin נדחה, owner מצליח; כבוי → PO לא נכנס ל־pending | — |
| PR9 | 9 — דוח PO משווה את כל השורות בבת אחת | `apply.server.ts compareLines`: התאמה לפי מק״ט+מספר שורה, לא לפי מיקום | DB test: אותן שורות בסדר אחר → verified | — |
| PR10 | 11 — התראות | `hash-sync.ps1` מדווח `waitingSince`/איש ה־IT לשעבר ה־DOC ב־hello; משימת בעלים כמו `mail/stale-alert.server.ts`: waiting.json >15 דק׳, sent >30 דק׳, `last_seen` >2 ש׳, heartbeat מ־gil-import, שורה מיומן Masofon2 | DB test לכלל הזמנים (rules טהור, כמו `rules/mail-stale.ts`) | heartbeat ושגיאות Masofon2 דורשים שינוי `gil-import.vbs` והתקנה במחשב של איש ה־IT לשעבר |
| PR11 | 13 — ביקורת batch + sha256 + עותק בשרת | `buildHashFiles` מחזיר sha256 לכל קובץ ושומר ב־`hash_batches` (מיגרציה); הסקריפט שומר עותק ב־`%ProgramData%\GoldFlow\sent\<batch>` | DB test: sha256 תואם לבסיס64 | העותק בשרת — התקנה מחדש |
| PR12 | gil-import: done רק בהצלחה; הודעת "על המסך" לאתר | `gil-import.vbs` 71-77: מעביר את כל הקבצים, ל־`failed` כשאין שורת הצלחה ב־`H:\rep\Err`; `hash-sync.ps1:220` → `Call "error"` | לא ניתן בדיקה אוטומטית ל־VBS כאן; בדיקת טקסט + ריצה יבשה | התקנה ובדיקה במחשב של איש ה־IT לשעבר (10.20.30.26) |
| — | 12 — נקודת כשל יחידה | לא PR קוד. החלטה: קליטה בשרת כש־Hashavshevet client עובד ב־MAIN_SERVER | — | דורש התקנה בשרת |
| — | 14 — R00001/26 | קליטה ידנית ע״י איש ה־IT לשעבר או ריצה מבוקרת אחת אחרי PR1–PR8, בנוכחות | — | רק בחשבשבת |

**PR13 נפרד, מאוחר יותר — התאמת דיו:** פיצול קוד רק לזוגות סדרה מפורשים ול־PROCESS (לא MIT533/USTR09); יחס אריזה 1 ק״ג מול 2.5 ק״ג; `po_due` שווה לתאריך ההזמנה = אין תאריך אספקה (`orders.server.ts:331`, `apply.server.ts:292`); סגירת יתרות ישנות 14340 ו־14174 (סגירה בחשבשבת ידנית, לא בקוד). בדיקות ב־`_test/db/material-spec.test.ts`.

סדר מומלץ: PR1 → PR2 → PR3 → PR5 → PR4 → PR8 → PR6 → PR9 → PR7 (אחרי תשובות גיל) → PR10 → PR11 → PR12.

## 3. שאלות פתוחות — רק קריאה במחשב של איש ה־IT לשעבר עונה
1. **האם `-6` קולט מסמך 34, או רק תעודות משלוח?** ואיזה PRM מסמך 34 צריך (513 תווים כמו בחלון היבוא, או אחר)?
2. `C:\Hash7\goldflow.bat` — איזה פרמטר הוא מריץ (`-6` / `-118`), מאיזו תיקייה, ומה הוא עושה עם HESHIN/ITEMIN.
3. `C:\Hash7\masofon.ini` [commands] `-6` ו־`-118` — איזה PRM כל אחד קורא (שם וקידוד), ותאריך ה־`.bak` (ביטול בדיאלוג משחזר ממנו).
4. המשימה "GOLD FLOW gil-import" — משתמש, תדירות, "רק כשמחובר"; האם אפשר heartbeat לקובץ/לאתר בלי לשנות מדיניות PowerShell.
5. `H:\rep\Err` — מבנה הלוג `goldflow.bat.err.…LOG`, איזו שורה מבדילה הצלחה מכישלון, והאם אפשר לקרוא אותה מ־VBS.
6. האם קליטת 34 דרך `-6` שמה את המסמך בקבוע או בזמני (ב־20 בזמני המספר מתעלם).

בלי תשובות 1–3 אין PR7, ובלעדיו `auto_hash` נשאר כבוי.

## 4. בקשה לבוט המלאי (לשליחה ע״י הבעלים, ב־crosswalk grokclaudetomtomack, תשובה ל־#owm9c4)

> לבוט המלאי: בבקשה להריץ **קריאה בלבד** במחשב של איש ה־IT לשעבר (10.20.30.26) ולהדביק כאן את הפלט, **כל סיסמה / מפתח / סוד מוסתרים (*****)**. אסור לשנות שום דבר, אסור להריץ את הקליטה, ושום דבר לא נשלח לספקים.
> 1. `type C:\Hash7\goldflow.bat`
> 2. `type C:\Hash7\masofon.ini` — בעיקר הסעיף `[commands]`, הפקודות `-6` ו־`-118`, ואיזה קובץ PRM / פריסה כל אחת קוראת. גם `dir C:\Hash7\masofon.ini*` (תאריך ה־`.bak`).
> 3. `type` לכל קובץ פריסה / PRM ש־goldflow.bat או masofon.ini מפנים אליו.
> 4. `schtasks /query /tn "GOLD FLOW gil-import" /v /fo list`
> 5. `dir /o-d H:\rep\Err` ו־50 השורות האחרונות של הקובץ החדש ביותר (`powershell -c "Get-Content <file> -Tail 50"`, או לפתוח ולהעתיק).
> השאלה העיקרית: האם `-6` קולט מסמך 34 (הזמנת רכש) או רק תעודות משלוח, ואיזה PRM מסמך 34 צריך.
>
> Generated by Claude Code
