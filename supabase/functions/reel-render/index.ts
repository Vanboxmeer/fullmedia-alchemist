import { createClient } from 'jsr:@supabase/supabase-js@2';
import { encodeBase64 } from 'jsr:@std/encoding/base64';
import { Resvg, initWasm } from 'npm:@resvg/resvg-wasm@2.6.2';

// reel-render v1 (2026-12-13)
// Renders preview stills + contact sheet for a reel script.
// POST { brand_id, skill_slug, script, scene_order, timing_rules, brand }
// Returns { ok, stills: [url], contact_sheet: url, thumb_data_uri }
// 5 credits (charged by caller or checked here).

const W = 1080, H = 1920; // 9:16 portrait
const THUMB_W = 360, THUMB_H = 640;
const BUCKET = 'post-videos';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let wasmReady: Promise<void> | null = null;
function ensureWasm() {
  if (!wasmReady) {
    wasmReady = fetch('https://unpkg.com/@resvg/resvg-wasm@2.6.2/index_bg.wasm')
      .then((r) => r.arrayBuffer())
      .then((buf) => initWasm(buf));
  }
  return wasmReady;
}

const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&display=swap';
const fontCache: { data: Uint8Array[] | null } = { data: null };
async function loadFonts(): Promise<Uint8Array[]> {
  if (fontCache.data) return fontCache.data;
  const css = await fetch(FONT_CSS, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0' } }).then(r => r.text());
  const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map(m => m[1]);
  const fonts: Uint8Array[] = [];
  for (const u of urls.slice(0, 6)) {
    try { fonts.push(new Uint8Array(await fetch(u).then(r => r.arrayBuffer()))); } catch { /* skip */ }
  }
  fontCache.data = fonts;
  return fonts;
}

// ── Scene-to-SVG renderer ──────────────────────────────────────────────────
// Each scene type gets a distinct visual treatment

interface SceneData {
  type: string;
  text?: string;
  visual?: string;
  duration_s?: number;
  [k: string]: unknown;
}

function hexToRgb(hex: string): [number, number, number] {
  const c = hex.replace('#', '');
  return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
}

function renderSceneSvg(
  scene: SceneData,
  index: number,
  total: number,
  brand: { name: string; primary_color?: string; accent_color?: string; logo_url?: string },
  skillName: string,
): string {
  const primary = brand.primary_color || '#1a1a2e';
  const accent = brand.accent_color || '#e94560';
  const [pr, pg, pb] = hexToRgb(primary);
  const type = String(scene.type || 'text').toLowerCase();
  const text = clip(scene.text, 120);
  const visual = clip(scene.visual, 200);
  const sceneLabel = type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  // Progress indicator
  const progressDots = Array.from({ length: total }, (_, i) =>
    `<circle cx="${W / 2 - (total - 1) * 18 + i * 36}" cy="${H - 80}" r="8" fill="${i === index ? accent : 'rgba(255,255,255,0.3)'}"/>`
  ).join('');

  // Background gradient varies by scene type
  let bgGrad: string;
  if (type === 'hook' || type === 'intro') {
    bgGrad = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${accent}"/><stop offset="100%" stop-color="${primary}"/></linearGradient>`;
  } else if (type === 'cta' || type === 'outro') {
    bgGrad = `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${primary}"/><stop offset="60%" stop-color="${accent}"/></linearGradient>`;
  } else {
    // Middle scenes: darker, content-focused
    bgGrad = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="rgb(${Math.max(0, pr - 20)},${Math.max(0, pg - 20)},${Math.max(0, pb - 20)})"/><stop offset="100%" stop-color="${primary}"/></linearGradient>`;
  }

  // Decorative elements based on scene type
  let decor = '';
  if (type === 'hook' || type === 'intro') {
    // Bold diagonal stripes
    decor = `<g opacity="0.08">${Array.from({ length: 8 }, (_, i) =>
      `<line x1="${-200 + i * 200}" y1="0" x2="${i * 200}" y2="${H}" stroke="white" stroke-width="80"/>`
    ).join('')}</g>`;
  } else if (type === 'cta' || type === 'outro') {
    // Radial burst
    decor = `<g opacity="0.1">${Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2;
      return `<line x1="${W / 2}" y1="${H / 2}" x2="${W / 2 + Math.cos(a) * 1200}" y2="${H / 2 + Math.sin(a) * 1200}" stroke="white" stroke-width="3"/>`;
    }).join('')}</g>`;
  } else {
    // Subtle grid for content scenes
    decor = `<g opacity="0.04">${Array.from({ length: 10 }, (_, i) =>
      `<line x1="0" y1="${i * (H / 10)}" x2="${W}" y2="${i * (H / 10)}" stroke="white" stroke-width="1"/>`
    ).join('')}</g>`;
  }

  // Scene type badge
  const badge = `<rect x="60" y="120" width="${sceneLabel.length * 18 + 40}" height="48" rx="24" fill="${accent}" opacity="0.9"/>
    <text x="80" y="152" font-family="Poppins, sans-serif" font-size="22" font-weight="600" fill="white" letter-spacing="2">${esc(sceneLabel.toUpperCase())}</text>`;

  // Main text — large, centered
  const textLines = wrapText(text, 20); // ~20 chars per line at this size
  const textBlock = textLines.map((line, i) =>
    `<text x="${W / 2}" y="${H / 2 - (textLines.length - 1) * 40 + i * 80}" font-family="Poppins, sans-serif" font-size="64" font-weight="700" fill="white" text-anchor="middle" letter-spacing="-1">${esc(line)}</text>`
  ).join('');

  // Visual description — smaller, below main text
  const visualLines = wrapText(visual, 36);
  const visualBlock = visual ? visualLines.map((line, i) =>
    `<text x="${W / 2}" y="${H / 2 + (textLines.length) * 40 + 80 + i * 36}" font-family="Poppins, sans-serif" font-size="24" fill="rgba(255,255,255,0.7)" text-anchor="middle">${esc(line)}</text>`
  ).join('') : '';

  // Brand name at top
  const brandLabel = `<text x="${W / 2}" y="80" font-family="Poppins, sans-serif" font-size="28" font-weight="600" fill="rgba(255,255,255,0.6)" text-anchor="middle" letter-spacing="3">${esc(brand.name.toUpperCase())}</text>`;

  // Duration indicator
  const dur = scene.duration_s ? `<text x="${W - 60}" y="152" font-family="Poppins, sans-serif" font-size="20" fill="rgba(255,255,255,0.5)" text-anchor="end">${scene.duration_s}s</text>` : '';

  // Scene number
  const sceneNum = `<text x="${W / 2}" y="${H - 140}" font-family="Poppins, sans-serif" font-size="18" fill="rgba(255,255,255,0.4)" text-anchor="middle">${index + 1} / ${total}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>${bgGrad}</defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  ${decor}
  ${brandLabel}
  ${badge}
  ${dur}
  ${textBlock}
  ${visualBlock}
  ${sceneNum}
  ${progressDots}
</svg>`;
}

function wrapText(text: string, maxChars: number): string[] {
  if (!text) return [];
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (current && (current.length + w.length + 1) > maxChars) {
      lines.push(current);
      current = w;
    } else {
      current = current ? current + ' ' + w : w;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 6); // max 6 lines
}

// ── Contact sheet: 2-column grid of all scenes ─────────────────────────────
function contactSheetSvg(scenes: string[], count: number): string {
  const cellW = W / 2, cellH = H / 2;
  const cols = 2;
  const rows = Math.ceil(count / cols);
  const sheetW = cols * cellW;
  const sheetH = rows * cellH;

  // We'll compose the contact sheet as a simple grid with scene numbers
  // The actual stills are composed separately; this is a lightweight overview
  const cells = Array.from({ length: count }, (_, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const x = col * cellW, y = row * cellH;
    return `<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="2"/>
      <text x="${x + cellW / 2}" y="${y + cellH / 2}" font-family="Poppins, sans-serif" font-size="48" fill="rgba(255,255,255,0.3)" text-anchor="middle" dominant-baseline="middle">Scene ${i + 1}</text>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${sheetH}" viewBox="0 0 ${sheetW} ${sheetH}">
  <rect width="${sheetW}" height="${sheetH}" fill="#111"/>
  ${cells}
</svg>`;
}

// ── Main handler ───────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'not signed in' }, 401);

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: u } = await sb.auth.getUser(jwt);
  if (!u?.user?.id || !u.user.email) return json({ error: 'not signed in' }, 401);
  const userId = u.user.id;
  const isAdmin = ['brad@unitedpress.media'].includes(u.user.email);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const brandId = clip(body.brand_id, 40);
  const skillSlug = clip(body.skill_slug, 40);
  const script = body.script as Record<string, unknown> | undefined;
  const sceneOrder = body.scene_order as string[] | undefined;

  if (!brandId || !script || !sceneOrder?.length) {
    return json({ error: 'brand_id, script, and scene_order are required.' }, 400);
  }

  // Check brand access
  if (!isAdmin) {
    const { data: g } = await sb.from('cc_user_brands').select('brand').eq('user_id', userId).eq('brand_id', brandId).maybeSingle();
    if (!g) return json({ error: 'You do not have access to this brand.' }, 403);
  }

  // Load brand for colours/name
  const { data: brand } = await sb.from('cc_brands')
    .select('id, name, primary_color, accent_color, design_system')
    .eq('id', brandId).maybeSingle();
  if (!brand) return json({ error: 'Brand not found.' }, 404);

  // Credit check: 5 credits
  let charged = 0;
  if (!isAdmin) {
    const { data: client } = await sb.from('cc_brands').select('client_id').eq('id', brandId).maybeSingle();
    if (!client?.client_id) return json({ error: 'No active plan.' }, 400);
    const { data: gr, error: ge } = await sb.rpc('cc_check_and_consume', {
      p_client_id: client.client_id, p_event_type: 'content_generated',
      p_brand_id: brandId, p_campaign_id: null, p_content_sku: null, p_amount: 5,
    });
    if (ge) return json({ error: 'Credit check failed.' }, 503);
    const g = Array.isArray(gr) ? gr[0] : gr;
    if (!g?.allowed) return json({ error: `Reel render costs 5 credits. ${g?.reason || ''}`, needCredits: true, cost: 5 }, 402);
    charged = 5;
  }

  const refund = async (why: string) => {
    if (!charged) return;
    const { data: client } = await sb.from('cc_brands').select('client_id').eq('id', brandId).maybeSingle();
    if (client?.client_id) {
      await sb.from('cc_usage_events').insert({
        client_id: client.client_id, brand_id: brandId, campaign_id: null,
        content_sku: null, event_type: 'content_generated',
        credits_consumed: -charged, metadata: { refund: true, reason: why },
      }).then(() => {}, () => {});
    }
  };

  try {
    await ensureWasm();
    const fonts = await loadFonts();
    const fontOpt = { loadSystemFonts: false, fontBuffers: fonts, defaultFontFamily: 'Poppins' };

    // Extract scenes from the script based on scene_order
    const scenes: SceneData[] = sceneOrder.map((type) => {
      const sceneData = script[type] as Record<string, unknown> | undefined;
      return {
        type,
        text: clip(sceneData?.text, 120),
        visual: clip(sceneData?.visual, 200),
        duration_s: Number(sceneData?.duration_s) || undefined,
        ...sceneData,
      };
    });

    const stills: string[] = [];
    const thumbs: string[] = [];
    const reelId = `reel-${Date.now()}`;
    const storagePath = `reels/${brandId}/${reelId}`;

    // Render each scene as a still
    for (let i = 0; i < scenes.length; i++) {
      const svg = renderSceneSvg(scenes[i], i, scenes.length, brand, skillSlug);
      const resvg = new Resvg(svg, { font: fontOpt, fitTo: { mode: 'width', value: W } });
      const pngBuffer = resvg.render().asPng();

      // Upload full still
      const stillPath = `${storagePath}/scene_${i + 1}.png`;
      const { error: upErr } = await sb.storage.from(BUCKET).upload(stillPath, pngBuffer, {
        contentType: 'image/png', upsert: true,
      });
      if (upErr) console.error(`Upload scene ${i + 1} failed:`, upErr.message);

      const url = sb.storage.from(BUCKET).getPublicUrl(stillPath).data.publicUrl;
      stills.push(url);

      // Generate thumbnail
      const thumbResvg = new Resvg(svg, { font: fontOpt, fitTo: { mode: 'width', value: THUMB_W } });
      const thumbPng = thumbResvg.render().asPng();
      thumbs.push(`data:image/png;base64,${encodeBase64(thumbPng)}`);
    }

    // Build a composite contact sheet (all scenes side by side in a 2-col grid)
    const cols = 2;
    const rows = Math.ceil(scenes.length / cols);
    const cellW = W / 2, cellH = H / 2;
    const sheetW = cols * cellW, sheetH = rows * cellH;

    // For the contact sheet, re-render each scene at half size and compose
    const sheetParts: string[] = [];
    for (let i = 0; i < scenes.length; i++) {
      const svg = renderSceneSvg(scenes[i], i, scenes.length, brand, skillSlug);
      const r = new Resvg(svg, { font: fontOpt, fitTo: { mode: 'width', value: cellW } });
      const png = r.render().asPng();
      const b64 = encodeBase64(png);
      const col = i % cols, row = Math.floor(i / cols);
      sheetParts.push(`<image x="${col * cellW}" y="${row * cellH}" width="${cellW}" height="${cellH}" href="data:image/png;base64,${b64}"/>`);
    }

    const sheetSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${sheetW}" height="${sheetH}" viewBox="0 0 ${sheetW} ${sheetH}">
  <rect width="${sheetW}" height="${sheetH}" fill="#111"/>
  ${sheetParts.join('\n  ')}
  <g opacity="0.4">${Array.from({ length: scenes.length }, (_, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      return `<rect x="${col * cellW}" y="${row * cellH}" width="${cellW}" height="${cellH}" fill="none" stroke="rgba(255,255,255,0.3)" stroke-width="2"/>`;
    }).join('')}</g>
</svg>`;

    const sheetResvg = new Resvg(sheetSvg, { font: fontOpt, fitTo: { mode: 'width', value: sheetW } });
    const sheetPng = sheetResvg.render().asPng();
    const sheetPath = `${storagePath}/contact_sheet.png`;
    await sb.storage.from(BUCKET).upload(sheetPath, sheetPng, { contentType: 'image/png', upsert: true });
    const sheetUrl = sb.storage.from(BUCKET).getPublicUrl(sheetPath).data.publicUrl;

    // Thumbnail of the contact sheet
    const sheetThumbResvg = new Resvg(sheetSvg, { font: fontOpt, fitTo: { mode: 'width', value: 480 } });
    const sheetThumbPng = sheetThumbResvg.render().asPng();
    const sheetThumbUri = `data:image/png;base64,${encodeBase64(sheetThumbPng)}`;

    return json({
      ok: true,
      reel_id: reelId,
      stills,
      contact_sheet: sheetUrl,
      thumb_data_uri: thumbs[0] || null,
      contact_sheet_thumb: sheetThumbUri,
      scene_count: scenes.length,
      charged,
    });
  } catch (e) {
    console.error('reel-render failed:', (e as Error).message);
    await refund('render_failed');
    return json({ error: 'Render failed.' + (charged ? ' Credits returned.' : '') + ' Try again.' }, 502);
  }
});
