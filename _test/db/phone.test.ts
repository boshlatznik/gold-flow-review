// מה מוצג בטלפון (משתמש, 15.10.2026): מסכי היום־יום בלבד; ניהול משמעותי — במחשב.
import assert from "node:assert/strict";
import { test } from "node:test";
import { phoneScreen } from "@/lib/mes/rules/phone";

test("phone screens: home, lookup, live, risk, approvals, tasks, the floor, dies, delivery notes, QR trace — and not order / open / release / gantt / manage", () => {
  for (const p of ["/", "/lookup?wo=1", "/live/print", "/brief", "/approvals", "/tasks", "/centers/glue", "/queue/glue", "/station/abc", "/dies", "/ship/123", "/trace/X1", "/floor"]) assert.equal(phoneScreen(p), true, p);
  for (const p of ["/order", "/open", "/release", "/route/abc", "/sheet/abc", "/traits/abc", "/gantt", "/chart", "/quote", "/customers", "/inks", "/printed", "/manage", "/order-print/26-00001"]) assert.equal(phoneScreen(p), false, p);
  // סריקת משטחים ותעודה חדשה — בשטח, מהטלפון (משתמש, 19.10)
  assert.equal(phoneScreen("/ship-scan"), true, "pallet scanning");
  assert.equal(phoneScreen("/ship?view=new"), true, "new delivery note");
  // תחילית דומה אינה אותו מסך
  assert.equal(phoneScreen("/shipping-report"), false);
});

test("training center (user, 16.10): a guide for each kind of manager — each sees the guides of their roles (owner: all, his first); every linked file, chapter and screenshot exists; a manager's guide has no owner-only parts", async () => {
  const { canOpen } = await import("@/lib/mes/rules/roles");
  const { GUIDE_ITEMS, LEARN_ITEMS, learnFor } = await import("@/lib/mes/rules/learn");
  const fs = await import("node:fs");
  assert.equal(phoneScreen("/learn"), true);
  for (const role of ["sales", "print", "production", "admin", "prepress"]) assert.equal(canOpen({ role: "manager", roles: [role] } as any, "/learn"), true, role);
  assert.ok(fs.readFileSync("src/routes/_app/floor.tsx", "utf8").includes('to: "/learn"'), "menu item");
  assert.deepEqual(GUIDE_ITEMS.map((g) => g.role), ["owner", "admin", "production", "print", "prepress", "sales"]);
  // כל מנהל — המדריך שלו; כמה תפקידים — כמה מדריכים; בעלים — כולם, שלו ראשון
  const guidesOf = (roles: string[]) => learnFor({ role: "manager", roles } as any).filter((i) => i.kind === "guide" && i.role).map((i) => i.role);
  assert.deepEqual(guidesOf(["production"]), ["production"]);
  assert.deepEqual(guidesOf(["production", "prepress"]), ["production", "prepress"]);
  assert.deepEqual(guidesOf(["owner"]), ["owner", "admin", "production", "print", "prepress", "sales"]);
  assert.ok(learnFor({ role: "manager", roles: ["sales"] } as any).some((i) => i.id === "promo-film"), "the film for everyone");
  // "אטלס האריזה" (בעלים, 21.10): לכל מנהל, 12 פרקים (בלי המקורות), כל פרק — עוגן שקיים בספר
  for (const roles of [["sales"], ["print"], ["owner"]]) assert.ok(learnFor({ role: "manager", roles } as any).some((i) => i.id === "packaging-atlas"), roles.join());
  const book = LEARN_ITEMS.find((i) => i.id === "packaging-atlas")!;
  assert.deepEqual([book.title, book.meta, book.chapters?.length], ["אטלס האריזה", "12 פרקים · אתר ו־PDF", 12]);
  const atlasHtml = fs.readFileSync("public/guide/atlas.html", "utf8");
  for (const c of book.chapters ?? []) assert.ok(atlasHtml.includes(`id="${c.href.split("#")[1]}"`), c.href);
  assert.ok(fs.readFileSync("public/guide/atlas.pdf").subarray(0, 5).toString("latin1") === "%PDF-", "the PDF");
  // "ספר האיכות" (הבעלים 16.12.2026, למבדק מכון התקנים): לכל מנהל, 23 פרקים (בלי המקורות), כל פרק — עוגן שקיים בספר, הספר בנוי (לא המקור)
  for (const roles of [["sales"], ["production"], ["admin"], ["owner"]]) assert.ok(learnFor({ role: "manager", roles } as any).some((i) => i.id === "quality-book"), roles.join());
  const quality = LEARN_ITEMS.find((i) => i.id === "quality-book")!;
  assert.deepEqual([quality.title, quality.meta, quality.chapters?.length], ["ספר האיכות", "23 פרקים · אתר ו־PDF", 23]);
  const qualityHtml = fs.readFileSync("public/guide/quality.html", "utf8");
  for (const c of quality.chapters ?? []) assert.ok(qualityHtml.includes(`id="${c.href.split("#")[1]}"`), c.href);
  for (const id of ["stations", "clearance", "signs", "pallets", "final", "clean", "audit"]) assert.ok(quality.chapters?.some((c) => c.href.endsWith(`#${id}`)), id);
  assert.ok(!qualityHtml.includes("<!--") && qualityHtml.includes('<span class="num">1</span>'), "built: numbered, no source comments");
  assert.ok(fs.readFileSync("public/guide/quality.pdf").subarray(0, 5).toString("latin1") === "%PDF-", "the quality PDF");
  for (const item of LEARN_ITEMS) for (const p of [item.href, item.download, item.poster].filter(Boolean) as string[]) assert.ok(fs.existsSync(`public${p}`), p);
  for (const g of GUIDE_ITEMS) {
    const html = fs.readFileSync(`public${g.href}`, "utf8");
    assert.ok(!html.includes("data-for"), `${g.role}: built, not the source`);
    for (const c of g.chapters ?? []) assert.ok(html.includes(`id="${c.href.split("#")[1]}"`), c.href);
    for (const m of html.matchAll(/src="(img\/[^"]+)"/g)) assert.ok(fs.existsSync(`public/guide/${m[1]}`), `${g.role}: ${m[1]}`);
    if (g.role !== "owner") {
      assert.ok(!html.includes('id="legacy"') && !html.includes("רק בעלים קובע תפקידים"), `${g.role}: no owner-only parts`);
    }
  }
  const sales = fs.readFileSync("public/guide/sales.html", "utf8");
  assert.ok(sales.includes('id="sales"') && !sales.includes('id="people"') && !sales.includes('id="production"'), "sales: only what sales needs");
  const production = fs.readFileSync("public/guide/production.html", "utf8");
  assert.ok(production.includes('id="teach"') && production.includes('id="dies"') && !production.includes('id="orders"'), "production: teach + dies, not order entry");
});
