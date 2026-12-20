-- 20270206a_OPS_supplier_order_reminders.sql (5.12.332)
--
-- Peter, 20 Dec 2026: "a tick box on a supplier record to turn off reminder emails, have it off by default".
-- The "Order by" reminder (an hour before a supplier's order by time, when nothing is ordered) was emailed
-- for every supplier with an order by time: 106 emails in 14 days, many for suppliers nobody orders from
-- that way. Now each supplier has "Email order reminders", OFF for every supplier unless it is ticked.
-- The bell in Back Office still shows the reminder; only the email is stopped.
--
--   1. stock_co_suppliers.order_reminder_email (default false, null also means off: every supplier starts off)
--   2. stock_supplier_set_order_reminders(p_supplier, p_on): the tick box's save, with the same access
--      check a supplier save uses (Purchasing; company level, or site level for a site's own supplier),
--      written to the supplier's Changes tab
--   3. stock_notify_targets: for an 'order_by' reminder whose supplier is not ticked, nobody is emailed
--      (the bell rows are kept). Built from the LIVE function text of 20 Dec 2026; the only change is v_off.
--
-- Safe to run twice. Undo: 20270206a_OPS_supplier_order_reminders_ROLLBACK.sql

-- 1. the switch
-- No "not null": stock_save_supplier makes a new supplier by copying a whole blank row (insert ... select
-- (v_new).*), so a column it does not name arrives as null and a not null column would refuse every new
-- supplier (the 20261222a fee waiver fault). Null and false both mean off: coalesce(..., false) below, and the
-- tick box shows ticked only for true.
alter table public.stock_co_suppliers add column if not exists order_reminder_email boolean default false;
comment on column public.stock_co_suppliers.order_reminder_email is
  'Email the "Order by" reminder for this supplier. Off unless ticked (20270206a).';

-- 2. the save
create or replace function public.stock_supplier_set_order_reminders(p_supplier uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid := public.stock_co__company_id('supplier', p_supplier);
  v_m stock_co_suppliers;
  v_loc uuid;
  v_section text := public.stock_co__section('purchasing', array['purchasing']);
begin
  if p_on is null then
    raise exception 'Say on or off.' using errcode = '22023';
  end if;
  if v_id is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  select * into v_m from stock_co_suppliers x where x.id = v_id;
  v_loc := public.stock_co__reached_site(array(select s.location_id from stock_co_supplier_sites s where s.supplier_id = v_id)
                                         || v_m.local_location_id);
  perform public.stock_co__guard(v_m.org_id, v_section, public.stock_co__need_of('supplier', v_id, v_loc), array[v_loc]);
  if v_m.order_reminder_email is distinct from p_on then
    update stock_co_suppliers set order_reminder_email = p_on, updated_at = now() where id = v_id;
    perform public.stock_co__log(v_m.org_id, null, 'supplier', v_id, 'order_reminder_email',
                                 to_jsonb(v_m.order_reminder_email), to_jsonb(p_on), 'save');
  end if;
  return jsonb_build_object('ok', true, 'order_reminder_email', p_on);
end
$$;
revoke all on function public.stock_supplier_set_order_reminders(uuid, boolean) from public, anon;
grant execute on function public.stock_supplier_set_order_reminders(uuid, boolean) to authenticated, service_role;

-- 3. who is emailed
CREATE OR REPLACE FUNCTION public.stock_notify_targets(p_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v stock_notify_sent;
  v_d3 jsonb;
  v_off boolean := false;
begin
  if not public.stock_co__is_service() then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  select * into v from stock_notify_sent n where n.id = p_id;
  -- 20270206a: an order by reminder is emailed only when its supplier has "Email order reminders" ticked
  if v.kind = 'order_by' then
    v_off := not coalesce((select c.order_reminder_email
                             from suppliers s join stock_co_suppliers c on c.id = s.company_ref
                            where s.id::text = coalesce(v.payload ->> 'focus', split_part(v.ref, ':', 1))
                            limit 1), false);
  end if;
  if v.id is null or v.kind is distinct from 'weekly' then
    v_d3 := public.stock_co__notify_targets_d3(p_id);
    if v_d3 is null or jsonb_typeof(v_d3 -> 'people') <> 'array' then
      return v_d3;
    end if;
    return v_d3 || jsonb_build_object('people', coalesce((
      select jsonb_agg(case when not v_off and public.stock_co__notify_email_ok(x ->> 'email') then x
                            else x || jsonb_build_object('email', null, 'email_on', false) end order by o)
        from jsonb_array_elements(v_d3 -> 'people') with ordinality as z(x, o)
       where (not v_off and public.stock_co__notify_email_ok(x ->> 'email')) or nullif(btrim(coalesce(x ->> 'mobile', '')), '') is not null), '[]'::jsonb));
  end if;
  return jsonb_build_object(
    'bell', '[]'::jsonb,
    'people', coalesce((select jsonb_agg(jsonb_build_object('user_id', p.id, 'name', coalesce(nullif(btrim(p.full_name), ''), p.email),
                                                            'email', p.addr, 'mobile', null, 'sms', false, 'email_on', true)
                                         order by p.id)
                          from (select up.id, up.full_name, up.email, coalesce(w.email, up.email) as addr
                                  from user_profiles up
                                  left join lateral (select ws.email from wf_staff ws where ws.pos_user_id = up.id
                                                      order by (ws.status = 'active') desc, ws.created_at limit 1) w on true
                                 where (v.location_id is null and up.org_id = v.org_id and (up.role = 'owner' or up.stock_control = 'all'))
                                    or (v.location_id is not null
                                        and up.id in (select ul.user_id from user_locations ul where ul.location_id = v.location_id)
                                        and not coalesce(up.org_id = v.org_id and (up.role = 'owner' or up.stock_control = 'all'), false)
                                        and (up.bo_sections is null or up.bo_sections && array['inventory', 'produce', 'purchasing']::text[]))
                                 order by up.id limit 50) p
                         where public.stock_co__notify_email_ok(p.addr)), '[]'::jsonb));
end
$function$;
revoke all on function public.stock_notify_targets(bigint) from public, anon, authenticated;
grant execute on function public.stock_notify_targets(bigint) to service_role;

-- Checks: every row should say true.
select 'switch is there, off unless ticked' as check_name,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_co_suppliers'
                and column_name = 'order_reminder_email' and column_default = 'false' and is_nullable = 'YES') as ok
union all
select 'tick box save is there', exists (select 1 from pg_proc where proname = 'stock_supplier_set_order_reminders')
union all
select 'emails check the switch', exists (select 1 from pg_proc where proname = 'stock_notify_targets' and prosrc like '%order_reminder_email%');
