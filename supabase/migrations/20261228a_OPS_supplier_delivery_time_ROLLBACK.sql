-- ROLLBACK of 20261228a: the two functions back to before (the column is left: it holds typed words).
do $patch$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure);
  execute replace(v_def, '"fee_waived_over_min":"bool","delivery_time":"text"}', '"fee_waived_over_min":"bool"}');
  v_def := pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure);
  execute replace(replace(v_def, 'min_order_value, delivery_fee, fee_waived_over_min, delivery_time, row_version, updated_at)', 'min_order_value, delivery_fee, row_version, updated_at)'),
                  'v_new.min_order_value, v_new.delivery_fee, v_new.fee_waived_over_min, v_new.delivery_time,', 'v_new.min_order_value, v_new.delivery_fee,');
end
$patch$;
