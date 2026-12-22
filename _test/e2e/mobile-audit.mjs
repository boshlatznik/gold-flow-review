// סקירת טלפון (לא בדיקה — כלי): כל מסך ברוחב 375 עם שמות ארוכים (כמו באתר החי), מה בורח מצד המסך, וצילום.
// הרצה: E2E_PORT=8099 node _test/e2e/mobile-audit.mjs [out-dir]
import fs from "node:fs";
import { BASE, startApp } from "./harness.mjs";

const out = process.argv[2] || "C:/Users/owner/AppData/Local/Temp/mobile-audit";
fs.mkdirSync(out, { recursive: true });
const app = await startApp();
const { page, sql } = app;
// נתונים כמו באתר: שמות לקוח ותיאורים ארוכים
await sql`update orders set customer = customer || ' אריזות ופתרונות דפוס מתקדמים בע"מ', description = description || ' קרטון מתקפל עם חלון PET ולכה מבריקה ומבלט חדש'`;
await sql`update customers set name = name || ' אריזות ופתרונות דפוס מתקדמים בע"מ'`;
const wo = (await sql`select w.id, w.wo_no, o.order_code from work_orders w join orders o on o.id = w.order_id where w.status = 'released' limit 1`)[0];
const center = (await sql`select center_id from route_steps where work_order_id = ${wo.id} limit 1`)[0]?.center_id ?? "print";
const routes = process.env.AUDIT_ALL ? [
  "/", "/floor", "/centers", `/centers/${center}`, `/queue/${center}`, "/live", `/live/${center}`, "/release", "/open", "/order", "/manage",
  "/ship", "/ship?view=new", "/customers", "/dies", "/inks", "/quote", "/tasks", "/approvals", "/gantt", "/chart", "/brief", "/printed",
  `/station/${wo.id}`, `/route/${wo.id}`, `/sheet/${wo.id}`, `/traits/${wo.id}`, `/lookup?wo=${wo.id}`, `/order-print/${encodeURIComponent(wo.order_code ?? "")}`,
] : ["/", "/floor", "/centers", `/centers/${center}`, `/queue/${center}`, `/station/${wo.id}`, "/live", `/live/${center}`, "/brief", "/approvals", "/tasks", "/dies", "/ship", `/lookup?wo=${wo.id}`, "/lookup", "/order"];
// AUDIT_W=1920 — מחשב: גם פסי גלילה פנימיים מיותרים וכמה מהרוחב מנוצל
const AW = Number(process.env.AUDIT_W || 375), AH = AW > 900 ? 1000 : 812;
await page.setViewportSize({ width: AW, height: AH });
const report = [];
for (const path of routes) {
  try {
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(600);
    const r = await page.evaluate(() => {
      const W = window.innerWidth;
      const scrollable = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p !== document.body && p !== document.documentElement) return true; } return false; };
      const bad = [];
      for (const el of document.querySelectorAll("body *")) {
        const b = el.getBoundingClientRect();
        if (!b.width || getComputedStyle(el).position === "fixed") continue;
        if ((b.right > W + 1 || b.left < -1) && !scrollable(el)) bad.push({ el, b });
      }
      // רק הגבוהים בעץ (לא כל צאצא של אותה בעיה)
      const top = bad.filter(({ el }) => !bad.some((o) => o.el !== el && o.el.contains(el)) || el.children.length === 0).slice(0, 12);
      // מחשב: מיכלים שגוללים הצידה (טבלה שלא נכנסת), ורוחב התוכן המרכזי
      const scrollers = [...document.querySelectorAll("body *")].filter((el) => { const st = getComputedStyle(el); return /(auto|scroll)/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0; }).map((el) => ({ cls: String(el.getAttribute("class") || "").slice(0, 90), client: el.clientWidth, scroll: el.scrollWidth }));
      const mainBox = [...document.querySelectorAll("body > div *")].find((el) => /max-w-/.test(String(el.getAttribute("class") || "")));
      const used = mainBox ? Math.round(mainBox.getBoundingClientRect().width) : 0;
      return { sw: document.documentElement.scrollWidth, W, used, usedCls: mainBox ? String(mainBox.getAttribute("class")).match(/max-w-S+/)?.[0] : "", scrollers, items: top.map(({ el, b }) => ({ tag: el.tagName.toLowerCase(), cls: String(el.getAttribute("class") || "").slice(0, 120), w: Math.round(b.width), l: Math.round(b.left), r: Math.round(b.right), txt: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 50) })) };
    });
    const name = path.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home";
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: false });
    report.push({ path, ...r });
    console.log(`${r.sw > r.W ? "✖" : "✓"} ${path} · ${r.sw}/${r.W} · ${r.items.length} offenders · used ${r.used}px ${r.usedCls} · scrollers ${r.scrollers.map((x) => x.client + "<" + x.scroll).join(",")}`);
  } catch (e) {
    report.push({ path, error: String(e).slice(0, 200) });
    console.log(`! ${path} · ${String(e).slice(0, 120)}`);
  }
}
fs.writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
await app.close();
process.exit(0);
