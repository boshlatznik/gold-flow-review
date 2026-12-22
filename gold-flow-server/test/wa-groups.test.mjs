// The WhatsApp groups list for the deliveries-group picker (the owner 15.12.2026: "כן, רשימת קבוצות במסך"): only groups, their names, sorted;
// and the whatsapp module answers the site's special read only through it, and tells the site it can (caps=groups).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GROUPS_CHAT, groupsAsMessages } from "../app/src/wa-groups.mjs";

test("groups become read messages: id = the group id, body = its name; a person's chat is left out; sorted by name", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  const out = groupsAsMessages(
    {
      "120363900000000001@g.us": { id: "120363900000000001@g.us", subject: "משלוחים אות הזהב" },
      "972580000001-1500000001@g.us": { id: "972580000001-1500000001@g.us", subject: "אות הזהב צוות" },
      "972501111111@s.whatsapp.net": { id: "972501111111@s.whatsapp.net", subject: "not a group" },
    },
    now,
  );
  assert.deepEqual(
    out.map((m) => [m.id, m.body]),
    [
      ["972580000001-1500000001@g.us", "אות הזהב צוות"],
      ["120363900000000001@g.us", "משלוחים אות הזהב"],
    ],
  );
  assert.equal(out[0].at, now.toISOString());
  assert.equal(out[0].kind, "text");
  assert.deepEqual(groupsAsMessages(undefined), []);
});

test("the whatsapp module answers the groups read itself and says caps=groups; any other job goes to 1.2.3's runJob as before", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../app/src/modules/whatsapp.mjs"), "utf8");
  assert.equal(GROUPS_CHAT, "groups@list");
  assert.match(src, /caps=groups/);
  assert.match(src, /job\.chat !== GROUPS_CHAT\) return worker\.runJob\(job, \{ wa: client \}\)/);
  assert.match(src, /groupFetchAllParticipating\(\)/);
});
