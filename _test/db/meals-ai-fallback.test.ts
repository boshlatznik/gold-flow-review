// Incident 13.12.2026 (the owner: "גם הבוט יכל להציל את המצב!!! גם לא שלחת לי וואטסאפ עם התקלה!!!"): the menu photo arrived at 10:03, xAI refused
// it with 403 (the xAI team's credit was used up) while the Vercel AI Gateway had credit, nothing tried another provider, and the alert went
// by mail only ("no owner WhatsApp number set", and the mail did not say so). Here: xAI refused -> the Gateway; the menu model
// refused -> the next vision model;  a mail with no number says where to set it;
// the morning credit check tells the owner once. Fake fetch, mail into a sink, nothing goes out for real.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { aiFetch } from "@/lib/mes/ai/client";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const sink: { to: string[]; subject: string; text: string }[] = [];
(globalThis as { __nativMailSink__?: unknown[] }).__nativMailSink__ = sink;
process.env.MEALS_AUTOMATION_ENABLED = "true";
process.env.MEALS_AUTOMATION_DRY_RUN = "false";

function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  return fn().finally(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

const XAI_403 = JSON.stringify({ code: "permission-denied", error: "Your team has either used all available credits or reached its monthly spending limit." });
const ok = (content: string, model = "") => new Response(JSON.stringify({ model, choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });

test("xAI refuses (403, no credit) and the Gateway has a token: the same request goes through the Gateway with its fallback models; before: the 403 came back", async () => {
  const calls: { url: string; model: string; models?: string[]; auth: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    calls.push({ url, model: b.model, models: b.models, auth: String((init.headers as Record<string, string>).Authorization) });
    return url.includes("api.x.ai") ? new Response(XAI_403, { status: 403 }) : ok("{}");
  }) as unknown as typeof fetch;
  // the route is xAI (the Gateway is not the first choice: no API key and the OIDC token is only an env value here)
  await withEnv({ AI_GATEWAY_API_KEY: undefined, VERCEL_OIDC_TOKEN: undefined, XAI_API_KEY: "xai-test", AI_FALLBACK_MODELS: undefined }, async () => {
    const res0 = await aiFetch({ model: "spacexai/grok-4.20-non-reasoning", messages: [] }, { fetcher });
    assert.equal(res0.status, 403, "no Gateway token at all: nothing else to try, the refusal comes back");
    calls.length = 0;
    process.env.AI_GATEWAY_API_KEY = "gw-test";
  });
  // a Gateway key that the route did not pick (the Gateway refused a minute ago) is still the second provider: simulate with the xAI route forced by direct=false + key
  await withEnv({ AI_GATEWAY_API_KEY: undefined, VERCEL_OIDC_TOKEN: "oidc-test", XAI_API_KEY: "xai-test", AI_FALLBACK_MODELS: undefined }, async () => {
    // force the xAI route: the Gateway "refused lately"
    const refuse = (async (url: string, init: RequestInit) => {
      calls.push({ url, model: JSON.parse(String(init.body)).model, auth: "" });
      return url.includes("ai-gateway") ? new Response("no", { status: 401 }) : new Response(XAI_403, { status: 403 });
    }) as unknown as typeof fetch;
    await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher: refuse });
    calls.length = 0;
    const res = await aiFetch({ model: "spacexai/grok-4.20-non-reasoning", messages: [] }, { fetcher });
    assert.equal(res.status, 200, "answered through the Gateway");
    assert.deepEqual(
      calls.map((c) => [c.url.includes("ai-gateway") ? "gateway" : "xai", c.model]),
      [["xai", "grok-4.20-non-reasoning"], ["gateway", "spacexai/grok-4.20-non-reasoning"]],
    );
    assert.deepEqual(calls[1]!.models, ["anthropic/claude-sonnet-5.5", "google/gemini-3.5-flash"], "the Gateway's own fallbacks too");
    assert.equal(calls[1]!.auth, "Bearer oidc-test");
    // direct (owner 2.11: Grok only for the free text) is never rerouted
    calls.length = 0;
    const d = await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher, direct: true });
    assert.equal(d.status, 403);
    assert.equal(calls.length, 1);
  });
});

test("the menu reading: the menu model refused -> the next vision model reads the photo; every model refused -> the reason names each model", async () => {
  const { mealsVision, useMealsVision } = await import("@/modules/meals/server/vision.server");
  useMealsVision(null);
  const answer = JSON.stringify({ categories: [{ key: "mains", items: [{ he: "שניצל", written: "שניצל", box: { x: 0.5, y: 0.1, w: 0.3, h: 0.04 } }] }], unclear: [] });
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  let claude = true;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    seen.push(`${url.includes("ai-gateway") ? "gw" : "xai"}:${b.model}`);
    if (b.model.includes("grok")) return new Response(XAI_403, { status: 403 });
    if (b.model.startsWith("anthropic/") && claude) return Array.isArray(b.messages?.[1]?.content) ? ok(answer, b.model) : ok("{}", b.model);
    return new Response("busy", { status: 503 });
  }) as unknown as typeof fetch;
  try {
    await withEnv({ AI_GATEWAY_API_KEY: "gw-test", XAI_API_KEY: undefined, MEALS_VISION_MODEL: undefined, MEALS_VISION_FALLBACKS: undefined }, async () => {
      const read = await mealsVision().transcribe({ image: { mime: "image/jpeg", data: "AAAA" } });
      assert.deepEqual(read?.categories[0]?.items.map((i) => i.he), ["שניצל"], "read by the fallback model");
      // the second reading (Claude, 14.12) starts with the first; the menu model refused, so Claude's answer is the chain's and is not compared
      assert.ok(seen.includes("gw:spacexai/grok-4.20-non-reasoning") && seen.includes("gw:anthropic/claude-sonnet-5.5"), seen.join(","));
      claude = false;
      await assert.rejects(mealsVision().transcribe({ image: { mime: "image/jpeg", data: "AAAA" } }), (e: Error) => {
        assert.match(e.message, /403.*grok-4\.20.*503.*claude-sonnet-5\.5.*503.*gemini-3\.5-flash/);
        return true;
      });
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

async function plant(name: string) {
  const uid = `af-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`, [p.plantId]);
  await raw(`insert into meal_settings (plant_id, cutoff_minute) values ($1, 660) on conflict (plant_id) do update set cutoff_minute = 660`, [p.plantId]);
  const { sealSecret } = await import("@/lib/mes/mail/secret.server");
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values ($1, $2, 'gmail', 'office@gold.test', 'connected', 'gmail', $3)`, [`gmail-${p.plantId}`, p.plantId, sealSecret("abcdabcdabcdabcd")]);
  await raw(`update meal_auto_settings set enabled = false`);
  await raw(`insert into meal_auto_settings (plant_id, enabled, dry_run, owner_chat, owner_email) values ($1, true, false, '', 'tom@t.test')`, [p.plantId]);
  return { plantId: p.plantId as string, uid };
}
const at = (hm: string, day = "2026-11-26") => new Date(`${day}T${hm}:00+02:00`);

test("no WhatsApp number for the owner (13.12: the alert went by mail and did not say why): the mail says where to set it; with the number it is WhatsApp", async () => {
  const { alertTom, autoSettings, tomChat, OWNER_CHAT_LINK } = await import("@/modules/meals/server/automation.server");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const { plantId } = await plant("מפעל וואטסאפ");
  await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [plantId, at("09:59").toISOString()]);
  let s = await autoSettings(sql, plantId);
  assert.equal(await tomChat(sql, s), "");
  sink.length = 0;
  assert.equal(await alertTom(sql, s, "2026-11-26", "y:1", "תקלה", at("10:00")), "mail");
  assert.ok(sink[0]!.text.startsWith("תקלה") && sink[0]!.text.includes(OWNER_CHAT_LINK), "the mail says where to set the number");
  await raw(`update meal_auto_settings set owner_chat = '972507654321@c.us' where plant_id = $1`, [plantId]);
  s = await autoSettings(sql, plantId);
  assert.equal(await alertTom(sql, s, "2026-11-26", "y:2", "תקלה", at("10:00")), "whatsapp");
  sink.length = 0;
  await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [plantId, at("09:30").toISOString()]);
  s = await autoSettings(sql, plantId);
  assert.equal(await alertTom(sql, s, "2026-11-26", "y:3", "תקלה", at("10:00")), "mail");
  assert.equal(sink[0]!.text, "תקלה", "worker down with a number set: no 'set your number' line");
});

test("the morning AI credit check: low Gateway balance or xAI refusing -> one WhatsApp to the owner with where to top up; all fine -> nothing", async () => {
  const { creditTrouble, useAiCreditProbe, GATEWAY_CREDIT_LINK } = await import("@/modules/meals/server/ai-credit.server");
  assert.deepEqual(creditTrouble({ gateway: 40, xai: "ok" }, 5), []);
  assert.deepEqual(creditTrouble({ gateway: null, xai: null }, 5), [], "nothing configured is not news every morning");
  assert.equal(creditTrouble({ gateway: 2.5, xai: "ok" }, 5).length, 1);
  assert.equal(creditTrouble({ gateway: null, xai: "403 no credit" }, 5).length, 2, "xAI refused and no Gateway to back it up");

  const { tick } = await import("@/modules/meals/server/automation.server");
  const { plantId, uid } = await plant("מפעל קרדיט");
  await raw(`update members set phone = '0541234567' where plant_id = $1 and user_id = $2`, [plantId, uid]);
  await raw(`update meal_wa_jobs set status = 'done' where status in ('pending', 'taken')`);
  await raw(`update meal_auto_settings set relay_seen_at = $2::timestamptz where plant_id = $1`, [plantId, at("06:59").toISOString()]);
  let probes = 0;
  useAiCreditProbe(async () => (probes++, { gateway: 1.2, xai: "403 Your team has either used all available credits" }));
  try {
    await tick(at("06:00"));
    assert.equal(probes, 0, "not before 06:30");
    await tick(at("07:00"));
    await tick(at("07:05"));
    assert.equal(probes, 1, "once a day");
    const wa = (await raw(`select chat, body from meal_wa_jobs where plant_id = $1 and idem like 'owner:ai-credit:%'`, [plantId])) as { chat: string; body: string }[];
    assert.equal(wa.length, 1);
    assert.equal(wa[0]!.chat, "972541234567@c.us");
    assert.ok(wa[0]!.body.includes("$1.20") && wa[0]!.body.includes(GATEWAY_CREDIT_LINK) && wa[0]!.body.includes("xAI"));
  } finally {
    useAiCreditProbe(null);
  }
});

test("14.12.2026: one model read 39 dishes from a page of 23 lines, with a salads category that is not on the page; a second model reads too, the category only one saw is not posted, and the owner gets the photo", async () => {
  const { crossCheck, texts } = await import("@/modules/meals/rules/automation");
  const box = { x: 0.5, y: 0.1, w: 0.3, h: 0.04 };
  const it = (he: string) => ({ he, written: he, box });
  const mains = ["עוף בגריל", "עוף בדבש", "פרגיות"].map(it);
  const sides = ["אורז לבן", "קוסקוס"].map(it);
  const salads = ["קולסלאו", "חומוס", "טחינה"].map(it);
  const grok = { categories: [{ key: "mains" as const, items: mains }, { key: "sides" as const, items: sides }, { key: "salads" as const, items: salads }], unclear: [] };
  const claude = { categories: [{ key: "mains" as const, items: mains }, { key: "sides" as const, items: sides }], unclear: [] };
  const out = crossCheck(grok, claude);
  assert.deepEqual(out.categories.map((c) => c.key), ["mains", "sides"], "the salads only one model saw are not posted");
  assert.deepEqual(out.disagree, { primary: 8, second: 5, dropped: ["סלטים"], only: [] });
  assert.match(texts.ownerDisagree(out.disagree!), /לא העליתי את: סלטים/);
  assert.equal(crossCheck(claude, claude).disagree, undefined, "the same reading: nothing to tell");
  // the owner 15.12.2026: no second reading = nothing to compare with, so the menu is not posted (before: the first reading as it is)
  assert.equal(crossCheck(grok, null).categories.length, 3);
  assert.match(crossCheck(grok, null).blocked ?? "", /אין קריאה שנייה/);
  assert.equal(out.blocked, undefined, "mains and sides agree: posted");

  // through the vision call: grok adds the salads, Claude does not
  const { mealsVision, useMealsVision } = await import("@/modules/meals/server/vision.server");
  useMealsVision(null);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    if (!Array.isArray(b.messages?.[1]?.content)) return ok("{}", b.model);
    return ok(JSON.stringify(b.model.includes("grok") ? grok : claude), b.model);
  }) as unknown as typeof fetch;
  try {
    await withEnv({ AI_GATEWAY_API_KEY: "gw-test", XAI_API_KEY: undefined, MEALS_VISION_MODEL: undefined, MEALS_VISION_FALLBACKS: undefined }, async () => {
      const read = await mealsVision().transcribe({ image: { mime: "image/jpeg", data: "AAAA" } });
      assert.deepEqual(read?.categories.map((c) => c.key), ["mains", "sides"]);
      assert.equal(read?.disagree?.dropped[0], "סלטים");
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("15.12.2026 (the owner: the posted menu had nothing to do with Doron's photo, two days in a row): two readings that share too few dishes are not written; the owner gets the photo; the sides keep 2 picks", async () => {
  const { crossCheck, buildMenu, texts, MIN_AGREE } = await import("@/modules/meals/rules/automation");
  const box = { x: 0.5, y: 0.1, w: 0.3, h: 0.04 };
  const it = (he: string) => ({ he, written: he, box });
  // what one model posted on 14.12 (invented) against what the other read off the real page
  const invented = { categories: [{ key: "mains" as const, pick: 1, items: ["פסטה ברוטב שמנת", "פלאפל", "סנדוויץ'"].map(it) }, { key: "sides" as const, pick: 1, items: ["ירקות מאודים", "מרק ירקות"].map(it) }], unclear: [] };
  const real = { categories: [{ key: "mains" as const, items: ["עוף בגריל", "עוף בדבש", "פרגיות", "שניצל"].map(it) }, { key: "sides" as const, items: ["אורז לבן", "קוסקוס", "פירה"].map(it) }], unclear: [] };
  const out = crossCheck(invented, real);
  assert.match(out.blocked ?? "", /מסכימות רק על 0%/, "nothing in common: blocked");
  assert.match(texts.ownerBlocked(out.blocked!), /התפריט לא נכתב/);
  // two good readings that differ in one dish out of seven still go up
  const nearly = { categories: [{ key: "mains" as const, items: ["עוף בגריל", "עוף בדבש", "פרגיות", "שניצל"].map(it) }, { key: "sides" as const, items: ["אורז לבן", "קוסקוס", "פירה בטטה"].map(it) }], unclear: [] };
  const ok2 = crossCheck(real, nearly);
  assert.equal(ok2.blocked, undefined, `agree ≥ ${MIN_AGREE}: posted`);
  // the number to choose is the plant's, not the model's: the invented "pick 1" on the sides gave 1 side on 14.12
  const menu = buildMenu(invented);
  assert.equal(menu.find((c) => c.name === "תוספות")?.maxPicks, 2);
  assert.equal(menu.find((c) => c.name === "עיקריות")?.maxPicks, 1);
});
