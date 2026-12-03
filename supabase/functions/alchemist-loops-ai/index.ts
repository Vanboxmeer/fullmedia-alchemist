import { createClient } from 'jsr:@supabase/supabase-js@2';

// alchemist-loops-ai (v2, 2026-12-02: expanded scene styles + full layer vocabulary + neutral default palette)
//
// Turns a short description into a scene recipe for the Alchemist Loops animation engine.
// The model never draws anything: it only picks from a fixed set of layers (sky, stars, sun or moon,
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

const LAYER_TYPES = ['sky', 'stars', 'body', 'aurora', 'clouds', 'bigclouds', 'ridge', 'skyline', 'water', 'ground', 'meadow', 'trees', 'poles', 'prop', 'planet', 'nebula', 'particles', 'sprite', 'rays', 'fx'];
const KINDS: Record<string, string[]> = {
  stars: ['twinkle', 'drift'],
  body: ['sun', 'moon', 'planet'],
  clouds: ['light', 'dark', 'pink'],
  bigclouds: ['day', 'dusk', 'pink', 'night'],
  ridge: ['hills', 'peaks', 'dunes'],
  skyline: ['far', 'near'],
  ground: ['flat', 'grid', 'snow', 'sand', 'grass'],
  meadow: ['grass', 'flowers', 'wheat', 'dry'],
  trees: ['pine', 'palm', 'cactus', 'bare', 'kelp', 'sakura', 'round', 'autumn'],
  prop: ['house', 'torii', 'train', 'lamp', 'lighthouse', 'crossing'],
  particles: ['dust', 'rain', 'snow', 'fireflies', 'petals', 'embers', 'bubbles', 'lanterns', 'sakura', 'leaves', 'bokeh', 'sparkle'],
  sprite: ['gulls', 'ufo', 'balloon', 'fish', 'whale', 'meteor', 'asteroids', 'comet'],
  fx: ['vignette', 'scanlines', 'flicker', 'haze', 'glass', 'window', 'mug', 'letterbox'],
};
const GENRES = ['lofi', 'house', 'chill', 'synth', 'tropical', 'ambient', 'holiday'];
const TEXTURES = ['none', 'ocean', 'rain', 'vinyl', 'wind'];
const HEX = /^#[0-9a-fA-F]{6}$/;
const num = (v: unknown, lo: number, hi: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

function cleanSpec(raw: Any): Any | null {
  if (!raw || typeof raw !== 'object') return null;
  const pal = raw.palette || {};
  const col = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v : d);
  const arr3 = (v: unknown, d: string[]) => (Array.isArray(v) && v.length === 3 ? v.map((x, i) => col(x, d[i])) : d);
  const palette = {
    sky: arr3(pal.sky, ['#1a2a4a', '#4a6fa5', '#d4a574']),
    sunA: col(pal.sunA, '#ffe8b0'), sunB: col(pal.sunB, '#e8976b'),
    acc: col(pal.acc, '#7ec8a0'), acc2: col(pal.acc2, '#d4a060'),
    ground: col(pal.ground, '#1a1612'),
    sea: arr3(pal.sea, ['#b8d4e3', '#7cafc4', '#3a6a7a']),
  };
  const layers: Any[] = [];
  for (const l of (Array.isArray(raw.layers) ? raw.layers : []).slice(0, 14)) {
    if (!l || !LAYER_TYPES.includes(l.t)) continue;
    const o: Any = { t: l.t };
    if (KINDS[l.t]) { if (!KINDS[l.t].includes(l.kind)) { if (l.t === 'fx') continue; o.kind = KINDS[l.t][0]; } else o.kind = l.kind; }
    if (l.n !== undefined) o.n = Math.round(num(l.n, 1, 150, 20));
    if (l.h !== undefined) o.h = num(l.h, 0.04, 0.5, 0.15);
    if (l.drop !== undefined) o.drop = num(l.drop, -0.2, l.t === 'ground' ? 0.2 : 0.4, 0);
    if (l.k !== undefined) o.k = Math.round(num(l.k, 1, 7, 2));
    if (l.tint !== undefined) o.tint = num(l.tint, 0, 1, 0.3);
    if (l.x !== undefined) o.x = num(l.x, 0.05, 0.95, 0.5);
    if (l.y !== undefined) o.y = num(l.y, 0.05, 1.08, 0.3);
    if (l.r !== undefined) o.r = num(l.r, 0.03, 0.3, 0.1);
    if (l.rev !== undefined) o.rev = Math.round(num(l.rev, 0, 3, 1));
    if (l.lv !== undefined) o.lv = Math.round(num(l.lv, 1, 5, 1));
    if (l.bands !== undefined) o.bands = Math.round(num(l.bands, 1, 4, 2));
    if (l.size !== undefined) o.size = num(l.size, 0.5, 2, 1);
    if (l.dark !== undefined) o.dark = num(l.dark, 0, 0.9, 0);
    if (l.a !== undefined) o.a = num(l.a, 0, 0.8, 0.3);
    for (const k of ['snow', 'windows', 'neon', 'foam', 'boat', 'ring', 'moon']) if (typeof l[k] === 'boolean') o[k] = l[k];
    layers.push(o);
  }
  if (layers.length < 3 || layers[0].t !== 'sky') layers.unshift({ t: 'sky' });
  const snd = raw.sound || {};
  return {
    name: clip(raw.name, 40) || 'New scene',
    horizon: num(raw.horizon, 0.3, 0.8, 0.55),
    palette, layers,
    sound: { genre: GENRES.includes(snd.genre) ? snd.genre : 'chill', texture: TEXTURES.includes(snd.texture) ? snd.texture : 'none' },
    words: (Array.isArray(raw.words) ? raw.words : []).slice(0, 3).map((w: unknown) => clip(w, 60)).filter(Boolean),
  };
}

const SYSTEM = `You design looping ambient scenes for venues (day clubs, restaurants, lounges, cafes) and YouTube ambiance videos.
You do not draw. You compose a recipe from a fixed set of layers that a canvas engine animates as a seamless loop. Return it only through the tool.

Rules:
- Layers draw back to front. Start with {t:"sky"}. Then distant things (stars, body, aurora, nebula, clouds or bigclouds), then ridges/skyline, then water or ground or meadow, then poles/trees/prop, then sprites and particles, and effects last.
- Use 7 to 12 layers. Make the scene feel full but calm. Pick colours that suit the mood. All colours are #RRGGBB.
- palette.sky is three colours top to horizon. sea is three colours far to near (also tints ground/water). ground is the darkest silhouette shade. sunA and sunB are the light colours for sun or moon. acc and acc2 are glow and neon accents.
- horizon is where sky meets land or water as a fraction of the height (0.3 to 0.8).
- Layer options: sky{} stars{n,kind twinkle|drift} body{kind sun|moon|planet,x,y,r} aurora{bands} nebula{n} planet{x,y,r,ring,moon} clouds{kind light|dark|pink,n} bigclouds{kind day|dusk|pink|night,n,y} ridge{kind hills|peaks|dunes,h,drop,k,tint,rev,snow} skyline{kind far|near,n,h,tint,windows,neon,rev} water{n,foam,boat} ground{kind flat|grid|snow|sand|grass,drop} meadow{kind grass|flowers|wheat|dry,drop,n,tint} trees{kind pine|palm|cactus|bare|kelp|sakura|round|autumn,n,size,snow,rev,y,dark} poles{n,y,h,rev} prop{kind house|torii|train|lamp|lighthouse|crossing,x,y,size,snow,dark} particles{kind dust|rain|snow|fireflies|petals|embers|bubbles|lanterns|sakura|leaves|bokeh|sparkle,n,y,h} sprite{kind gulls|ufo|balloon|fish|whale|meteor|asteroids|comet,n} rays{n} fx{kind vignette|haze|glass|window|mug|letterbox|scanlines|flicker,a,x}.
- Numbers: ridge tint 0 to 1 fades toward the sky (far 0.5 to 0.8, near 0 to 0.2). trees y and prop y and meadow drop place things on the ground (y 0.7 to 1.05). dark 0 to 0.8 shades trees and props for night. rev 0 means still, 1 slow drift, 2 faster.
- TREES AND PROPS NEED LAND: trees, poles, props and meadow stand on land, so put a ground, meadow or ridge layer before them. Never put trees or poles over a water layer with nothing under them. Keep ground drop between 0 and 0.2.
- sound.genre must be one of lofi, house, chill, synth, tropical, ambient, holiday. sound.texture one of none, ocean, rain, vinyl, wind. Match them to the mood.
- words: up to 3 short on-screen lines that suit the venue, only if the user's description implies a venue or message.
- Never use real brand names, logos or people.

ART STYLES: anime = saturated gradient sky with bigclouds, layered hills or skyline, poles/props/trees (sakura, round, autumn), haze fx, sparkle or petal particles, clean flat shapes. cartoon = bright cheerful colours, bigclouds day, round trees, meadow flowers, balloon, hills. lofi = cosy night: skyline with windows, bokeh, rain, fx glass+window+mug or a lamp, warm accents, vinyl texture. storybook = dreamy pastel palette, pink bigclouds, sparkle, balloon, calm water. neon = night city, neon skyline, rain, bokeh, scanlines or vignette, cyan and magenta accents. cinematic = realistic moody palette, fewer layers, haze, vignette, letterbox. natural = outdoor daytime scene: blue sky gradient to warm horizon, big day clouds, green hills with low tint, meadow with grass or flowers, pine or round trees, fireflies or dust particles, warm earthy palette (greens, browns, sky blue, golden sun), ground kind grass, ambient or chill sound with wind texture. warm = golden hour or sunset scene: sky from deep blue through amber to peach, big dusk clouds, hills in warm orange-brown tones, autumn trees or round trees, lanterns or embers, warm brown/amber/gold palette, ambient sound. rustic = countryside or rural scene: open farmland or forest, meadow with wheat or dry grass, poles (fences), pine or bare trees, hills with moderate tint, dusty particles, earth-tone palette (olive, sienna, cream, bark brown), ground kind grass or sand, country feel with wind texture. golden = magic hour twilight: rich orange-gold sky, dramatic dusk bigclouds, water with warm reflections or meadow, silhouette ridges and trees against the glow, embers or fireflies, palette dominated by gold/amber/coral/deep blue, ambient or chill sound. auto = choose the style that best fits the description — prefer natural, warm, rustic or golden for outdoor, nature, travel, food, camping, country, and lifestyle content.`;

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
          type: 'array', minItems: 5, maxItems: 13,
          items: {
            type: 'object',
            properties: {
              t: { type: 'string', enum: LAYER_TYPES }, kind: { type: 'string' },
              n: { type: 'integer' }, h: { type: 'number' }, drop: { type: 'number' }, k: { type: 'integer' }, tint: { type: 'number' },
              x: { type: 'number' }, y: { type: 'number' }, r: { type: 'number' }, rev: { type: 'integer' }, lv: { type: 'integer' }, bands: { type: 'integer' }, size: { type: 'number' },
              dark: { type: 'number' }, a: { type: 'number' },
              snow: { type: 'boolean' }, windows: { type: 'boolean' }, neon: { type: 'boolean' }, foam: { type: 'boolean' }, boat: { type: 'boolean' }, ring: { type: 'boolean' }, moon: { type: 'boolean' },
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
