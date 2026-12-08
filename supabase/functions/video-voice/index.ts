import { createClient } from 'jsr:@supabase/supabase-js@2';

// video-voice (2026-12-08): a spoken voice-over for a short video. One clip per on-screen line, so each line is spoken
// as its scene appears. Uses OpenAI's speech model (the OPENAI_API_KEY the app already has): about $0.015 a minute.
// POST { brand, sku, lines: string[], voice: 'woman'|'man'|'story'|'hype' } -> { ok, clips: [base64 mp3], charged }
// 1 credit per video (free for admins), returned if it fails.
const ADMIN_EMAILS = ['brad@unitedpress.media'];
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const VOICES: Record<string, { voice: string; how: string }> = {
  woman: { voice: 'marin', how: 'A warm, clear, natural woman\'s voice for a short social video. Friendly and confident, lively but never shouty. Natural pace.' },
  man: { voice: 'cedar', how: 'A warm, clear, natural man\'s voice for a short social video. Friendly and confident, lively but never shouty. Natural pace.' },
  story: { voice: 'fable', how: 'A calm storyteller. Unhurried, warm and a little wonder-struck, like the start of a good story.' },
  hype: { voice: 'ash', how: 'An upbeat, energetic presenter for a short social ad. Punchy and excited, with clear words. Keep it quick.' },
};
const b64 = (u8: Uint8Array) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };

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
  const brand = clip(body.brand, 120), sku = clip(body.sku, 20);
  const v = VOICES[String(body.voice)] || VOICES.woman;
  const lines = (Array.isArray(body.lines) ? body.lines : []).map((x) => clip(x, 180)).filter(Boolean).slice(0, 8);
  if (!brand || !lines.length) return json({ error: 'Nothing to say.' }, 400);
  if (!isAdmin) {
    const { data: g } = await sb.from('cc_user_brands').select('brand').eq('user_id', u.user.id).eq('brand', brand).maybeSingle();
    if (!g) return json({ error: 'You do not have access to this brand.' }, 403);
  }
  const { data: br } = await sb.from('cc_brands').select('id, client_id').eq('name', brand).maybeSingle();
  if (!br) return json({ error: 'Brand not found.' }, 404);

  let charged = 0;
  if (!isAdmin) {
    if (!br.client_id) return json({ error: 'No active plan found for this brand.' }, 400);
    const { data: rows, error } = await sb.rpc('cc_check_and_consume', { p_client_id: br.client_id, p_event_type: 'content_generated', p_brand_id: br.id, p_campaign_id: null, p_content_sku: /^CCB\d{5,7}$/.test(sku) ? sku : null, p_amount: 1 });
    if (error) return json({ error: 'Could not check your credits right now. Please try again.' }, 503);
    const gate = Array.isArray(rows) ? rows[0] : rows;
    if (!gate?.allowed) return json({ error: 'A voice-over costs 1 credit and you have none left right now.', needCredits: true }, 402);
    charged = 1;
  }
  const refund = async (why: string) => {
    if (!charged) return;
    await sb.from('cc_usage_events').insert({ client_id: br.client_id, brand_id: br.id, campaign_id: null, content_sku: null, event_type: 'content_generated', credits_consumed: -charged, metadata: { refund: true, reason: why } }).then(() => {}, () => {});
  };
  try {
    const key = Deno.env.get('OPENAI_API_KEY') || '';
    const clips = await Promise.all(lines.map(async (t) => {
      const r = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4o-mini-tts', input: t, voice: v.voice, instructions: v.how, response_format: 'mp3' }),
        signal: AbortSignal.timeout(40000),
      });
      if (!r.ok) throw new Error('voice ' + r.status);
      return 'data:audio/mpeg;base64,' + b64(new Uint8Array(await r.arrayBuffer()));
    }));
    return json({ ok: true, clips, charged });
  } catch (e) {
    await refund('voice_failed');
    return json({ error: 'The voice could not be made right now.' + (charged ? ' Your credit was returned.' : '') + ' Try again.' }, 502);
  }
});
