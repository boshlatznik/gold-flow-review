// קובץ שלא נמצא ב־/assets לא נשמר בדפדפן לשנה (בעלים 9.11): הכלל חייב לבוא אחרי בדיקת הקבצים, אחרת הוא חל גם על קבצים קיימים
import assert from "node:assert/strict";
import { test } from "node:test";
import { noCacheMissingAssets } from "../../scripts/no-cache-missing-assets.mjs";

const base = () => ({ routes: [{ src: "/assets/(.*)", headers: { "cache-control": "public,max-age=31536000,immutable" }, continue: true }, { handle: "filesystem" }, { src: "/(.*)", dest: "/__server" }] });

test("a missing file under /assets isn't cached: the rule sits right after the file check, before the server, and once", () => {
  const { routes } = noCacheMissingAssets(noCacheMissingAssets(base()));
  const at = routes.findIndex((r) => r.handle === "filesystem");
  assert.deepEqual(routes[at + 1], { src: "/assets/.*", status: 404, headers: { "cache-control": "no-store" } });
  assert.equal(routes.filter((r) => r.status === 404).length, 1);
  assert.equal(routes[at + 2].dest, "/__server");
  assert.ok(routes[0].headers["cache-control"].includes("immutable"), "files that exist keep their long cache");
});

test("no file check in the config: stop the build, don't deploy without the rule", () => {
  assert.throws(() => noCacheMissingAssets({ routes: [] }), /filesystem/);
});
