// שפת המסך (בעלים 16.11: "שפה נוספת אנגלית לכל המסכים יחד עם עברית. שאר השפות נועדו רק למסכי העובדים")
import assert from "node:assert/strict";
import { test } from "node:test";
import { EN_SCREENS, MANAGER_LANGS, screenLang, screenLangs } from "@/lib/i18n/screen-lang";
import { READY_LANGS } from "@/lib/i18n/t";

test("worker screens offer every language; other screens Hebrew and English only — English where the screen is fully translated, Thai / Hindi fall back to Hebrew", () => {
  // מסך עובד: כל השפות, והבחירה חלה
  assert.deepEqual(screenLangs(true, "/station/x", READY_LANGS), ["he", "en", "th", "hi"]);
  for (const lang of READY_LANGS) assert.equal(screenLang(true, lang, "/station/x"), lang);
  // מסך מנהל שעוד לא תורגם: עברית בלבד, גם כשנבחרה אנגלית / תאית
  assert.deepEqual(screenLangs(false, "/release", READY_LANGS), ["he"]);
  for (const lang of READY_LANGS) assert.equal(screenLang(false, lang, "/release"), "he");
  // מסך מנהל שתורגם: עברית ואנגלית — לא תאית / הינדי
  EN_SCREENS.push(/^\/release$/);
  try {
    assert.deepEqual(screenLangs(false, "/release", READY_LANGS), MANAGER_LANGS);
    assert.deepEqual(MANAGER_LANGS, ["he", "en"]);
    assert.equal(screenLang(false, "en", "/release"), "en");
    assert.equal(screenLang(false, "th", "/release"), "he");
    assert.equal(screenLang(false, "hi", "/release"), "he");
    assert.equal(screenLang(false, "en", "/order"), "he", "another screen not translated yet");
  } finally {
    EN_SCREENS.pop();
  }
});
