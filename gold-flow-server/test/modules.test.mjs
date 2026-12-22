// The config's explicit lists (the owner 1.12 via the CTO: roles chosen in the install wizard, and the core starts only the listed modules).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseModules, MODULES, ROLES } from "../app/src/modules.mjs";

test("the roles of the install wizard", () => {
  assert.deepEqual(ROLES, ["main", "print", "erp", "whatsapp", "attendance", "kiosk", "ci", "supplier-print"]);
});

test("only the listed, compiled-in modules start, with their own settings; nothing starts by default", () => {
  const r = chooseModules({ roles: ["print"], modules: ["heartbeat", "shell", "heartbeat"], settings: { heartbeat: { everyMs: 5000 }, shell: { cmd: "x" } } });
  assert.deepEqual(r.run, [{ name: "heartbeat", settings: { everyMs: 5000 } }]);
  assert.deepEqual(r.unknown, ["shell"]);
  assert.deepEqual(r.roles, ["print"]);
  assert.deepEqual(r.problems, []);
  for (const config of [{}, { modules: "heartbeat" }, { modules: { heartbeat: {} } }, null]) {
    const none = chooseModules(config);
    assert.deepEqual(none.run, [], JSON.stringify(config));
    assert.match(none.problems[0], /no "modules" list/);
  }
  assert.deepEqual(chooseModules({ modules: [] }).run, []);
  assert.ok(MODULES.includes("heartbeat"));
});

test("an unknown role is reported, not kept; a roles value that is not a list is a problem", () => {
  const r = chooseModules({ roles: ["main", "admin"], modules: [] });
  assert.deepEqual([r.roles, r.unknownRoles], [["main"], ["admin"]]);
  assert.match(chooseModules({ roles: "main", modules: [] }).problems[0], /"roles" must be a list/);
});
