-- 2026-12-29 Admin dashboard fixes (Brad's "What to look at" list)
-- 1) fma_accounts: accounts tagged signup_app='spinquest', SpinQuest seed accounts (*.spinquest.app), and untagged
--    accounts older than a day are SpinQuest. Every Alchemist entry point tags signup_app, so untagged = SpinQuest.
--    Before this, those showed as "app unclear".
create or replace view public.fma_accounts as
 select id,
    lower(coalesce(email, ''::character varying)::text) as email,
    created_at,
    last_sign_in_at,
    coalesce(raw_app_meta_data ->> 'provider'::text, 'email'::text) as provider,
        case
            when (raw_user_meta_data ->> 'signup_app'::text) = 'alchemist'::text
              or (exists (select 1 from cc_terms_acceptance t where t.user_id = u.id))
              or (exists (select 1 from cc_user_brands b where b.user_id = u.id))
              or (exists (select 1 from ar_accounts a where a.user_id = u.id)) then 'alchemist'::text
            when (raw_user_meta_data ->> 'signup_app'::text) = 'spinquest'::text
              or email::text ilike '%@spinquest.app' or email::text ilike '%.spinquest.app' or email::text ilike '%@spinquest.internal'
              or (exists (select 1 from analytics_events e where e.user_id = u.id)) then 'spinquest'::text
            when (raw_user_meta_data ->> 'signup_app'::text) is null and created_at < (now() - '1 day'::interval) then 'spinquest'::text
            when created_at < (now() - '14 days'::interval) then 'spinquest'::text
            else 'unknown'::text
        end as app,
    (lower(coalesce(email, ''::character varying)::text) in (select i.email from fma_internal_users i))
      or (exists (select 1 from auth.identities x where x.user_id = u.id
            and (lower(coalesce(x.identity_data ->> 'email'::text, ''::text)) in (select i.email from fma_internal_users i)))) as internal
   from auth.users u
  where coalesce(email, ''::character varying)::text !~~ 'zz-pentest%'::text;

-- 2) Onboarding steps the app can record, so the admin page shows where new people stop.
create or replace function public.cc_funnel_mark(p_step text)
 returns void language plpgsql security definer set search_path to 'public'
as $function$
begin
  if auth.uid() is null or p_step not in ('app_open','terms_ok','brand_screen','brand_start','brand_made','reveal') then return; end if;
  insert into public.cc_funnel (user_id, step) values (auth.uid(), p_step) on conflict do nothing;
end $function$;

-- 3) admin_stats: activation counts only accounts that got into the app (agreed to the Terms or added a brand).
--    Accounts that never got past the sign-in link (mail-scanner clicks on bot-entered addresses) are counted
--    separately as never_opened, and shown as "Never opened the app" in Newest accounts.
do $mig$
declare d text; a text; b text;
begin
  d := pg_get_functiondef('public.admin_stats(integer)'::regprocedure);
  if position('''never_opened''' in d) > 0 then return; end if;
  a := $s$'brand', (select count(*) from newu where exists(select 1 from ub where ub.user_id = newu.id)),$s$;
  b := $s$'opened', (select count(*) from newu where exists(select 1 from public.cc_terms_acceptance t where t.user_id = newu.id) or exists(select 1 from ub where ub.user_id = newu.id)),
      'never_opened', (select count(*) from newu where not exists(select 1 from public.cc_terms_acceptance t where t.user_id = newu.id) and not exists(select 1 from ub where ub.user_id = newu.id)),
      $s$ || a;
  if position(a in d) = 0 then raise exception 'admin_stats: brand line not found'; end if;
  d := replace(d, a, b);
  a := $s$when exists(select 1 from ub where ub.user_id = a.id) then 'added_brand'$s$;
  b := a || $s$
            when not exists(select 1 from public.cc_terms_acceptance t where t.user_id = a.id) then 'never_opened'$s$;
  if position(a in d) = 0 then raise exception 'admin_stats: stage line not found'; end if;
  d := replace(d, a, b);
  execute d;
end $mig$;
