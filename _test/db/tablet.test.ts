// אפליקציית הטאבלט עם מסך העובד (בעלים 26.10.2026, docs/gold-app/tablet-app.md): זיהוי האפליקציה ותחנת הבית. ניתוק אחרי 20 דקות בלי נגיעה בוטל (בעלים 22.11).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as tabletRules from "@/lib/mes/rules/tablet";
import { MIN_ANDROID, androidTooOld, cameraInput, cameraProblem, installAction, newerVersion, offerTabletInstall, readHome, readRelease, tabletInfo, tabletStart } from "@/lib/mes/rules/tablet";

test("a photo in the tablet app stays inside the app (owner 4.11: the camera didn't open): the site's 'צילום' inputs and only them, the same ones the app treats as a camera (CameraPick); a failure names its reason", () => {
  const input = (over: Partial<Parameters<typeof cameraInput>[0]> = {}) => ({ type: "file", accept: "image/*", capture: true, disabled: false, ...over });
  assert.equal(cameraInput(input()), true);
  assert.equal(cameraInput(input({ accept: "image/jpeg,image/png" })), true);
  assert.equal(cameraInput(input({ accept: ".jpg" })), true);
  assert.equal(cameraInput(input({ accept: "" })), true, "no type: a camera, like CameraPick");
  assert.equal(cameraInput(input({ capture: false })), false, "'קובץ או תמונה' stays the file picker");
  assert.equal(cameraInput(input({ accept: "application/pdf" })), false);
  assert.equal(cameraInput(input({ accept: ".pdf,.ai" })), false);
  assert.equal(cameraInput(input({ disabled: true })), false);
  assert.equal(cameraInput(input({ type: "text" })), false);
  assert.equal(cameraProblem("NotAllowedError"), "denied");
  assert.equal(cameraProblem("SecurityError"), "denied");
  assert.equal(cameraProblem("NotFoundError"), "none");
  assert.equal(cameraProblem("OverconstrainedError"), "none");
  assert.equal(cameraProblem("NotReadableError"), "busy");
  assert.equal(cameraProblem(""), "busy");
});

const UA = "Mozilla/5.0 (Linux; Android 13; SM-X200 Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Safari/537.36 GoldFlowTablet/1.0.3 (station; SM-X200; Android 13)";

test("tablet app is recognised by its user-agent token — version, mode, model; a normal browser / phone is not a tablet", () => {
  assert.deepEqual(tabletInfo(UA), { version: "1.0.3", mode: "station", model: "SM-X200", android: "13" });
  // בלי סוגריים (גרסה ישנה של המעטפת) — עדיין טאבלט, מצב תחנה
  assert.deepEqual(tabletInfo("Mozilla/5.0 GoldFlowTablet/2.1"), { version: "2.1", mode: "station", model: "", android: "" });
  // מצב כניסה (תכנית הנוכחות) — אותה אפליקציה
  assert.equal(tabletInfo("x GoldFlowTablet/1.0 (entrance; Lenovo TB-X606F; Android 10)")?.mode, "entrance");
  for (const ua of ["", "Mozilla/5.0 (Linux; Android 13; SM-S911B) Chrome/120 Mobile Safari/537.36", "Mozilla/5.0 GoldFlowTabletX/1.0", "GoldFlowTablet/"]) assert.equal(tabletInfo(ua), null, ua);
});

test("no sign-out when the screen isn't touched (owner 22.11: \"תבטל את ההודעה של הטאבלט על יציאה כי לא נגעו\"): no idle rule, no warning window in the app, no texts; switching worker stays", () => {
  assert.equal("idleState" in tabletRules, false, "no idle rule");
  const src = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  assert.doesNotMatch(src("src/routes/_app.tsx"), /TabletIdle/, "nothing on every screen counts the minutes");
  const mode = src("src/components/tablet-mode.tsx");
  assert.doesNotMatch(mode, /setInterval|alertdialog/, "no timer, no warning window");
  assert.match(mode, /export function TabletSwitch/, "'החלפת עובד' stays");
  for (const book of ["he", "en", "th", "hi"]) assert.doesNotMatch(src(`src/lib/i18n/${book}.ts`), /tablet\.idleTitle|tablet\.stillHere/, `${book}: no idle texts`);
});

test("home station: kept per tablet; '/' opens its queue (with the machine) — for a worker only when the machine is still theirs; otherwise the stations list", () => {
  const home = readHome(JSON.stringify({ centerId: "glue", machineId: "m-glue-1" }));
  assert.deepEqual(home, { centerId: "glue", machineId: "m-glue-1" });
  for (const raw of [null, "", "{", "[]", JSON.stringify({ centerId: "" }), JSON.stringify({ centerId: 5 }), JSON.stringify({ centerId: "../x" })]) assert.equal(readHome(raw), null, String(raw));
  const worker = { role: "operator" as const, machines: [{ id: "m-glue-1", centerId: "glue" }] };
  assert.equal(tabletStart(home, worker), "/queue/glue?machineId=m-glue-1");
  // המכונה כבר לא שלו (הוסרה ההרשאה / עובד של תחנה אחרת) — לרשימת התחנות, לא למסך שנחסם
  assert.equal(tabletStart(home, { role: "operator", machines: [{ id: "m-die-1", centerId: "die" }] }), "/centers");
  // מנהל רואה כל תחנה
  assert.equal(tabletStart(home, { role: "manager", machines: [] }), "/queue/glue?machineId=m-glue-1");
  // תחנת בית בלי מכונה מסוימת
  assert.equal(tabletStart({ centerId: "print", machineId: "" }, { role: "manager", machines: [] }), "/queue/print?machineId=");
  assert.equal(tabletStart(null, worker), "/centers");
});

test("'עדכון אפליקציה' (owner 27.10): the site publishes the fixed-key APK with a version.json whose sha256 matches it — the tablet refuses a file that doesn't match", () => {
  const v = JSON.parse(readFileSync("public/tablet/version.json", "utf8"));
  assert.equal(v.url, "/tablet/gold-flow-tablet.apk");
  // רק גרסה חתומה במפתח הקבוע — גרסת debug לא מתעדכנת על אפליקציה מותקנת
  assert.equal(v.signed, "fixed");
  assert.ok(Number.isInteger(v.versionCode) && v.versionCode > 0, "versionCode");
  assert.equal(v.versionName, `1.0.${v.versionCode}`);
  const apk = readFileSync("public/tablet/gold-flow-tablet.apk");
  assert.equal(apk.subarray(0, 2).toString("latin1"), "PK", "an APK is a zip");
  assert.equal(createHash("sha256").update(apk).digest("hex"), v.sha256);
  assert.deepEqual(readRelease(v), { versionCode: v.versionCode, versionName: v.versionName, sha256: v.sha256, url: v.url });
});

test("'הורדה והתקנה' in ניהול → טאבלטים (owner 29.10): in the app — its own update; an old app without it — the manager menu; a normal browser — download the APK; nothing newer — up to date", () => {
  const good = { versionCode: 5, versionName: "1.0.5", sha256: "a".repeat(64), url: "/tablet/gold-flow-tablet.apk", signed: "fixed" };
  const r = readRelease(good);
  assert.deepEqual(r, { versionCode: 5, versionName: "1.0.5", sha256: "a".repeat(64), url: "/tablet/gold-flow-tablet.apk" });
  // debug, קובץ מאתר אחר, sha חסר — לא מציעים
  for (const bad of [null, [], { ...good, signed: "debug" }, { ...good, url: "https://evil.example/x.apk" }, { ...good, url: "/tablet/../x.apk" }, { ...good, sha256: "zz" }, { ...good, versionCode: 0 }, { ...good, versionName: "x" }])
    assert.equal(readRelease(bad), null, JSON.stringify(bad));
  assert.ok(newerVersion("1.0.10", "1.0.9"));
  assert.ok(!newerVersion("1.0.4", "1.0.4"));
  assert.ok(!newerVersion("1.0.4", "1.0.5"));
  assert.equal(installAction(null, null), "none");
  assert.equal(installAction(r, null), "download");
  assert.equal(installAction(r, { version: "1.0.4", canUpdate: true }), "update");
  assert.equal(installAction(r, { version: "1.0.4", canUpdate: false }), "menu");
  assert.equal(installAction(r, { version: "1.0.5", canUpdate: true }), "current");
  assert.equal(installAction(r, { version: "1.0.6", canUpdate: false }), "current");
});

test("install button on the login screen (owner 29.10: 'שכפתור ההתקנה יופיע באתר גם ללא האפליקציה'): an Android tablet's browser — also Chrome's desktop mode on a touch tablet; not a phone, a PC, an iPad or the app itself", () => {
  const tablets = [
    "Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 10; Lenovo TB-X606F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0 Safari/537.36",
  ];
  for (const ua of tablets) assert.equal(offerTabletInstall(ua, 5), true, ua);
  // Chrome בטאבלט גדול — "אתר למחשב"
  const desktopMode = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
  assert.equal(offerTabletInstall(desktopMode, 5), true);
  assert.equal(offerTabletInstall(desktopMode, 0), false, "a Linux PC without touch");
  const not = [
    "Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0",
    "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    `${tablets[0]} GoldFlowTablet/1.0.5 (station; SM-X200; Android 13)`,
    "",
  ];
  for (const ua of not) assert.equal(offerTabletInstall(ua, 5), false, ua);
});

test("a tablet too old for the app (owner 3.11, Lenovo: 'Parse error'): the site names its Android version instead of offering a file Android can't parse; the limit is the one the app is built with", () => {
  const ua = (android: string) => `Mozilla/5.0 (Linux; Android ${android}; Lenovo TB-X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/106.0.0.0 Safari/537.36`;
  assert.equal(androidTooOld(ua("6.0.1")), "6.0.1");
  assert.equal(androidTooOld(ua("5.1")), "5.1");
  assert.equal(androidTooOld(ua("7.0")), "");
  assert.equal(androidTooOld(ua("10")), "", "not 1 from 10");
  assert.equal(androidTooOld("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36"), "", "desktop mode doesn't say, so the file is still offered");
  assert.equal(androidTooOld(""), "");
  assert.equal(offerTabletInstall(ua("6.0.1"), 5), true, "the card still shows, with the reason");
  // אנדרואיד 7 = API 24. כשהמספר בבנייה משתנה, גם ההודעה באתר
  assert.equal(MIN_ANDROID, 7);
  assert.match(readFileSync("android/app/build.gradle", "utf8"), /minSdk 24\b/);
});
