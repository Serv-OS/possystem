-- seed.sql: the worked example on the rig's Location 2 (c3ebfa7f), saved through the real company saves as
-- the test company's owner (run.sh runs it with the owner's claims and the authenticated role).
--   Lasagne (RY Lasagne), a dish linked to the POS item m-ry-lasagne, Yield 4 portions:
--     Pasta sheets 1 kg, Bolognese 2 l, Mozzarella 500 g, Takeaway box 4 each (takeaway only)
--   Bolognese (RY Bolognese batch), a batch of 10 l made here: Beef mince 3 kg, Chopped tomatoes 5 kg
--   Lasagne one (RY Lasagne one), the same four lines with Yield 1, linked to m-ry-lasagne1: the proof
--     that a Yield 1 recipe takes and costs exactly what it did
-- Prices are set by run.sh afterwards (pasta 4.00 a kg, mozzarella 12.00 a kg, box 0.25, beef 9.00 a kg,
-- tomatoes 2.00 a kg): the plate eaten in is (4.00 + 7.40 + 6.00) / 4 = 4.35.
do $seed$
declare
  v_site constant uuid := 'c3ebfa7f-61b3-4fbc-a192-e7e3949f370e';
  v_sites jsonb := '[{"location_id":"c3ebfa7f-61b3-4fbc-a192-e7e3949f370e","on":true}]';
  v_pasta uuid; v_mozz uuid; v_box uuid; v_beef uuid; v_tom uuid; v_bolo uuid; v_batch uuid; v_dish uuid; v_one uuid;
  v_lines jsonb;
  j jsonb;
begin
  v_pasta := (public.stock_save_item('{"name":"RY Pasta sheets","base_unit":"g","type":"food"}', v_sites) ->> 'id')::uuid;
  v_mozz  := (public.stock_save_item('{"name":"RY Mozzarella","base_unit":"g","type":"food"}', v_sites) ->> 'id')::uuid;
  v_box   := (public.stock_save_item('{"name":"RY Takeaway box","base_unit":"each","type":"other"}', v_sites) ->> 'id')::uuid;
  v_beef  := (public.stock_save_item('{"name":"RY Beef mince","base_unit":"g","type":"food"}', v_sites) ->> 'id')::uuid;
  v_tom   := (public.stock_save_item('{"name":"RY Chopped tomatoes","base_unit":"g","type":"food"}', v_sites) ->> 'id')::uuid;
  v_bolo  := (public.stock_save_item('{"name":"RY Bolognese","base_unit":"ml","type":"food"}', v_sites) ->> 'id')::uuid;
  if v_pasta is null or v_mozz is null or v_box is null or v_beef is null or v_tom is null or v_bolo is null then
    raise exception 'seed: an item was not made';
  end if;
  j := public.stock_save_recipe(jsonb_build_object('name', 'RY Bolognese batch', 'recipe_type', 'BATCH', 'output_item_id', v_bolo,
         'yield_qty', 10, 'yield_unit', 'l', 'wastage_pct', 0, 'sites', v_sites),
       jsonb_build_array(jsonb_build_object('component_item_id', v_beef, 'qty', 3, 'unit', 'kg', 'sort_order', 0),
                         jsonb_build_object('component_item_id', v_tom, 'qty', 5, 'unit', 'kg', 'sort_order', 1)));
  v_batch := (j ->> 'id')::uuid;
  perform public.stock_batch_set_how(v_batch, v_site, 'batches', (select row_version from stock_co_recipes where id = v_batch));
  v_lines := jsonb_build_array(
    jsonb_build_object('component_item_id', v_pasta, 'qty', 1, 'unit', 'kg', 'sort_order', 0),
    jsonb_build_object('component_item_id', v_bolo, 'qty', 2, 'unit', 'l', 'sort_order', 1),
    jsonb_build_object('component_item_id', v_mozz, 'qty', 500, 'unit', 'g', 'sort_order', 2),
    jsonb_build_object('component_item_id', v_box, 'qty', 4, 'unit', 'each', 'order_types', jsonb_build_array('takeaway'), 'sort_order', 3));
  j := public.stock_save_recipe(jsonb_build_object('name', 'RY Lasagne', 'recipe_type', 'MENU', 'yield_qty', 4, 'yield_unit', 'each', 'wastage_pct', 0,
         'sites', jsonb_build_array(jsonb_build_object('location_id', v_site, 'on', true, 'menu_item_id', 'm-ry-lasagne'))), v_lines);
  v_dish := (j ->> 'id')::uuid;
  j := public.stock_save_recipe(jsonb_build_object('name', 'RY Lasagne one', 'recipe_type', 'MENU', 'yield_qty', 1, 'yield_unit', 'each', 'wastage_pct', 0,
         'sites', jsonb_build_array(jsonb_build_object('location_id', v_site, 'on', true, 'menu_item_id', 'm-ry-lasagne1'))), v_lines);
  v_one := (j ->> 'id')::uuid;
  if v_batch is null or v_dish is null or v_one is null then
    raise exception 'seed: a recipe was not made';
  end if;
end
$seed$;
