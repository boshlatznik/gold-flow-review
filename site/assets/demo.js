/* In-browser demo of the GOLD FLOW starter journey (open a sample WO, record a quantity, see it change).
 * Sandbox by construction: no network, no storage, no cookies, no timers. State lives in this closure and dies with the page.
 * The data is made up (site/content.mjs DEMO_DATA). The pure core is exposed as globalThis.GFDemoCore so tests can run it without a browser. */
(function () {
  "use strict";

  var core = {
    initial: function () {
      return { view: "queue", woId: null, produced: {}, status: {}, updated: false };
    },
    open: function (s, id) {
      var n = clone(s);
      n.view = "wo";
      n.woId = id;
      n.updated = false;
      if (n.status[id] === undefined) {
        n.status[id] = "waiting";
        n.produced[id] = 0;
      }
      return n;
    },
    start: function (s) {
      var n = clone(s);
      if (n.view === "wo" && n.status[n.woId] === "waiting") n.status[n.woId] = "running";
      return n;
    },
    // returns { state, error } ; error is "invalid" for anything that is not a positive whole number, and for a WO that is not running
    record: function (s, qty, ordered) {
      var n = clone(s);
      var q = typeof qty === "string" ? (/^\s*\d+\s*$/.test(qty) ? parseInt(qty, 10) : NaN) : qty;
      if (n.view !== "wo" || n.status[n.woId] !== "running" || !(typeof q === "number" && isFinite(q) && Math.floor(q) === q && q > 0)) {
        return { state: n, error: "invalid" };
      }
      var total = Math.min(ordered, n.produced[n.woId] + q);
      n.produced[n.woId] = total;
      if (total >= ordered) n.status[n.woId] = "done";
      n.updated = true;
      return { state: n, error: null };
    },
    finish: function (s) {
      var n = clone(s);
      if (n.view === "wo" && n.status[n.woId] === "running") n.status[n.woId] = "done";
      return n;
    },
    back: function (s) {
      var n = clone(s);
      n.view = "queue";
      n.woId = null;
      return n;
    },
    step: function (s) {
      if (s.view === "queue") return s.updated ? 3 : 1;
      return s.updated ? 3 : s.status[s.woId] === "waiting" ? 1 : 2;
    },
  };
  function clone(s) {
    return { view: s.view, woId: s.woId, produced: Object.assign({}, s.produced), status: Object.assign({}, s.status), updated: s.updated };
  }
  globalThis.GFDemoCore = core;

  if (typeof document === "undefined") return;
  var root = document.getElementById("demo");
  var dataEl = document.getElementById("demo-data");
  if (!root || !dataEl) return;
  var data = JSON.parse(dataEl.textContent);
  var ui = data.ui;
  var lang = data.lang;
  var wos = data.wos;
  var state = core.initial();
  var num = new Intl.NumberFormat(lang);

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") e.textContent = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      e.appendChild(c);
    });
    return e;
  }
  function find(id) {
    return wos.filter(function (w) {
      return w.id === id;
    })[0];
  }
  function statusText(id) {
    var st = state.status[id] || "waiting";
    return ui[st];
  }
  function render(error) {
    root.textContent = "";
    var banner = el("div", { class: "banner" }, [el("span", { text: ui.banner })]);
    var reset = el("button", { type: "button", text: ui.reset });
    reset.addEventListener("click", function () {
      state = core.initial();
      render();
    });
    banner.appendChild(reset);
    var step = core.step(state);
    var stepper = el("div", { class: "stepper" }, [ui.step1, ui.step2, ui.step3].map(function (t, i) {
      var s = el("span", { text: t });
      if (i + 1 === step) s.setAttribute("aria-current", "step");
      return s;
    }));
    var stage = el("div", { class: "stage", "aria-live": "polite" });
    if (state.view === "queue") stage.appendChild(renderQueue());
    else renderWo(stage, error);
    root.appendChild(banner);
    root.appendChild(stepper);
    root.appendChild(stage);
  }
  function renderQueue() {
    var box = el("div", {}, [el("p", { class: "meta", text: ui.hint })]);
    box.appendChild(el("h3", { text: ui.queue }));
    wos.forEach(function (w) {
      var b = el("button", { type: "button", class: "btn btn-line btn-sm", text: ui.open });
      b.addEventListener("click", function () {
        state = core.open(state, w.id);
        render();
      });
      var info = el("div", {}, [
        el("b", { text: ui.woTitle + " " + w.id }),
        el("small", { text: w.customer + " · " + w.station + " · " + statusText(w.id) }),
      ]);
      box.appendChild(el("div", { class: "q-item" }, [info, b]));
    });
    return box;
  }
  function renderWo(stage, error) {
    var w = find(state.woId);
    var produced = state.produced[w.id] || 0;
    var st = state.status[w.id];
    stage.appendChild(el("h3", { text: ui.woTitle + " " + w.id }));
    var kv = el("dl", { class: "kv" });
    [
      [ui.customer, w.customer],
      [ui.item, w.item],
      [ui.station, w.station],
      [ui.ordered, num.format(w.ordered)],
      [ui.produced, num.format(produced)],
      [ui.status, ui[st]],
    ].forEach(function (p) {
      kv.appendChild(el("dt", { text: p[0] }));
      kv.appendChild(el("dd", { text: p[1] }));
    });
    stage.appendChild(kv);
    if (st === "waiting") {
      var s = el("button", { type: "button", class: "btn btn-gold", text: ui.start });
      s.addEventListener("click", function () {
        state = core.start(state);
        render();
      });
      stage.appendChild(s);
    } else if (st === "running") {
      var form = el("form", { novalidate: "novalidate" });
      var input = el("input", { type: "number", id: "demo-qty", min: "1", step: "1", inputmode: "numeric", autocomplete: "off" });
      form.appendChild(el("label", { for: "demo-qty", text: ui.qtyLabel }));
      var row = el("div", { class: "row" }, [input, el("button", { type: "submit", class: "btn btn-gold", text: ui.record })]);
      form.appendChild(row);
      form.appendChild(el("p", { class: "err", role: "alert", text: error ? ui.invalid : "" }));
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var r = core.record(state, input.value, w.ordered);
        state = r.state;
        render(r.error);
      });
      stage.appendChild(form);
      var fin = el("button", { type: "button", class: "btn btn-line btn-sm", text: ui.finish });
      fin.addEventListener("click", function () {
        state = core.finish(state);
        render();
      });
      stage.appendChild(fin);
    }
    if (state.updated) stage.appendChild(el("p", { class: "ok", text: ui.updated }));
    var back = el("button", { type: "button", class: "btn btn-line btn-sm", text: ui.back });
    back.addEventListener("click", function () {
      state = core.back(state);
      render();
    });
    stage.appendChild(el("p", {}, [back]));
  }
  render();
  var ph = document.getElementById("demo-noscript");
  if (ph) ph.hidden = true;
})();
