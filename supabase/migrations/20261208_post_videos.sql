-- 2026-12-08: videos made in the browser are saved to the cloud, so every device (phone included) sees and downloads them.
-- Additive only: two new nullable columns and a new public bucket for the MP4 files.
alter table public.content_calendar add column if not exists video_url text;
alter table public.content_calendar add column if not exists video_meta jsonb;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-videos', 'post-videos', true, 62914560, array['video/mp4', 'video/webm'])
on conflict (id) do nothing;
