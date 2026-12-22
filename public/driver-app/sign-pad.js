/*
 * משטח החתימה של אפליקציית הנהג (הבעלים 2.12: "משטח החתימה בכל מסך הופך ל־3/4 ממסך הטלפון, גם באפליקציית הנהג"; docs/specs/whatsapp-sign.md §9).
 * אותו משטח כמו components/sign-pad.tsx באתר, בלי React: 75% מגובה המסך, טוב גם לרוחב, "ביטול קו" ו"ניקוי" בתוך המשטח, אצבע אחת בכל פעם,
 * והתמונה חתוכה לדיו (+16) ועד 1000 × 500. המספרים כאן חייבים להיות אותם מספרים כמו ב־src/lib/mes/rules/sign-pad.ts (בדיקה ב־scripts/driver-sign-pad.test.mjs).
 *
 * GoldSignPad.open({ title, sub, name, nameLabel, confirm, onDone(png, name), onCancel })
 *   png — base64 בלי "data:", כמו ש־/api/driver/sign מקבל. הדף נשאר פתוח עד ש־onDone מחזיר true (או Promise של true); אחרת אפשר לנסות שוב.
 */
(function () {
  "use strict";
  var MIN_POINTS = 12, MIN_INK_W = 40, MIN_INK_H = 15, MARGIN = 16, MAX_OUT_W = 1000, MAX_OUT_H = 500, PAD_VH = 75, PAD_MIN = 220;
  var INK = "#1d2733", WIDTH = 3;
  var T = { clear: "ניקוי", undo: "ביטול קו", cancel: "ביטול", ok: "אישור", hint: "חותמים כאן, באצבע", rotate: "אפשר לסובב לרוחב", needName: "כותבים את השם של מי שמקבל", needSign: "צריך לחתום באצבע" };

  function moves(strokes) { var n = 0; for (var i = 0; i < strokes.length; i++) n += Math.max(0, strokes[i].length - 1); return n; }
  function box(strokes) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (var i = 0; i < strokes.length; i++) for (var j = 0; j < strokes[i].length; j++) { var p = strokes[i][j]; x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  function hasSignature(strokes) { var b = box(strokes); return !!(b && moves(strokes) >= MIN_POINTS && b.w >= MIN_INK_W && b.h >= MIN_INK_H); }
  function padHeight(vh) { return Math.max(PAD_MIN, Math.round((vh * PAD_VH) / 100)); }
  function ratio() { return Math.min(2, Math.max(1, window.devicePixelRatio || 1)); }
  function drawAll(g, strokes, width) {
    g.lineWidth = width; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = INK;
    for (var i = 0; i < strokes.length; i++) {
      var s = strokes[i]; if (!s.length) continue;
      g.beginPath(); g.moveTo(s[0].x, s[0].y);
      if (s.length === 1) g.lineTo(s[0].x + 0.1, s[0].y);
      for (var k = 1; k < s.length - 1; k++) g.quadraticCurveTo(s[k].x, s[k].y, (s[k].x + s[k + 1].x) / 2, (s[k].y + s[k + 1].y) / 2);
      if (s.length > 1) g.lineTo(s[s.length - 1].x, s[s.length - 1].y);
      g.stroke();
    }
  }
  function exportPng(strokes, w, h) {
    var b = box(strokes); if (!b) return null;
    var x = Math.max(0, Math.floor(b.x - MARGIN)), y = Math.max(0, Math.floor(b.y - MARGIN));
    var cw = Math.max(1, Math.min(w, Math.ceil(b.x + b.w + MARGIN)) - x), ch = Math.max(1, Math.min(h, Math.ceil(b.y + b.h + MARGIN)) - y);
    var sc = Math.min(1, MAX_OUT_W / cw, MAX_OUT_H / ch);
    var out = document.createElement("canvas"); out.width = Math.max(1, Math.round(cw * sc)); out.height = Math.max(1, Math.round(ch * sc));
    var g = out.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, out.width, out.height);
    g.setTransform(sc, 0, 0, sc, -x * sc, -y * sc); drawAll(g, strokes, Math.max(WIDTH, 2 / sc));
    return out.toDataURL("image/png").split(",")[1] || null;
  }
  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  var BTN = "min-height:52px;border-radius:12px;border:1px solid #e3e7ee;background:#fff;font:inherit;font-size:17px;font-weight:700;color:#0f1b2d;padding:0 14px";
  var GOLD = "min-height:52px;border-radius:12px;border:0;background:#d9ad4b;font:inherit;font-size:18px;font-weight:800;color:#1c1405;padding:0 14px";

  function open(o) {
    o = o || {};
    var strokes = [], pointer = null, busy = false;
    // הכול במסך אחד, בלי גלילה (הבעלים 16.12, נהג בלקוח ח: "אישור" היה מתחת לתחתית המסך): המשטח לוקח את מה שנשאר, עד 75%,
    // והשם, ההסבר והכפתורים תמיד גלויים. מקלדת פתוחה: המשטח מתכווץ וההסבר מוסתר
    var wrap = el("div", "position:fixed;inset:0;z-index:9999;background:#f7f8fa;overflow:hidden;direction:rtl;font-family:inherit;display:flex;flex-direction:column");
    wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-label", o.title || "חתימה"); wrap.id = "signPadDlg";
    var head = el("div", "flex:none;background:#fff;border-bottom:1px solid #e3e7ee;padding:8px 12px");
    head.appendChild(el("b", "font-size:17px;color:#0f1b2d", o.title || ""));
    if (o.sub) head.appendChild(el("div", "font-size:14px;color:#667085", o.sub));
    var body = el("div", "flex:1 1 0;min-height:0;display:flex;flex-direction:column;gap:6px;padding:8px");
    var box0 = el("div", "position:relative;width:100%;flex:1 1 0;min-height:90px");
    var canvas = el("canvas", "display:block;width:100%;height:100%;background:#fff;border:1px solid #e3e7ee;border-radius:12px;touch-action:none");
    canvas.setAttribute("data-testid", "sign-pad"); canvas.setAttribute("aria-label", "חתימה");
    var line = el("div", "position:absolute;left:24px;right:24px;top:70%;border-top:1.5px dashed #c3c9d3;pointer-events:none");
    var hint = el("div", "position:absolute;left:0;right:0;top:calc(70% + 6px);text-align:center;font-size:14px;color:#98a2b3;pointer-events:none", T.hint);
    var rot = el("div", "position:absolute;top:8px;right:12px;font-size:13px;color:#98a2b3;pointer-events:none", T.rotate);
    var tools = el("div", "position:absolute;bottom:8px;left:8px;display:flex;gap:8px");
    var undo = el("button", BTN, "↶ " + T.undo); undo.type = "button";
    var clear = el("button", BTN, T.clear); clear.type = "button";
    tools.appendChild(undo); tools.appendChild(clear);
    box0.appendChild(canvas); box0.appendChild(line); box0.appendChild(hint); box0.appendChild(rot); box0.appendChild(tools);
    var label = el("label", "flex:none;display:grid;gap:2px;font-size:15px;font-weight:700;color:#0f1b2d", o.nameLabel || "שם מלא של מי שמקבל");
    var name = el("input", "height:48px;border:1px solid #d0d5dd;border-radius:10px;padding:0 12px;font:inherit;font-size:18px"); name.value = o.name || ""; name.autocomplete = "name";
    label.appendChild(name);
    var conf = o.confirm ? el("div", "flex:none;font-size:13px;line-height:1.35;color:#344054;background:#f1f3f7;border-radius:10px;padding:6px 8px", o.confirm) : null;
    var err = el("div", "flex:none;font-weight:700;color:#b4372b;min-height:0"); err.setAttribute("role", "alert");
    var row = el("div", "flex:none;display:grid;grid-template-columns:1fr 2fr;gap:8px");
    var cancel = el("button", BTN, T.cancel); cancel.type = "button";
    var ok = el("button", GOLD, T.ok); ok.type = "button";
    row.appendChild(cancel); row.appendChild(ok);
    body.appendChild(box0); body.appendChild(label); if (conf) body.appendChild(conf); body.appendChild(err); body.appendChild(row);
    wrap.appendChild(head); wrap.appendChild(body);
    document.body.appendChild(wrap);

    function fit() {
      var vh = window.innerHeight;
      // לא יותר מ־75% (כמו באתר); פחות כשאין מקום, כדי שהכפתורים יישארו במסך
      box0.style.maxHeight = padHeight(vh) + "px";
      if (conf) conf.style.display = vh < 520 ? "none" : "";
      rot.style.display = window.innerHeight > window.innerWidth ? "" : "none";
      redraw();
    }
    function redraw() {
      var r = ratio(), w = Math.round(canvas.clientWidth * r), h = Math.round(canvas.clientHeight * r);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      var g = canvas.getContext("2d"); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight); drawAll(g, strokes, WIDTH);
      hint.style.display = strokes.length ? "none" : ""; undo.disabled = clear.disabled = !strokes.length; undo.style.opacity = clear.style.opacity = strokes.length ? "1" : ".4";
    }
    function at(e) { var b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; }
    canvas.addEventListener("pointerdown", function (e) { if (busy || pointer !== null) return; canvas.setPointerCapture(e.pointerId); pointer = e.pointerId; strokes.push([at(e)]); });
    canvas.addEventListener("pointermove", function (e) {
      if (pointer !== e.pointerId) return;
      var s = strokes[strokes.length - 1], p = at(e), prev = s[s.length - 1]; s.push(p);
      var g = canvas.getContext("2d"), r = ratio(); g.setTransform(r, 0, 0, r, 0, 0); g.lineWidth = WIDTH; g.lineCap = "round"; g.strokeStyle = INK; g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(p.x, p.y); g.stroke();
    });
    function up(e) { if (pointer !== e.pointerId) return; pointer = null; redraw(); }
    canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
    undo.onclick = function () { strokes.pop(); redraw(); };
    clear.onclick = function () { strokes = []; redraw(); };
    function close() { window.removeEventListener("resize", fit); window.removeEventListener("orientationchange", fit); if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }
    cancel.onclick = function () { if (busy) return; close(); if (o.onCancel) o.onCancel(); };
    ok.onclick = function () {
      if (busy) return;
      err.textContent = "";
      if (!name.value.trim()) { err.textContent = T.needName; return; }
      if (!hasSignature(strokes)) { err.textContent = T.needSign; return; }
      var png = exportPng(strokes, canvas.clientWidth, canvas.clientHeight);
      busy = true; ok.style.opacity = ".5";
      Promise.resolve(o.onDone ? o.onDone(png, name.value.trim()) : true).then(function (done) {
        busy = false; ok.style.opacity = "1";
        if (done) close();
      }, function () { busy = false; ok.style.opacity = "1"; });
    };
    window.addEventListener("resize", fit); window.addEventListener("orientationchange", fit);
    fit();
    return { close: close };
  }
  window.GoldSignPad = { open: open, _rules: { MIN_POINTS: MIN_POINTS, MIN_INK_W: MIN_INK_W, MIN_INK_H: MIN_INK_H, MARGIN: MARGIN, MAX_OUT_W: MAX_OUT_W, MAX_OUT_H: MAX_OUT_H, PAD_VH: PAD_VH, PAD_MIN: PAD_MIN } };
})();
