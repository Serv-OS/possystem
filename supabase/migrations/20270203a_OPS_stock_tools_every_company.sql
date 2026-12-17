-- 20270203a_OPS_stock_tools_every_company.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. One new function, seven changed, one table      #
-- #  check widened. No row changes. Safe to run twice and during service.     #
-- ############################################################################
--
-- WHY: Peter, 16 Dec 2026: every function for every company, one site or many. Five parts of the
-- database still asked "does this company have 2 or more sites?" before they did their job, so a one
-- site company went without:
--   stock_post_invoice       the credit request for a line over the agreed price, and the rest of the
--                            price and match work after an invoice is posted
--   stock_co__po_send_block  the approval limit on an order
--   stock_needs_attention    the alerts (orders waiting, missed order by time, late deliveries, counts due)
--   stock_co__notify_due_d3  the reminders (order by, count due, delivery overdue)
--   stock_co__weekly_stage   the weekly stock email
--
-- WHAT THIS FILE DOES
--   stock_co__tools(org)     new: true for a company with an open site. Called only inside the database.
--   the five functions       ask stock_co__tools where they asked stock_co__multi. Nothing else in them
--                            changes. Owner, SECURITY DEFINER, search_path and grants are kept.
--   stock_co__inbox_place_auto  an invoice sent in by a company with one open site goes to that site (it
--                            waited for somebody to say which site)
--   stock_co__po_submit_core for every company: an order that waited for approval and is now inside the
--                            limit goes, and its waiting mark goes with it (the email went out and the
--                            order could not be marked sent)
-- A company with 2 or more sites gets the same answer as before from the other five.
-- WHO MAY CHANGE WHAT is not touched: stock_co__guard still applies the Stock control levels only to a
-- company with 2 or more sites. The central kitchen still needs 2 sites (stock_set_site_kind).
-- UNDO: 20270203a_OPS_stock_tools_every_company_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

create or replace function public.stock_co__tools(p_org uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select p_org is not null
     and (public.stock_co__multi(p_org)
          or exists (select 1 from locations l where l.org_id = p_org and coalesce(l.status, 'active') = 'active'));
$function$;
revoke all on function public.stock_co__tools(uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  v_f text;
  v_def text;
  v_n integer;
begin
  foreach v_f in array array[
    'public.stock_co__notify_due_d3()',
    'public.stock_co__po_send_block(uuid)',
    'public.stock_co__weekly_stage()',
    'public.stock_needs_attention(uuid,uuid[])',
    'public.stock_post_invoice(uuid,jsonb,jsonb,jsonb,uuid)']
  loop
    if to_regprocedure(v_f) is null then
      raise exception 'The function % is not on this database. Nothing was changed.', v_f;
    end if;
    v_def := pg_get_functiondef(v_f::regprocedure);
    v_n := (length(v_def) - length(replace(v_def, 'public.stock_co__multi(', ''))) / length('public.stock_co__multi(');
    if v_n = 0 and position('public.stock_co__tools(' in v_def) > 0 then
      continue;  -- already done
    end if;
    if v_n <> 1 then
      raise exception 'The function % is not the one this file was written for (% places, 1 expected). Nothing was changed.', v_f, v_n;
    end if;
    execute replace(v_def, 'public.stock_co__multi(', 'public.stock_co__tools(');
  end loop;
end
$patch$;

-- how a file was placed: the only site a company has
alter table public.stock_invoice_inbox drop constraint if exists stock_invoice_inbox_placed_how_check;
alter table public.stock_invoice_inbox add constraint stock_invoice_inbox_placed_how_check
  check (placed_how is null or placed_how in ('account_number', 'address', 'by_hand', 'only_site'));

do $two$
declare
  v_def text;
  v_n integer;
begin
  v_def := pg_get_functiondef('public.stock_co__inbox_place_auto(uuid)'::regprocedure);
  if position($q$v_how := 'only_site';$q$ in v_def) = 0 then
    v_n := (length(v_def) - length(replace(v_def, $q$  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$, ''))) / length($q$  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$);
    if v_n <> 1 then
      raise exception 'The function public.stock_co__inbox_place_auto(uuid) is not the one this file was written for (% places, 1 expected). Nothing was changed.', v_n;
    end if;
    execute replace(v_def, $q$  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$, $q$  -- 20270203a: a company with one open site has only one place it can go
  if v_how is null then
    select count(*), min(l.id::text)::uuid into v_n, v_loc
      from locations l where l.org_id = v.org_id and coalesce(l.status, 'active') = 'active';
    if v_n = 1 then
      v_how := 'only_site';
    end if;
  end if;
  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$);
  end if;
  v_def := pg_get_functiondef('public.stock_co__po_submit_core(uuid,uuid,text,boolean)'::regprocedure);
  if position($q$its waiting mark goes$q$ in v_def) = 0 then
    v_n := (length(v_def) - length(replace(v_def, $q$  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po);
$q$, ''))) / length($q$  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po);
$q$);
    if v_n <> 1 then
      raise exception 'The function public.stock_co__po_submit_core(uuid,uuid,text,boolean) is not the one this file was written for (% places, 1 expected). Nothing was changed.', v_n;
    end if;
    execute replace(v_def, $q$  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po);
$q$, $q$  -- 20270203a: an order that waited and is now inside the limit needs nobody: its waiting mark goes, or the
  -- email would go out and the order could never be marked sent
  delete from stock_po_approvals a where a.po_id = p_po and a.status in ('waiting', 'sent_back');
  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po);
$q$);
  end if;
end
$two$;

select count(*) = 5
       and position('only_site' in pg_get_functiondef('public.stock_co__inbox_place_auto(uuid)'::regprocedure)) > 0
       and position('its waiting mark goes' in pg_get_functiondef('public.stock_co__po_submit_core(uuid,uuid,text,boolean)'::regprocedure)) > 0
       as one_site_tools_ready
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('stock_post_invoice', 'stock_co__po_send_block', 'stock_needs_attention', 'stock_co__notify_due_d3', 'stock_co__weekly_stage')
   and p.prosrc like '%public.stock_co__tools(%' and p.prosrc not like '%public.stock_co__multi(%';
