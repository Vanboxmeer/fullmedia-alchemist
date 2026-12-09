import { createClient } from 'jsr:@supabase/supabase-js@2';
import { encodeBase64, decodeBase64 } from 'jsr:@std/encoding/base64';

// video-voice (v2, 2026-12-09): a voice-over for a short video that sounds like a real person.
//  - The whole script is read in ONE take, so the voice flows from line to line with natural intonation, then the take is
//    cut at its pauses into one clip per on-screen line (each line still starts with its scene).
//  - Choice of voice, tone, accent, pace and emotion, plus "say it like" fixes for brand names and words.
//  - Text is cleaned for speech first (symbols, links, hashtags, all-caps words, colons), so it is pronounced well.
//  - Studio voices (ElevenLabs) are used when ELEVENLABS_API_KEY is set; otherwise OpenAI's speech model (the key the app has).
// POST { action:'voices' }                                       -> { voices, tones, accents, studio }
// POST { brand, sku?, lines[], voice, tone?, accent?, pace?, emotion?, say?: [{w,say}], preview? } -> { ok, clips:[data url per line], charged }
// Credits: 1 per video (2 for a studio voice), free for admins, returned if it fails. A preview (one short line) is free,
// up to 30 a day per person.
const ADMIN_EMAILS = ['brad@unitedpress.media'];
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const clip = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f<>`{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const EL_KEY = (Deno.env.get('ELEVENLABS_API_KEY') || '').trim();

// OpenAI voices, described the way people pick them.
const OAI: Record<string, { v: string; label: string; base: string }> = {
  marin: { v: 'marin', label: 'Marin · warm woman', base: 'a warm, natural woman in her thirties' },
  cedar: { v: 'cedar', label: 'Cedar · warm man', base: 'a warm, natural man in his thirties' },
  coral: { v: 'coral', label: 'Coral · bright, friendly woman', base: 'a bright, friendly young woman' },
  shimmer: { v: 'shimmer', label: 'Shimmer · soft, calm woman', base: 'a soft-spoken, calm woman' },
  nova: { v: 'nova', label: 'Nova · upbeat young woman', base: 'an upbeat, energetic young woman' },
  sage: { v: 'sage', label: 'Sage · gentle, thoughtful woman', base: 'a gentle, thoughtful woman' },
  ash: { v: 'ash', label: 'Ash · confident young man', base: 'a confident, energetic young man' },
  ballad: { v: 'ballad', label: 'Ballad · expressive man', base: 'an expressive, theatrical man' },
  echo: { v: 'echo', label: 'Echo · clear, steady man', base: 'a clear, steady man' },
  onyx: { v: 'onyx', label: 'Onyx · deep man', base: 'a man with a deep, rich voice' },
  verse: { v: 'verse', label: 'Verse · relaxed storyteller', base: 'a relaxed, easy-going storyteller' },
  fable: { v: 'fable', label: 'Fable · warm narrator', base: 'a warm, wonder-filled narrator' },
};
// Older names from v1.
const ALIAS: Record<string, string> = { woman: 'marin', man: 'cedar', story: 'fable', hype: 'ash' };
// Studio voices (ElevenLabs premade voices), offered only when the key is set.
const ELV: Record<string, { id: string; label: string }> = {
  'el:rachel': { id: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel · natural woman (studio)' },
  'el:bella': { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Bella · soft woman (studio)' },
  'el:adam': { id: 'pNInz6obpgDQGcFmaJgB', label: 'Adam · deep man (studio)' },
  'el:antoni': { id: 'ErXwobaYiN019PkySvjV', label: 'Antoni · warm man (studio)' },
  'el:josh': { id: 'TxGEqnHWrfWFTfGW9XTX', label: 'Josh · young man (studio)' },
};
const TONES: Record<string, string> = {
  friendly: 'friendly and warm, like telling a friend about something you love',
  excited: 'genuinely excited and upbeat, smiling while speaking, but never shouting',
  calm: 'calm, reassuring and unhurried',
  confident: 'confident and clear, like a trusted expert who keeps it simple',
  playful: 'playful and light, with a little cheekiness',
  serious: 'serious and sincere, with weight on the important words',
  luxury: 'smooth, refined and understated, like a premium brand ad',
  documentary: 'curious and wonder-filled, like a nature documentary',
  storyteller: 'like a storyteller drawing the listener in, with suspense before the reveal',
};
const ACCENTS: Record<string, string> = {
  us: 'General American', uk: 'British (standard southern English)', au: 'Australian', ca: 'Canadian', ie: 'Irish', sco: 'Scottish',
  nz: 'New Zealand', za: 'South African', in: 'Indian English', ng: 'Nigerian English', jm: 'Jamaican', es: 'Spanish-accented English',
  fr: 'French-accented English', de: 'German-accented English', it: 'Italian-accented English', br: 'Brazilian-accented English',
};
const PACE: Record<string, string> = { slow: 'Speak a little slower than normal.', normal: 'Speak at a natural conversational pace.', fast: 'Speak a little faster than normal, energetic but every word clear.' };

// Make text easy to say: symbols to words, no links or hashtags, all-caps words read as words, colons become pauses.
function speakable(t: string, say: { w: string; say: string }[]) {
  let s = ' ' + t + ' ';
  for (const r of say) { if (!r.w || !r.say) continue; const re = new RegExp(`(^|[^\\p{L}\\p{N}])${r.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}\\p{N}])`, 'giu'); s = s.replace(re, `$1${r.say}`); }
  s = s.replace(/https?:\/\/\S+/g, ' ').replace(/#(\w+)/g, '$1').replace(/@(\w+)/g, '$1')
    .replace(/&/g, ' and ').replace(/%/g, ' percent').replace(/\+/g, ' plus ').replace(/=/g, ' equals ').replace(/\s\/\s/g, ' or ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ').replace(/[*_~|•·]+/g, ' ')
    .replace(/\b([A-Z]{4,})\b/g, (m) => m.charAt(0) + m.slice(1).toLowerCase()) // SHOUTED words, not acronyms of 2–3 letters
    .replace(/:\s*/g, ', ').replace(/\s*—\s*|\s+–\s+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s && !/[.!?…]$/.test(s)) s += '.';
  return s;
}
function direction(o: { base: string; tone: string; accent: string; pace: string; emotion: number; say: { w: string; say: string }[]; character?: string; traits?: string; brand?: string }) {
  const emo = o.emotion >= 2 ? 'Be very expressive: big but believable feeling, real emphasis on the key words.' : o.emotion <= 0 ? 'Keep emotion understated and natural.' : 'Use natural, clearly felt emotion and emphasis.';
  return [
    `Voice: ${o.base}${o.accent ? `, with a natural ${o.accent} accent` : ''}. Sound like a real person talking, not an announcer or a robot.`,
    `Tone: ${o.tone}.`,
    ...(o.traits ? [`Character: you are ${o.character || 'the voice'} of ${o.brand || 'the brand'}. Personality and way of speaking: ${o.traits}. Stay in this character on every line.`] : []),
    `Delivery: this is the voice-over of a short social video. ${PACE[o.pace] || PACE.normal} Let sentences flow into each other with natural rises and falls, small breaths, and emphasis on the words that matter. Vary the melody line to line; never read in a flat list voice. ${emo}`,
    'Each paragraph is one line on screen. Keep comma pauses very short — just a beat, no more than 0.15 seconds. Between paragraphs, leave a full one-second silence (much longer than any comma pause) so the lines are clearly separate.',
    'Pronunciation: say every word clearly and correctly; read numbers and abbreviations the way a person would say them out loud.' + (o.say.length ? ` Say these exactly as written in the script.` : ''),
  ].join('\n');
}

// --- audio helpers: 24 kHz 16-bit mono PCM ---
function wav(pcm: Int16Array, rate: number) {
  const b = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(b), w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  new Int16Array(b, 44).set(pcm);
  return 'data:audio/wav;base64,' + encodeBase64(new Uint8Array(b));
}
// Cut one take into n clips at its n-1 longest pauses.
function splitAtPauses(pcm: Int16Array, rate: number, n: number): Int16Array[] | null {
  if (n <= 1) return [trim(pcm, rate)];
  const fr = Math.round(rate * 0.02), nf = Math.floor(pcm.length / fr), e = new Float32Array(nf);
  let mx = 0; for (let f = 0; f < nf; f++) { let a = 0; for (let i = f * fr; i < (f + 1) * fr; i++) a += pcm[i] * pcm[i]; e[f] = Math.sqrt(a / fr); if (e[f] > mx) mx = e[f]; }
  if (!mx) return null;
  const th = mx * 0.06, gaps: { s: number; e: number }[] = [];
  let st = -1; for (let f = 0; f < nf; f++) { const q = e[f] < th; if (q && st < 0) st = f; if ((!q || f === nf - 1) && st >= 0) { if (f - st >= 4) gaps.push({ s: st, e: f }); st = -1; } }
  const inner = gaps.filter((g) => g.s > 3 && g.e < nf - 3);
  if (inner.length < n - 1) return null;
  // Score each gap: length matters, but proximity to an expected split position matters more.
  // Expected positions: evenly spaced through the audio (1/n, 2/n, ... (n-1)/n).
  const expected = Array.from({ length: n - 1 }, (_, i) => ((i + 1) / n) * nf);
  // Greedy: for each expected position, pick the best unused gap nearby.
  const used = new Set<number>();
  const pick: typeof gaps = [];
  for (const ep of expected) {
    let best = -1, bestScore = -Infinity;
    for (let g = 0; g < inner.length; g++) {
      if (used.has(g)) continue;
      const mid = (inner[g].s + inner[g].e) / 2;
      const dist = Math.abs(mid - ep) / nf; // 0..1
      const len = (inner[g].e - inner[g].s);
      // Score: gap length bonus, minus distance penalty (distance matters more)
      const score = len * 1.0 - dist * nf * 2.0;
      if (score > bestScore) { bestScore = score; best = g; }
    }
    if (best >= 0) { pick.push(inner[best]); used.add(best); }
  }
  if (pick.length < n - 1) return null;
  pick.sort((a, b) => a.s - b.s);
  const cuts = [0, ...pick.map((g) => Math.round((g.s + g.e) / 2) * fr), pcm.length];
  const out: Int16Array[] = []; for (let i = 0; i < n; i++) out.push(trim(pcm.subarray(cuts[i], cuts[i + 1]), rate));
  return out.every((c) => c.length > rate * 0.25) ? out : null;
}
function trim(p: Int16Array, rate: number) {
  let mx = 0; for (let i = 0; i < p.length; i++) mx = Math.max(mx, Math.abs(p[i]));
  const th = mx * 0.04; let a = 0, b = p.length - 1; while (a < b && Math.abs(p[a]) < th) a++; while (b > a && Math.abs(p[b]) < th) b--;
  const pad = Math.round(rate * 0.06); return p.slice(Math.max(0, a - pad), Math.min(p.length, b + pad));
}
const toPcm = (u8: Uint8Array) => new Int16Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + (u8.byteLength & ~1)));

async function oaiTake(text: string, voice: string, how: string): Promise<Int16Array> {
  const r = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST', headers: { Authorization: `Bearer ${Deno.env.get('OPENAI_API_KEY') || ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', input: text, voice, instructions: how, response_format: 'pcm' }), signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new Error('voice ' + r.status);
  return toPcm(new Uint8Array(await r.arrayBuffer()));
}
async function elTake(text: string, id: string, emotion: number, pace: string): Promise<{ pcm: Int16Array; ends: number[] }> {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${id}/with-timestamps?output_format=pcm_24000`, {
    method: 'POST', headers: { 'xi-api-key': EL_KEY, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: emotion >= 2 ? 0.3 : emotion <= 0 ? 0.65 : 0.45, similarity_boost: 0.8, style: emotion >= 2 ? 0.55 : emotion <= 0 ? 0.1 : 0.3, use_speaker_boost: true, speed: pace === 'slow' ? 0.92 : pace === 'fast' ? 1.08 : 1 } }),
  });
  if (!r.ok) throw new Error('studio voice ' + r.status);
  const j = await r.json();
  const al = j.alignment || {}, chars: string[] = al.characters || [], ends: number[] = al.character_end_times_seconds || [];
  // the end time of each paragraph break = where the next line begins
  const cut: number[] = []; for (let i = 0; i < chars.length - 1; i++) if (chars[i] === '\n' && chars[i + 1] === '\n') cut.push(ends[i]);
  return { pcm: toPcm(decodeBase64(j.audio_base64)), ends: cut };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  if (body.action === 'voices') {
    return json({ ok: true, studio: !!EL_KEY,
      voices: [...Object.entries(OAI).map(([k, x]) => ({ id: k, label: x.label })), ...(EL_KEY ? Object.entries(ELV).map(([k, x]) => ({ id: k, label: x.label, studio: true })) : [])],
      tones: Object.keys(TONES), accents: Object.entries(ACCENTS).map(([k, v]) => ({ id: k, label: v })) });
  }
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'not signed in' }, 401);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: u } = await sb.auth.getUser(jwt);
  if (!u?.user?.id || !u.user.email) return json({ error: 'not signed in' }, 401);
  const isAdmin = ADMIN_EMAILS.includes(u.user.email);
  const brand = clip(body.brand, 120), sku = clip(body.sku, 20), preview = body.preview === true;
  const vkey = ALIAS[String(body.voice)] || String(body.voice || 'marin');
  const studio = vkey.startsWith('el:') && !!ELV[vkey] && !!EL_KEY;
  const ov = OAI[vkey] || OAI.marin;
  const tone = TONES[String(body.tone)] || TONES.friendly, accent = ACCENTS[String(body.accent)] || '', pace = PACE[String(body.pace)] ? String(body.pace) : 'normal';
  const emotion = Math.max(0, Math.min(2, Number(body.emotion ?? 1) || 0));
  const say = (Array.isArray(body.say) ? body.say : []).slice(0, 20).map((x: any) => ({ w: clip(x?.w, 40), say: clip(x?.say, 60) })).filter((x) => x.w && x.say);
  let lines = (Array.isArray(body.lines) ? body.lines : []).map((x) => speakable(clip(x, 220), say)).filter(Boolean).slice(0, 8);
  if (preview) lines = lines.slice(0, 1).map((l) => l.slice(0, 160));
  if (!brand || !lines.length) return json({ error: 'Nothing to say.' }, 400);
  if (!isAdmin) {
    const { data: g } = await sb.from('cc_user_brands').select('brand').eq('user_id', u.user.id).eq('brand', brand).maybeSingle();
    if (!g) return json({ error: 'You do not have access to this brand.' }, 403);
  }
  const { data: br } = await sb.from('cc_brands').select('id, client_id').eq('name', brand).maybeSingle();
  if (!br) return json({ error: 'Brand not found.' }, 404);

  let charged = 0;
  if (preview) {
    if (!isAdmin) { const { data: ok } = await sb.rpc('consume_free_voice_line', { p_user_id: u.user.id, p_daily_limit: 30 }); if (ok !== true) return json({ error: 'You have used today’s 30 free voice previews. They reset tomorrow.' }, 429); }
  } else if (!isAdmin) {
    if (!br.client_id) return json({ error: 'No active plan found for this brand.' }, 400);
    const cost = studio ? 2 : 1;
    const { data: rows, error } = await sb.rpc('cc_check_and_consume', { p_client_id: br.client_id, p_event_type: 'content_generated', p_brand_id: br.id, p_campaign_id: null, p_content_sku: /^CCB\d{5,7}$/.test(sku) ? sku : null, p_amount: cost });
    if (error) return json({ error: 'Could not check your credits right now. Please try again.' }, 503);
    const gate = Array.isArray(rows) ? rows[0] : rows;
    if (!gate?.allowed) return json({ error: `A voice-over costs ${cost} credit${cost === 1 ? '' : 's'} and you don't have enough left right now.`, needCredits: true }, 402);
    charged = cost;
  }
  const refund = async (why: string) => {
    if (!charged) return;
    await sb.from('cc_usage_events').insert({ client_id: br.client_id, brand_id: br.id, campaign_id: null, content_sku: null, event_type: 'content_generated', credits_consumed: -charged, metadata: { refund: true, reason: why } }).then(() => {}, () => {});
  };
  const RATE = 24000;
  try {
    const script = lines.join('\n\n');
    let clips: Int16Array[] | null = null;
    if (studio) {
      const t = await elTake(script, ELV[vkey].id, emotion, pace);
      if (t.ends.length === lines.length - 1) { const cuts = [0, ...t.ends.map((s) => Math.round(s * RATE)), t.pcm.length]; clips = lines.map((_, i) => trim(t.pcm.subarray(cuts[i], cuts[i + 1]), RATE)); }
      else clips = splitAtPauses(t.pcm, RATE, lines.length);
    } else {
      const how = direction({ base: ov.base, tone, accent, pace, emotion, say, character: clip(body.character, 40), traits: clip(body.traits, 400), brand });
      clips = splitAtPauses(await oaiTake(script, ov.v, how), RATE, lines.length);
      // If the take could not be cut cleanly, read each line on its own (same direction), so every scene still gets its words.
      if (!clips) clips = await Promise.all(lines.map((l) => oaiTake(l, ov.v, how).then((p) => trim(p, RATE))));
    }
    if (!clips) throw new Error('split');
    return json({ ok: true, clips: clips.map((c) => wav(c, RATE)), charged, studio });
  } catch (_e) {
    await refund('voice_failed');
    return json({ error: 'The voice could not be made right now.' + (charged ? ' Your credit was returned.' : '') + ' Try again.' }, 502);
  }
});
