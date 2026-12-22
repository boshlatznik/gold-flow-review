// מדריכי ההפעלה לכל התפקידים (הבעלים 16.12.2026: "לעדכן את הוראות ההפעלה של האתר, לכל התפקידים הקיימים ... כולל המסכים").
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { canOpen, SCREEN_PATHS } from "@/lib/mes/rules/roles";
import {
  audiencesOf,
  cardHref,
  chapterHref,
  FIELD_AUDIENCES,
  fieldItem,
  fieldLangs,
  hasChapter,
  helpHref,
  learnFor,
  PENDING_HELP,
  SCREEN_HELP,
  STATION_CARDS,
  type LearnWho,
} from "@/lib/mes/rules/learn";

const op = (w: Partial<LearnWho> = {}): LearnWho =>
  ({ role: "operator", roles: [], machines: [], ...w }) as LearnWho;
const mgr = (...roles: string[]): LearnWho =>
  ({ role: "manager", roles, machines: [] }) as unknown as LearnWho;

test("every screen of the site has a guide chapter, or is listed as still waiting for one (and never both)", () => {
  const mapped = SCREEN_HELP.map(([p]) => p);
  const missing = SCREEN_PATHS.filter(
    (p) => !mapped.includes(p) && !PENDING_HELP.includes(p),
  );
  assert.deepEqual(
    missing,
    [],
    "a new screen needs a chapter in SCREEN_HELP (or a line in PENDING_HELP)",
  );
  assert.deepEqual(
    mapped.filter((p) => PENDING_HELP.includes(p)),
    [],
    "a screen with a chapter is not pending",
  );
  for (const [path, by] of SCREEN_HELP)
    for (const [aud, chapter] of Object.entries(by))
      assert.ok(
        hasChapter(aud as never, chapter!),
        `${path} → ${aud}#${chapter} does not exist in the built guide`,
      );
});

test("stage 2 (16.12): every manager screen has its chapter, nothing is left pending", () => {
  assert.deepEqual(PENDING_HELP, []);
  assert.equal(
    helpHref(mgr("admin"), "/hours", "he"),
    "/guide/admin.html#hours",
  );
  assert.equal(
    helpHref(mgr("print"), "/purchasing/requisitions", "he"),
    "/guide/print.html#purchasing",
  );
  assert.equal(
    helpHref(mgr("production"), "/wizard", "he"),
    "/guide/production.html#wizard",
  );
  assert.equal(
    helpHref(mgr("owner"), "/setup/numbering", "he"),
    "/guide/owner.html#install",
  );
  assert.equal(
    helpHref(mgr("admin"), "/m", "he"),
    "/guide/admin.html#dispatch",
  );
  assert.equal(
    helpHref(mgr("sales"), "/items", "he"),
    "/guide/sales.html#lists",
  );
});

test("plant setup guide (stage 3): owner and admin see it, the wizard links each step to its chapter, it counts the real steps", async () => {
  const { START_STEPS } = await import("@/lib/mes/rules/onboarding");
  const { setupGuideHref } = await import("@/lib/mes/rules/learn");
  assert.deepEqual(fieldLangs("setup"), ["he", "en"]);
  assert.ok(audiencesOf(mgr("owner")).includes("setup") && audiencesOf(mgr("admin")).includes("setup"));
  assert.ok(!audiencesOf(mgr("production")).includes("setup"));
  for (let step = 0; step <= START_STEPS; step++) {
    const [file, id] = setupGuideHref(step, "he").split("#");
    assert.ok(fs.readFileSync(`public${file}`, "utf8").includes(`id="${id}"`), `step ${step} → ${id}`);
  }
  assert.equal(setupGuideHref(5, "th"), "/guide/setup.en.html#server");
  assert.ok(fs.readFileSync("public/guide/setup.he.html", "utf8").includes(`${START_STEPS} שלבים`), "the step count in the guide");
  assert.equal(helpHref(mgr("admin"), "/downloads", "he"), "/guide/admin.html#install");
});

test("field guides: built in every language they list, each chapter anchor and screenshot exists, all languages have the same chapters", () => {
  assert.deepEqual(fieldLangs("worker"), ["he", "en", "th", "hi"]);
  assert.deepEqual(fieldLangs("warehouse"), ["he", "en", "th", "hi"]);
  assert.deepEqual(fieldLangs("punch"), ["he", "en", "th", "hi"]);
  for (const aud of FIELD_AUDIENCES) {
    const langs = fieldLangs(aud);
    assert.ok(langs[0] === "he", `${aud}: Hebrew first`);
    const ids = fieldItem(aud, "he")!.chapters!.map(
      (c) => c.href.split("#")[1],
    );
    for (const lang of langs) {
      const g = fieldItem(aud, lang)!;
      assert.equal(g.lang, lang);
      assert.deepEqual(
        g.chapters!.map((c) => c.href.split("#")[1]),
        ids,
        `${aud}.${lang}: same chapters as Hebrew`,
      );
      const html = fs.readFileSync(`public${g.href}`, "utf8");
      for (const id of ids)
        assert.ok(html.includes(`id="${id}"`), `${g.href}#${id}`);
      for (const m of html.matchAll(/src="(img\/[^"]+)"/g))
        assert.ok(fs.existsSync(`public/guide/${m[1]}`), `${g.href}: ${m[1]}`);
      assert.equal(
        fs
          .readFileSync(`public${g.download}`)
          .subarray(0, 5)
          .toString("latin1"),
        "%PDF-",
        g.download!,
      );
      assert.ok(
        !/\[\[|\]\]/.test(html),
        `${g.href}: a [[key]] left unreplaced`,
      );
    }
  }
  // שפה שאין למדריך — בעברית
  assert.equal(fieldItem("agent", "th")!.href, "/guide/agent.he.html");
  for (const c of STATION_CARDS)
    for (const lang of fieldLangs("worker"))
      assert.ok(fs.existsSync(`public${cardHref(c, lang)}`), cardHref(c, lang));
});

test("who sees which guide: manager roles, owner (all), supplier, punch-only, station worker, warehouse, sales agent; trial sees none", () => {
  assert.deepEqual(audiencesOf(mgr("owner")), [
    "owner",
    "admin",
    "production",
    "print",
    "prepress",
    "sales",
    ...FIELD_AUDIENCES,
  ]);
  assert.deepEqual(audiencesOf(mgr("production")), [
    "production",
    "worker",
    "warehouse",
    "driver",
  ]);
  assert.deepEqual(audiencesOf(mgr("print")), ["print", "worker"]);
  assert.deepEqual(audiencesOf(mgr("admin")), [
    "admin",
    "warehouse",
    "punch",
    "driver",
    "setup",
  ]);
  assert.deepEqual(audiencesOf(mgr("sales")), ["sales", "agent"]);
  assert.deepEqual(audiencesOf(mgr("prepress")), ["prepress"]);
  assert.deepEqual(
    audiencesOf({
      role: "operator",
      partnerId: "p1",
      machines: [{ centerId: "print" }],
    } as LearnWho),
    ["supplier"],
  );
  assert.deepEqual(audiencesOf(op({ clockPunch: true })), ["punch"]);
  assert.deepEqual(audiencesOf(op({ machines: [{ centerId: "glue" }] })), [
    "worker",
  ]);
  assert.deepEqual(audiencesOf(op({ machines: [{ centerId: "ship" }] })), [
    "warehouse",
  ]);
  assert.deepEqual(
    audiencesOf(op({ machines: [{ centerId: "pack" }, { centerId: "ship" }] })),
    ["worker", "warehouse"],
  );
  assert.deepEqual(audiencesOf(op({ grants: ["purchasing.receive"] })), [
    "warehouse",
  ]);
  assert.deepEqual(audiencesOf(op({ salesAgent: true })), ["agent"]);
  assert.deepEqual(
    audiencesOf(op()),
    ["worker"],
    "a worker with nothing set yet still gets the station guide",
  );
  assert.deepEqual(
    audiencesOf({ ...mgr("sales"), trial: { until: "x" } } as LearnWho),
    [],
  );
});

test("training center: field guides open in the worker's language, the atlas only for managers, the film for everyone; /learn opens for workers and suppliers", () => {
  const worker = op({ machines: [{ centerId: "die" }], lang: "th" } as never);
  const items = learnFor(worker, "th");
  assert.equal(items[0]!.href, "/guide/worker.th.html");
  assert.ok(!items.some((i) => i.id === "packaging-atlas"));
  assert.ok(items.some((i) => i.id === "promo-film"));
  assert.ok(learnFor(mgr("print")).some((i) => i.id === "packaging-atlas"));
  assert.equal(
    canOpen(op({ machines: [{ centerId: "die" }] }) as never, "/learn"),
    true,
  );
  assert.equal(
    canOpen({ role: "operator", partnerId: "p1" } as never, "/learn"),
    true,
  );
});

test("the guide button on each screen: the chapter for that screen, in the reader's guide and language; none where no chapter", () => {
  const worker = op({ machines: [{ centerId: "glue" }] });
  assert.equal(
    helpHref(worker, "/station/abc", "hi"),
    "/guide/worker.hi.html#station",
  );
  assert.equal(
    helpHref(worker, "/queue/glue", "en"),
    "/guide/worker.en.html#queue",
  );
  assert.equal(helpHref(worker, "/punch", "th"), "/guide/worker.th.html#punch");
  assert.equal(
    helpHref(op({ machines: [{ centerId: "ship" }] }), "/ship-scan", "he"),
    "/guide/warehouse.he.html#scan",
  );
  assert.equal(
    helpHref(
      { role: "operator", partnerId: "p1" } as LearnWho,
      "/supplier-sign/7",
      "en",
    ),
    "/guide/supplier.en.html#sign",
  );
  assert.equal(
    helpHref(op({ salesAgent: true }), "/quote", "th"),
    "/guide/agent.he.html#quote",
    "agent guide is Hebrew only",
  );
  assert.equal(
    helpHref(mgr("admin"), "/ship/123", "he"),
    "/guide/admin.html#ship",
  );
  assert.equal(
    helpHref(mgr("owner"), "/order?x=1", "en"),
    "/guide/owner.html#orders",
  );
  // /ship-scan is longer than /ship: the scan chapter, not the delivery-note chapter
  assert.equal(
    helpHref(mgr("owner"), "/ship-scan", "he"),
    "/guide/warehouse.he.html#scan",
  );
  assert.equal(
    helpHref(worker, "/gantt", "he"),
    null,
    "no chapter in the station worker's guide: no button",
  );
  assert.equal(
    helpHref(mgr("sales"), "/dies", "he"),
    null,
    "no chapter in the reader's guides",
  );
  assert.equal(
    chapterHref("driver", "load", "th"),
    "/guide/driver.he.html#load",
  );
});
