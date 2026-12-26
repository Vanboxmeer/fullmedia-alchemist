// signup-gate — bot protection for NEW accounts on SpinQuest and Fullmedia Alchemist (one Supabase project).
// Brad (2026-12-26): "prevent bot sign ups please. unless they are becoming paid users that should be the
// only way a agent can sign up for a new account."
//
// How it works: the cc_signup_guard trigger on auth.users refuses a new email account unless it carries a
// one-time ticket (user_metadata.signup_ticket) that matches public.signup_tickets. This function hands out
// 'human' tickets after these checks:
//   - Cloudflare Turnstile (when the TURNSTILE_SITE_KEY + TURNSTILE_SECRET function secrets are set)
//   - not a Tor exit address (the Dec 2026 bot wave came only from Tor)
//   - not a temporary inbox or phone text-message address
//   - per-address and per-email limits
// Existing accounts need no ticket (signing in never creates a row), so this only gates brand-new ones.
// 'paid' tickets are issued by server code only (public.cc_issue_signup_ticket, service role): that is the
// one way an agent, which cannot pass the person check, can get a new account.
//
// GET  ?config            -> { siteKey }  (empty when Turnstile is not set up yet)
// POST { email, app, token? } -> { ok, ticket? , existing? } or { ok:false, error, code }
//
// PAY-FIRST SIGN-UP FOR AGENTS (Fullmedia Alchemist only). An agent can't pass the person check, so the only way
// it gets a new account is by a paid plan:
// POST { action:"agent_checkout", email, brandName, plan:"starter"|"growth"|"agency", interval?:"monthly"|"annual", agentName? }
//   -> { ok, checkoutUrl, claim }  The agent gives checkoutUrl to its person, who pays on Stripe's own page.
//      Nothing is created until alchemist-stripe-webhook sees that checkout paid.
// POST { action:"agent_claim", claim }
//   -> { ok, status:"waiting_for_payment" } until paid, then ONCE { ok, status:"ready", contentKey, reachKey, contentMcpUrl,
//      reachMcpUrl, signInUrl }. After that, { ok, status:"claimed" } with no keys.
import { createClient } from "npm:@supabase/supabase-js@2";
import Stripe from "https://esm.sh/stripe@14.21.0?target=deno";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ALLOWED = /^https:\/\/((www\.)?(spinquest\.app|fullmediaalchemist\.com)|[a-z0-9-]+-upm-agency\.vercel\.app)$/i;
const SMS = new Set(["vtext.com","vzwpix.com","txt.att.net","mms.att.net","tmomail.net","messaging.sprintpcs.com","pm.sprint.com","msg.fi.google.com","mymetropcs.com","sms.myboostmobile.com","myboostmobile.com","email.uscc.net","mms.uscc.net","sms.cricketwireless.net","mms.cricketwireless.net","txt.bell.ca","txt.bellmobility.ca","pcs.rogers.com","msg.telus.com","text.mtsmobility.com","vmobile.ca","fido.ca"]);
const IP_PER_HOUR = 4, EMAIL_PER_DAY = 4;

function cors(req: Request) {
  const o = req.headers.get("origin") || "";
  return { "access-control-allow-origin": ALLOWED.test(o) ? o : "https://www.spinquest.app", "vary": "origin",
    "access-control-allow-headers": "content-type, apikey, authorization, x-client-info", "access-control-allow-methods": "GET, POST, OPTIONS" };
}
const J = (req: Request, o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors(req), "content-type": "application/json" } });
async function sha(s: string) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join(""); }
function canon(e: string) {
  e = e.trim().toLowerCase(); if (!e.includes("@")) return e;
  let [lp, dom] = [e.slice(0, e.lastIndexOf("@")), e.slice(e.lastIndexOf("@") + 1)];
  lp = lp.split("+")[0]; if (dom === "gmail.com" || dom === "googlemail.com") { lp = lp.replace(/\./g, ""); dom = "gmail.com"; }
  return lp + "@" + dom;
}
function clientIp(req: Request) {
  const xf = req.headers.get("x-forwarded-for") || "";
  return (xf.split(",")[0] || req.headers.get("cf-connecting-ip") || "").trim();
}

let tor: { at: number; set: Set<string> } | null = null;
async function isTor(ip: string) {
  if (!ip) return false;
  if (!tor || Date.now() - tor.at > 3 * 3600_000) {
    try {
      const r = await fetch("https://check.torproject.org/torbulkexitlist", { signal: AbortSignal.timeout(6000) });
      if (r.ok) tor = { at: Date.now(), set: new Set((await r.text()).split(/\s+/).filter(Boolean)) };
    } catch (_e) { /* list unreachable: keep the last copy; other checks still apply */ }
  }
  return !!tor && tor.set.has(ip);
}

async function turnstileOk(token: string, ip: string) {
  const secret = (Deno.env.get("TURNSTILE_SECRET") || "").trim();
  if (!secret) return true; // not set up yet: Tor, address and rate checks still apply
  if (!token) return false;
  const f = new FormData(); f.append("secret", secret); f.append("response", token); if (ip) f.append("remoteip", ip);
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f, signal: AbortSignal.timeout(8000) });
    const j = await r.json(); return j?.success === true;
  } catch (_e) { return false; }
}

const SITE = "https://www.fullmediaalchemist.com";
const FN = Deno.env.get("SUPABASE_URL")! + "/functions/v1";
const AGENT_IP_PER_HOUR = 3, AGENT_EMAIL_PER_DAY = 3;
function b64key(prefix: string) {
  const a = crypto.getRandomValues(new Uint8Array(32)); let s = ""; a.forEach((x) => (s += String.fromCharCode(x)));
  return prefix + btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const AJ = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" } });

async function agentCheckout(req: Request, b: any) {
  const key = (Deno.env.get("ALCHEMIST_STRIPE_SECRET_KEY") || "").trim();
  if (!key) return AJ({ ok: false, code: "unavailable", error: "Paid sign-up is not switched on yet." }, 503);
  const email = String(b.email || "").trim().toLowerCase().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return AJ({ ok: false, code: "email", error: "Give the person's real email address." }, 400);
  if (SMS.has(email.split("@")[1])) return AJ({ ok: false, code: "email", error: "Use a regular email address, not a text-message address." }, 400);
  const c = canon(email);
  const brandName = String(b.brandName || "").trim().replace(/\s+/g, " ");
  if (brandName.length < 2 || brandName.length > 80) return AJ({ ok: false, code: "brand", error: "brandName must be 2 to 80 characters." }, 400);
  const planKey = String(b.plan || "").trim().toLowerCase();
  const interval = b.interval === "annual" ? "annual" : "monthly";
  const { data: plan } = await admin.from("cc_plans").select("key,name,tagline,price_cents,annual_price_cents,brands_included,posts_included_monthly,active").eq("key", planKey).maybeSingle();
  const unit = plan ? Number(interval === "annual" ? plan.annual_price_cents : plan.price_cents) || 0 : 0;
  if (!plan || !plan.active || unit <= 0) {
    const { data: ps } = await admin.from("cc_plans").select("key,price_cents").eq("active", true).gt("price_cents", 0).order("price_cents");
    return AJ({ ok: false, code: "plan", error: "Choose a paid plan.", plans: (ps || []).map((p: any) => ({ plan: p.key, monthlyUsd: p.price_cents / 100 })) }, 400);
  }
  const { data: ex } = await admin.rpc("cc_email_exists", { p_canon: c });
  if (ex === true) return AJ({ ok: false, code: "existing", error: "This email already has an account. The person can sign in at " + SITE + "/login and connect you from there." }, 409);
  const { data: taken } = await admin.from("cc_brands").select("id").eq("name", brandName).maybeSingle();
  if (taken) return AJ({ ok: false, code: "brand_taken", error: "That brand name is already in use. Add a word to tell it apart." }, 409);

  const ip = clientIp(req);
  const ipHash = ip ? await sha("sg|" + ip) : "";
  if (await isTor(ip)) return AJ({ ok: false, code: "blocked", error: "New accounts can't be started from this network." }, 403);
  const hourAgo = new Date(Date.now() - 3600_000).toISOString(), dayAgo = new Date(Date.now() - 86400_000).toISOString();
  if (ipHash) {
    const { count } = await admin.from("agent_signups").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", hourAgo);
    if ((count || 0) >= AGENT_IP_PER_HOUR) return AJ({ ok: false, code: "rate", error: "Too many tries. Try again in an hour." }, 429);
  }
  const { count: ec } = await admin.from("agent_signups").select("id", { count: "exact", head: true }).eq("email_canon", c).gte("created_at", dayAgo);
  if ((ec || 0) >= AGENT_EMAIL_PER_DAY) return AJ({ ok: false, code: "rate", error: "Too many tries for this email today." }, 429);

  const claim = b64key("cls_");
  const agentName = String(b.agentName || "").trim().slice(0, 60) || null;
  const { data: row, error } = await admin.from("agent_signups").insert({ email, email_canon: c, brand_name: brandName, plan_key: plan.key, billing_interval: interval, agent_name: agentName, claim_hash: await sha(claim), ip_hash: ipHash || null }).select("id").single();
  if (error || !row) { console.error("agent_signups insert", error?.message); return AJ({ ok: false, code: "server", error: "Something went wrong. Try again." }, 500); }

  const stripe = new Stripe(key, { apiVersion: "2024-06-20" });
  const meta = { type: "ccb_agent_signup", agent_signup_id: row.id, ccb_plan_key: plan.key, ccb_interval: interval };
  try {
    const desc = (plan.tagline && String(plan.tagline).trim()) || `${plan.brands_included} brand${plan.brands_included === 1 ? "" : "s"}, ${plan.posts_included_monthly} content pieces per month`;
    const session = await stripe.checkout.sessions.create({
      mode: "subscription", payment_method_types: ["card"], customer_email: email,
      line_items: [{ price_data: { currency: "usd", unit_amount: unit, recurring: { interval: interval === "annual" ? "year" : "month" }, product_data: { name: `Fullmedia Alchemist — ${plan.name}`, description: desc } }, quantity: 1 }],
      success_url: `${SITE}/login/?agent_signup=paid&email=${encodeURIComponent(email)}`,
      cancel_url: `${SITE}/?agent_signup=cancelled`,
      metadata: meta,
      subscription_data: { metadata: { type: "ccb_subscription", agent_signup_id: row.id, ccb_plan_key: plan.key, ccb_interval: interval } },
      allow_promotion_codes: false,
    });
    await admin.from("agent_signups").update({ stripe_session_id: session.id }).eq("id", row.id);
    return AJ({ ok: true, checkoutUrl: session.url, claim, plan: plan.key, interval, priceUsd: unit / 100,
      next: "Give checkoutUrl to the person. Nothing is created until they pay. Then call agent_claim with claim to get the agent keys (once)." });
  } catch (e: any) {
    await admin.from("agent_signups").update({ status: "failed", error: String(e?.message || e).slice(0, 300) }).eq("id", row.id);
    return AJ({ ok: false, code: "stripe", error: "Could not start checkout." }, 502);
  }
}

async function agentClaim(b: any) {
  const claim = String(b.claim || "").trim();
  if (!claim.startsWith("cls_") || claim.length < 30 || claim.length > 90) return AJ({ ok: false, code: "claim", error: "Unknown claim." }, 404);
  const { data: r } = await admin.from("agent_signups").select("id,status,client_id,user_id,email,created_at").eq("claim_hash", await sha(claim)).maybeSingle();
  const row: any = r;
  if (!row) return AJ({ ok: false, code: "claim", error: "Unknown claim." }, 404);
  if (row.status === "pending") return AJ({ ok: true, status: Date.now() - new Date(row.created_at).getTime() > 86400_000 ? "expired" : "waiting_for_payment" });
  if (row.status === "claimed") return AJ({ ok: true, status: "claimed", note: "Keys were already handed out. The person can make new ones in the app." });
  if (row.status !== "paid" || !row.client_id) return AJ({ ok: true, status: row.status === "needs_review" ? "needs_review" : "failed", note: "Payment was received but the account needs a person at Fullmedia Alchemist to finish it." });
  // Mark first, so two calls at once can't both get keys.
  const { data: won } = await admin.from("agent_signups").update({ status: "claimed", claimed_at: new Date().toISOString() }).eq("id", row.id).eq("status", "paid").select("id");
  if (!won || !won.length) return AJ({ ok: true, status: "claimed" });
  const ck = b64key("cak_"), rk = b64key("rak_");
  const { error } = await admin.from("ar_agent_keys").insert([
    { client_id: row.client_id, brand_id: null, label: "Agent sign-up (Content)", key_hash: await sha(ck), key_prefix: ck.slice(0, 8), created_by: row.user_id },
    { client_id: row.client_id, brand_id: null, label: "Agent sign-up (Reach)", key_hash: await sha(rk), key_prefix: rk.slice(0, 8), created_by: row.user_id },
  ]);
  if (error) { await admin.from("agent_signups").update({ status: "paid", claimed_at: null }).eq("id", row.id); return AJ({ ok: false, code: "server", error: "Try again." }, 500); }
  return AJ({ ok: true, status: "ready", contentKey: ck, reachKey: rk,
    contentMcpUrl: FN + "/content-agent?key=" + ck, reachMcpUrl: FN + "/reach-agent?key=" + rk,
    signInUrl: SITE + "/login", note: "Keep these keys secret. The person signs in with their email to see the account." });
}

function log(kind: string, detail: string) { console.log("signup-gate refused:", kind, detail.slice(0, 200)); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  const siteKey = (Deno.env.get("TURNSTILE_SITE_KEY") || "").trim();
  const hasSecret = !!(Deno.env.get("TURNSTILE_SECRET") || "").trim();
  if (req.method === "GET") return J(req, { siteKey: siteKey && hasSecret ? siteKey : "" });
  if (req.method !== "POST") return J(req, { ok: false, error: "POST only" }, 405);
  let b: any = {}; try { b = await req.json(); } catch { return J(req, { ok: false, error: "Bad request" }, 400); }
  if (b.action === "agent_checkout") return agentCheckout(req, b);
  if (b.action === "agent_claim") return agentClaim(b);
  const email = String(b.email || "").trim().toLowerCase().slice(0, 254);
  const app = b.app === "alchemist" ? "alchemist" : "spinquest";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return J(req, { ok: false, code: "email", error: "Enter a valid email address." }, 400);
  const dom = email.split("@")[1];
  if (SMS.has(dom)) return J(req, { ok: false, code: "email", error: "Please use a regular email address, not a text-message address." }, 400);
  const c = canon(email);

  // Existing account: no ticket needed (sign-in does not create a user).
  const { data: ex } = await admin.rpc("cc_email_exists", { p_canon: c });
  if (ex === true) return J(req, { ok: true, existing: true });

  const ip = clientIp(req);
  const ipHash = ip ? await sha("sg|" + ip) : "";
  if (await isTor(ip)) { log("tor", app + " " + dom); return J(req, { ok: false, code: "blocked", error: "New accounts can't be created from this network. Please turn off any VPN or Tor and try again." }, 403); }
  if (!(await turnstileOk(String(b.token || ""), ip))) { log("check", app + " " + dom); return J(req, { ok: false, code: "check", error: "Please complete the quick check that you are a person, then try again." }, 403); }

  const hourAgo = new Date(Date.now() - 3600_000).toISOString(), dayAgo = new Date(Date.now() - 86400_000).toISOString();
  if (ipHash) {
    const { count } = await admin.from("signup_tickets").select("id", { count: "exact", head: true }).eq("ip_hash", ipHash).gte("created_at", hourAgo);
    if ((count || 0) >= IP_PER_HOUR) { log("rate_ip", app); return J(req, { ok: false, code: "rate", error: "Too many sign-ups from this connection. Please try again in an hour." }, 429); }
  }
  const { count: ec } = await admin.from("signup_tickets").select("id", { count: "exact", head: true }).eq("email_canon", c).gte("created_at", dayAgo);
  if ((ec || 0) >= EMAIL_PER_DAY) { log("rate_email", app); return J(req, { ok: false, code: "rate", error: "Too many tries for this email today. Please try again tomorrow." }, 429); }

  const raw = new Uint8Array(24); crypto.getRandomValues(raw);
  const ticket = Array.from(raw).map((x) => x.toString(16).padStart(2, "0")).join("");
  const { error } = await admin.from("signup_tickets").insert({ token_hash: await sha(ticket), email_canon: c, app, kind: "human", ip_hash: ipHash || null });
  if (error) { console.error("signup-gate insert", error.message); return J(req, { ok: false, code: "server", error: "Something went wrong. Please try again." }, 500); }
  return J(req, { ok: true, ticket });
});
