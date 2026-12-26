-- Applied live 2026-12-26 as agent_signups_pay_first. Pay-first account sign-up for AI agents.
create table if not exists public.agent_signups (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  email_canon text not null,
  brand_name text not null,
  plan_key text not null,
  billing_interval text not null default 'monthly' check (billing_interval in ('monthly','annual')),
  agent_name text,
  claim_hash text not null unique,
  ip_hash text,
  stripe_session_id text unique,
  status text not null default 'pending' check (status in ('pending','paid','claimed','needs_review','failed')),
  client_id uuid,
  user_id uuid,
  error text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  claimed_at timestamptz
);
create index if not exists agent_signups_ip_idx on public.agent_signups (ip_hash, created_at);
create index if not exists agent_signups_email_idx on public.agent_signups (email_canon, created_at);
alter table public.agent_signups enable row level security;
revoke all on public.agent_signups from anon, authenticated;
