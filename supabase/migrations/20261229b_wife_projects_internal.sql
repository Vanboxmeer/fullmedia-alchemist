-- Brad's wife's projects are not customers: count their accounts as internal (left out of customer stats).
insert into public.fma_internal_users (email, note)
select e, 'Brad''s wife''s projects (SpiceBook, Roots Northern Ireland, Emily App), not customers. Dec 29 2026'
from unnest(array['spicebook.app@gmail.com','maxine_watt@hotmail.com','hello@bested.app','bestedappgame@gmail.com']) e
where not exists (select 1 from public.fma_internal_users i where i.email = e);
