-- 20270202a_OPS_stock_recipe_steps.sql
--
--   +--------------------------------------------------------------------+
--   |  OPS DB ONLY (tbetcegmszzotrwdtqhi).                               |
--   |  Peter runs this BEFORE the 5.12.317 release. Safe to run twice.   |
--   +--------------------------------------------------------------------+
--
-- WHY. Step by step recipes (spec of 16 Dec 2026, part 1): a recipe's method becomes steps, each with
-- words and a photo or video, under section headings. One site and many sites, the same.
--
-- WHAT
--  1. steps on the company recipe (and on a kitchen only recipe's secrets). The method and the steps always
--     say the same: save one and the other follows, so every screen, copy and import that only knows the
--     method carries on. Methods typed before become steps now. No typed word is changed.
--  2. stock_save_recipe_steps: the Steps page's Save. Same rights as the method has today.
--  3. A private place for photos and videos (recipe-media, 50 MB a file), and stock_recipe_media_path.
--  4. The recipe card (which also says each line's Usable %, its Yield, and the recipe of an ingredient made here) and the recipe read carry the steps; Make sizes, a site's own copy, Kitchen only
--     and linking two sites keep them. Six functions, each built from its live text (md5 checked).
--
-- Safe with the app that is live now. No amount, cost or stock figure changes.
-- Rollback: 20270202a_OPS_stock_recipe_steps_ROLLBACK.sql. ASCII only.

do $guard$
declare v text;
begin
  perform set_config('lock_timeout', '10s', true);   -- a busy table: this stops and changes nothing, run it again
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_recipe_card(uuid,text,uuid)');
  if v is null or v not in ('a5aced21d231ff81261c240c7783a82f', '425cc200eef4622d67ce536ccf187802') then
    raise exception 'stock_recipe_card is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_recipe_detail(uuid)');
  if v is null or v not in ('1d13b5fbe84cb62764e878a65e6ea40b', 'c163780975c23fe398d782af83f35c98') then
    raise exception 'stock_recipe_detail is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_set_recipe_restricted(uuid,boolean,uuid,integer)');
  if v is null or v not in ('845070495162aeafd4cf89e749b3fd0a', '02646891e70d00d4314825e679e4416b') then
    raise exception 'stock_set_recipe_restricted is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_co__make_size(uuid,text,numeric,jsonb)');
  if v is null or v not in ('ea1d555a03b8faac96d503a7738e0fbc', '7bedc1f35ee54990bd60c8f06875b1b4') then
    raise exception 'stock_co__make_size is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_co__mirror_recipe(uuid,boolean)');
  if v is null or v not in ('40dee5ee915af625ceb9e8bb7ac765f5', '1e4cdb67e29552f9df93017165f03341') then
    raise exception 'stock_co__mirror_recipe is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
  select md5(p.prosrc) into v from pg_proc p where p.oid = to_regprocedure('public.stock_co__link(uuid,uuid,uuid)');
  if v is null or v not in ('bc393cb8168ebf9a189cd82751f5a29c', 'e1e9845224d3e22d9b4609a77373d48a') then
    raise exception 'stock_co__link is not the version this file was written from. Nothing was changed: tell Claude.';
  end if;
end
$guard$;

-- 1. where the steps live --------------------------------------------------------------------------------
alter table public.stock_co_recipes add column if not exists steps jsonb;
alter table public.stock_co_recipe_secrets add column if not exists steps jsonb;

-- A method typed as text, read as steps: a blank line or a numbered line starts a new one; text with neither
-- is one step a line. A short line on its own that ends in a colon is a section heading. Lines set in by 5
-- spaces belong to the step above (stock_co__steps_text writes them so): a list inside a step stays inside it.
-- It never refuses: a method typed as text, however long, always reads.
create or replace function public.stock_co__steps_of_text(p_text text)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $fn$
declare
  v_t text := btrim(replace(replace(coalesce(p_text, ''), E'\r\n', E'\n'), E'\r', E'\n'), E' \t\n');
  v_split text := '\n[ \t]*\n\s*|\n(?=[ \t]{0,4}[0-9]+[.)]\s)';
  v_out jsonb := '[]'::jsonb;
  x text;
  v_num boolean;
begin
  if v_t = '' then
    return null;
  end if;
  if v_t !~ '\n[ \t]*\n' and v_t !~ '(^|\n)[ \t]{0,4}[0-9]+[.)]\s' then
    v_split := '\n';
  end if;
  for x in select btrim(p.s, E' \t\n') from regexp_split_to_table(v_t, v_split) with ordinality p(s, o) order by p.o loop
    v_num := x ~ '^[0-9]+[.)]\s';
    x := btrim(regexp_replace(regexp_replace(x, '^[0-9]+[.)]\s+', ''), '\n[ \t]+', E'\n', 'g'), E' \t\n');
    continue when x = '' or x ~ '^[0-9]+[.)]$';
    if not v_num and x ~ ':$' and length(x) between 2 and 81 and position(E'\n' in x) = 0 then
      v_out := v_out || jsonb_build_array(jsonb_build_object('kind', 'heading', 'text', btrim(left(x, -1))));
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('kind', 'step', 'text', x));
    end if;
  end loop;
  return nullif(v_out, '[]'::jsonb);
end
$fn$;

-- Steps checked and tidied: the only shape that is ever kept. Each is
--   { id, kind: step | heading, text, media?: { path, type: image | video } }
-- A picture must sit in this company's own folder. Anything empty is left out. Null when nothing is left.
-- p_limits: the limits of the Steps page (its own save). A long method that came as text is never refused.
create or replace function public.stock_co__steps_clean(p_steps jsonb, p_org uuid, p_limits boolean default false)
returns jsonb
language plpgsql
volatile
set search_path = public, pg_temp
as $fn$
declare
  v_out jsonb := '[]'::jsonb;
  v_ids text[] := '{}';
  e jsonb;
  v_kind text;
  v_text text;
  v_id text;
  v_path text;
  v_media jsonb;
begin
  if p_steps is null or jsonb_typeof(p_steps) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_steps) <> 'array' then
    raise exception 'The steps must be a list.' using errcode = '22023';
  end if;
  if p_limits and jsonb_array_length(p_steps) > 100 then
    raise exception 'A recipe can have up to 100 steps.' using errcode = '22023';
  end if;
  for e in select s.value from jsonb_array_elements(p_steps) with ordinality s(value, o) order by s.o loop
    if jsonb_typeof(e) <> 'object' then
      raise exception 'The steps must be a list.' using errcode = '22023';
    end if;
    v_kind := case when e ->> 'kind' = 'heading' then 'heading' else 'step' end;
    v_text := btrim(regexp_replace(replace(replace(coalesce(e ->> 'text', ''), E'\r\n', E'\n'), E'\r', E'\n'), '\n\s*\n', E'\n', 'g'), E' \t\n');
    v_media := null;
    if v_kind = 'heading' then
      v_text := btrim(regexp_replace(regexp_replace(v_text, '\s+', ' ', 'g'), '\s*:+$', ''));
      if p_limits and length(v_text) > 80 then
        raise exception 'A heading can be up to 80 letters.' using errcode = '22023';
      end if;
    else
      if p_limits and length(v_text) > 2000 then
        raise exception 'A step can be up to 2,000 letters. Make it two steps.' using errcode = '22023';
      end if;
      if jsonb_typeof(e -> 'media') = 'object' then
        v_path := e -> 'media' ->> 'path';
        if v_path is null or p_org is null
           or v_path !~ ('^' || p_org::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|mp4|mov|webm)$') then
          raise exception 'That photo or video is not one of this company''s.' using errcode = '22023';
        end if;
        v_media := jsonb_build_object('path', v_path, 'type', case when v_path ~ '\.(mp4|mov|webm)$' then 'video' else 'image' end);
      end if;
    end if;
    continue when v_text = '' and v_media is null;
    v_id := e ->> 'id';
    if v_id is null or v_id !~ '^[A-Za-z0-9-]{4,40}$' or v_id = any(v_ids) then
      v_id := gen_random_uuid()::text;
    end if;
    v_ids := v_ids || v_id;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', v_id, 'kind', v_kind, 'text', v_text, 'media', v_media)));
  end loop;
  return nullif(v_out, '[]'::jsonb);
end
$fn$;

-- The steps as plain words: what every screen that only knows the method still shows.
create or replace function public.stock_co__steps_text(p_steps jsonb)
returns text
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select nullif(string_agg(case when s.kind = 'heading' then s.words || ':' else s.n::text || '. ' || replace(s.words, E'\n', E'\n     ') end, E'\n\n' order by s.o), '')
    from (select e.o, e.value ->> 'kind' as kind,
                 coalesce(nullif(e.value ->> 'text', ''), 'See the picture.') as words,
                 count(*) filter (where e.value ->> 'kind' <> 'heading') over (order by e.o) as n
            from jsonb_array_elements(case when jsonb_typeof(p_steps) = 'array' then p_steps else '[]'::jsonb end) with ordinality e(value, o)) s
$fn$;

-- The method typed or imported as text after steps were built: the words change, and a step keeps its picture.
create or replace function public.stock_co__steps_keep_media(p_new jsonb, p_old jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $fn$
declare
  v_new jsonb[] := array(select e.value from jsonb_array_elements(coalesce(p_new, '[]'::jsonb)) with ordinality e(value, o) order by e.o);
  v_old jsonb[] := array(select e.value from jsonb_array_elements(coalesce(p_old, '[]'::jsonb)) with ordinality e(value, o) order by e.o);
  v_from integer[] := array_fill(null::integer, array[greatest(cardinality(v_new), 1)]);
  v_used boolean[] := array_fill(false, array[greatest(cardinality(v_old), 1)]);
  v_best integer;
  i integer;
  j integer;
begin
  if cardinality(v_new) = 0 then
    return null;
  end if;
  -- the same words first, in order
  for i in 1 .. cardinality(v_new) loop
    for j in 1 .. cardinality(v_old) loop
      if not v_used[j] and v_old[j] ->> 'kind' = v_new[i] ->> 'kind'
         and coalesce(nullif(v_old[j] ->> 'text', ''), 'See the picture.') = v_new[i] ->> 'text' then
        v_from[i] := j; v_used[j] := true; exit;
      end if;
    end loop;
  end loop;
  -- then a step whose words changed: the one left over that shares the most words with it, else the one in its place
  for j in 1 .. cardinality(v_old) loop
    continue when v_used[j];
    select n.i into v_best
      from generate_subscripts(v_new, 1) n(i)
      cross join lateral (select count(*) as shared from regexp_split_to_table(lower(v_old[j] ->> 'text'), '[^a-z0-9]+') w
                           where length(w) > 2 and w = any (regexp_split_to_array(lower(v_new[n.i] ->> 'text'), '[^a-z0-9]+'))) c
     where v_from[n.i] is null and v_new[n.i] ->> 'kind' = v_old[j] ->> 'kind'
       and (c.shared > 0 or (n.i = j and cardinality(v_new) = cardinality(v_old)))
     order by c.shared desc, abs(n.i - j), n.i limit 1;
    if v_best is not null then
      v_from[v_best] := j; v_used[j] := true;
    end if;
  end loop;
  return (select jsonb_agg(v_new[n.i]
                   || case when v_from[n.i] is null then '{}'::jsonb
                           else jsonb_strip_nulls(jsonb_build_object('id', v_old[v_from[n.i]] -> 'id', 'media', v_old[v_from[n.i]] -> 'media')) end
                   || case when v_from[n.i] is not null and v_old[v_from[n.i]] ->> 'text' = '' and v_new[n.i] ->> 'text' = 'See the picture.'
                           then '{"text":""}'::jsonb else '{}'::jsonb end order by n.i)
            from generate_subscripts(v_new, 1) n(i));
end
$fn$;

-- Steps without their ids: what two recipes are compared by when two sites are linked.
create or replace function public.stock_co__steps_plain(p_steps jsonb)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select jsonb_agg(e.value - 'id' order by e.o)
    from jsonb_array_elements(case when jsonb_typeof(p_steps) = 'array' then p_steps else '[]'::jsonb end) with ordinality e(value, o)
$fn$;

-- One recipe, one set of words: save steps and the method follows; save a method and the steps follow.
create or replace function public.stock_co__steps_sync()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if tg_op = 'INSERT' then
    if new.steps is not null then
      new.steps := public.stock_co__steps_clean(new.steps, new.org_id);
      new.method := public.stock_co__steps_text(new.steps);
    else
      new.steps := public.stock_co__steps_clean(public.stock_co__steps_of_text(new.method), new.org_id);
    end if;
  elsif new.steps is distinct from old.steps then
    new.steps := public.stock_co__steps_clean(new.steps, new.org_id);
    new.method := public.stock_co__steps_text(new.steps);
  elsif new.method is distinct from old.method then
    new.steps := public.stock_co__steps_clean(
                   public.stock_co__steps_keep_media(public.stock_co__steps_of_text(new.method), old.steps), new.org_id);
  end if;
  return new;
end
$fn$;

-- the methods already typed become steps once (the words themselves are not touched)
update public.stock_co_recipes r set steps = public.stock_co__steps_clean(public.stock_co__steps_of_text(r.method), r.org_id)
 where r.steps is null and nullif(btrim(coalesce(r.method, '')), '') is not null;
update public.stock_co_recipe_secrets s set steps = public.stock_co__steps_clean(public.stock_co__steps_of_text(s.method), s.org_id)
 where s.steps is null and nullif(btrim(coalesce(s.method, '')), '') is not null;

create or replace trigger stock_co_steps_sync before insert or update of method, steps on public.stock_co_recipes
  for each row execute function public.stock_co__steps_sync();
create or replace trigger stock_co_steps_sync before insert or update of method, steps on public.stock_co_recipe_secrets
  for each row execute function public.stock_co__steps_sync();

-- 2. saving steps ----------------------------------------------------------------------------------------
-- Who may change a recipe's steps: exactly who may change its method today (a kitchen only recipe: that
-- kitchen and head office; any other: a company editor in Produce, or Inventory for a batch or prep).
create or replace function public.stock_co__steps_guard(p_recipe uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid := public.stock_co__company_id('recipe', p_recipe);
  v_r stock_co_recipes;
  v_sec stock_co_recipe_secrets;
  v_loc uuid;
  v_section text := 'produce';
  v_g jsonb;
begin
  select * into v_r from stock_co_recipes r where r.id = v_id;
  if v_r.id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  if coalesce(v_r.restricted, false) then
    select * into v_sec from stock_co_recipe_secrets s where s.recipe_id = v_id;
    v_loc := v_sec.kitchen_location_id;
    v_g := public.stock_co__guard(v_r.org_id, 'produce', 'site_facts', array[v_loc]);
    if not public.stock_co__secret_ok(v_r.org_id, v_loc) then
      raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
    end if;
  else
    v_loc := public.stock_co__reached_site(array(select s.location_id from stock_co_recipe_sites s where s.recipe_id = v_id)
                                           || v_r.local_location_id);
    if v_r.output_item_id is not null
       and exists (select 1 from user_profiles p where p.id = auth.uid() and p.bo_sections is not null
                      and 'inventory' = any(p.bo_sections) and not ('produce' = any(p.bo_sections))) then
      v_section := 'inventory';
    end if;
    v_g := public.stock_co__guard(v_r.org_id, v_section, 'company', array[v_loc]);
  end if;
  return jsonb_build_object('id', v_id, 'org_id', v_r.org_id, 'loc', v_loc, 'restricted', coalesce(v_r.restricted, false),
                            'uid', v_g ->> 'uid', 'name', v_g ->> 'name');
end
$fn$;

create or replace function public.stock_save_recipe_steps(p_recipe uuid, p_steps jsonb, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_t0 timestamptz := clock_timestamp();
  v_g jsonb := public.stock_co__steps_guard(p_recipe);
  v_id uuid := (v_g ->> 'id')::uuid;
  v_org uuid := (v_g ->> 'org_id')::uuid;
  v_loc uuid := (v_g ->> 'loc')::uuid;
  v_old stock_co_recipes;
  v_sec stock_co_recipe_secrets;
  v_steps jsonb;
  v_log bigint;
  v_was text;
  v_now text;
begin
  if p_version is null then
    raise exception 'Reload the recipe, then save the steps again.' using errcode = '22023';
  end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' then
    raise exception 'The steps must be a list.' using errcode = '22023';
  end if;
  if (v_g ->> 'restricted')::boolean then
    select * into v_sec from stock_co_recipe_secrets s where s.recipe_id = v_id for update;
    if p_version is distinct from v_sec.row_version then
      return public.stock_co__conflict(v_org, array['recipe_secret'], v_id, v_sec.row_version, v_loc, v_sec.updated_at);
    end if;
    v_steps := public.stock_co__steps_clean(p_steps, v_org, true);
    if v_steps is distinct from v_sec.steps then
      update stock_co_recipe_secrets s
         set steps = v_steps, row_version = s.row_version + 1, updated_by = (v_g ->> 'uid')::uuid, updated_by_name = v_g ->> 'name', updated_at = now()
       where s.recipe_id = v_id returning s.row_version into p_version;
      -- the words of a kitchen only recipe never go in the change list
      perform public.stock_co__log(v_org, v_loc, 'recipe_secret', v_id, 'steps', null, to_jsonb('Steps changed'::text), 'save');
    end if;
    return jsonb_build_object('ok', true, 'id', v_id, 'row_version', p_version, 'steps', coalesce(v_steps, '[]'::jsonb));
  end if;
  select * into v_old from stock_co_recipes r where r.id = v_id for update;
  if v_old.restricted then
    raise exception 'This recipe has just been made kitchen only. Reload the page.' using errcode = '22023';
  end if;
  if p_version is distinct from v_old.row_version then
    return public.stock_co__conflict(v_org, array['recipe'], v_id, v_old.row_version, v_loc, v_old.updated_at);
  end if;
  v_steps := public.stock_co__steps_clean(p_steps, v_org, true);
  if v_steps is distinct from v_old.steps then
    update stock_co_recipes r
       set steps = v_steps, row_version = r.row_version + 1, updated_at = now(), updated_by = (v_g ->> 'uid')::uuid
     where r.id = v_id returning r.row_version, r.method into p_version, v_now;
    v_was := v_old.method;
    if v_was is distinct from v_now then
      v_log := public.stock_co__log(v_org, null, 'recipe', v_id, 'method', to_jsonb(v_was), to_jsonb(v_now), 'save');
    end if;
    select count(*) filter (where e ? 'media')::text into v_was from jsonb_array_elements(coalesce(v_old.steps, '[]'::jsonb)) e;
    select count(*) filter (where e ? 'media')::text into v_now from jsonb_array_elements(coalesce(v_steps, '[]'::jsonb)) e;
    if (select jsonb_agg(e -> 'media' order by e -> 'media') from jsonb_array_elements(coalesce(v_old.steps, '[]'::jsonb)) e where e ? 'media')
       is distinct from (select jsonb_agg(e -> 'media' order by e -> 'media') from jsonb_array_elements(coalesce(v_steps, '[]'::jsonb)) e where e ? 'media') then
      v_log := coalesce(public.stock_co__log(v_org, null, 'recipe', v_id, 'step_pictures', to_jsonb(v_was),
                 to_jsonb(v_now || case when v_was = v_now then ' (changed)' else '' end), 'save'), v_log);
    end if;
    -- each site's own copy of the recipe carries the same words
    perform public.stock_co__run_sites(v_org, v_loc, array(select s.location_id from stock_co_recipe_sites s where s.recipe_id = v_id),
                                       '{}'::uuid[], '{}'::uuid[], array[v_id], v_log, v_t0);
    select r.row_version into p_version from stock_co_recipes r where r.id = v_id;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'row_version', p_version, 'steps', coalesce(v_steps, '[]'::jsonb));
end
$fn$;

-- 3. the photos and videos -------------------------------------------------------------------------------
-- Private: no login can list, read or write this bucket. The recipe-media function hands out a link for one
-- file, after the database has said yes to the person asking (stock_recipe_card, stock_recipe_detail, or this).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recipe-media', 'recipe-media', false, 52428800, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- A new file's place, for somebody who may change this recipe.
create or replace function public.stock_recipe_media_path(p_recipe uuid, p_ext text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_g jsonb := public.stock_co__steps_guard(p_recipe);
begin
  if p_ext is null or p_ext not in ('jpg', 'png', 'webp', 'mp4', 'mov', 'webm') then
    raise exception 'Use a photo, or an MP4 video.' using errcode = '22023';
  end if;
  return (v_g ->> 'org_id') || '/' || gen_random_uuid()::text || '.' || p_ext;
end
$fn$;

-- 4. the six functions that read or copy a method ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.stock_recipe_card(p_loc uuid, p_menu_item_id text DEFAULT NULL::text, p_recipe uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_id uuid;
  v_r stock_co_recipes;
  v_fx menu_item_stock_facts;
  f record;
  v_menu text := nullif(btrim(coalesce(p_menu_item_id, '')), '');
  v_steps jsonb;
begin
  if p_loc is null then
    raise exception 'Sign in to see recipe cards.' using errcode = '42501';
  end if;
  if v_uid is null or public.is_anon_session() then
    if v_uid is null or not (
         exists (select 1 from devices d where d.device_uid = v_uid and d.location_id = p_loc and d.type in ('pos', 'kds', 'handheld'))
         or exists (select 1 from ops_devices o where o.device_uid = v_uid and o.location_id = p_loc and o.active and o.claimed_at is not null)) then
      raise exception 'Sign in to see recipe cards.' using errcode = '42501';
    end if;
  else
    select l.org_id into v_org from locations l where l.id = p_loc;
    perform public.stock_co__read_scope(v_org, array[p_loc]);
  end if;
  if p_recipe is not null then
    v_id := public.stock_co__company_id('recipe', p_recipe);
  elsif v_menu is not null then
    select t.company_ref into v_id from menu_item_recipes m join recipes t on t.id = m.recipe_id and t.archived_at is null
     where m.location_id = p_loc and m.menu_item_id = v_menu;
  end if;
  select * into v_r from stock_co_recipes r
   where r.id = v_id and r.org_id = (select l.org_id from locations l where l.id = p_loc)
     and exists (select 1 from stock_co_recipe_sites s where s.recipe_id = r.id and s.location_id = p_loc and s.on_here);
  if v_r.id is null then
    return jsonb_build_object('recipe_id', null, 'name', null, 'build', '[]'::jsonb, 'method', '[]'::jsonb, 'steps', '[]'::jsonb);
  end if;
  if v_menu is null then
    select s.site_menu_item_id into v_menu from stock_co_recipe_sites s where s.recipe_id = v_r.id and s.location_id = p_loc;
  end if;
  select * into v_fx from menu_item_stock_facts x where x.location_id = p_loc::text and x.menu_item_id = v_menu;
  select * into f from public.stock_co__facts_of_recipe(v_r.id, p_loc, '{}'::uuid[]);
  if v_r.restricted then
    select sx.steps into v_steps from stock_co_recipe_secrets sx where sx.recipe_id = v_r.id and sx.kitchen_location_id = p_loc;
  else
    v_steps := v_r.steps;
  end if;
  return jsonb_build_object(
    'recipe_id', v_r.id, 'name', v_r.name, 'kind', v_r.kind, 'restricted', v_r.restricted,
    'photo', case when v_r.restricted then null else v_r.photo end,
    -- 20270129b: a dish that makes more than 1 portion lists the whole recipe, so its words say so
    'portion_words', case when v_r.kind = 'dish' and public.stock_recipe_portions(v_r.yield_qty, v_r.yield_unit) <> 1
                            then 'Makes ' || trim_scale(round(public.stock_recipe_portions(v_r.yield_qty, v_r.yield_unit), 3))::text || ' portions'
                                 || case when v_r.portion_weight_g is not null then ', ' || trim_scale(round(v_r.portion_weight_g, 1))::text || ' g a portion' else '' end
                          when v_r.portion_weight_g is not null then trim_scale(round(v_r.portion_weight_g, 1))::text || ' g'
                          when v_r.kind = 'dish' and coalesce(v_r.yield_qty, 1) = 1 and coalesce(v_r.yield_unit, 'each') = 'each' then '1 plate'
                          else trim_scale(round(coalesce(v_r.yield_qty, 1), 3))::text || ' ' || coalesce(nullif(v_r.yield_unit, ''), 'each') end,
    'yield_qty', v_r.yield_qty, 'yield_unit', v_r.yield_unit,
    'portions', case when v_r.kind = 'dish' then public.stock_recipe_portions(v_r.yield_qty, v_r.yield_unit) end,
    'build', coalesce((select jsonb_agg(jsonb_build_object('qty', trim_scale(l.qty),
                                                           'unit', case when l.unit = '@' then (select pk.name from stock_co_packs pk where pk.id = l.pack_id) else l.unit end,
                                                           'name', i.name,
                                                           -- what is left after trim: the kitchen screen weighs out the amount before it
                                                           'usable_pct', l.usable_pct,
                                                           -- an ingredient made here: its recipe, and how many times it this line takes
                                                           'recipe_id', mr.id, 'recipe_times', case when mr.base > 0 then round(l.base_qty / mr.base, 6) end) order by l.sort_order, l.id)
                         from stock_co_recipe_lines l left join stock_co_items i on i.id = l.component_item_id
                         left join lateral (
                           select x.id, public.stock_qty_to_base(x.yield_qty, x.yield_unit, si.site_item_id) as base
                             from stock_co_recipes x
                             join stock_co_recipe_sites xs on xs.recipe_id = x.id and xs.location_id = p_loc and xs.on_here
                             left join stock_co_item_sites si on si.item_id = x.output_item_id and si.location_id = p_loc
                            where x.output_item_id = l.component_item_id and x.kind in ('batch', 'prep') and x.archived_at is null and x.id <> v_r.id
                            order by x.id limit 1) mr on true
                        where l.recipe_id = v_r.id), '[]'::jsonb),
    -- 20270202a: the steps (headings, photos and videos), and the method as the plain list of their words.
    -- A kitchen only recipe's steps come from the secrets, at its kitchen only.
    'steps', coalesce(v_steps, '[]'::jsonb),
    'method', coalesce((select jsonb_agg(coalesce(nullif(x.value ->> 'text', ''), 'See the picture.')
                                          || case when x.value ->> 'kind' = 'heading' then ':' else '' end order by x.o)
                          from jsonb_array_elements(coalesce(v_steps, '[]'::jsonb)) with ordinality x(value, o)
                       ), '[]'::jsonb),
    'allergens', to_jsonb(coalesce(v_fx.allergens, f.allergens, '{}'::text[])),
    'may_contain', to_jsonb(coalesce(v_fx.may_contain, f.may_contain, '{}'::text[])),
    'kcal', coalesce(v_fx.kcal, f.kcal),
    'use_by_days', v_r.shelf_life_days,
    'ingredients_text', coalesce(v_fx.ingredients_text, f.ingredients_text),
    'signed_off', coalesce(v_fx.checked_at is not null and not v_fx.needs_check, false));
end
$function$;

CREATE OR REPLACE FUNCTION public.stock_recipe_detail(p_recipe uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_r stock_co_recipes;
  v_scope uuid[];
  v_cost_site uuid;
  v_tot record;
  v_ans jsonb;
  v_sec stock_co_recipe_secrets;
  v_read boolean := true;
begin
  perform public.stock_co__signed_in();
  v_id := public.stock_co__company_id('recipe', p_recipe);
  select * into v_r from stock_co_recipes r where r.id = v_id;
  if v_r.id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_scope := public.stock_co__read_scope(v_r.org_id, null);
  select s.location_id into v_cost_site from stock_co_recipe_sites s
    join locations l on l.id = s.location_id
   where s.recipe_id = v_id and s.on_here and s.location_id = any(v_scope)
   order by l.name, l.id limit 1;
  if v_cost_site is not null then
    select * into v_tot from public.stock_co__recipe_total(v_id, v_cost_site, null);
  else
    -- DROP 3 20261027a: a recipe on at no site in the caller's reach (a kitchen only recipe read from
    -- another site) answers with no cost instead of stopping on an unassigned record
    select null::numeric as total, null::numeric as yield_base, null::numeric as per_yield, null::integer as missing into v_tot;
  end if;
  v_ans := jsonb_build_object(
    'recipe', to_jsonb(v_r) || jsonb_build_object('output_item_name', (select i.name from stock_co_items i where i.id = v_r.output_item_id)), 'row_version', v_r.row_version, 'local', v_r.local_location_id is not null,
    'editors', coalesce((select jsonb_agg(e.name order by e.name) from (
                           select distinct coalesce(p.full_name, p.email) as name from user_profiles p
                            where p.org_id = v_r.org_id and p.role = 'owner' limit 10) e), '[]'::jsonb),
    'cost_site', v_cost_site,
    'cost', case when v_cost_site is not null then jsonb_build_object('total', v_tot.total, 'yield_base', v_tot.yield_base,
                                                                      'per_yield', v_tot.per_yield, 'missing', v_tot.missing) end,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', l.id, 'component_item_id', l.component_item_id, 'name', i.name, 'base_unit', i.base_unit,
               'kind_at_site', (select ii.kind from stock_co_item_sites si join inventory_items ii on ii.id = si.site_item_id
                                 where si.item_id = l.component_item_id and si.location_id = v_cost_site),
               'qty', l.qty, 'unit', l.unit, 'pack_id', l.pack_id, 'pack_name', (select pk.name from stock_co_packs pk where pk.id = l.pack_id),
               'usable_pct', l.usable_pct, 'order_types', l.order_types, 'note', l.note, 'sort_order', l.sort_order,
               'packs', coalesce((select jsonb_agg(jsonb_build_object('id', pk.id, 'name', pk.name, 'qty_in_base', pk.qty_in_base)
                                                   order by pk.name, pk.id)
                                    from stock_co_packs pk where pk.item_id = l.component_item_id and pk.archived_at is null), '[]'::jsonb),
               'has_recipe', exists (select 1 from stock_co_recipes x join stock_co_recipe_sites xs on xs.recipe_id = x.id
                                      where x.output_item_id = l.component_item_id and x.archived_at is null
                                        and xs.location_id = v_cost_site and xs.on_here))
             order by l.sort_order, l.id)
        from stock_co_recipe_lines l left join stock_co_items i on i.id = l.component_item_id
       where l.recipe_id = v_id), '[]'::jsonb),
    'sites', coalesce((
      select jsonb_agg(jsonb_build_object(
               'location_id', l.id, 'name', l.name, 'on', coalesce(s.on_here, false),
               'site_recipe_id', case when s.on_here then s.site_recipe_id end,
               'menu_item_id', case when s.on_here then s.site_menu_item_id end,
               'menu_item_name', case when s.on_here then (select mi.name from menu_items mi where mi.id = s.site_menu_item_id and mi.location_id = l.id::text) end,
               'sale_price', case when s.on_here then pr.gross end, 'sale_price_net', case when s.on_here then pr.net end,
               'cost', case when s.on_here then (cr.cj ->> 'cost')::numeric end, 'gp_pct', case when s.on_here then (cr.cj ->> 'gp_pct')::numeric end,
               'price_for_target', case when s.on_here and v_r.gp_target_pct is not null and v_r.gp_target_pct < 100 and (cr.cj ->> 'cost') is not null
                                        then round((cr.cj ->> 'cost')::numeric / (1 - v_r.gp_target_pct / 100.0)
                                                   * case when pr.gross is not null and pr.net is not null and pr.net <> 0 then pr.gross / pr.net else 1 end, 2) end,
               'sold_7d', case when s.on_here then sd.qty end, 'sales_7d_net', case when s.on_here then sd.net end,
               'how', case when s.on_here then coalesce(s.how, (select si.supply_mode from stock_co_item_sites si
                                                                 where si.item_id = v_r.output_item_id and si.location_id = l.id)) end,
               'holds', case when s.on_here and v_r.output_item_id is not null then
                               (select ii.on_hand from stock_co_item_sites si join inventory_items ii on ii.id = si.site_item_id
                                 where si.item_id = v_r.output_item_id and si.location_id = l.id) end,
               'why_on', case when s.on_here then s.why_on end, 'linked_at', case when s.on_here then s.linked_at end,
               'link_row_version', s.row_version,
               'needs_check', coalesce(fx.needs_check, false), 'checked_by_name', fx.checked_by_name, 'checked_at', fx.checked_at)
             order by l.name, l.id)
        from locations l
        left join stock_co_recipe_sites s on s.recipe_id = v_id and s.location_id = l.id
        left join lateral (select public.stock_co__cost_row_of(v_id, l.id) as cj) cr on true
        left join lateral (select * from public.stock_co__menu_price_net(l.id, s.site_menu_item_id) where s.site_menu_item_id is not null) pr on true
        left join lateral (select sum(d.qty) as qty, sum(d.net) as net from sales_day_sums d
                            where s.site_menu_item_id is not null and d.location_id = l.id and d.menu_item_id = s.site_menu_item_id
                              and d.business_day between public.stock_co__today(l.id) - 6 and public.stock_co__today(l.id)) sd on true
        left join menu_item_stock_facts fx on fx.location_id = l.id::text and fx.menu_item_id = s.site_menu_item_id
       where l.id = any(v_scope)), '[]'::jsonb),
    'option_rules', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', ru.id, 'kind', ru.kind, 'option_name', ru.option_name, 'option_msm_product_id', ru.option_msm_product_id,
               'option_company_item_id', ru.option_company_item_id,
               'option_item_name', (select i.name from stock_co_items i where i.id = ru.option_company_item_id),
               'replaces_item_id', ru.replaces_item_id, 'replaces_item_name', (select i.name from stock_co_items i where i.id = ru.replaces_item_id),
               'removes_item_id', ru.removes_item_id, 'removes_item_name', (select i.name from stock_co_items i where i.id = ru.removes_item_id),
               'archived_at', ru.archived_at, 'row_version', ru.row_version,
               'sites', coalesce((select jsonb_agg(jsonb_build_object('location_id', rs.location_id, 'site_modifier_id', rs.site_modifier_id,
                                                                      'resolved_by', rs.resolved_by) order by rs.location_id)
                                    from stock_co_option_rule_sites rs where rs.rule_id = ru.id and rs.location_id = any(v_scope)), '[]'::jsonb))
             order by ru.option_name, ru.id)
        from stock_co_option_rules ru where ru.recipe_id = v_id), '[]'::jsonb),
    'menu_product', (select jsonb_build_object('id', mp.id, 'name', mp.name, 'menu_name', mm.name)
                       from msm_products mp join msm_menus mm on mm.id = mp.menu_id
                      where mp.id = v_r.msm_product_id and mm.org_id = v_r.org_id));
  -- DROP 3 20261027a: kitchen only recipes. A caller who may not read it sees no method and no cost; a reader
  -- gets the method from the secrets table. The three keys are always there.
  select * into v_sec from stock_co_recipe_secrets s where s.recipe_id = v_id;
  if coalesce(v_r.restricted, false) then
    v_read := public.stock_co__secret_ok(v_r.org_id, v_sec.kitchen_location_id);
    v_ans := v_ans || jsonb_build_object('recipe', (v_ans -> 'recipe') || jsonb_build_object('method', case when v_read then v_sec.method end,
                                                                                    'steps', case when v_read then v_sec.steps end),
                                         'method', case when v_read then v_sec.method end);
    if not v_read then
      v_ans := v_ans || jsonb_build_object('cost', null,
                 'sites', coalesce((select jsonb_agg(e || jsonb_build_object('cost', null, 'gp_pct', null, 'price_for_target', null) order by o)
                                      from jsonb_array_elements(v_ans -> 'sites') with ordinality x(e, o)), '[]'::jsonb));
    end if;
  end if;
  -- 20270202a: the version a save of the steps sends back (a kitchen only recipe keeps its own)
  return v_ans || jsonb_build_object('steps_version', case when coalesce(v_r.restricted, false) then v_sec.row_version else v_r.row_version end,
                                     'restricted', coalesce(v_r.restricted, false), 'kitchen_location_id', v_sec.kitchen_location_id,
                                     'kitchen_name', (select l.name from locations l where l.id = v_sec.kitchen_location_id));
end
$function$;

create or replace function public.stock_set_recipe_restricted(p_recipe uuid, p_restricted boolean, p_kitchen uuid, p_version integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_r stock_co_recipes;
  v_g jsonb;
  v_s uuid;
  v_sec stock_co_recipe_secrets;
  v_off integer := 0;
begin
  select * into v_r from stock_co_recipes r where r.id = p_recipe for update;
  if v_r.id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  select * into v_sec from stock_co_recipe_secrets s where s.recipe_id = p_recipe;
  v_g := public.stock_co__guard(v_r.org_id, 'produce', 'company', array[coalesce(p_kitchen, v_sec.kitchen_location_id,
                                 (select s.location_id from stock_co_recipe_sites s where s.recipe_id = p_recipe order by s.location_id limit 1),
                                 v_r.local_location_id)]);
  perform public.stock_co__need_version('company', p_version);
  if p_version is distinct from v_r.row_version then
    return public.stock_co__conflict(v_r.org_id, array['recipe'], p_recipe, v_r.row_version, null, v_r.updated_at);
  end if;
  if coalesce(p_restricted, false) then
    if v_r.kind not in ('batch', 'prep') then
      raise exception 'Only batch and prep recipes can be kitchen only.' using errcode = '22023';
    end if;
    if p_kitchen is null or not exists (select 1 from stock_co_site_settings ss join locations l on l.id = ss.location_id
                                         where ss.location_id = p_kitchen and ss.site_kind = 'central_kitchen' and l.org_id = v_r.org_id) then
      raise exception 'Pick a central kitchen of this company.' using errcode = '22023';
    end if;
    insert into stock_co_recipe_secrets (recipe_id, org_id, kitchen_location_id, method, steps, updated_by, updated_by_name)
    values (p_recipe, v_r.org_id, p_kitchen, coalesce(v_r.method, v_sec.method), coalesce(v_r.steps, v_sec.steps), (v_g ->> 'uid')::uuid, v_g ->> 'name')
    on conflict (recipe_id) do update
       set kitchen_location_id = excluded.kitchen_location_id, method = coalesce(excluded.method, stock_co_recipe_secrets.method),
           steps = coalesce(excluded.steps, stock_co_recipe_secrets.steps),
           row_version = stock_co_recipe_secrets.row_version + 1, updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name,
           updated_at = now();
    update stock_co_recipes r set restricted = true, method = null, steps = null, row_version = r.row_version + 1, updated_at = now(), updated_by = (v_g ->> 'uid')::uuid
     where r.id = p_recipe;
    for v_s in select s.location_id from stock_co_recipe_sites s where s.recipe_id = p_recipe and s.on_here and s.location_id <> p_kitchen order by 1 loop
      perform public.stock_co__recipe_off_at(p_recipe, v_s, v_g ->> 'name');
      v_off := v_off + 1;
    end loop;
    -- the ingredients and quantities stay only at the kitchen: every other site's copy of the lines goes
    -- (its archived site recipe row stays for history; turning the recipe on there again writes them back)
    delete from recipe_lines rl
     where rl.recipe_id in (select s.site_recipe_id from stock_co_recipe_sites s
                             where s.recipe_id = p_recipe and s.location_id <> p_kitchen and s.site_recipe_id is not null);
  else
    update stock_co_recipes r set restricted = false, method = coalesce(v_sec.method, r.method), steps = coalesce(v_sec.steps, r.steps), row_version = r.row_version + 1, updated_at = now(),
           updated_by = (v_g ->> 'uid')::uuid
     where r.id = p_recipe;
    delete from stock_co_recipe_secrets s where s.recipe_id = p_recipe;
  end if;
  perform public.stock_co__log(v_r.org_id, p_kitchen, 'recipe', p_recipe, 'restricted', to_jsonb(v_r.restricted), to_jsonb(coalesce(p_restricted, false)), 'save');
  return jsonb_build_object('ok', true, 'restricted', coalesce(p_restricted, false), 'sites_off', v_off,
                            'row_version', (select r.row_version from stock_co_recipes r where r.id = p_recipe));
end
$fn$;

create or replace function public.stock_co__make_size(p_recipe uuid, p_size_name text, p_factor numeric, p_by jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_r stock_co_recipes;
  v_lines jsonb;
  v_sites uuid[];
  v_put jsonb;
  v_loc uuid;
  v_name text;
begin
  select * into v_r from stock_co_recipes r where r.id = p_recipe;
  v_name := v_r.name || ' (' || btrim(p_size_name) || ')';
  v_sites := public.stock_co__recipe_sites_of(p_recipe);
  select coalesce(jsonb_agg(jsonb_build_object('component_item_id', l.component_item_id, 'qty', l.qty * p_factor, 'unit', l.unit,
                                               'pack_id', l.pack_id, 'usable_pct', l.usable_pct, 'note', l.note,
                                               'order_types', l.order_types) order by l.sort_order, l.id), '[]'::jsonb)
    into v_lines from stock_co_recipe_lines l where l.recipe_id = p_recipe;
  v_put := public.stock_co__recipe_put(v_r.org_id, v_sites[1],
             jsonb_build_object('name', v_name, 'kind', v_r.kind, 'food_kind', v_r.food_kind, 'meal_food_pct', v_r.meal_food_pct,
                                'yield_qty', v_r.yield_qty, 'yield_unit', v_r.yield_unit, 'wastage_pct', v_r.wastage_pct,
                                'gp_target_pct', v_r.gp_target_pct, 'method', v_r.method, 'steps', v_r.steps, 'photo', v_r.photo,
                                'portion_weight_g', case when v_r.portion_weight_g is not null then v_r.portion_weight_g * p_factor end,
                                'cooking_yield_pct', v_r.cooking_yield_pct, 'shelf_life_days', v_r.shelf_life_days,
                                'output_item_id', null, 'local_location_id', v_r.local_location_id),
             public.stock_co__recipe_lines_clean(v_r.org_id, v_sites[1], v_lines), p_by, 'make_sizes');
  foreach v_loc in array v_sites loop
    perform public.stock_co__recipe_on_at((v_put ->> 'id')::uuid, v_loc, null, 'Added by ' || coalesce(p_by ->> 'name', 'head office'),
                                          p_by ->> 'name');
  end loop;
  return jsonb_build_object('id', v_put ->> 'id', 'name', v_name);
end
$fn$;

create or replace function public.stock_co__mirror_recipe(p_site_recipe uuid, p_lines boolean)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_loc    uuid;
  v_ref    uuid;
  v_org    uuid;
  v_site   uuid;
  v_co     uuid;
  v_copy   uuid;
  v_menu   text;
  v_old_menu text;
  v_want   jsonb;
  v_have   jsonb;
  v_x      uuid;
  v_n_old  integer := 0;
  v_n_new  integer := 0;
begin
  select r.location_id, r.company_ref into v_loc, v_ref from recipes r where r.id = p_site_recipe;
  if v_loc is null or v_ref is null then
    return 'skipped';
  end if;
  select s.recipe_id, s.org_id, s.location_id, s.site_menu_item_id
    into v_co, v_org, v_site, v_old_menu
    from stock_co_recipe_sites s
   where s.site_recipe_id = p_site_recipe;
  if v_co is null then
    return 'skipped';
  end if;
  -- one mirror of a company recipe at a time (two sessions editing one recipe never double its lines),
  -- then the link read again, as the other session may have moved it
  perform 1 from stock_co_recipes c where c.id = v_co for no key update;
  v_co := null;
  select s.recipe_id, s.org_id, s.location_id, s.site_menu_item_id
    into v_co, v_org, v_site, v_old_menu
    from stock_co_recipe_sites s
   where s.site_recipe_id = p_site_recipe;
  if v_co is null then
    return 'skipped';
  end if;

  -- the till link: the earliest link of this recipe at its site, or none
  select m.menu_item_id into v_menu
    from menu_item_recipes m
   where m.recipe_id = p_site_recipe and m.location_id = v_site
   order by m.created_at, m.id
   limit 1;
  if v_menu is distinct from v_old_menu then
    update stock_co_recipe_sites
       set site_menu_item_id = v_menu, row_version = row_version + 1, updated_at = now()
     where recipe_id = v_co and location_id = v_site;
    perform public.stock_co__log(v_org, v_site, 'menu_link', v_co, 'site_menu_item_id',
                                 to_jsonb(v_old_menu), to_jsonb(v_menu), 'mirror');
  end if;
  if not coalesce(p_lines, false) then
    return 'link';
  end if;

  -- every component item and pack used here gets its company record first
  for v_x in
    select distinct rl.component_item_id
      from recipe_lines rl
      join inventory_items i on i.id = rl.component_item_id
     where rl.recipe_id = p_site_recipe and rl.location_id = v_loc and i.company_ref is null
  loop
    perform public.stock_co__orphan_row('inventory_items', v_x, 1);
  end loop;
  for v_x in
    select distinct pf.id
      from recipe_lines rl
      join item_packaging_formats pf on pf.inventory_item_id = rl.component_item_id and pf.id::text = substr(rl.unit, 2)
     where rl.recipe_id = p_site_recipe and rl.location_id = v_loc and rl.unit like '@%' and pf.company_ref is null
  loop
    perform public.stock_co__orphan_row('item_packaging_formats', v_x, 1);
  end loop;

  -- what the company lines would be, and what they are; equal means nothing to do
  select coalesce(jsonb_agg(jsonb_build_object('c', s.c, 'q', s.q, 'u', s.u, 'p', s.p, 'up', s.up, 'ot', s.ot,
                                               'n', s.n, 'so', s.so)
                            order by s.so, s.c, s.q, s.u, s.p, s.up, s.n, s.ot::text), '[]'::jsonb)
    into v_want
    from (select i.company_ref as c, rl.qty as q,
                 case when pf.company_ref is not null then '@' else rl.unit end as u,
                 pf.company_ref as p, rl.usable_pct as up, rl.order_types as ot, rl.note as n, rl.sort_order as so
            from recipe_lines rl
            join inventory_items i on i.id = rl.component_item_id
            left join item_packaging_formats pf on rl.unit like '@%' and pf.inventory_item_id = rl.component_item_id
                                               and pf.id::text = substr(rl.unit, 2)
           where rl.recipe_id = p_site_recipe and rl.location_id = v_loc) s;
  select coalesce(jsonb_agg(jsonb_build_object('c', l.component_item_id, 'q', l.qty, 'u', l.unit, 'p', l.pack_id,
                                               'up', l.usable_pct, 'ot', l.order_types, 'n', l.note, 'so', l.sort_order)
                            order by l.sort_order, l.component_item_id, l.qty, l.unit, l.pack_id, l.usable_pct, l.note,
                                     l.order_types::text), '[]'::jsonb),
         count(*)
    into v_have, v_n_old
    from stock_co_recipe_lines l
   where l.recipe_id = v_co;
  if v_want = v_have then
    return 'same';
  end if;

  -- shared with another site: this site gets its own local copy, the other sites keep theirs
  if exists (select 1 from stock_co_recipe_sites o where o.recipe_id = v_co and o.location_id <> v_site) then
    insert into stock_co_recipes (org_id, local_location_id, kind, food_kind, meal_food_pct, name, yield_qty, yield_unit,
                                  output_item_id, portion_weight_g, cooking_yield_pct, wastage_pct, method, steps, photo,
                                  gp_target_pct, shelf_life_days, restricted, msm_product_id, archived_at)
    select c.org_id, v_site, c.kind, c.food_kind, c.meal_food_pct, c.name, c.yield_qty, c.yield_unit,
           c.output_item_id, c.portion_weight_g, c.cooking_yield_pct, c.wastage_pct, c.method, c.steps, c.photo,
           c.gp_target_pct, c.shelf_life_days, c.restricted, null, c.archived_at
      from stock_co_recipes c
     where c.id = v_co
    returning id into v_copy;
    update stock_co_recipe_sites
       set recipe_id = v_copy, row_version = row_version + 1, updated_at = now()
     where recipe_id = v_co and location_id = v_site;
    update recipes set company_ref = v_copy where id = p_site_recipe;
    perform public.stock_co__log(v_org, v_site, 'recipe', v_copy, 'local_copy',
                                 jsonb_build_object('recipe_id', v_co),
                                 jsonb_build_object('recipe_id', v_copy, 'site_recipe', p_site_recipe), 'mirror');
    v_co := v_copy;
    v_n_old := 0;
  end if;

  delete from stock_co_recipe_lines where recipe_id = v_co;
  insert into stock_co_recipe_lines (org_id, recipe_id, component_item_id, qty, unit, pack_id, usable_pct, order_types,
                                     note, sort_order, base_qty)
  select v_org, v_co, i.company_ref, rl.qty,
         case when pf.company_ref is not null then '@' else rl.unit end, pf.company_ref,
         rl.usable_pct, rl.order_types, rl.note, rl.sort_order,
         public.stock_qty_to_base(rl.qty, rl.unit, rl.component_item_id)
    from recipe_lines rl
    join inventory_items i on i.id = rl.component_item_id
    left join item_packaging_formats pf on rl.unit like '@%' and pf.inventory_item_id = rl.component_item_id
                                       and pf.id::text = substr(rl.unit, 2)
   where rl.recipe_id = p_site_recipe and rl.location_id = v_loc
   order by rl.sort_order, rl.id;
  get diagnostics v_n_new = row_count;
  update stock_co_recipes set row_version = row_version + 1, updated_at = now() where id = v_co;
  perform public.stock_co__log(v_org, v_site, 'recipe', v_co, 'lines',
                               jsonb_build_object('lines', v_n_old), jsonb_build_object('lines', v_n_new), 'mirror');
  return 'lines';
end
$fn$;

create or replace function public.stock_co__link(p_org uuid, p_keep_location uuid, p_link_location uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_keep_name text;
  v_link_name text;
  v_ik uuid[]; v_il uuid[];                         -- item pairs: kept company id, spare company id
  v_sk uuid[]; v_sl uuid[];                         -- supplier pairs
  v_pk uuid[]; v_pl uuid[]; v_price numeric[];      -- supplier item pairs, link site price when it differs
  v_lonely uuid[];                                  -- paired items with a supplier pack that found no pair
  v_rk uuid[]; v_rl uuid[]; v_rsame boolean[];      -- recipe pairs, identical or not
  v_merged integer := 0;
  v_differ integer := 0;
  v_link_only integer := 0;
  v_packs integer := 0;
  v_bridges integer := 0;
  v_loc record;
  v_plan jsonb;
begin
  select l.name into v_keep_name from locations l where l.id = p_keep_location and l.org_id = p_org;
  select l.name into v_link_name from locations l where l.id = p_link_location and l.org_id = p_org;
  if v_keep_name is null or v_link_name is null or p_keep_location = p_link_location then
    raise exception 'Linking stopped: both sites must be different sites of that company. Nothing was changed.' using errcode = '22023';
  end if;
  perform set_config('servos.stock_co_write', txid_current()::text, true);

  -- -- which rows pair (worked out on the rows as the backfill left them) ------
  with k as (
    select t.company_ref as cid, t.name, t.base_unit
      from inventory_items t
     where t.location_id = p_keep_location and t.archived_at is null and t.company_ref is not null
  ), l as (
    select t.company_ref as cid, t.name, t.base_unit, t.id as site_id
      from inventory_items t
     where t.location_id = p_link_location and t.archived_at is null and t.company_ref is not null
  ), m as (
    select k.cid as keep_cid, l.cid as link_cid, l.site_id,
           count(*) over (partition by k.cid) as choices, count(*) over (partition by l.cid) as venue_choices
      from k join l on l.name = k.name and l.base_unit = k.base_unit
  )
  select coalesce(array_agg(m.keep_cid order by m.keep_cid), '{}'), coalesce(array_agg(m.link_cid order by m.keep_cid), '{}')
    into v_ik, v_il
    from m
    join stock_co_items kc on kc.id = m.keep_cid and kc.org_id = p_org
    join stock_co_items lc on lc.id = m.link_cid and lc.org_id = p_org
   where m.choices = 1 and m.venue_choices = 1 and m.keep_cid <> m.link_cid
     and kc.local_location_id is null and lc.local_location_id is null
     and (kc.name, kc.base_unit, kc.category, kc.accounting_group, kc.type, kc.allergens, kc.sku, kc.barcode, kc.shelf_life_days,
          kc.returns_to_shelf, kc.purchase_vat_rate, kc.notes, kc.archived_at)
         is not distinct from
         (lc.name, lc.base_unit, lc.category, lc.accounting_group, lc.type, lc.allergens, lc.sku, lc.barcode, lc.shelf_life_days,
          lc.returns_to_shelf, lc.purchase_vat_rate, lc.notes, lc.archived_at)
     and not exists (select 1 from stock_co_item_sites s where s.item_id = m.keep_cid and s.location_id <> p_keep_location)
     and not exists (select 1 from stock_co_item_sites s where s.item_id = m.link_cid and s.location_id <> p_link_location)
     and not exists (select 1 from item_packaging_formats f where f.inventory_item_id = m.site_id)
     and not exists (select 1 from inventory_item_conversions c where c.inventory_item_id = m.site_id)
     and not exists (select 1 from stock_co_packs p where p.item_id = m.link_cid)
     and not exists (select 1 from stock_co_bridges b where b.item_id = m.link_cid);

  with k as (
    select t.company_ref as cid, t.name from suppliers t
     where t.location_id = p_keep_location and t.archived_at is null and t.company_ref is not null
  ), l as (
    select t.company_ref as cid, t.name from suppliers t
     where t.location_id = p_link_location and t.archived_at is null and t.company_ref is not null
  ), m as (
    select k.cid as keep_cid, l.cid as link_cid,
           count(*) over (partition by k.cid) as choices, count(*) over (partition by l.cid) as venue_choices
      from k join l on l.name = k.name
  )
  select coalesce(array_agg(m.keep_cid order by m.keep_cid), '{}'), coalesce(array_agg(m.link_cid order by m.keep_cid), '{}')
    into v_sk, v_sl
    from m
    join stock_co_suppliers kc on kc.id = m.keep_cid and kc.org_id = p_org
    join stock_co_suppliers lc on lc.id = m.link_cid and lc.org_id = p_org
   where m.choices = 1 and m.venue_choices = 1 and m.keep_cid <> m.link_cid
     and kc.local_location_id is null and lc.local_location_id is null
     and (kc.name, kc.contact_name, kc.phone, kc.email, kc.payment_terms_days, kc.min_order_value, kc.notes, kc.archived_at)
         is not distinct from
         (lc.name, lc.contact_name, lc.phone, lc.email, lc.payment_terms_days, lc.min_order_value, lc.notes, lc.archived_at)
     and not exists (select 1 from stock_co_supplier_sites s where s.supplier_id = m.keep_cid and s.location_id <> p_keep_location)
     and not exists (select 1 from stock_co_supplier_sites s where s.supplier_id = m.link_cid and s.location_id <> p_link_location);

  -- A company supplier pack is on at every site that has both its item and its supplier, so a live
  -- supplier pack of a paired item from a paired supplier that finds no pair on the other side would
  -- be planned as a new row there. Such an item stays two company items (its supplier stays shared),
  -- and the supplier packs are paired again without it. Two rounds at most: taking an item out never
  -- leaves another item's supplier pack without its pair.
  loop
    with ip as (
      select * from unnest(v_ik, v_il) as x(keep_cid, link_cid)
    ), sp as (
      select * from unnest(v_sk, v_sl) as x(keep_cid, link_cid)
    ), m as (
      select kc.id as keep_cid, lc.id as link_cid, kc.pack_price as keep_price, lc.pack_price as link_price,
             count(*) over (partition by kc.id) as choices, count(*) over (partition by lc.id) as venue_choices
        from stock_co_supplier_items lc
        join ip on ip.link_cid = lc.item_id
        join sp on sp.link_cid = lc.supplier_id
        join stock_co_supplier_items kc on kc.item_id = ip.keep_cid and kc.supplier_id = sp.keep_cid and kc.org_id = p_org
                                       and kc.pack_qty = lc.pack_qty and kc.inner_qty = lc.inner_qty and kc.inner_unit = lc.inner_unit
                                       and kc.sku is not distinct from lc.sku
       where lc.org_id = p_org and lc.archived_at is null and kc.archived_at is null
    )
    select coalesce(array_agg(m.keep_cid order by m.keep_cid), '{}'), coalesce(array_agg(m.link_cid order by m.keep_cid), '{}'),
           coalesce(array_agg(case when m.link_price is distinct from m.keep_price then m.link_price end order by m.keep_cid), '{}')
      into v_pk, v_pl, v_price
      from m
      join stock_co_supplier_items kc on kc.id = m.keep_cid
      join stock_co_supplier_items lc on lc.id = m.link_cid
     where m.choices = 1 and m.venue_choices = 1 and m.keep_cid <> m.link_cid
       and (kc.pack_description, kc.price_includes_tax, kc.purchase_vat_rate, kc.currency)
           is not distinct from (lc.pack_description, lc.price_includes_tax, lc.purchase_vat_rate, lc.currency)
       and not exists (select 1 from stock_co_supplier_item_sites s where s.supplier_item_id = m.keep_cid and s.location_id <> p_keep_location)
       and not exists (select 1 from stock_co_supplier_item_sites s where s.supplier_item_id = m.link_cid and s.location_id <> p_link_location);

    select coalesce(array_agg(p.keep_cid), '{}') into v_lonely
      from unnest(v_ik, v_il) as p(keep_cid, link_cid)
     where exists (select 1 from stock_co_supplier_items si
                    where si.org_id = p_org and si.archived_at is null
                      and ((si.item_id = p.keep_cid and si.supplier_id = any (v_sk))
                           or (si.item_id = p.link_cid and si.supplier_id = any (v_sl)))
                      and not (si.id = any (v_pk) or si.id = any (v_pl)));
    exit when cardinality(v_lonely) = 0;
    select coalesce(array_agg(p.keep_cid order by p.keep_cid), '{}'), coalesce(array_agg(p.link_cid order by p.keep_cid), '{}')
      into v_ik, v_il
      from unnest(v_ik, v_il) as p(keep_cid, link_cid)
     where not (p.keep_cid = any (v_lonely));
  end loop;

  -- -- items: the link site rows join the kept company items ---------------------
  update stock_co_item_sites s
     set item_id = p.keep_cid, updated_at = now()
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where s.item_id = p.link_cid and s.location_id = p_link_location;
  update inventory_items t
     set company_ref = p.keep_cid
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where t.location_id = p_link_location and t.company_ref = p.link_cid;
  update stock_co_supplier_items c
     set item_id = p.keep_cid, updated_at = now()
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where c.item_id = p.link_cid;
  update stock_co_recipes c
     set output_item_id = p.keep_cid, updated_at = now()
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where c.output_item_id = p.link_cid;
  update stock_co_recipe_lines c
     set component_item_id = p.keep_cid
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
   where c.component_item_id = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'item', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid), jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id),
         null, 'Company setup', 'link'
    from unnest(v_ik, v_il) as p(keep_cid, link_cid)
    join inventory_items t on t.location_id = p_link_location and t.company_ref = p.keep_cid;
  delete from stock_change_log g using unnest(v_il) as p(link_cid)
   where g.source = 'backfill' and g.entity = 'item' and g.entity_id = p.link_cid;
  delete from stock_co_items c using unnest(v_il) as p(link_cid)
   where c.id = p.link_cid and not exists (select 1 from stock_co_item_sites s where s.item_id = c.id);

  -- -- suppliers -------------------------------------------------------------
  update stock_co_supplier_sites s
     set supplier_id = p.keep_cid, updated_at = now()
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
   where s.supplier_id = p.link_cid and s.location_id = p_link_location;
  update suppliers t
     set company_ref = p.keep_cid
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
   where t.location_id = p_link_location and t.company_ref = p.link_cid;
  update stock_co_supplier_items c
     set supplier_id = p.keep_cid, updated_at = now()
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
   where c.supplier_id = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'supplier', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid), jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id),
         null, 'Company setup', 'link'
    from unnest(v_sk, v_sl) as p(keep_cid, link_cid)
    join suppliers t on t.location_id = p_link_location and t.company_ref = p.keep_cid;
  delete from stock_change_log g using unnest(v_sl) as p(link_cid)
   where g.source = 'backfill' and g.entity = 'supplier' and g.entity_id = p.link_cid;
  delete from stock_co_suppliers c using unnest(v_sl) as p(link_cid)
   where c.id = p.link_cid and not exists (select 1 from stock_co_supplier_sites s where s.supplier_id = c.id);

  -- -- supplier items: a differing link site price becomes its price here ------
  update stock_co_supplier_item_sites s
     set supplier_item_id = p.keep_cid, price_here = p.price_here, updated_at = now()
    from unnest(v_pk, v_pl, v_price) as p(keep_cid, link_cid, price_here)
   where s.supplier_item_id = p.link_cid and s.location_id = p_link_location;
  update supplier_products t
     set company_ref = p.keep_cid
    from unnest(v_pk, v_pl) as p(keep_cid, link_cid)
   where t.location_id = p_link_location and t.company_ref = p.link_cid;
  update stock_co_items c
     set main_supplier_item_id = p.keep_cid, updated_at = now()
    from unnest(v_pk, v_pl) as p(keep_cid, link_cid)
   where c.main_supplier_item_id = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'supplier_item', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid),
         jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id, 'price_here', p.price_here),
         null, 'Company setup', 'link'
    from unnest(v_pk, v_pl, v_price) as p(keep_cid, link_cid, price_here)
    join supplier_products t on t.location_id = p_link_location and t.company_ref = p.keep_cid;
  delete from stock_change_log g using unnest(v_pl) as p(link_cid)
   where g.source = 'backfill' and g.entity = 'supplier_item' and g.entity_id = p.link_cid;
  delete from stock_co_supplier_items c using unnest(v_pl) as p(link_cid)
   where c.id = p.link_cid and not exists (select 1 from stock_co_supplier_item_sites s where s.supplier_item_id = c.id);

  -- -- recipes (paired after the items, so output items and line components compare directly) ---
  with lr as (
    select r.id as site_id, c.id as cid, c.kind, c.name, c.output_item_id
      from recipes r
      join stock_co_recipes c on c.id = r.company_ref and c.org_id = p_org
     where r.location_id = p_link_location and r.archived_at is null and c.local_location_id is null
       and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.location_id <> p_link_location)
  ), kr as (
    select r.id as site_id, c.id as cid, c.kind, c.name, c.output_item_id
      from recipes r
      join stock_co_recipes c on c.id = r.company_ref and c.org_id = p_org
     where r.location_id = p_keep_location and r.archived_at is null and c.local_location_id is null
       and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.location_id <> p_keep_location)
  ), lprod as (
    select distinct lr.cid, ps.product_id
      from lr
      join menu_item_recipes mr on mr.recipe_id = lr.site_id and mr.location_id = p_link_location
      join msm_product_sites ps on ps.location_id = p_link_location::text and ps.venue_item_id = mr.menu_item_id
     where lr.kind = 'dish'
  ), kprod as (
    select distinct kr.cid, ps.product_id
      from kr
      join menu_item_recipes mr on mr.recipe_id = kr.site_id and mr.location_id = p_keep_location
      join msm_product_sites ps on ps.location_id = p_keep_location::text and ps.venue_item_id = mr.menu_item_id
     where kr.kind = 'dish'
  ), by_product as (
    select distinct kp.cid as keep_cid, lp.cid as link_cid
      from lprod lp join kprod kp on kp.product_id = lp.product_id
  ), lmaster as (
    select distinct lr.cid, coalesce(mi.master_id, mi.id) as mkey
      from lr
      join menu_item_recipes mr on mr.recipe_id = lr.site_id and mr.location_id = p_link_location
      join menu_items mi on mi.id = mr.menu_item_id and mi.location_id = p_link_location::text
     where lr.kind = 'dish' and not exists (select 1 from by_product b where b.link_cid = lr.cid)
  ), kmaster as (
    select distinct kr.cid, coalesce(mi.master_id, mi.id) as mkey
      from kr
      join menu_item_recipes mr on mr.recipe_id = kr.site_id and mr.location_id = p_keep_location
      join menu_items mi on mi.id = mr.menu_item_id and mi.location_id = p_keep_location::text
     where kr.kind = 'dish'
  ), by_master as (
    select distinct km.cid as keep_cid, lm.cid as link_cid
      from lmaster lm join kmaster km on km.mkey = lm.mkey
  ), by_name as (
    select kr.cid as keep_cid, lr.cid as link_cid
      from lr join kr on kr.kind = lr.kind and kr.name = lr.name and kr.output_item_id = lr.output_item_id
     where lr.kind in ('batch', 'prep')
  ), cand as (
    select b.keep_cid, b.link_cid from by_product b
    union select b.keep_cid, b.link_cid from by_master b
    union select b.keep_cid, b.link_cid from by_name b
  ), counted as (
    select c.keep_cid, c.link_cid,
           count(*) over (partition by c.keep_cid) as choices, count(*) over (partition by c.link_cid) as venue_choices
      from cand c
  ), pairs as (
    select c.keep_cid, c.link_cid,
           ((kc.kind, kc.food_kind, kc.meal_food_pct, kc.name, kc.yield_qty, kc.yield_unit, kc.output_item_id, kc.portion_weight_g,
             kc.cooking_yield_pct, kc.wastage_pct, kc.method, public.stock_co__steps_plain(kc.steps), kc.photo, kc.gp_target_pct, kc.shelf_life_days, kc.restricted, kc.archived_at)
            is not distinct from
            (lc.kind, lc.food_kind, lc.meal_food_pct, lc.name, lc.yield_qty, lc.yield_unit, lc.output_item_id, lc.portion_weight_g,
             lc.cooking_yield_pct, lc.wastage_pct, lc.method, public.stock_co__steps_plain(lc.steps), lc.photo, lc.gp_target_pct, lc.shelf_life_days, lc.restricted, lc.archived_at))
           and coalesce((select jsonb_agg(q.e order by q.e)
                           from (select jsonb_build_array(x.component_item_id, x.component_recipe_id, x.qty, x.unit, x.pack_id,
                                                          x.usable_pct, x.order_types, x.note, x.sort_order) as e
                                   from stock_co_recipe_lines x where x.recipe_id = kc.id) q), '[]'::jsonb)
             = coalesce((select jsonb_agg(q.e order by q.e)
                           from (select jsonb_build_array(x.component_item_id, x.component_recipe_id, x.qty, x.unit, x.pack_id,
                                                          x.usable_pct, x.order_types, x.note, x.sort_order) as e
                                   from stock_co_recipe_lines x where x.recipe_id = lc.id) q), '[]'::jsonb) as same
      from counted c
      join stock_co_recipes kc on kc.id = c.keep_cid
      join stock_co_recipes lc on lc.id = c.link_cid
     where c.choices = 1 and c.venue_choices = 1 and c.keep_cid <> c.link_cid
  )
  select coalesce(array_agg(p.keep_cid order by p.link_cid), '{}'), coalesce(array_agg(p.link_cid order by p.link_cid), '{}'),
         coalesce(array_agg(p.same order by p.link_cid), '{}')
    into v_rk, v_rl, v_rsame
    from pairs p;

  select count(*) filter (where p.same), count(*) filter (where not p.same)
    into v_merged, v_differ
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same);
  -- link only: live link site recipes whose company recipe is at that site only and found no pair
  select count(*) - v_merged - v_differ into v_link_only
    from recipes r
    join stock_co_recipes c on c.id = r.company_ref and c.org_id = p_org
   where r.location_id = p_link_location and r.archived_at is null and c.local_location_id is null
     and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.location_id <> p_link_location);

  -- identical pairs merge: the link site recipe joins the kept company recipe (its till link stays
  -- in its own recipe site row); the spare company recipe and its lines go
  update stock_co_recipe_sites s
     set recipe_id = p.keep_cid, updated_at = now()
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same)
   where p.same and s.recipe_id = p.link_cid and s.location_id = p_link_location;
  update recipes t
     set company_ref = p.keep_cid
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same)
   where p.same and t.location_id = p_link_location and t.company_ref = p.link_cid;
  insert into stock_change_log (org_id, location_id, entity, entity_id, field, before, after, who, who_name, source)
  select p_org, p_link_location, 'recipe', p.keep_cid, 'company_ref',
         jsonb_build_object('company_id', p.link_cid), jsonb_build_object('company_id', p.keep_cid, 'site_row', t.id),
         null, 'Company setup', 'link'
    from unnest(v_rk, v_rl, v_rsame) as p(keep_cid, link_cid, same)
    join recipes t on t.location_id = p_link_location and t.company_ref = p.keep_cid
   where p.same;
  delete from stock_change_log g using unnest(v_rl, v_rsame) as p(link_cid, same)
   where p.same and g.source = 'backfill' and g.entity = 'recipe' and g.entity_id = p.link_cid;
  delete from stock_co_recipes c using unnest(v_rl, v_rsame) as p(link_cid, same)
   where p.same and c.id = p.link_cid and not exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id);

  -- -- the two named fills at the link site ----------------------------------
  v_packs := public.stock_co__fill_packs(p_org, p_keep_location, p_link_location);
  v_bridges := public.stock_co__fill_bridges(p_org, p_keep_location, p_link_location);

  -- -- THE SELF CHECK again: no write planned at either site --------------------
  for v_loc in select l.id, l.name from locations l where l.id in (p_keep_location, p_link_location) order by l.name, l.id loop
    v_plan := public.stock_co__sync_site(v_loc.id, null, null, false, true);
    if coalesce((v_plan ->> 'writes')::integer, -1) <> 0 then
      raise exception 'Linking stopped and nothing was changed: at % the company list would still change % stock rows (first: %).',
        v_loc.name, coalesce(v_plan ->> 'writes', 'an unknown number of'), left(coalesce((v_plan -> 'detail')::text, ''), 400)
        using errcode = '55000';
    end if;
    v_plan := public.stock_co__sync_recipes(v_loc.id, null, false, true);
    if coalesce((v_plan ->> 'writes')::integer, -1) <> 0 then
      raise exception 'Linking stopped and nothing was changed: at % the company recipes would still change % recipe rows (first: %).',
        v_loc.name, coalesce(v_plan ->> 'writes', 'an unknown number of'), left(coalesce((v_plan -> 'detail')::text, ''), 400)
        using errcode = '55000';
    end if;
  end loop;

  return jsonb_build_object('items_shared', cardinality(v_ik), 'suppliers_shared', cardinality(v_sk),
                            'supplier_items_shared', cardinality(v_pk),
                            'recipe_pairs', jsonb_build_object('merged', v_merged, 'differ', v_differ, 'link_only', v_link_only),
                            'packs_filled', v_packs, 'bridges_filled', v_bridges);
end
$fn$;

revoke all on function public.stock_co__steps_of_text(text) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__steps_clean(jsonb, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__steps_text(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__steps_plain(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__steps_keep_media(jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__steps_sync() from public, anon, authenticated, service_role;
revoke all on function public.stock_co__steps_guard(uuid) from public, anon, authenticated, service_role;
revoke all on function public.stock_save_recipe_steps(uuid, jsonb, integer) from public, anon;
grant execute on function public.stock_save_recipe_steps(uuid, jsonb, integer) to authenticated;
revoke all on function public.stock_recipe_media_path(uuid, text) from public, anon;
grant execute on function public.stock_recipe_media_path(uuid, text) to authenticated;
revoke all on function public.stock_co__make_size(uuid, text, numeric, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__mirror_recipe(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__link(uuid, uuid, uuid) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

select (select count(*) from stock_co_recipes r where nullif(btrim(coalesce(r.method, '')), '') is not null and r.steps is null) = 0
       and exists (select 1 from storage.buckets b where b.id = 'recipe-media' and not b.public)
       and to_regprocedure('public.stock_save_recipe_steps(uuid,jsonb,integer)') is not null
       and not has_function_privilege('anon', 'public.stock_save_recipe_steps(uuid,jsonb,integer)', 'execute') as recipe_steps_ready,
       (select count(*) from stock_co_recipes r where r.steps is not null) as recipes_with_steps;
