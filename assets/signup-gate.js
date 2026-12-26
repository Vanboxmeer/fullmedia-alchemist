/* Sign-up bot check (2026-12-26). A brand-new account needs a one-time ticket from the signup-gate
   function; the database refuses new email accounts without one. Existing accounts get null (no ticket
   needed). When Cloudflare Turnstile is set up on the server, a short "are you a person" check shows first.
   Usage: const ticket = await signupTicket(email, 'alchemist' | 'spinquest'); then send it as
   data.signup_ticket with the sign-up / magic-link request. Throws Error(message) when refused. */
(function (g) {
  var GATE = "https://tpqvvrdglnsdljdpzwfl.supabase.co/functions/v1/signup-gate";
  var cfg = null;
  function config() {
    if (cfg) return cfg;
    cfg = fetch(GATE, { method: "GET" }).then(function (r) { return r.json(); }).catch(function () { return { siteKey: "" }; });
    return cfg;
  }
  function loadTs() {
    if (g.turnstile) return Promise.resolve();
    return new Promise(function (ok, bad) {
      var s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true; s.onload = function () { ok(); }; s.onerror = function () { bad(new Error("Could not load the person check. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
  }
  function personCheck(siteKey) {
    return loadTs().then(function () {
      return new Promise(function (ok, bad) {
        var wrap = document.createElement("div");
        wrap.setAttribute("style", "position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center");
        var box = document.createElement("div");
        box.setAttribute("style", "background:#fff;color:#222;border-radius:14px;padding:18px 18px 14px;max-width:340px;font:15px/1.4 -apple-system,Segoe UI,Arial,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.3)");
        box.innerHTML = '<div style="margin:0 0 10px;font-weight:600">Quick check that you are a person</div><div class="sg-ts"></div><button type="button" class="sg-x" style="margin-top:10px;background:none;border:0;color:#666;cursor:pointer;font:inherit">Cancel</button>';
        wrap.appendChild(box); document.body.appendChild(wrap);
        var done = false;
        function end(fn, v) { if (done) return; done = true; try { document.body.removeChild(wrap); } catch (_e) {} fn(v); }
        box.querySelector(".sg-x").onclick = function () { end(bad, new Error("Sign-up cancelled.")); };
        g.turnstile.render(box.querySelector(".sg-ts"), {
          sitekey: siteKey,
          callback: function (t) { end(ok, t); },
          "error-callback": function () { end(bad, new Error("The person check failed. Please try again.")); },
          "expired-callback": function () { end(bad, new Error("The person check timed out. Please try again.")); },
        });
      });
    });
  }
  function ask(email, app, token) {
    return fetch(GATE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: email, app: app, token: token || "" }) })
      .then(function (r) { return r.json().catch(function () { return {}; }); });
  }
  function result(j) {
    if (j && j.ok) return j.existing ? null : (j.ticket || null);
    throw new Error((j && j.error) || "Could not start your sign-up. Please try again.");
  }
  g.signupTicket = function (email, app) {
    return ask(email, app, "").then(function (j) {
      if (j && j.code === "check") {
        return config().then(function (c) {
          if (!c || !c.siteKey) return result(j);
          return personCheck(c.siteKey).then(function (t) { return ask(email, app, t); }).then(result);
        });
      }
      return result(j);
    });
  };
})(typeof window !== "undefined" ? window : globalThis);
