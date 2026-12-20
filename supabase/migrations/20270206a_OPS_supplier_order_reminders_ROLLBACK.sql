-- 20270206a_OPS_supplier_order_reminders_ROLLBACK.sql
-- Undo 20270206a: every "Order by" reminder is emailed again, the tick box save goes, the switch goes.
-- stock_notify_targets goes back to its live text of 20 Dec 2026.

CREATE OR REPLACE FUNCTION public.stock_notify_targets(p_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v stock_notify_sent;
  v_d3 jsonb;
begin
  if not public.stock_co__is_service() then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  select * into v from stock_notify_sent n where n.id = p_id;
  if v.id is null or v.kind is distinct from 'weekly' then
    v_d3 := public.stock_co__notify_targets_d3(p_id);
    if v_d3 is null or jsonb_typeof(v_d3 -> 'people') <> 'array' then
      return v_d3;
    end if;
    return v_d3 || jsonb_build_object('people', coalesce((
      select jsonb_agg(case when public.stock_co__notify_email_ok(x ->> 'email') then x
                            else x || jsonb_build_object('email', null, 'email_on', false) end order by o)
        from jsonb_array_elements(v_d3 -> 'people') with ordinality as z(x, o)
       where public.stock_co__notify_email_ok(x ->> 'email') or nullif(btrim(coalesce(x ->> 'mobile', '')), '') is not null), '[]'::jsonb));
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

drop function if exists public.stock_supplier_set_order_reminders(uuid, boolean);
alter table public.stock_co_suppliers drop column if exists order_reminder_email;
