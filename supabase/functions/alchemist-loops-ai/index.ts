import { createClient } from 'jsr:@supabase/supabase-js@2';

// alchemist-loops-ai (new 2026-12-01)
//
// Turns a short description into a scene recipe for the Alchemist Loops animation engine.
// The model never draws anything: it only picks from a fixed list of layers (sky, stars, sun or moon,
// mountains, skyline, water, trees, particles, sprites, effects) and a colour palette, and the page draws
// and animates them as a seamless loop. Output is checked and clamped here, and checked again in the page.
//
// Actions (signed-in user): scene {prompt, style?}
// Until Loop credits exist this is limited to admins (so no user can spend AI money unmetered).
// Secret: ANTHROPIC_API_KEY. Optional LOOPS_SCENE_MODEL (default claude-sonnet-5-5).

const ADMIN_EMAILS = ['brad@unitedpress.media'];
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const ANTHROPIC_KEY = (Deno.env.get('ANTHROPIC_API_KEY') || '').trim();
const MODEL = (Deno.env.get('LOOPS_SCENE_MODEL') || 'claude-sonnet-5-5').trim();

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}
const CTRL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + '<>]', 'g');
const clip = (v: unknown, n: number) => String(v ?? '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// deno-lint-ignore no-explicit-any
type Any = any;

const LAYER_TYPES = ['sky', 'stars', 'body', 'aurora', 'clouds', 'ridge', 'skyline', 'water', 'ground', 'trees', 'particles', 'sprite', 'rays', 'fx'];
const KINDS: Record<string, string[]> = {
  body: ['sun', 'moon', 'planet'],
  ridge: ['peaks', 'hills', 'dunes'],
  skyline: ['far', 'near'],
  ground: ['flat', 'grid', 'snow', 'sand', 'grass'],
  trees: ['pine', 'palm', 'cactus', 'bare', 'kelp'],
  particles: ['rain', 'snow', 'fireflies', 'petals', 'embers', 'bubbles', 'dust', 'lanterns'],
  sprite: ['boat', 'gulls', 'ufo', 'balloon', 'fish', 'whale'],
  clouds: ['light', 'dark', 'pink'],
  fx: ['scanlines', 'vignette', 'flicker'],
};
const GENRES = ['lofi', 'house', 'chill', 'synth', 'tropical', 'ambient'];
const TEXTURES = ['none', 'ocean', 'rain', 'vinyl', 'wind'];
const HEX = /^#[0-9a-fA-F]{6}$/;
const num = (v: unknown, lo: number, hi: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

function cleanSpec(raw: Any): Any | null {
  if (!raw || typeof raw !== 'object') return null;
  const pal = raw.palette || {};
  const col = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d);
  const arr3 = (v: unknown, d: string[]) => (Array.isArray(v) && v.length === 3 ? v.map((x, i) => col(x, d[i])) : d);
  const palette = {
    sky: arr3(pal.sky, ['#1b0a3f', '#8a2a9e', '#ff6a88']),
    sunA: col(pal.sunA, '#ffe27a'), sunB: col(pal.sunB, '#ff3d81'),
    acc: col(pal.acc, '#27e8ff'), acc2: col(pal.acc2, '#ff4df0'),
    ground: col(pal.ground, '#10052a'),
    sea: arr3(pal.sea, ['#ffb36b', '#d9457a', '#5a1a6a']),
  };
  const layers: Any[] = [];
  for (const l of (Array.isArray(raw.layers) ? raw.layers : []).slice(0, 14)) {
    if (!l || !LAYER_TYPES.includes(l.t)) continue;
    const o: Any = { t: l.t };
    if (KINDS[l.t]) { if (!KINDS[l.t].includes(l.kind)) { if (l.t === 'fx') continue; o.kind = KINDS[l.t][0]; } else o.kind = l.kind; }
    if (l.n !== undefined) o.n = Math.round(num(l.n, 1, 150, 20));
    if (l.h !== undefined) o.h = num(l.h, 0.04, 0.45, 0.15);
    if (l.drop !== undefined) o.drop = num(l.drop, -0.2, 0.4, 0);
    if (l.k !== undefined) o.k = Math.round(num(l.k, 1, 7, 2));
    if (l.tint !== undefined) o.tint = num(l.tint, 0, 1, 0.3);
    if (l.x !== undefined) o.x = num(l.x, 0.05, 0.95, 0.5);
    if (l.y !== undefined) o.y = num(l.y, 0.05, 1.05, 0.3);
    if (l.r !== undefined) o.r = num(l.r, 0.03, 0.3, 0.1);
    if (l.rev !== undefined) o.rev = Math.round(num(l.rev, 0, 3, 1));
    if (l.lv !== undefined) o.lv = Math.round(num(l.lv, 1, 5, 1));
    if (l.bands !== undefined) o.bands = Math.round(num(l.bands, 1, 4, 2));
    if (l.size !== undefined) o.size = num(l.size, 0.5, 2, 1);
    if (typeof l.snow === 'boolean') o.snow = l.snow;
    if (typeof l.windows === 'boolean') o.windows = l.windows;
    if (typeof l.neon === 'boolean') o.neon = l.neon;
    if (typeof l.foam === 'boolean') o.foam = l.foam;
    if (typeof l.boat === 'boolean') o.boat = l.boat;
    if (typeof l.ring === 'boolean') o.ring = l.ring;
    layers.push(o);
  }
  if (layers.length < 3 || layers[0].t !== 'sky') layers.unshift({ t: 'sky' });
  const snd = raw.sound || {};
  return {
    name: clip(raw.name, 40) || 'New scene',
    horizon: num(raw.horizon, 0.3, 0.75, 0.55),
    palette, layers,
    sound: { genre: GENRES.includes(snd.genre) ? snd.genre : 'chill', texture: TEXTURES.includes(snd.texture) ? snd.texture : 'none' },
    words: (Array.isArray(raw.words) ? raw.words : []).slice(0, 3).map((w: unknown) => clip(w, 60)).filter(Boolean),
  };
}

const SYSTEM = `You design looping ambient scenes for venues (day clubs, restaurants, lounges, cafes) and YouTube ambiance videos.
You do not draw. You compose a recipe from a fixed set of layers that a canvas engine animates as a seamless loop. Return it only through the tool.

Rules:
- Layers draw back to front. Start with {t:"sky"}. Then distant things (stars, body, aurora, clouds), then ridges/skyline, then water or ground, then trees, then sprites and particles, and effects last.
- Use 6 to 11 layers. Make the scene feel full but calm. Pick colours that suit the mood. All colours are #RRGGBB.
- palette.sky is three colours top to horizon. sea is three colours far to near (also used for ground tint and water). ground is the darkest shade for silhouettes. sunA and sunB are the light colours for sun or moon. acc and acc2 are glow and neon accents.
- horizon is where sky meets land or water as a fraction of the height (0.3 to 0.75).
- Layer options: stars{n}, body{kind sun|moon|planet,x,y,r,ring}, aurora{bands}, clouds{kind light|dark|pink,n}, ridge{kind peaks|hills|dunes,h,drop,k,tint,rev,snow}, skyline{kind far|near,n,h,tint,windows,neon,rev}, water{n,foam,boat}, ground{kind flat|grid|snow|sand|grass}, trees{kind pine|palm|cactus|bare|kelp,n,size,snow,rev}, particles{kind rain|snow|fireflies|petals|embers|bubbles|dust|lanterns,n}, sprite{kind boat|gulls|ufo|balloon|fish|whale}, rays{n}, fx{kind scanlines|vignette|flicker}.
- ridge tint 0 to 1 fades a ridge toward the sky colour (far ridges 0.6 to 0.8, near ridges 0 to 0.2). Use two or three ridges for depth.
- sound.genre must be one of lofi, house, chill, synth, tropical, ambient. sound.texture one of none, ocean, rain, vinyl, wind. Match them to the mood.
- words: up to 3 short on-screen lines that suit the venue, only if the user's description implies a venue or message.
- Never use real brand names, logos or people.`;

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  try {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'not signed in' }, 401);
    const supabase: Any = createClient(SB_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { data: ud, error: ue } = await supabase.auth.getUser(jwt);
    if (ue || !ud?.user?.id || !ud.user.email) return json({ error: 'not signed in' }, 401);
    const userId = ud.user.id, email = ud.user.email;
    if (!ADMIN_EMAILS.includes(email)) return json({ error: 'AI scenes are coming to paid plans soon.' }, 403);

    const body = await req.json().catch(() => ({}));
    if (clip(body.action, 12) !== 'scene') return json({ error: 'Unknown action.' }, 400);
    const prompt = clip(body.prompt, 500);
    if (prompt.length < 4) return json({ error: 'Describe the scene you want first.' }, 400);
    let baseText = '';
    if (body.base && typeof body.base === 'object') { try { baseText = JSON.stringify(body.base).slice(0, 4000); } catch { baseText = ''; } }
    if (!ANTHROPIC_KEY) return json({ error: 'AI is not switched on yet.' }, 503);
    const { data: okRate } = await supabase.rpc('cc_rate_take', { p_bucket: 'loops_ai', p_key: userId, p_limit: 30, p_window_secs: 3600 });
    if (okRate !== true) return json({ error: 'That is a lot of scenes this hour. Try again later.' }, 429);

    const schema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        horizon: { type: 'number' },
        palette: {
          type: 'object',
          properties: {
            sky: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
            sunA: { type: 'string' }, sunB: { type: 'string' }, acc: { type: 'string' }, acc2: { type: 'string' }, ground: { type: 'string' },
            sea: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
          },
          required: ['sky', 'sunA', 'sunB', 'acc', 'acc2', 'ground', 'sea'],
        },
        layers: {
          type: 'array', minItems: 5, maxItems: 12,
          items: {
            type: 'object',
            properties: {
              t: { type: 'string', enum: LAYER_TYPES }, kind: { type: 'string' },
              n: { type: 'integer' }, h: { type: 'number' }, drop: { type: 'number' }, k: { type: 'integer' }, tint: { type: 'number' },
              x: { type: 'number' }, y: { type: 'number' }, r: { type: 'number' }, rev: { type: 'integer' }, lv: { type: 'integer' }, bands: { type: 'integer' }, size: { type: 'number' },
              snow: { type: 'boolean' }, windows: { type: 'boolean' }, neon: { type: 'boolean' }, foam: { type: 'boolean' }, boat: { type: 'boolean' }, ring: { type: 'boolean' },
            },
            required: ['t'],
          },
        },
        sound: { type: 'object', properties: { genre: { type: 'string', enum: GENRES }, texture: { type: 'string', enum: TEXTURES } }, required: ['genre', 'texture'] },
        words: { type: 'array', items: { type: 'string' }, maxItems: 3 },
      },
      required: ['name', 'horizon', 'palette', 'layers', 'sound'],
    };
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 1800,
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: baseText ? `Current scene recipe (JSON):\n${baseText}\n\nChange it as asked, keep what is not mentioned, and return the full new recipe. Change requested: ${prompt}` : `Scene wanted: ${prompt}` }],
        tools: [{ name: 'scene_recipe', description: 'Return the scene recipe.', input_schema: schema }],
        tool_choice: { type: 'tool', name: 'scene_recipe' },
      }),
    }).catch(() => null);
    if (!res || !res.ok) {
      console.error('alchemist-loops-ai: model error', res?.status, res ? (await res.text()).slice(0, 300) : 'no response');
      return json({ error: 'The scene designer is busy. Try again in a moment.' }, 502);
    }
    const j = await res.json();
    const raw = j?.content?.find((c: Any) => c.type === 'tool_use')?.input;
    const spec = cleanSpec(raw);
    if (!spec) return json({ error: 'That did not work. Try describing it a little differently.' }, 502);
    await supabase.from('cc_action_log').insert({ actor: email, action: 'loops_scene', tbl: 'loops', row_count: 1 }).then(() => {}, () => {});
    return json({ ok: true, scene: spec });
  } catch (e) {
    console.error('alchemist-loops-ai error', e);
    return json({ error: 'Something went wrong. Try again.' }, 500);
  }
});
