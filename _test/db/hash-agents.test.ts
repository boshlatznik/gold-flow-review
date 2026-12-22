// סוכנים מחשבשבת (בעלים 29.10.2026: "התאמת הסוכנים מהחשבשבת לתוך GOLD FLOW - תשייך כל לקוח לסוכן שלו"): קובץ הסוכנים
// מחשבשבת מול כרטיסי הלקוחות — התאמה לפי מספר לקוח / ח.פ. / שם; הצעת סוכן GOLD FLOW לפי השם ("סוכנת ב" ← "סוכנת ב");
// סוכן שעזב בחשבשבת לא מוצע; השיוך שאושר נשמר, ורק למנהלי מכירות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { parseCsv, parseHashAgentsCsv, suggestAgentUser } from "@/lib/mes/rules/hash-agents";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// כמו שהסקריפט בשרת חשבשבת כותב (Export-Csv: BOM, מרכאות, "" בתוך מרכאות, CRLF)
const CSV = [
  '﻿"AccountKey","FullName","TaxFileNum","City","Agent","AgentName","AgentActive","LastDoc"',
  '"10434","לקוח כג","519000236","מודיעין","8","סוכנת ב","1","10/22/2026 12:00:00 AM"',
  '"10404","לקוח כג בע""מ","519000244","מודיעין","2","סוכנת ד","0",""',
  '"10194","לקוח ב בע""מ","514000001","","10","סוכן ג","1","10/20/2026 12:00:00 AM"',
  '"11000","פרחי הגליל בע""מ","","צפת","8","סוכנת ב","1","9/01/2026 12:00:00 AM"',
  '"11001","לקוח בלי סוכן בע""מ","","","0","","1",""',
  '"11002","לקוח יג בע""מ","","","3","לקוח יג בע""מ","0",""',
].join("\r\n");

test("hash agents file: parsed like PowerShell's Export-Csv; a GOLD FLOW agent is suggested only when its name is in the Hashavshevet name, and only one", () => {
  assert.deepEqual(parseCsv('"a","b ""c""",d\r\n"1",,"x,y"\r\n'), [["a", 'b "c"', "d"], ["1", "", "x,y"]]);
  const accounts = parseHashAgentsCsv(CSV);
  assert.equal(accounts.length, 6);
  assert.deepEqual(
    accounts.map((a) => [a.key, a.agentNo, a.agentActive]),
    [["10434", 8, true], ["10404", 2, false], ["10194", 10, true], ["11000", 8, true], ["11001", 0, true], ["11002", 3, false]],
  );
  assert.equal(accounts[1]!.name, 'לקוח כג בע"מ');
  const users = [
    { userId: "u-agentb", name: "סוכנת ב" },
    { userId: "u-tamir", name: "עובד" },
  ];
  assert.equal(suggestAgentUser("סוכנת ב", users), "u-agentb");
  assert.equal(suggestAgentUser("סוכן ג", users), "");
  assert.equal(suggestAgentUser("סוכנת ב", [...users, { userId: "u-limor2", name: "סוכנת ב" }]), "", "two matches — chosen by hand");
  assert.throws(() => parseHashAgentsCsv('"x","y"\r\n"1","2"'), /AccountKey/);
});

test("the server script that writes the agents file only reads: one SELECT, no writing statement, the CSV is the only file; BOM for PowerShell 5.1; its columns are the ones the panel reads", async () => {
  const { readFileSync } = await import("node:fs");
  const script = readFileSync("public/hashavshevet/hash-agents.ps1", "utf8");
  assert.equal(script.charCodeAt(0), 0xfeff, "BOM");
  assert.doesNotMatch(script, /\b(insert|update|delete|drop|alter|truncate|merge|exec(ute)?)\s/i, "no writing SQL");
  assert.equal((script.match(/Export-Csv|Out-File|Set-Content|Add-Content/g) ?? []).join(","), "Export-Csv", "writes only the CSV");
  for (const col of ["AccountKey", "FullName", "TaxFileNum", "City", "Agent", "AgentName", "AgentActive", "LastDoc"]) assert.match(script, new RegExp(`\\b${col}\\b`), col);
});

test("hash agents → customer cards (owner 29.10): matched by customer number, tax id or name; each Hashavshevet agent with its GOLD FLOW suggestion; the approved choice is saved, only for sales managers", async () => {
  const uid = `ha-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סוכנים" }));
  const agentb = `ha-l-${crypto.randomUUID().slice(0, 6)}`;
  const tamir = `ha-t-${crypto.randomUUID().slice(0, 6)}`;
  const worker = `ha-w-${crypto.randomUUID().slice(0, 6)}`;
  for (const [id, name] of [[agentb, "סוכנת ב"], [tamir, "עובד"], [worker, "אחראי משמרת"]] as const) {
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  }
  await raw(
    `insert into members (user_id, plant_id, display_name, role, roles) values ($1, $4, 'סוכנת ב', 'manager', 'sales'), ($2, $4, 'עובד', 'manager', 'sales'), ($3, $4, 'אחראי משמרת', 'manager', 'production')`,
    [agentb, tamir, worker, p.plantId],
  );
  const cardId = async (name: string, customerNo = "", taxId = "") => {
    const id = crypto.randomUUID();
    await raw(`insert into customers (id, plant_id, name, customer_no, tax_id) values ($1, $2, $3, $4, $5)`, [id, p.plantId, name, customerNo, taxId]);
    return id;
  };
  // by customer number (the card name has "2021" — by name it would not match: two accounts are "לקוח כג")
  const din = await cardId('לקוח כג 2021 בע"מ', "10434");
  // by tax id
  const custb = await cardId("לקוח ב", "", "514000001");
  // by name
  const galil = await cardId('פרחי הגליל בע"מ');
  const none = await cardId('לקוח בלי סוכן בע"מ');
  await cardId("לקוח שאין בחשבשבת");

  const view = must(await api.previewHashAgents({ csv: CSV }));
  assert.equal(view.matched, 4, "דין, לקוח ב, פרחי הגליל, בלי סוכן");
  assert.equal(view.noAgent, 1);
  assert.deepEqual(
    view.rows.map((r) => `${r.name}:${r.agentNo}:${r.how}`).sort(),
    ['לקוח ב:10:tax', 'לקוח כג 2021 בע"מ:8:key', 'פרחי הגליל בע"מ:8:name'],
  );
  assert.deepEqual(
    view.agents.map((a) => `${a.no} ${a.name} ${a.active ? "פעיל" : "לא פעיל"} ${a.accounts}/${a.cards} → ${a.suggestedUserId === agentb ? "סוכנת ב" : a.suggestedUserId || "—"}`),
    ["8 סוכנת ב פעיל 2/2 → סוכנת ב", "10 סוכן ג פעיל 1/1 → —", "2 סוכנת ד לא פעיל 1/0 → —", '3 לקוח יג בע"מ לא פעיל 1/0 → —'],
  );
  assert.deepEqual(view.users.map((u) => u.name).sort(), ["סוכנת ב", "עובד"], "only sales managers can be agents");

  // owner 30.10 ("לרשום על הלקוח את סוכן חשבשבת"): 8 → סוכנת ב (the suggestion); 10 — אורן has no user here: only the
  // Hashavshevet agent goes on the card ("" = no GOLD FLOW agent)
  const pick: Record<number, string> = { 8: agentb, 10: "" };
  const assignments = view.rows
    .filter((r) => r.agentNo in pick)
    .map((r) => ({ customerId: r.customerId, agentUserId: pick[r.agentNo]!, hashAgentNo: r.agentNo, hashAgentName: r.agentName }));
  assert.deepEqual(must(await api.applyHashAgents({ assignments })), { customers: 3, created: 0 });
  const cardOf = async (id: string) => {
    const r = (await raw(`select agent_user_id, hash_agent_no, hash_agent_name from customers where id = $1`, [id]))[0] as { agent_user_id: string | null; hash_agent_no: number | null; hash_agent_name: string };
    return `${r.agent_user_id === agentb ? "סוכנת ב" : r.agent_user_id ?? "—"} | ${r.hash_agent_no ?? "—"} ${r.hash_agent_name}`.trim();
  };
  assert.equal(await cardOf(din), "סוכנת ב | 8 סוכנת ב");
  assert.equal(await cardOf(galil), "סוכנת ב | 8 סוכנת ב");
  assert.equal(await cardOf(custb), "— | 10 סוכן ג", "no GOLD FLOW user — the Hashavshevet agent is on the card");
  assert.equal(await cardOf(none), "— | —", "no agent in Hashavshevet — untouched");
  assert.deepEqual(must(await api.applyHashAgents({ assignments })), { customers: 0, created: 0 }, "again — nothing changes");
  // the next preview shows what is already on the card; the customers screen shows the Hashavshevet agent
  const again = must(await api.previewHashAgents({ csv: CSV }));
  assert.deepEqual([again.rows.find((r) => r.customerId === din)!.currentUserId, again.rows.find((r) => r.customerId === custb)!.currentHashAgentNo], [agentb, 10]);
  const board = must(await api.customerBoard());
  assert.equal(board.find((c) => c.id === custb)!.hashAgentName, "סוכן ג");
  // later אורן gets a user — choosing him keeps the Hashavshevet agent and sets the GOLD FLOW one
  assert.deepEqual(must(await api.applyHashAgents({ assignments: [{ customerId: custb, agentUserId: tamir, hashAgentNo: 10, hashAgentName: "סוכן ג" }] })), { customers: 1, created: 0 });
  assert.equal((await cardOf(custb)).split(" | ")[1], "10 סוכן ג");

  // a manager without the sales role is not an agent
  const refused = await api.applyHashAgents({ assignments: [{ customerId: none, agentUserId: worker, hashAgentNo: 9, hashAgentName: "ניב הראל" }] });
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /מנהל מכירות/);
  // a sales manager can't run it (owner / admin only)
  asUser(agentb);
  assert.equal((await api.previewHashAgents({ csv: CSV })).ok, false);
  asUser(uid);
});

test("an agent whose customers have no card here (owner 8.11, agent 4): the preview lists them, and applying opens their cards with the agent, so the agent is offered in the workers screen", async () => {
  const uid = `ha4-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל סוכן 4" }));
  const csv = ['"AccountKey","FullName","TaxFileNum","City","Agent","AgentName","AgentActive","LastDoc"', '"10138","אלינר ציוד משרדי","519000251","נתניה","4","סוכן ארבע","0","2026-01-01"'].join("\n");
  const view = must(await api.previewHashAgents({ csv }));
  assert.deepEqual(view.missing.map((m) => [m.key, m.name, m.agentNo]), [["10138", "אלינר ציוד משרדי", 4]]);
  assert.equal(view.agents[0]!.accounts, 1);
  const done = must(await api.applyHashAgents({ assignments: [], create: view.missing.map((m) => ({ ...m, agentUserId: "" })) } as never));
  assert.deepEqual(done, { customers: 0, created: 1 });
  const again = must(await api.applyHashAgents({ assignments: [], create: view.missing.map((m) => ({ ...m, agentUserId: "" })) } as never));
  assert.equal(again.created, 0, "not twice");
  const { hashAgents } = must(await api.listPeople({} as never));
  assert.deepEqual(hashAgents.map((a) => [a.no, a.name, a.customers]), [[4, "סוכן ארבע", 1]]);
  assert.equal(must(await api.previewHashAgents({ csv })).missing.length, 0, "now it has a card");
  // משיכה ישירה מחשבשבת: אותה בדיקה בלי קובץ
  const pulled = must(await api.previewHashAgents({ csv: "", accounts: [{ key: "10442", name: "דפוס עדין", taxId: "519000269", city: "", phone: "", agentNo: 4, agentName: "סוכן ארבע", agentActive: false, lastDoc: null }] } as never));
  assert.deepEqual(pulled.missing.map((m) => [m.key, m.name]), [["10442", "דפוס עדין"]]);
  assert.equal(pulled.agents[0]!.active, false);
});
