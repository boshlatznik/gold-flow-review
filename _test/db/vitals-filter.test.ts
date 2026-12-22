// מה נספר בציון המהירות: אדם שרואה את המסך. בדיקות אוטומטיות בחלון ממוזער הורידו את הציון על זמנים שאף עובד לא חווה (2.11)
import assert from "node:assert/strict";
import { test } from "node:test";
import { countsAsVisit } from "@/lib/vitals-filter";

const view = (over: { webdriver?: boolean; state?: string; x?: number; y?: number; flag?: string | null; blocked?: boolean } = {}) => ({
  navigator: { webdriver: over.webdriver ?? false },
  document: { visibilityState: over.state ?? "visible" },
  screenX: over.x ?? 0,
  screenY: over.y ?? 0,
  localStorage: {
    getItem: (key: string) => {
      if (over.blocked) throw new Error("blocked");
      return key === "gf-no-vitals" ? (over.flag ?? null) : null;
    },
  },
});

test("speed: a person's visit counts, also a slow one on any screen position; a minimized window that claims to be visible, a driven browser and a marked computer don't", () => {
  assert.equal(countsAsVisit(view()), true);
  assert.equal(countsAsVisit(view({ x: -1920, y: 0 })), true, "a window on a second screen to the left");
  assert.equal(countsAsVisit(view({ blocked: true })), true, "storage blocked: still counts");
  assert.equal(countsAsVisit(view({ x: -32000, y: -32000, state: "hidden" })), true, "a person minimized the window: the browser says hidden, and what was measured until then is real");
  assert.equal(countsAsVisit(view({ x: -32000, y: -32000 })), false, "minimized yet 'visible': nothing is painted there (first paint at 55 s, measured 2.11)");
  assert.equal(countsAsVisit(view({ webdriver: true })), false);
  assert.equal(countsAsVisit(view({ flag: "1" })), false, "GOLD-SERVER");
});
