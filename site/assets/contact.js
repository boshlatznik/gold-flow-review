// Contact form: sends the form as JSON to /api/contact (same origin; vercel.json rewrites it to the app) and shows the result in place.
// No storage, no cookie, no third party. Without this script the browser posts the form itself.
(function () {
  var form = document.getElementById("contact-form");
  var status = document.getElementById("contact-status");
  if (!form || !status || !window.fetch) return;
  var busy = false;
  function show(kind, text) {
    status.hidden = false;
    status.className = "form-status " + kind;
    status.textContent = text;
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (busy) return;
    var d = form.dataset;
    var f = form.elements;
    var body = {
      name: f.name.value, company: f.company.value, phone: f.phone.value, email: f.email.value, message: f.message.value,
      consent: f.consent.checked, website: f.website.value, lang: f.lang.value,
    };
    if (body.name.trim().length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email.trim()) || body.message.trim().length < 5 || !body.consent) {
      show("err", d.invalid);
      return;
    }
    busy = true;
    var btn = form.querySelector("button[type=submit]");
    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = d.sending;
    fetch("/api/contact", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, ok: r.ok && j.ok === true }; });
      })
      .then(function (r) {
        if (r.ok) { form.reset(); show("ok", d.ok); }
        else show("err", r.status === 429 ? d.limit : r.status === 400 ? d.invalid : d.fail);
      })
      .catch(function () { show("err", d.fail); })
      .then(function () { busy = false; btn.disabled = false; btn.textContent = label; });
  });
})();
