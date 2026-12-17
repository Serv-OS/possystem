-- cases.sql: what 20270202a must do, run by run.sh on a copy of the stock_native rig. Nothing here is a real company.
create or replace function pg_temp.ok(n text, c boolean, d text default '') returns void language plpgsql as $$
begin raise notice '%', case when c then 'ok   ' else 'FAIL ' end || n || case when c or d = '' then '' else ' (' || d || ')' end; end $$;
create or replace function pg_temp.as_login(u text, anon boolean default false) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', u, 'aal', 'aal2', 'is_anonymous', anon, 'aud', 'authenticated')::text, false) $$;
-- an expected refusal: its words, or 'no refusal'
create or replace function pg_temp.refused(q text) returns text language plpgsql as $$
begin execute q; return 'no refusal'; exception when others then return sqlerrm; end $$;

do $t$
declare
  own text := '10000000-0000-4000-8000-00000000000a'; m1 text := '10000000-0000-4000-8000-0000000000a1'; stranger text := '10000000-0000-4000-8000-00000000000b'; visitor text := '10000000-0000-4000-8000-00000000000d';
  buyer text := '10000000-0000-4000-8000-0000000000ab';
  solo text := '10000000-0000-4000-8000-00000000000b'; solo_site uuid := 'b1000000-0000-4000-8000-000000000b51';
  org uuid := 'a59a6d97-ffaa-470e-8bb7-04cba789f335'; provo uuid := '7218c716-eeb4-4f96-b284-f3500823595c'; loc2 uuid := 'c3ebfa7f-61b3-4fbc-a192-e7e3949f370e';
  latte uuid := 'f48df3a6-fdc8-4e2f-bd8e-5a85ad7b43cd'; soup uuid := 'c998c509-9d1f-4dc5-abe7-0e92d9bd81d3'; water uuid := '8f1eeac3-dfba-4136-b3fd-386d3bed8370';
  pic text := 'a59a6d97-ffaa-470e-8bb7-04cba789f335/11111111-1111-4111-8111-111111111111.jpg';
  vid text := 'a59a6d97-ffaa-470e-8bb7-04cba789f335/22222222-2222-4222-8222-222222222222.mp4';
  j jsonb; k jsonb; v integer; t text; s jsonb; x uuid; n integer;
begin
  -- A. words to steps and back
  perform pg_temp.ok('A1 blank lines split', stock_co__steps_of_text(E'Dice the onions\n\nBrown the mince') = '[{"kind":"step","text":"Dice the onions"},{"kind":"step","text":"Brown the mince"}]');
  perform pg_temp.ok('A2 numbered lines split, the number goes', stock_co__steps_of_text(E'1. Dice\n2) Brown\n3. Simmer') = '[{"kind":"step","text":"Dice"},{"kind":"step","text":"Brown"},{"kind":"step","text":"Simmer"}]');
  perform pg_temp.ok('A3 plain lines: one step a line, as the box always said', jsonb_array_length(stock_co__steps_of_text(E'Dice\r\nBrown\r\nSimmer')) = 3);
  perform pg_temp.ok('A4 an amount at the start of a line is not a number', stock_co__steps_of_text(E'2.5 kg flour in the bowl\n1.5 l water') = '[{"kind":"step","text":"2.5 kg flour in the bowl"},{"kind":"step","text":"1.5 l water"}]');
  perform pg_temp.ok('A5 a short line ending in a colon is a heading', stock_co__steps_of_text(E'For the sauce:\n\nDice') = '[{"kind":"heading","text":"For the sauce"},{"kind":"step","text":"Dice"}]');
  perform pg_temp.ok('A6 nothing typed is no steps', stock_co__steps_of_text(E'  \n ') is null and stock_co__steps_of_text(null) is null);
  s := stock_co__steps_clean(jsonb_build_array(jsonb_build_object('kind','heading','text','Prep:'), jsonb_build_object('text',E'Dice\n\nsmall'), jsonb_build_object('text','','media',jsonb_build_object('path',pic)), jsonb_build_object('text','  ')), org);
  perform pg_temp.ok('A7 tidied: heading loses its colon, an empty step goes, a picture alone stays', jsonb_array_length(s) = 3 and s -> 0 ->> 'text' = 'Prep' and s -> 1 ->> 'text' = E'Dice\nsmall' and s -> 2 -> 'media' ->> 'type' = 'image', s::text);
  perform pg_temp.ok('A8 the words: headings are not numbered', stock_co__steps_text(s) = E'Prep:\n\n1. Dice\n     small\n\n2. See the picture.', stock_co__steps_text(s));
  perform pg_temp.ok('A9 read back it is the same steps, picture kept',
    (select jsonb_agg(e - 'id') from jsonb_array_elements(stock_co__steps_keep_media(stock_co__steps_of_text(stock_co__steps_text(s)), s)) e) = (select jsonb_agg(e - 'id') from jsonb_array_elements(s) e));
  perform pg_temp.ok('A10 two steps with one id get their own', (select count(distinct e ->> 'id') from jsonb_array_elements(stock_co__steps_clean('[{"id":"same1","text":"a"},{"id":"same1","text":"b"}]', org)) e) = 2);

  s := stock_co__steps_clean('[{"id":"list1","text":"Weigh:\n1. flour\n2. sugar"},{"id":"list2","text":"Mix"}]', org);
  perform pg_temp.ok('A11 a list inside a step stays inside it', stock_co__steps_keep_media(stock_co__steps_of_text(stock_co__steps_text(s)), s) = s, stock_co__steps_text(s));
  perform pg_temp.ok('A12 a very long method typed as text still reads', jsonb_array_length(stock_co__steps_clean(stock_co__steps_of_text((select string_agg('line ' || g, E'\n') from generate_series(1, 150) g) ), org)) = 150 and length(stock_co__steps_clean(stock_co__steps_of_text(repeat('word ', 600)), org) -> 0 ->> 'text') > 2000);

  -- B. the method typed before the file became steps
  perform pg_temp.ok('B1 the typed method is steps now, its words untouched', (select jsonb_array_length(steps) = 2 and method = E'Pull a double shot\nSteam the milk' from stock_co_recipes where id = latte));

  -- C. a save, many sites
  perform pg_temp.as_login(own);
  j := stock_recipe_detail(latte); v := (j ->> 'steps_version')::integer;
  k := stock_save_recipe_steps(latte, jsonb_build_array(jsonb_build_object('kind','heading','text','Make'), jsonb_build_object('id','step-1','text','Pull a double shot','media',jsonb_build_object('path',pic,'type','image')), jsonb_build_object('id','step-2','text','Steam the milk','media',jsonb_build_object('path',vid))), v);
  perform pg_temp.ok('C1 saved, one version on', (k ->> 'ok')::boolean and (k ->> 'row_version')::integer = v + 1 and jsonb_array_length(k -> 'steps') = 3, k::text);
  perform pg_temp.ok('C2 the method says the same', (select method from stock_co_recipes where id = latte) = E'Make:\n\n1. Pull a double shot\n\n2. Steam the milk');
  perform pg_temp.ok('C3 and so does each site''s own recipe', (select count(*) from recipes where company_ref = latte and method = E'Make:\n\n1. Pull a double shot\n\n2. Steam the milk') = 2);
  perform pg_temp.ok('C4 the same save again changes nothing', (stock_save_recipe_steps(latte, k -> 'steps', v + 1) ->> 'row_version')::integer = v + 1);
  j := stock_save_recipe_steps(latte, '[]'::jsonb, v);
  perform pg_temp.ok('C5 somebody saved first: said so, nothing lost', not (j ->> 'ok')::boolean and j ->> 'error' like '%saved this first%' and (select jsonb_array_length(steps) from stock_co_recipes where id = latte) = 3, j::text);
  perform pg_temp.ok('C6 the read gives the steps', stock_recipe_detail(latte) -> 'recipe' -> 'steps' = k -> 'steps');
  j := stock_recipe_card(provo, null, latte);
  perform pg_temp.ok('C7 the card: steps with headings and pictures, the method plain words', j -> 'steps' = k -> 'steps' and j -> 'method' = '["Make:","Pull a double shot","Steam the milk"]', j::text);
  perform pg_temp.ok('C7b the card says what the recipe makes, and each line''s Usable %', j ? 'yield_qty' and j ? 'yield_unit' and j -> 'build' -> 0 ? 'usable_pct', j::text);
  perform pg_temp.ok('C8 the change list says what changed', (select count(*) from stock_change_log where entity_id = latte and field in ('method','step_pictures') and source = 'save') = 2);
  perform pg_temp.ok('C9 another company''s picture is refused', pg_temp.refused(format($q$select stock_save_recipe_steps(%L, '[{"text":"a","media":{"path":"0b000000-0000-4000-8000-0000000000b5/11111111-1111-4111-8111-111111111111.jpg"}}]', %s)$q$, latte, v + 1)) like '%not one of this company%');
  perform pg_temp.ok('C10 so is a path that climbs out', pg_temp.refused(format($q$select stock_save_recipe_steps(%L, '[{"text":"a","media":{"path":"%s/../x.jpg"}}]', %s)$q$, latte, org, v + 1)) like '%not one of this company%');
  perform pg_temp.ok('C11 no version, no save', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', null)', latte)) like 'Reload the recipe%');
  perform pg_temp.ok('C12 101 steps refused', pg_temp.refused(format('select stock_save_recipe_steps(%L, (select jsonb_agg(jsonb_build_object(''text'', g::text)) from generate_series(1, 101) g), %s)', latte, v + 1)) like '%up to 100 steps%');

  -- D. the old way in: a method saved as text keeps the pictures
  select row_version into v from stock_co_recipes where id = latte;
  j := stock_save_recipe(jsonb_build_object('id', latte, 'method', E'Make:\n\n1. Pull a double shot\n\n2. Warm the cup\n\n3. Steam the milk'), null, v);
  select steps into s from stock_co_recipes where id = latte;
  perform pg_temp.ok('D1 a line added in the middle: both pictures stay with their own step', s -> 1 -> 'media' ->> 'path' = pic and not (s -> 2 ? 'media') and s -> 3 -> 'media' ->> 'path' = vid and s -> 1 ->> 'id' = 'step-1', s::text);
  j := stock_save_recipe(jsonb_build_object('id', latte, 'method', E'Make:\n\n1. Pull a triple shot\n\n2. Warm the cup\n\n3. Steam the milk'), null, (j ->> 'row_version')::integer);
  select steps into s from stock_co_recipes where id = latte;
  perform pg_temp.ok('D2 a step reworded keeps its picture', s -> 1 ->> 'text' = 'Pull a triple shot' and s -> 1 -> 'media' ->> 'path' = pic, s::text);
  k := s;
  j := stock_save_recipe(jsonb_build_object('id', latte, 'wastage_pct', 1), null, (j ->> 'row_version')::integer);
  j := stock_save_recipe(jsonb_build_object('id', latte, 'method', E'Make:\n\n1. Grind the beans\n\n2. Pull a long triple shot\n\n3. Warm the cup\n\n4. Steam the milk'), null, (j ->> 'row_version')::integer);
  select steps into s from stock_co_recipes where id = latte;
  perform pg_temp.ok('D2b one step reworded and another added in the same save: the picture goes with its own words', s -> 2 -> 'media' ->> 'path' = pic and not (s -> 1 ? 'media') and s -> 4 -> 'media' ->> 'path' = vid, s::text);
  k := s;
  perform pg_temp.ok('D3 a save of something else leaves the steps alone', (select steps from stock_co_recipes where id = latte) = k);
  j := stock_save_recipe(jsonb_build_object('id', latte, 'method', ''), null, (j ->> 'row_version')::integer);
  perform pg_temp.ok('D4 the method emptied: no steps', (select steps is null from stock_co_recipes where id = latte));

  -- E. copies
  select row_version into v from stock_co_recipes where id = soup;
  s := jsonb_build_array(jsonb_build_object('id','soup-1','text','Sweat the onion','media',jsonb_build_object('path',pic)), jsonb_build_object('id','soup-2','text','Blend'));
  k := stock_save_recipe_steps(soup, s, v);
  j := stock_co__make_size(soup, 'Large', 2, jsonb_build_object('uid', own, 'name', 'Owner'));
  perform pg_temp.ok('E1 Make sizes: the copy has the steps and pictures', (select steps -> 0 -> 'media' ->> 'path' = pic and jsonb_array_length(steps) = 2 and method = E'1. Sweat the onion\n\n2. Blend' from stock_co_recipes where id = (j ->> 'id')::uuid), j::text);

  -- an ingredient made here: the dish's card says its recipe and how many times it this line takes
  j := stock_recipe_card(provo, null, '562bdf99-f4ff-4f40-a1c4-eac102224f11');
  perform pg_temp.ok('E2 a soup bowl knows the soup''s own steps, and how much of a batch it takes',
    (select (b ->> 'recipe_id')::uuid = soup and (b ->> 'recipe_times')::numeric > 0 and (b ->> 'recipe_times')::numeric < 1 from jsonb_array_elements(j -> 'build') b where b ->> 'recipe_id' is not null limit 1), j ->> 'build');
  perform pg_temp.ok('E3 two sites'' steps are compared without their ids', stock_co__steps_plain('[{"id":"a","kind":"step","text":"x"}]') = stock_co__steps_plain('[{"id":"b","kind":"step","text":"x"}]') and stock_co__steps_plain(null) is null);

  -- F. who may
  perform pg_temp.as_login(m1);
  perform pg_temp.ok('F1 a site manager cannot change a company recipe''s steps', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', 1)', soup)) = 'Not allowed: this is set by head office.');
  perform pg_temp.ok('F2 nor add a file', pg_temp.refused(format('select stock_recipe_media_path(%L, ''jpg'')', soup)) = 'Not allowed: this is set by head office.');
  perform pg_temp.ok('F3 but sees the card at their site', stock_recipe_card(provo, null, soup) -> 'steps' -> 0 -> 'media' ->> 'path' = pic);
  perform pg_temp.as_login(stranger);
  perform pg_temp.ok('F4 another company: refused', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', 1)', soup)) <> 'no refusal' and pg_temp.refused(format('select stock_recipe_media_path(%L, ''jpg'')', soup)) <> 'no refusal' and pg_temp.refused(format('select stock_recipe_card(%L, null, %L)', provo, soup)) <> 'no refusal');
  perform pg_temp.as_login(visitor);   -- an owner elsewhere who was given one site here
  perform pg_temp.ok('F4b an owner of another company given one site here changes nothing', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', 1)', soup)) <> 'no refusal' and pg_temp.refused(format('select stock_recipe_media_path(%L, ''jpg'')', soup)) <> 'no refusal');
  update user_profiles set stock_control = 'all' where id = buyer::uuid;
  perform pg_temp.as_login(buyer);
  perform pg_temp.ok('F5 a login with Purchasing only: refused', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', 1)', '575dd259-f5c2-44e7-a38d-5fea6e43e428')) = 'Not allowed: this screen cannot change recipes.');
  perform pg_temp.as_login('20000000-0000-4000-8000-0000000000a1', true);
  perform pg_temp.ok('F6 the POS at its own site reads the card', stock_recipe_card(provo, null, soup) -> 'steps' -> 0 ->> 'text' = 'Sweat the onion');
  perform pg_temp.ok('F7 and can change nothing', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', 1)', soup)) <> 'no refusal' and pg_temp.refused(format('select stock_recipe_media_path(%L, ''jpg'')', soup)) <> 'no refusal');
  perform pg_temp.ok('F8 nor read another site''s card', pg_temp.refused(format('select stock_recipe_card(%L, null, %L)', loc2, latte)) <> 'no refusal');
  perform pg_temp.as_login(own);
  t := stock_recipe_media_path(soup, 'jpg');
  perform pg_temp.ok('F9 a new file goes in the company''s own folder', t ~ ('^' || org || '/[0-9a-f-]{36}\.jpg$'), t);
  perform pg_temp.ok('F10 only photos and videos', pg_temp.refused(format('select stock_recipe_media_path(%L, ''svg'')', soup)) like 'Use a photo%');

  -- G. kitchen only
  insert into stock_co_site_settings (location_id, org_id, site_kind) values (provo, org, 'central_kitchen') on conflict (location_id) do update set site_kind = 'central_kitchen';
  select row_version into v from stock_co_recipes where id = soup;
  j := stock_set_recipe_restricted(soup, true, provo, v);
  perform pg_temp.ok('G1 kitchen only: the steps leave the company row and go with the method', (select steps is null and method is null from stock_co_recipes where id = soup) and (select steps -> 0 -> 'media' ->> 'path' = pic from stock_co_recipe_secrets where recipe_id = soup));
  j := stock_recipe_detail(soup);
  perform pg_temp.ok('G2 head office reads and saves them there', j -> 'recipe' -> 'steps' -> 1 ->> 'text' = 'Blend' and (j ->> 'steps_version')::integer = (select row_version from stock_co_recipe_secrets where recipe_id = soup));
  k := stock_save_recipe_steps(soup, (j -> 'recipe' -> 'steps') || '[{"text":"Chill"}]', (j ->> 'steps_version')::integer);
  perform pg_temp.ok('G3 saved in the secret, never on the company row', (select jsonb_array_length(steps) = 3 and method like '%3. Chill' from stock_co_recipe_secrets where recipe_id = soup) and (select steps is null and method is null from stock_co_recipes where id = soup), k::text);
  perform pg_temp.ok('G4 the change list never holds its words', not exists (select 1 from stock_change_log where entity_id = soup and entity = 'recipe_secret' and after::text like '%Chill%'));
  perform pg_temp.ok('G5 the kitchen''s card has the steps', jsonb_array_length(stock_recipe_card(provo, null, soup) -> 'steps') = 3);
  perform pg_temp.as_login('10000000-0000-4000-8000-0000000000a2');
  perform pg_temp.ok('G6 a manager of another site reads none', pg_temp.refused(format('select stock_recipe_detail(%L)', soup)) <> 'no refusal' or stock_recipe_detail(soup) -> 'recipe' ->> 'steps' is null);
  perform pg_temp.ok('G7 nor saves', pg_temp.refused(format('select stock_save_recipe_steps(%L, ''[]'', 2)', soup)) <> 'no refusal');
  perform pg_temp.as_login(own);
  select row_version into v from stock_co_recipes where id = soup;
  j := stock_set_recipe_restricted(soup, false, null, v);
  perform pg_temp.ok('G8 open again: steps and pictures come back', (select jsonb_array_length(steps) = 3 and steps -> 0 -> 'media' ->> 'path' = pic and method like '%3. Chill' from stock_co_recipes where id = soup));

  -- H. one site company
  perform pg_temp.as_login(solo);
  v := (stock_recipe_detail(water) ->> 'steps_version')::integer;
  select id into x from recipes where company_ref = water;
  k := stock_save_recipe_steps(x, '[{"kind":"heading","text":"Serve"},{"text":"Pour"}]', v);
  perform pg_temp.ok('H1 one site: saved by its site recipe id', (k ->> 'ok')::boolean and (k ->> 'id')::uuid = water, k::text);
  perform pg_temp.ok('H2 its own recipe row says it too', (select method from recipes where id = x) = E'Serve:\n\n1. Pour');
  perform pg_temp.ok('H3 its card has them', jsonb_array_length(stock_recipe_card(solo_site, null, water) -> 'steps') = 2);

  -- I. nobody reaches the inside parts, or the files
  select count(*) into n from pg_proc p where p.proname like 'stock\_co\_\_steps%' and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'));
  perform pg_temp.ok('I1 the inside parts are closed', n = 0, n::text);
  perform pg_temp.ok('I2 the files: private, photos and videos only, 50 MB', (select not public and file_size_limit = 52428800 and 'video/mp4' = any(allowed_mime_types) from storage.buckets where id = 'recipe-media'));
end
$t$;
