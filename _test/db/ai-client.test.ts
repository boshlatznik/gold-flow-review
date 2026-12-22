// לקוח ה־AI: עם מפתח Vercel AI Gateway — דרך ה־Gateway, שם המודל עם הספק ומודלים לגיבוי; בלי — ישירות ל־xAI כמו קודם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { aiFetch, aiRoute, gatewayState, modelFor, modelId, noteOidcToken } from "@/lib/mes/ai/client";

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

test("route: Gateway when its key is set (fallback models, provider-prefixed names); otherwise xAI directly as before; a non-xAI model needs the Gateway", async () => {
  const calls: { url: string; auth: string; body: any }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: String((init.headers as Record<string, string>).Authorization), body: JSON.parse(String(init.body)) });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  await withEnv({ AI_GATEWAY_API_KEY: "gw-test", VERCEL_OIDC_TOKEN: undefined, XAI_API_KEY: "xai-test", AI_FALLBACK_MODELS: undefined }, async () => {
    assert.equal(aiRoute(), "gateway");
    await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher });
    assert.equal(calls[0]!.url, "https://ai-gateway.vercel.sh/v1/chat/completions");
    assert.equal(calls[0]!.auth, "Bearer gw-test");
    assert.equal(calls[0]!.body.model, "spacexai/grok-4.5");
    assert.deepEqual(calls[0]!.body.models, ["anthropic/claude-sonnet-5.5", "google/gemini-3.5-flash"], "fallback models when Grok fails");
    await aiFetch({ model: "anthropic/claude-sonnet-5.5", messages: [] }, { fetcher, fallbacks: [] });
    assert.equal(calls[1]!.body.models, undefined, "no fallback when comparing models");
  });
  await withEnv({ AI_GATEWAY_API_KEY: undefined, VERCEL_OIDC_TOKEN: undefined, XAI_API_KEY: "xai-test" }, async () => {
    assert.equal(aiRoute(), "xai");
    await aiFetch({ model: "grok-4-1-fast-non-reasoning", messages: [] }, { fetcher });
    assert.equal(calls[2]!.url, "https://api.x.ai/v1/chat/completions");
    assert.equal(calls[2]!.auth, "Bearer xai-test");
    assert.equal(calls[2]!.body.model, "grok-4-1-fast-non-reasoning");
    assert.equal(calls[2]!.body.models, undefined);
    await assert.rejects(aiFetch({ model: "anthropic/claude-sonnet-5.5", messages: [] }, { fetcher }), /רק דרך Vercel AI Gateway/);
  });
  assert.equal(modelFor("spacexai/grok-4.1-fast-non-reasoning", "xai"), "grok-4-1-fast-non-reasoning");
  assert.equal(modelId("grok-4.5"), "spacexai/grok-4.5");
});

test("on Vercel the OIDC token comes from the request context (x-vercel-oidc-token), without importing @vercel/oidc (which pulls node:fs into the browser bundle)", async () => {
  const sym = Symbol.for("@vercel/request-context");
  const g = globalThis as Record<symbol, unknown>;
  await withEnv({ AI_GATEWAY_API_KEY: undefined, VERCEL: "1", VERCEL_OIDC_TOKEN: undefined, XAI_API_KEY: "xai-test" }, async () => {
    try {
      assert.equal(aiRoute(), "xai", "no token: directly to xAI");
      g[sym] = { get: () => ({ headers: { "x-vercel-oidc-token": "oidc-from-request" } }) };
      assert.equal(aiRoute(), "gateway");
      let auth = "";
      const fetcher = (async (_url: string, init: RequestInit) => {
        auth = String((init.headers as Record<string, string>).Authorization);
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch;
      await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher });
      assert.equal(auth, "Bearer oidc-from-request");
      const src = (await import("node:fs")).readFileSync("src/lib/mes/ai/client.ts", "utf8");
      assert.ok(!src.includes("from \"@vercel/oidc\"") && !src.includes("from \"node:fs\""), "client.ts is also bundled for the browser");
    } finally {
      delete g[sym];
    }
  });
});

test("live on Vercel: the OIDC token arrives as a header on each request to the site (noted by the auth middleware) — AI calls then go through the Gateway with it (before: no token found, everything went directly to xAI and the Gateway saw nothing)", async () => {
  await withEnv({ AI_GATEWAY_API_KEY: undefined, VERCEL: "1", VERCEL_OIDC_TOKEN: undefined, XAI_API_KEY: "xai-test" }, async () => {
    noteOidcToken("");
    noteOidcToken("oidc-from-header");
    assert.equal(aiRoute(), "gateway");
    const seen: { url: string; auth: string }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: String((init.headers as Record<string, string>).Authorization) });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await aiFetch({ model: "anthropic/claude-sonnet-5.5", messages: [] }, { fetcher, fallbacks: [] });
    assert.ok(seen[0]!.url.includes("ai-gateway"));
    assert.equal(seen[0]!.auth, "Bearer oidc-from-header");
  });
});

test("direct: straight to xAI with the xAI model name, even when a Gateway key makes the Gateway the route (owner 2.11: only Grok for the free text); with no xAI key it stays on the route", async () => {
  const env = { gateway: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY };
  const calls: { url: string; model: string; auth: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, model: JSON.parse(String(init.body)).model, auth: String((init.headers as Record<string, string>).Authorization) });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  try {
    process.env.AI_GATEWAY_API_KEY = "test-gateway";
    process.env.XAI_API_KEY = "test-xai";
    assert.equal(aiRoute(), "gateway");
    await aiFetch({ model: "spacexai/grok-4.1-fast-non-reasoning", messages: [] }, { fetcher, fallbacks: [], direct: true });
    assert.deepEqual(calls, [{ url: "https://api.x.ai/v1/chat/completions", model: "grok-4-1-fast-non-reasoning", auth: "Bearer test-xai" }]);
  } finally {
    if (env.gateway === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = env.gateway;
    if (env.xai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = env.xai;
  }
});

test("the Gateway refuses (no credit, 402): the same request goes directly to xAI with the xAI model name; a non-xAI model returns the refusal", async () => {
  const calls: { url: string; model: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, model: body.model });
    return url.includes("ai-gateway") ? new Response("insufficient credits", { status: 402 }) : new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  await withEnv({ AI_GATEWAY_API_KEY: undefined, VERCEL: undefined, VERCEL_OIDC_TOKEN: "oidc-test", XAI_API_KEY: "xai-test" }, async () => {
    assert.equal(aiRoute(), "gateway", "the project's OIDC token is enough");
    const res = await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher });
    assert.equal(res.status, 200);
    assert.deepEqual(calls.map((c) => [c.url.includes("ai-gateway") ? "gateway" : "xai", c.model]), [["gateway", "spacexai/grok-4.5"], ["xai", "grok-4.5"]]);
    assert.equal(aiRoute(), "xai", "for ten minutes directly to xAI");
    assert.equal(gatewayState().refusal, "402 insufficient credits", "the refusal is kept to show in the model comparison");
    const { readWithModel } = await import("@/lib/mes/scan-read");
    await assert.rejects(readWithModel([{ type: "text", text: "x" }], "anthropic/claude-sonnet-5.5", { fetcher }), /Gateway: 402 insufficient credits/, "a model that cannot be read says why");
  });
});

test("a model's answer as content parts ([{type:'text', text}]) is read; an answer that is not the order says what came back (finish reason and the start) instead of 'did not return a result'", async () => {
  const { readWithModel } = await import("@/lib/mes/scan-read");
  await withEnv({ AI_GATEWAY_API_KEY: "gw-test", XAI_API_KEY: "xai-test" }, async () => {
    const answer = (content: unknown, finish = "stop") =>
      (async () => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }] }), { status: 200 })) as unknown as typeof fetch;
    const json = JSON.stringify({ customer: "לקוח כ", orderNo: "31348", lines: [{ itemCode: "A1", description: "קופסה", qty: "100", unitPrice: "1.5", lineTotal: "150" }] });
    const parts = await readWithModel([{ type: "text", text: "x" }], "google/gemini-3.5-flash", { fetcher: answer([{ type: "text", text: json }]) });
    assert.equal(parts?.orderNo, "31348");
    await assert.rejects(
      readWithModel([{ type: "text", text: "x" }], "google/gemini-3.5-flash", { fetcher: answer("", "length") }),
      /התשובה לא נקראה \(length\): ריקה/,
    );
  });
});

test("Gemini-like answers are read (they all failed in the live comparison): fenced JSON with a raw new line and an unescaped quote in the full text, an answer cut inside the text, and one cut inside the lines", async () => {
  const { applyScan } = await import("@/lib/mes/scan-read");
  const head = JSON.stringify({
    customer: "ג'לקוח לב עיבוד מוצרי פילמטכניקה )1987( בע\"מ",
    taxId: "519000186",
    orderNo: "14359",
    lines: [{ itemCode: "A1", description: "קופסה", qty: "100", unitPrice: "1.5", lineTotal: "150" }],
  }).slice(0, -1);
  // שורה חדשה אמיתית ומרכאות לא מוברחות בתוך הטקסט המלא — JSON לא תקין
  const broken = "```json\n" + head + ',"text":"הזמנת רכש\nג\'לקוח לב בע"מ"}\n```';
  const a = applyScan(broken);
  assert.equal(a?.orderNo, "14359");
  assert.equal(a?.taxId, "519000186");
  assert.equal(a?.lines.length, 1);
  const cutInText = applyScan(head + ',"text":"הזמנת רכש מספר 14359 ספק אות הז');
  assert.equal(cutInText?.orderNo, "14359", "cut inside the full text (finish: length)");
  const cutInLines = applyScan('{"customer":"לקוח ט","orderNo":"UDO2602265","lines":[{"itemCode":"A1","qty":"5"},{"itemCode":"B');
  assert.equal(cutInLines?.orderNo, "UDO2602265", "cut inside the lines — what is complete");
});
