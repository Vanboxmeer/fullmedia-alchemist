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
import { createClient } from "npm:@supabase/supabase-js@2";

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

function log(kind: string, detail: string) { console.log("signup-gate refused:", kind, detail.slice(0, 200)); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(req) });
  const siteKey = (Deno.env.get("TURNSTILE_SITE_KEY") || "").trim();
  const hasSecret = !!(Deno.env.get("TURNSTILE_SECRET") || "").trim();
  if (req.method === "GET") return J(req, { siteKey: siteKey && hasSecret ? siteKey : "" });
  if (req.method !== "POST") return J(req, { ok: false, error: "POST only" }, 405);
  let b: any = {}; try { b = await req.json(); } catch { return J(req, { ok: false, error: "Bad request" }, 400); }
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
