-- Reel Skills: skill library + per-brand corrections
-- Phase 2 of the Reel Skills feature

-- 1. Skill library — system-shipped and user-created reel templates
create table if not exists public.reel_skills (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  job         text not null,                    -- one-line description of what this skill produces
  scene_order jsonb not null default '[]'::jsonb, -- ordered list of scene types e.g. ["hook","demo","result","cta"]
  timing_rules jsonb not null default '{}'::jsonb, -- per-scene duration hints e.g. {"hook":{"min_s":1,"max_s":3}}
  script_schema jsonb not null default '{}'::jsonb, -- JSON Schema the AI script must conform to
  example_script jsonb,                          -- one complete example for few-shot prompting
  is_system   boolean not null default false,    -- true = shipped with app, not deletable
  created_at  timestamptz not null default now()
);

-- 2. Per-brand corrections — brands can tweak a skill's defaults
create table if not exists public.reel_skill_rules (
  id          uuid primary key default gen_random_uuid(),
  brand_id    uuid not null references public.cc_brands(id) on delete cascade,
  skill_id    uuid not null references public.reel_skills(id) on delete cascade,
  corrections jsonb not null default '{}'::jsonb, -- overrides: timing tweaks, tone, forbidden words, etc.
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (brand_id, skill_id)
);

-- 3. RLS
alter table public.reel_skills enable row level security;
alter table public.reel_skill_rules enable row level security;

-- Everyone can read skills (they're a library)
create policy "reel_skills_select" on public.reel_skills
  for select using (true);

-- Only service role can insert/update/delete skills
create policy "reel_skills_service" on public.reel_skills
  for all using (auth.role() = 'service_role');

-- Brand members can read their brand's rules
create policy "reel_skill_rules_select" on public.reel_skill_rules
  for select using (
    exists (
      select 1 from public.cc_user_brands ub
      where ub.brand::uuid = reel_skill_rules.brand_id
        and ub.user_id = auth.uid()
    )
  );

-- Brand members can manage their brand's rules
create policy "reel_skill_rules_manage" on public.reel_skill_rules
  for all using (
    exists (
      select 1 from public.cc_user_brands ub
      where ub.brand::uuid = reel_skill_rules.brand_id
        and ub.user_id = auth.uid()
    )
  );

-- 4. Seed the 6 built-in skills
insert into public.reel_skills (slug, name, job, scene_order, timing_rules, script_schema, example_script, is_system) values

-- HOW-TO: step-by-step tutorial reel
('how-to', 'How-To', 'Step-by-step tutorial showing how to do something in your app or with your product',
 '["hook","step","step","step","result","cta"]'::jsonb,
 '{"hook":{"min_s":1.5,"max_s":3},"step":{"min_s":2,"max_s":4},"result":{"min_s":2,"max_s":3},"cta":{"min_s":2,"max_s":3}}'::jsonb,
 '{
   "type":"object",
   "required":["hook","steps","result","cta"],
   "properties":{
     "hook":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "steps":{"type":"array","items":{"type":"object","properties":{"label":{"type":"string"},"text":{"type":"string"},"visual":{"type":"string"}}},"minItems":2,"maxItems":4},
     "result":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "cta":{"type":"object","properties":{"text":{"type":"string"},"url":{"type":"string"}}}
   }
 }'::jsonb,
 '{
   "hook":{"text":"Want better reading scores?","visual":"kid struggling with book"},
   "steps":[
     {"label":"Step 1","text":"Open ReadingRace and pick a level","visual":"app home screen"},
     {"label":"Step 2","text":"Read the passage out loud","visual":"reading screen with timer"},
     {"label":"Step 3","text":"Answer the comprehension quiz","visual":"quiz screen"}
   ],
   "result":{"text":"Watch their confidence soar","visual":"celebration screen with stars"},
   "cta":{"text":"Try it free","url":"https://readingrace.com"}
 }'::jsonb,
 true),

-- PRODUCT-DEMO: quick feature showcase
('product-demo', 'Product Demo', 'Fast-paced showcase of a single feature or product capability',
 '["hook","problem","reveal","demo","proof","cta"]'::jsonb,
 '{"hook":{"min_s":1,"max_s":2},"problem":{"min_s":1.5,"max_s":3},"reveal":{"min_s":1,"max_s":2},"demo":{"min_s":3,"max_s":5},"proof":{"min_s":1.5,"max_s":3},"cta":{"min_s":2,"max_s":3}}'::jsonb,
 '{
   "type":"object",
   "required":["hook","problem","reveal","demo","proof","cta"],
   "properties":{
     "hook":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "problem":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "reveal":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "demo":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "proof":{"type":"object","properties":{"text":{"type":"string"},"stat":{"type":"string"}}},
     "cta":{"type":"object","properties":{"text":{"type":"string"},"url":{"type":"string"}}}
   }
 }'::jsonb,
 null,
 true),

-- BEFORE-AFTER: transformation reveal
('before-after', 'Before & After', 'Side-by-side or sequential transformation showing clear improvement',
 '["hook","before","transition","after","proof","cta"]'::jsonb,
 '{"hook":{"min_s":1,"max_s":2},"before":{"min_s":2,"max_s":4},"transition":{"min_s":0.5,"max_s":1},"after":{"min_s":2,"max_s":4},"proof":{"min_s":1.5,"max_s":3},"cta":{"min_s":2,"max_s":3}}'::jsonb,
 '{
   "type":"object",
   "required":["hook","before","after","cta"],
   "properties":{
     "hook":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "before":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"},"label":{"type":"string"}}},
     "after":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"},"label":{"type":"string"}}},
     "proof":{"type":"object","properties":{"text":{"type":"string"},"stat":{"type":"string"}}},
     "cta":{"type":"object","properties":{"text":{"type":"string"},"url":{"type":"string"}}}
   }
 }'::jsonb,
 null,
 true),

-- STAKES-FORFEIT: tension + consequence format
('stakes-forfeit', 'Stakes & Forfeit', 'High-tension format: a challenge with real consequences if you fail',
 '["hook","stakes","attempt","outcome","lesson","cta"]'::jsonb,
 '{"hook":{"min_s":1,"max_s":2},"stakes":{"min_s":1.5,"max_s":3},"attempt":{"min_s":3,"max_s":6},"outcome":{"min_s":2,"max_s":3},"lesson":{"min_s":1.5,"max_s":2},"cta":{"min_s":2,"max_s":3}}'::jsonb,
 '{
   "type":"object",
   "required":["hook","stakes","attempt","outcome","cta"],
   "properties":{
     "hook":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "stakes":{"type":"object","properties":{"text":{"type":"string"},"forfeit":{"type":"string"}}},
     "attempt":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "outcome":{"type":"object","properties":{"text":{"type":"string"},"won":{"type":"boolean"}}},
     "lesson":{"type":"object","properties":{"text":{"type":"string"}}},
     "cta":{"type":"object","properties":{"text":{"type":"string"},"url":{"type":"string"}}}
   }
 }'::jsonb,
 null,
 true),

-- APP-WALKTHROUGH: guided tour of the app
('app-walkthrough', 'App Walkthrough', 'Guided tour of your app with animated UI screenshots and callouts',
 '["hook","screen","screen","screen","screen","cta"]'::jsonb,
 '{"hook":{"min_s":1.5,"max_s":2.5},"screen":{"min_s":2,"max_s":4},"cta":{"min_s":2,"max_s":3}}'::jsonb,
 '{
   "type":"object",
   "required":["hook","screens","cta"],
   "properties":{
     "hook":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "screens":{"type":"array","items":{"type":"object","properties":{"title":{"type":"string"},"callout":{"type":"string"},"visual":{"type":"string"}}},"minItems":2,"maxItems":5},
     "cta":{"type":"object","properties":{"text":{"type":"string"},"url":{"type":"string"}}}
   }
 }'::jsonb,
 null,
 true),

-- CHAT-POV: fake text conversation format
('chat-pov', 'Chat POV', 'Simulated text-message conversation that tells a relatable story',
 '["hook","msg","msg","msg","msg","reveal","cta"]'::jsonb,
 '{"hook":{"min_s":1,"max_s":2},"msg":{"min_s":1,"max_s":2.5},"reveal":{"min_s":2,"max_s":3},"cta":{"min_s":2,"max_s":3}}'::jsonb,
 '{
   "type":"object",
   "required":["hook","messages","reveal","cta"],
   "properties":{
     "hook":{"type":"object","properties":{"text":{"type":"string"}}},
     "messages":{"type":"array","items":{"type":"object","properties":{"sender":{"type":"string","enum":["user","friend"]},"text":{"type":"string"}}},"minItems":3,"maxItems":6},
     "reveal":{"type":"object","properties":{"text":{"type":"string"},"visual":{"type":"string"}}},
     "cta":{"type":"object","properties":{"text":{"type":"string"},"url":{"type":"string"}}}
   }
 }'::jsonb,
 null,
 true)

on conflict (slug) do nothing;
