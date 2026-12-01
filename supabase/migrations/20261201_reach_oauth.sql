-- Reach connector sign-in (OAuth 2.1 authorization code + PKCE) so assistants that need a proper sign-in can connect.
-- The access token handed out IS a normal Reach agent key (rak_...), so revoking it in Automation works as before.
-- Service role only (RLS on, no policies).
create table if not exists public.ar_oauth_clients (
  client_id text primary key,
  client_name text,
  redirect_uris jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.ar_oauth_clients enable row level security;

create table if not exists public.ar_oauth_requests (
  id text primary key,
  client_id text not null references public.ar_oauth_clients(client_id) on delete cascade,
  redirect_uri text not null,
  state text,
  code_challenge text not null,
  status text not null default 'pending',   -- pending | approved | used | denied
  workspace_client uuid,
  brand_id uuid,
  approved_by uuid,
  code_hash text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '15 minutes')
);
alter table public.ar_oauth_requests enable row level security;
create unique index if not exists ar_oauth_requests_code on public.ar_oauth_requests (code_hash) where code_hash is not null;
