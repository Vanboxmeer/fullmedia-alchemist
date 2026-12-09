import { createClient } from 'jsr:@supabase/supabase-js@2';

// post-video (2026-12-08): videos are drawn in the user's browser. This keeps them in the cloud so the post shows its
// video on every device (phone included), and keeps the video's plan (script, shape) with the post.
// POST { action:'list', brand }               -> [{ sku, video_url, video_meta }] for this brand's posts that have a video
// POST { action:'plan', brand, sku, meta }   -> saves the plan (kind, shape, beats, highlights, ending) on the post
// POST { action:'upload', brand, sku }       -> a one-time signed upload URL for this post's MP4 (the browser uploads it straight to storage)
// POST { action:'done', brand, sku, path }   -> checks the file is there and sets it as the post's video
// Only for a signed-in user with access to the post's brand. No credits: the video was already made on the device.
const ADMIN_EMAILS = ['brad@unitedpress.media'];
const BUCKET = 'post-videos';
const MAX_BYTES = 60 * 1024 * 1024;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Only the small, known parts of a plan are kept (never the big saved design).
function cleanMeta(m: Record<string, unknown>) {
  const arr = (a: unknown, n: number, len: number) => (Array.isArray(a) ? a.slice(0, n).map((x) => clip(x, len)) : []);
  const shape = ['wide', 'portrait', 'square', 'feed'].includes(String(m.shape)) ? String(m.shape) : 'portrait';
  return {
    kind: m.kind === 'loop' ? 'loop' : 'ad', shape, beats: arr(m.beats, 12, 160), hls: arr(m.hls, 12, 40),
    cta: clip(m.cta, 40), own: !!m.own, words: ['show', 'caption', 'hide'].includes(String(m.words)) ? String(m.words) : 'show', len: Math.max(0, Math.min(3600, Number(m.len) || 0)), genre: clip(m.genre, 24), scene: clip(m.scene, 24),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return json({ error: 'not signed in' }, 401);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: u } = await sb.auth.getUser(jwt);
  if (!u?.user?.id || !u.user.email) return json({ error: 'not signed in' }, 401);
  const b = await req.json().catch(() => ({})) as Record<string, unknown>;
  const brand = clip(b.brand, 120), sku = clip(b.sku, 20), action = clip(b.action, 12);
  if (!brand) return json({ error: 'Brand is required.' }, 400);
  if (!ADMIN_EMAILS.includes(u.user.email)) {
    const { data: g } = await sb.from('cc_user_brands').select('brand').eq('user_id', u.user.id).eq('brand', brand).maybeSingle();
    if (!g) return json({ error: 'You do not have access to this brand.' }, 403);
  }
  if (action === 'list') {
    const { data, error } = await sb.from('content_calendar').select('sku, video_url, video_meta').eq('brand', brand).is('deleted_at', null)
      .or('video_url.not.is.null,video_meta.not.is.null').limit(500);
    return error ? json({ ok: false, videos: [] }) : json({ ok: true, videos: data || [] });
  }
  if (!/^CCB\d{5,7}$/.test(sku)) return json({ error: 'Post is required.' }, 400);
  const { data: post } = await sb.from('content_calendar').select('sku, brand, video_url').eq('sku', sku).is('deleted_at', null).maybeSingle();
  if (!post || post.brand !== brand) return json({ error: 'Post not found.' }, 404);

  if (action === 'plan') {
    const meta = cleanMeta((b.meta || {}) as Record<string, unknown>);
    const { error } = await sb.from('content_calendar').update({ video_meta: meta }).eq('sku', sku);
    return error ? json({ error: 'Could not save the video plan.' }, 500) : json({ ok: true });
  }
  if (action === 'upload') {
    const path = `${sku}/video-${Date.now()}.mp4`;
    const { data, error } = await sb.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error || !data) return json({ error: 'Could not start the upload.' }, 500);
    return json({ ok: true, path, signedUrl: data.signedUrl, token: data.token });
  }
  if (action === 'done') {
    const path = clip(b.path, 120);
    if (!path.startsWith(sku + '/video-') || !/\.mp4$/.test(path)) return json({ error: 'Bad file.' }, 400);
    const { data: list } = await sb.storage.from(BUCKET).list(sku, { search: path.slice(sku.length + 1) });
    const f = (list || []).find((x) => `${sku}/${x.name}` === path);
    const size = Number((f?.metadata as Record<string, unknown> | undefined)?.size) || 0;
    if (!f || size < 10000 || size > MAX_BYTES) return json({ error: 'The video did not arrive. Try again.' }, 400);
    const url = sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    const { error } = await sb.from('content_calendar').update({ video_url: url }).eq('sku', sku);
    if (error) return json({ error: 'Could not save the video.' }, 500);
    // Keep only the newest video for this post.
    const old = (await sb.storage.from(BUCKET).list(sku)).data || [];
    const stale = old.map((x) => `${sku}/${x.name}`).filter((p) => p !== path && /\/video-\d+\.mp4$/.test(p));
    if (stale.length) await sb.storage.from(BUCKET).remove(stale).catch(() => {});
    return json({ ok: true, url, bytes: size });
  }
  return json({ error: 'Unknown action.' }, 400);
});
