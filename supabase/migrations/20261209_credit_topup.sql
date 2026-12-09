-- Atomic increment for credit top-ups so concurrent purchases don't clobber.
create or replace function increment_extra_credits(p_client_id uuid, p_amount int)
returns void language plpgsql security definer as $$
begin
  update cc_subscriptions
     set extra_post_credits = coalesce(extra_post_credits, 0) + p_amount,
         updated_at = now()
   where client_id = p_client_id;
end;
$$;
