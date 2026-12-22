// יישור (בעלים 25.10: "שים לב כל דבר בגובה שונה ... תמנע בטעויות"): הכל נמדד בפיקסלים, סובלנות 1.
//  row — פקדים על אותו קו במסך (שדה / רשימה / כפתור / קישור בצורת כפתור): אותו גובה ואותו ראש; שדה במסגרת — המסגרת; כפתור בתוך שדה — לא נספר
//  narrow — שדה שנדחק מתחת ל־40 פיקסלים · bar — הפס העליון על קו אמצע אחד
//  line / start / top — במסגרת הניהול: הכרטיס, האייקון והפריט הראשון באותו פיקסל; הסמל וכותרת הלוח באמצע הפס; פס הפעולות בשולי הכרטיס; התוכן מתחיל 12 מקצה הכרטיס ומראשו
//  tiles — אריחים באותה שורה באותו גובה · out — בטלפון: שום דבר לא בורח מהמסך
export async function measureAlign(page, frame, phone) {
  return page.evaluate(
    ({ frame, phone }) => {
      const out = [];
      const vis = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
      };
      // שם הפקד: aria-label, placeholder, התווית שלו (שדה בתוך label), או הטקסט
      const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("placeholder") || (el.matches("input, select, textarea") ? el.closest("label")?.textContent : "") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 22);
      const painted = (el) => {
        const cs = getComputedStyle(el);
        const bg = cs.backgroundColor;
        return (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") || parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== "none";
      };
      const isControl = (el) => {
        if (el.matches("input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), select, textarea")) return true;
        if (el.matches("button, a[href], [role=button]")) return painted(el) && el.getBoundingClientRect().height >= 26;
        return false;
      };
      // row: כל הפקדים שעל אותו קו במסך (מרכזים עד 8 פיקסלים זה מזה) — גם בקופסאות שונות. הקופסה הנראית: שדה בתוך מסגרת —
      // המסגרת; כפתור שבתוך שדה (חיפוש עם כפתור בפנים) — לא נספר
      const boxOf = (el) => {
        let r = el.getBoundingClientRect();
        const seg = el.matches("button") ? el.parentElement : null;
        if (seg && painted(seg) && [...seg.children].every((c) => c.matches("button")) && seg.children.length > 1) return seg.getBoundingClientRect();
        if (el.matches("input, select")) {
          for (let p = el.parentElement, i = 0; p && i < 2; p = p.parentElement, i++) {
            const pr = p.getBoundingClientRect();
            const fields = [...p.querySelectorAll("input, select, textarea")].filter((x) => x !== el && vis(x));
            if (painted(p) && pr.height >= r.height && pr.height <= 64 && fields.length === 0) {
              r = pr;
              break;
            }
          }
        }
        return r;
      };
      const all = [...document.querySelectorAll("input, select, textarea, button, a[href], [role=button]")]
        .filter((el) => vis(el) && isControl(el) && !el.closest(".admin-side, table, svg, [aria-hidden=true], [role=dialog], .shell-top, .manage-nav"))
        .map((el) => ({ el, r: boxOf(el) }))
        // כמה לשוניות באותה מסגרת — פעם אחת
        .filter((a, i, list) => list.findIndex((b) => b.r.top === a.r.top && b.r.left === a.r.left && b.r.width === a.r.width && b.r.height === a.r.height) === i);
      const ctl = all.filter((a) => !all.some((b) => b !== a && b.r.left <= a.r.left + 1 && b.r.right >= a.r.right - 1 && b.r.top <= a.r.top + 1 && b.r.bottom >= a.r.bottom - 1 && (b.r.width > a.r.width + 2 || b.r.height > a.r.height + 2)));
      const used = new Set();
      for (const a of ctl) {
        if (used.has(a)) continue;
        const mid = a.r.top + a.r.height / 2;
        // אותה שורה = אותו קו, ומיכל משותף קרוב (עד 4 רמות): לא פס גאנט ליד כרטיס פקע, ולא רשימה בצד ליד שדות הטופס
        const near = (x, y) => {
          const up = [];
          for (let p = x.el, i = 0; p && i <= 4; p = p.parentElement, i++) up.push(p);
          for (let p = y.el, i = 0; p && i <= 4; p = p.parentElement, i++) if (up.includes(p)) return true;
          return false;
        };
        const line = ctl.filter((b) => !used.has(b) && Math.abs(b.r.top + b.r.height / 2 - mid) <= 8 && (b === a || near(a, b)));
        line.forEach((b) => used.add(b));
        if (line.length < 2) continue;
        const hs = line.map((b) => b.r.height);
        const hDiff = Math.max(...hs) - Math.min(...hs);
        const topDiff = Math.max(...line.map((b) => b.r.top)) - Math.min(...line.map((b) => b.r.top));
        if (hDiff <= 1 && topDiff <= 1) continue;
        out.push(`row: ${line.sort((x, y) => y.r.left - x.r.left).map((b) => `${b.el.tagName.toLowerCase()}「${name(b.el)}」h${Math.round(b.r.height)} y${Math.round(b.r.top)}`).join(" · ")}`);
      }
      // narrow: שדה שנדחק (הצעת מחיר: "יח׳ במבלט" נדחק ל־16 פיקסלים)
      for (const el of document.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), select, textarea")) {
        if (!vis(el) || el.closest(".admin-side, table")) continue;
        const w = el.getBoundingClientRect().width;
        if (w < 40) out.push(`narrow: 「${name(el)}」 ${Math.round(w)}px`);
      }
      // bar: הפס העליון
      const bar = document.querySelector(".shell-top > div");
      if (bar) {
        const mid0 = bar.getBoundingClientRect().top + bar.getBoundingClientRect().height / 2;
        for (const c of bar.querySelectorAll(":scope > *")) {
          if (!vis(c)) continue;
          const r = c.getBoundingClientRect();
          const m = r.top + r.height / 2;
          if (Math.abs(m - mid0) > 1) out.push(`bar: 「${name(c)}」 mid ${Math.round(m)} vs bar ${Math.round(mid0)}`);
        }
      }
      // line: המסגרת
      if (frame) {
        const r = (s) => document.querySelector(s)?.getBoundingClientRect();
        const card = r(".shell-body");
        const icon = r(".admin-side nav a[data-group]");
        const item = r(".admin-panel li a");
        const h1 = r(".shell-top h1");
        const brand = r("[data-frame-brand] > *");
        const ttl = r(".admin-panel > a");
        if (card && icon && Math.abs(card.top - icon.top) > 1) out.push(`line: card ${card.top} vs icon ${icon.top}`);
        // start: התוכן מתחיל 12 פיקסלים מקצה הכרטיס (בעברית — מימין), כמו בשאר המסכים (קדם דפוס היה בקופסה ממורכזת)
        if (card && document.documentElement.dir !== "ltr") {
          const leaf = (e) => painted(e) || e.matches("input, select, textarea, button, a, img, h1, h2, h3, label") || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          const firsts = [...document.querySelectorAll(".shell-body *")].filter((e) => vis(e) && leaf(e) && e.getBoundingClientRect().top < card.top + 80 && e.getBoundingClientRect().height > 8 && !e.closest("[role=dialog]"));
          const right = Math.max(...firsts.map((e) => e.getBoundingClientRect().right));
          if (firsts.length && Math.abs(right - (card.right - 12)) > 2) out.push(`start: content starts at ${Math.round(right)} vs card edge ${Math.round(card.right - 12)}`);
          const top = Math.min(...firsts.map((e) => e.getBoundingClientRect().top));
          if (firsts.length && Math.abs(top - (card.top + 12)) > 2) out.push(`top: content starts at ${Math.round(top)} vs card top + 12 = ${Math.round(card.top + 12)}`);
        }
        const acts = r(".shell-actions");
        if (card && acts && (Math.abs(acts.left - card.left) > 1 || Math.abs(acts.right - card.right) > 1)) out.push(`line: action bar ${Math.round(acts.left)}..${Math.round(acts.right)} vs card ${Math.round(card.left)}..${Math.round(card.right)}`);
        if (card && item && Math.abs(card.top - item.top) > 1) out.push(`line: card ${card.top} vs item ${item.top}`);
        const mid = (b) => b.top + b.height / 2;
        if (h1 && brand && Math.abs(mid(h1) - mid(brand)) > 1) out.push(`line: brand mid ${mid(brand)} vs title ${mid(h1)}`);
        if (h1 && ttl && Math.abs(mid(h1) - mid(ttl)) > 1) out.push(`line: panel title mid ${mid(ttl)} vs title ${mid(h1)}`);
      }
      // tiles: ילדים של רשת באותה שורה
      for (const g of document.querySelectorAll("body *")) {
        if (!vis(g) || g.closest(".admin-side, table")) continue;
        const cs = getComputedStyle(g);
        if (cs.display !== "grid" || cs.gridTemplateColumns.split(" ").length < 2) continue;
        const kids = [...g.children].filter(vis).map((el) => ({ el, r: el.getBoundingClientRect() }));
        const rows = new Map();
        for (const k of kids) {
          const t = Math.round(k.r.top);
          rows.set(t, [...(rows.get(t) ?? []), k]);
        }
        for (const [, row] of rows) {
          if (row.length < 2) continue;
          const hs = row.map((k) => Math.round(k.r.height));
          if (Math.max(...hs) - Math.min(...hs) > 1 && Math.max(...hs) < 300 && row.every((k) => painted(k.el))) out.push(`tiles: ${row.map((k) => `「${name(k.el)}」h${Math.round(k.r.height)}`).join(" · ")}`);
        }
      }
      // out: בטלפון
      if (phone) {
        const inScroller = (el) => {
          for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true;
          return false;
        };
        const over = [...document.querySelectorAll("body *")].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width && getComputedStyle(e).position !== "fixed" && (r.right > innerWidth + 1 || r.left < -1) && !inScroller(e);
        });
        for (const e of over.slice(0, 3)) out.push(`out: 「${name(e)}」 ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`);
        if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`out: page scrolls sideways (${document.documentElement.scrollWidth})`);
      }
      return [...new Set(out)];
    },
    { frame, phone },
  );
}
