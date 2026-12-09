import { createClient } from 'jsr:@supabase/supabase-js@2';
import { decodeBase64 } from 'jsr:@std/encoding/base64';

// mascot-poses (2026-12-08, video roadmap phase 4): a pose pack for the brand's mascot, so in videos the mascot acts
// (waves, points, cheers, thinks, jumps) instead of one still picture sliding about. One reference-locked image edit per
// pose, all square on a transparent background, saved to the brand (design_system.poses) and reused by every video for free.
// POST { brand, poses?: string[] } -> { ok, poses: { idle, wave, point, cheer, think, jump }, made, failed, charged }
// 1 credit per pose (free for admins); a pose that fails is not charged.
const ADMIN_EMAILS = ['brad@unitedpress.media'];
const MODEL = 'gpt-image-2.6-flare';
const OWN = `${Deno.env.get('SUPABASE_URL')}/storage/v1/object/public/`;
const POSES: Record<string, string> = {
  idle: 'standing relaxed and friendly, facing slightly forward, arms loose at its sides, a calm happy smile',
  wave: 'waving hello with one arm raised high, a big warm smile, weight on one foot',
  point: 'pointing up and to the side with one arm fully stretched out, as if showing something exciting next to it, eyes looking where it points',
  cheer: 'cheering with both arms thrown up in the air, mouth open in delight, celebrating a win',
  think: 'thinking, one hand on its chin, head tilted, eyes looking up, a small curious smile',
  jump: 'jumping for joy in mid-air, both feet off the ground, knees bent, arms up',
};
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const clip = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f<>`{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'not signed in' }, 401);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: u } = await sb.auth.getUser(jwt);
  if (!u?.user?.id || !u.user.email) return json({ error: 'not signed in' }, 401);
  const isAdmin = ADMIN_EMAILS.includes(u.user.email);
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const brand = clip(body.brand, 120);
  const want = (Array.isArray(body.poses) ? body.poses.map(String) : Object.keys(POSES)).filter((k) => POSES[k]).slice(0, 6);
  if (!brand || !want.length) return json({ error: 'Brand is required.' }, 400);
  if (!isAdmin) {
    const { data: g } = await sb.from('cc_user_brands').select('brand').eq('user_id', u.user.id).eq('brand', brand).maybeSingle();
    if (!g) return json({ error: 'You do not have access to this brand.' }, 403);
  }
  const { data: br } = await sb.from('cc_brands').select('id, client_id, name, design_system, character_asset_url, character_description').eq('name', brand).maybeSingle();
  if (!br) return json({ error: 'Brand not found.' }, 404);
  const ds = (br.design_system || {}) as Record<string, any>;
  const ref = String(ds.mascot_url || br.character_asset_url || '');
  if (!ref.startsWith(OWN)) return json({ error: 'Add your character first (Brand settings → Brand assets).' }, 400);
  const refRes = await fetch(ref);
  if (!refRes.ok) return json({ error: 'Your character picture could not be read.' }, 502);
  const refBytes = new Uint8Array(await refRes.arrayBuffer());
  if (refBytes.length > 8_000_000) return json({ error: 'Your character picture is too large (over 8 MB).' }, 400);

  const n = want.length;
  let charged = 0;
  if (!isAdmin) {
    if (!br.client_id) return json({ error: 'No active plan found for this brand.' }, 400);
    const { data: rows, error } = await sb.rpc('cc_check_and_consume', { p_client_id: br.client_id, p_event_type: 'content_generated', p_brand_id: br.id, p_campaign_id: null, p_content_sku: null, p_amount: n });
    if (error) return json({ error: 'Could not check your credits right now. Please try again.' }, 503);
    const gate = Array.isArray(rows) ? rows[0] : rows;
    if (!gate?.allowed) return json({ error: `A pose pack costs ${n} credits and you don't have enough left right now.`, needCredits: true }, 402);
    charged = n;
  }
  const traits = clip((ds.character || {}).traits || br.character_description || '', 600);
  const lock = `The character is the mascot in the reference image (the ${clip(br.name, 60)} character). Keep its identity exactly: same face, eyes, body or skin colour, proportions, outfit, colours, markings and art style.${traits ? ` Traits that must never change: ${traits}.` : ''} Only its pose and expression change. If the character is itself an object (a book, cup, can, box or phone), never draw a second copy of that object.`;
  const out: Record<string, string> = {}; const failed: string[] = [];
  await Promise.all(want.map(async (k) => {
    try {
      const form = new FormData();
      form.append('model', MODEL);
      form.append('image', new Blob([refBytes], { type: 'image/png' }), 'character.png');
      form.append('prompt', `${lock}\n\nPose: ${POSES[k]}. Full body, the whole character visible with a little space around it, centred, feet near the bottom of the frame, the same size and scale as in the reference. Fully transparent background, nothing else in the frame: no ground, no shadow, no props unless they are part of the reference. No text, no letters, no logos, no watermarks. Exactly ONE character. Safe for all ages.`);
      form.append('n', '1'); form.append('quality', 'medium'); form.append('size', '1024x1024'); form.append('background', 'transparent'); form.append('output_format', 'png');
      const r = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${Deno.env.get('OPENAI_API_KEY') ?? ''}` }, body: form, signal: AbortSignal.timeout(130_000) });
      const j = await r.json().catch(() => ({}));
      const b64 = j?.data?.[0]?.b64_json;
      if (!r.ok || !b64) throw new Error('image ' + r.status);
      const bytes = decodeBase64(b64);
      if (bytes[25] !== 6) throw new Error('no transparency'); // PNG colour type 6 = RGBA
      const path = `brand-kits/${br.id}/poses/${k}-${Date.now()}.png`;
      const { error: upErr } = await sb.storage.from('wheel-assets').upload(path, bytes, { contentType: 'image/png', upsert: true });
      if (upErr) throw new Error('upload');
      out[k] = sb.storage.from('wheel-assets').getPublicUrl(path).data.publicUrl;
    } catch (_e) { failed.push(k); }
  }));
  const made = Object.keys(out).length;
  if (charged && failed.length) {
    await sb.from('cc_usage_events').insert({ client_id: br.client_id, brand_id: br.id, campaign_id: null, content_sku: null, event_type: 'content_generated', credits_consumed: -Math.min(charged, failed.length), metadata: { refund: true, reason: 'pose_failed', poses: failed } }).then(() => {}, () => {});
    charged -= Math.min(charged, failed.length);
  }
  if (!made) return json({ error: 'The poses could not be drawn right now.' + (charged === 0 && !isAdmin ? ' Your credits were returned.' : '') + ' Try again.' }, 502);
  // Merge into the brand's look (re-read first so nothing saved meanwhile is lost).
  const { data: fresh } = await sb.from('cc_brands').select('design_system').eq('id', br.id).maybeSingle();
  const ds2 = { ...((fresh?.design_system || {}) as Record<string, any>) };
  ds2.poses = { ...((ds2.poses || {}) as Record<string, string>), ...out, _ref: ref };
  await sb.from('cc_brands').update({ design_system: ds2 }).eq('id', br.id);
  return json({ ok: true, poses: ds2.poses, made, failed, charged });
});
