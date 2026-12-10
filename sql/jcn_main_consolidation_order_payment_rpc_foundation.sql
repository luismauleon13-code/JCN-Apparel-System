-- Applied to main; historical migration. Do not re-run blindly.
-- Additive RPCs only, no existing function replacements or order writes.
-- Five new write RPCs intentionally lack service_role EXECUTE until reconciliation.
SET LOCAL lock_timeout = '5s';
CREATE FUNCTION public.jcn_cashier_order_lifecycle(p_order_id uuid, p_actor_id uuid, p_action text, p_revision integer, p_key text, p_reference text, p_notes text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  ord public.orders%rowtype;
  action_state text;
  paid_state text;
begin
  if p_action is null or p_action not in ('verify-order', 'release', 'verify-payment')
     or p_key is null or p_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    raise exception 'Invalid cashier action or request key.' using errcode = '22023';
  end if;
  perform 1 from public.admin_users
    where id = p_actor_id and status = 'active' and role in ('cashier', 'admin') for share;
  if not found then
    raise exception 'An active cashier or admin account is required.' using errcode = '42501';
  end if;
  select * into ord from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found.' using errcode = 'P0002'; end if;
  action_state := lower(trim(coalesce(ord.status, '')));
  if action_state in ('cancelled', 'canceled') then
    raise exception 'Cancelled orders cannot be processed.';
  end if;
  if p_action = 'verify-order' or (p_action = 'release' and ord.payment_method is distinct from 'COD') then
    return public.jcn_cashier_order_action(p_order_id, p_actor_id, p_action, p_revision, p_key);
  end if;
  if ord.payment_method is distinct from 'COD' then
    raise exception 'Only COD collections can be confirmed here.';
  end if;
  if p_action = 'release' and ord.cashier_release_key = p_key and ord.cashier_released_by = p_actor_id then
    return to_jsonb(ord);
  end if;
  if p_action = 'verify-payment' and ord.cod_confirmation_key = p_key and ord.cod_confirmed_by = p_actor_id then
    if ord.cod_collection_reference is distinct from trim(p_reference)
       or ord.cod_collection_notes is distinct from nullif(trim(p_notes), '') then
      raise exception 'This request key was already used for a different collection record.';
    end if;
    return to_jsonb(ord);
  end if;
  if p_revision is distinct from ord.cashier_revision then
    raise exception 'Order changed. Close and reopen Review.';
  end if;
  paid_state := lower(trim(coalesce(ord.payment_status, '')));
  if p_action = 'release' then
    if action_state not in ('preparing', 'processing', 'to ship') or ord.cashier_released_at is not null
       or paid_state not in ('pending', 'unpaid', 'paid') or ord.cashier_verified_at is null
       or ord.inventory_prepared_at is null
       or lower(trim(coalesce(ord.inventory_preparation, ''))) not in ('ready', 'ready to ship', 'prepared')
       or (case when jsonb_typeof(ord.inventory_items) = 'array'
         then jsonb_array_length(ord.inventory_items) = 0 else true end) then
      raise exception 'The COD order must be verified, prepared and eligible before release.';
    end if;
    update public.orders set cashier_released_at = statement_timestamp(),
      cashier_released_by = p_actor_id, cashier_release_key = p_key
      where id = ord.id returning * into ord;
  else
    if coalesce(length(trim(p_reference)), 0) not between 1 and 120
       or coalesce(length(trim(p_notes)), 0) > 500 then
      raise exception 'A collection reference (1 to 120 characters) is required.' using errcode = '22023';
    end if;
    if ord.cashier_released_at is null or ord.cod_confirmed_at is not null
       or paid_state not in ('pending', 'unpaid') then
      raise exception 'Only a released, unpaid COD order can record a collection.';
    end if;
    update public.orders set payment_status = 'Paid', cod_confirmed_at = statement_timestamp(),
      cod_confirmed_by = p_actor_id, cod_confirmation_key = p_key,
      cod_collection_reference = trim(p_reference), cod_collection_notes = nullif(trim(p_notes), '')
      where id = ord.id returning * into ord;
  end if;
  return to_jsonb(ord);
end $function$;
REVOKE ALL ON FUNCTION public.jcn_cashier_order_lifecycle(p_order_id uuid, p_actor_id uuid, p_action text, p_revision integer, p_key text, p_reference text, p_notes text) FROM PUBLIC, anon, authenticated, service_role;
-- Write RPC remains unavailable to application service_role pending compatibility and end-to-end tests.

CREATE FUNCTION public.jcn_due_order_expirations()
 RETURNS TABLE(order_id uuid)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  select r.order_id
  from jcn_order_private.stock_reservations r join public.orders o on o.id = r.order_id
  where r.ended_at is null and r.payment_expires_at <= statement_timestamp()
    and o.status in ('Pending Payment', 'Pending')
    and o.payment_status in ('Pending', 'Unpaid', 'Failed')
    and o.inventory_preparation = 'Queued' and o.inventory_prepared_at is null
    and o.cashier_released_at is null and o.tracking_number is null and o.aftership_tracking_id is null
    and o.paypal_order_id is null and o.paypal_capture_id is null
  order by r.payment_expires_at, r.order_id limit 50;
$function$;
REVOKE ALL ON FUNCTION public.jcn_due_order_expirations() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.jcn_due_order_expirations() TO service_role;

CREATE FUNCTION public.jcn_end_unfulfilled_order(p_order_id uuid, p_actor_id uuid, p_action text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  ord public.orders%rowtype;
  reservation jcn_order_private.stock_reservations%rowtype;
  line record;
  product_key uuid;
  updated_sizes jsonb;
  size_matches integer;
  total_qty integer;
begin
  if p_action = 'cancel' then
    perform 1 from public.customer_users where id = p_actor_id and lower(trim(status)) = 'active' for share;
  elsif p_action in ('payment-failed', 'payment-expired') then
    perform 1 from public.admin_users where id = p_actor_id and status = 'active' and role = 'admin' for share;
  else
    raise exception 'Invalid order action.' using errcode = '22023';
  end if;
  if not found then
    raise exception 'This account cannot perform the order action.' using errcode = '42501';
  end if;

  select * into ord from public.orders
    where id = p_order_id and (p_action <> 'cancel' or user_id = p_actor_id) for update;
  if not found then raise exception 'Order not found.' using errcode = 'P0002'; end if;

  select * into reservation from jcn_order_private.stock_reservations where order_id = ord.id for update;
  if reservation.end_action = p_action
     or (p_action = 'cancel' and lower(trim(ord.status)) in ('canceled', 'cancelled')) then
    return to_jsonb(ord);
  end if;
  if reservation.order_id is null then
    raise exception 'This order has no verified stock deduction. Contact JCN for reconciliation.';
  end if;
  if reservation.ended_at is not null
     or lower(trim(coalesce(ord.status, ''))) not in ('pending', 'pending payment', 'processing', 'preparing')
     or lower(trim(coalesce(ord.payment_status, ''))) not in ('', 'pending', 'unpaid', 'failed')
     or ord.inventory_preparation is distinct from 'Queued'
     or ord.inventory_prepared_at is not null or ord.cashier_released_at is not null
     or ord.tracking_number is not null or ord.aftership_tracking_id is not null
     or ord.paypal_order_id is not null or ord.paypal_capture_id is not null then
    raise exception 'Order has been processed or has a payment attempt. Contact JCN for reconciliation.';
  end if;
  if p_action <> 'cancel' and reservation.payment_expires_at is null then
    raise exception 'This order does not await advance payment.';
  end if;
  if p_action = 'payment-expired' and reservation.payment_expires_at > statement_timestamp() then
    raise exception 'The payment deadline has not passed.';
  end if;

  perform pg_catalog.set_config('jcn.stock_reason',
    'Order ' || coalesce(ord.order_number, ord.id::text) || ' ' || p_action, true);
  perform pg_catalog.set_config('jcn.stock_actor', p_actor_id::text, true);

  -- Match checkout's product lock order. Any missing product/size rolls back the entire release.
  for product_key in
    select distinct (item->>'product_id')::uuid from jsonb_array_elements(reservation.items) item order by 1
  loop
    select sizes into updated_sizes from public.products where id = product_key for update;
    if not found or updated_sizes is null then
      raise exception 'Reserved product no longer exists. Reconcile inventory first.';
    end if;
    if jsonb_typeof(updated_sizes) = 'string' then
      updated_sizes := (updated_sizes #>> '{}')::jsonb;
    end if;
    if jsonb_typeof(updated_sizes) <> 'array' then
      raise exception 'Reserved product size data is invalid. Reconcile inventory first.';
    end if;
    for line in select item->>'size' as size, (item->>'quantity')::integer as quantity
      from jsonb_array_elements(reservation.items) item where (item->>'product_id')::uuid = product_key
    loop
      select count(*) into size_matches from jsonb_array_elements(updated_sizes) size
        where size->>'size' = line.size and size->>'qty' ~ '^[0-9]+$';
      if size_matches <> 1 or (select count(*) from jsonb_array_elements(updated_sizes) size
          where size->>'size' = line.size) <> 1 then
        raise exception 'Reserved product size is missing or invalid. Reconcile inventory first.';
      end if;
      select jsonb_agg(case when s->>'size' = line.size
        then jsonb_set(s, '{qty}', to_jsonb((s->>'qty')::integer + line.quantity))
        else s end order by position)
      into updated_sizes from jsonb_array_elements(updated_sizes) with ordinality x(s, position);
    end loop;
    select sum((s->>'qty')::integer)::integer into total_qty from jsonb_array_elements(updated_sizes) s;
    perform public.jcn_variant_apply_restock_v1(
      product_key,
      (select jsonb_agg(item)
       from jsonb_array_elements(reservation.items) item
       where (item->>'product_id')::uuid=product_key),
      updated_sizes,
      total_qty
    );
    update public.products set sizes = updated_sizes, quantity = total_qty where id = product_key;
  end loop;

  update jcn_order_private.stock_reservations set ended_at = statement_timestamp(), end_action = p_action
    where order_id = ord.id;
  update public.orders set status = 'Cancelled', payment_status = case p_action
    when 'payment-failed' then 'Failed' when 'payment-expired' then 'Expired' else ord.payment_status end
    where id = ord.id returning * into ord;
  return to_jsonb(ord);
end $function$;
REVOKE ALL ON FUNCTION public.jcn_end_unfulfilled_order(p_order_id uuid, p_actor_id uuid, p_action text) FROM PUBLIC, anon, authenticated, service_role;
-- Write RPC remains unavailable to application service_role pending compatibility and end-to-end tests.

CREATE FUNCTION public.jcn_order_checkout(p_customer_id uuid, p_request_id uuid, p_fingerprint text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  saved jsonb;
  prior jcn_order_private.stock_reservations%rowtype;
  reserved_items jsonb;
  new_order_id uuid;
begin
  if p_customer_id is null or p_request_id is null
     or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid checkout identity or request key.' using errcode = '22023';
  end if;
  perform 1 from public.customer_users where id = p_customer_id and lower(trim(status)) = 'active' for share;
  if not found then
    raise exception 'An active customer account is required.' using errcode = '42501';
  end if;

  if p_payload is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('jcn:checkout:' || p_customer_id::text || ':' || p_request_id::text, 0)
    );
  end if;
  select * into prior from jcn_order_private.stock_reservations
    where customer_id = p_customer_id and request_id = p_request_id;
  if found then
    if prior.fingerprint <> p_fingerprint then
      raise exception 'This checkout request key was already used for a different order.';
    end if;
    return (select to_jsonb(o) from public.orders o where o.id = prior.order_id);
  end if;
  if p_payload is null then return null; end if;
  if p_payload->>'user_id' is distinct from p_customer_id::text then
    raise exception 'Checkout customer does not match the session.' using errcode = '42501';
  end if;

  -- The existing routine locks products in UUID order and debits stock inside this transaction.
  saved := public.jcn_inventory_create_order(p_payload);
  new_order_id := (saved->>'id')::uuid;
  select jsonb_agg(jsonb_strip_nulls(to_jsonb(r)) order by r.product_id,r.size,r.color)
  into reserved_items
  from (
    select (line->>'product_id')::uuid as product_id,
      line->>'size' as size,
      case when line->>'jcn_stock_mode'='variant'
           then lower(line->>'color') end as color,
      case when line->>'jcn_stock_mode'='variant'
           then 'variant' end as jcn_stock_mode,
      sum((line->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(saved->'inventory_items') line
    group by 1,2,3,4
  ) r;
  insert into jcn_order_private.stock_reservations
    (order_id, customer_id, request_id, fingerprint, items, payment_expires_at)
  values (new_order_id, p_customer_id, p_request_id, p_fingerprint, reserved_items,
    case when saved->>'payment_method' <> 'COD' then statement_timestamp() + interval '30 minutes' end);
  update public.orders set checkout_request_id = p_request_id, stock_reserved_at = statement_timestamp()
    where id = new_order_id
    returning to_jsonb(orders) into saved;
  return saved;
end $function$;
REVOKE ALL ON FUNCTION public.jcn_order_checkout(p_customer_id uuid, p_request_id uuid, p_fingerprint text, p_payload jsonb) FROM PUBLIC, anon, authenticated, service_role;
-- Write RPC remains unavailable to application service_role pending compatibility and end-to-end tests.

CREATE FUNCTION public.jcn_paypal_attempt(p_order_id uuid, p_customer_id uuid, p_environment text, p_action text, p_paypal_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  ord public.orders%rowtype;
  amount_minor numeric;
begin
  if p_environment is null or p_environment not in ('sandbox', 'live')
     or p_action is null or p_action not in ('prepare', 'bind', 'claim')
     or (p_action <> 'prepare' and (p_paypal_id is null or p_paypal_id !~ '^[A-Za-z0-9_-]{1,64}$')) then
    raise exception 'Invalid payment request.' using errcode = '22023';
  end if;
  perform 1 from public.customer_users
    where id = p_customer_id and lower(trim(status)) = 'active' for share;
  if not found then raise exception 'An active customer is required.' using errcode = '42501'; end if;

  select * into ord from public.orders where id = p_order_id and user_id = p_customer_id for update;
  if not found then raise exception 'Order not found.' using errcode = 'P0002'; end if;
  amount_minor := ord.total_amount * 100;
  if ord.payment_method is distinct from 'PayPal' or ord.stock_reserved_at is null
     or amount_minor is null or amount_minor not between 1 and 9007199254740991
     or amount_minor <> trunc(amount_minor)
     or (ord.paypal_environment is null and (ord.paypal_order_id is not null or ord.paypal_capture_id is not null))
     or (ord.paypal_environment is not null and
       (ord.paypal_environment <> p_environment or ord.paypal_amount_minor is distinct from amount_minor)) then
    raise exception 'This order requires payment reconciliation.';
  end if;
  if p_action = 'claim' and ord.paypal_order_id = p_paypal_id and ord.paypal_capture_started_at is not null then
    return to_jsonb(ord) || jsonb_build_object('capture_claimed', false);
  end if;
  if ord.status not in ('Pending Payment', 'Pending') or ord.status is null
     or ord.payment_status not in ('Unpaid', 'Pending') or ord.payment_status is null
     or ord.paypal_capture_id is not null then
    raise exception 'This order is not open for payment.';
  end if;
  if not exists (select 1 from jcn_order_private.stock_reservations r
      where r.order_id = ord.id and r.ended_at is null and r.payment_expires_at > clock_timestamp()) then
    raise exception 'The checkout payment deadline has passed.' using errcode = 'P0408';
  end if;
  if p_action = 'prepare' then
    if ord.paypal_environment is null then
      update public.orders set paypal_environment = p_environment,
        paypal_amount_minor = amount_minor::bigint, paypal_started_at = statement_timestamp()
        where id = ord.id returning * into ord;
    end if;
  elsif p_action = 'bind' then
    if ord.paypal_environment is null or
       (ord.paypal_order_id is not null and ord.paypal_order_id <> p_paypal_id) then
      raise exception 'The PayPal order does not match the saved payment attempt.';
    end if;
    if ord.paypal_order_id is null then
      update public.orders set paypal_order_id = p_paypal_id
        where id = ord.id returning * into ord;
    end if;
  else
    if ord.paypal_environment is null or ord.paypal_order_id is distinct from p_paypal_id then
      raise exception 'The PayPal order does not match the saved payment attempt.';
    end if;
    update public.orders set paypal_capture_started_at = statement_timestamp()
      where id = ord.id returning * into ord;
    return to_jsonb(ord) || jsonb_build_object('capture_claimed', true);
  end if;
  return to_jsonb(ord);
end $function$;
REVOKE ALL ON FUNCTION public.jcn_paypal_attempt(p_order_id uuid, p_customer_id uuid, p_environment text, p_action text, p_paypal_id text) FROM PUBLIC, anon, authenticated, service_role;
-- Write RPC remains unavailable to application service_role pending compatibility and end-to-end tests.

CREATE FUNCTION public.jcn_paypal_settle_capture(p_order_id uuid, p_actor_id uuid, p_as_admin boolean, p_environment text, p_paypal_id text, p_capture_id text, p_amount_minor bigint, p_currency text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  ord public.orders%rowtype;
begin
  if p_as_admin is null or p_environment is null or p_environment not in ('sandbox', 'live')
     or p_paypal_id is null or p_paypal_id !~ '^[A-Za-z0-9_-]{1,64}$'
     or p_capture_id is null or p_capture_id !~ '^[A-Za-z0-9_-]{1,64}$'
     or p_amount_minor is null or p_amount_minor <= 0 or p_currency is distinct from 'PHP' then
    raise exception 'Invalid verified capture.' using errcode = '22023';
  end if;
  if p_as_admin then
    perform 1 from public.admin_users where id = p_actor_id and role = 'admin' and status = 'active' for share;
  else
    perform 1 from public.customer_users where id = p_actor_id and lower(trim(status)) = 'active' for share;
  end if;
  if not found then raise exception 'This account cannot reconcile payments.' using errcode = '42501'; end if;

  select * into ord from public.orders where id = p_order_id and (p_as_admin or user_id = p_actor_id) for update;
  if not found then raise exception 'Order not found.' using errcode = 'P0002'; end if;
  if ord.payment_method is distinct from 'PayPal' or ord.stock_reserved_at is null
     or ord.paypal_environment is distinct from p_environment or ord.paypal_order_id is distinct from p_paypal_id
     or ord.paypal_amount_minor is distinct from p_amount_minor
     or ord.total_amount * 100 is distinct from p_amount_minor then
    raise exception 'The verified capture does not match the saved payment attempt.';
  end if;
  if ord.payment_status = 'Paid' and ord.paypal_capture_id = p_capture_id and ord.paypal_verified_at is not null then
    return to_jsonb(ord);
  end if;
  if ord.status not in ('Pending Payment', 'Pending') or ord.status is null
     or ord.payment_status not in ('Unpaid', 'Pending') or ord.payment_status is null
     or ord.paypal_capture_id is not null
     or not exists (select 1 from jcn_order_private.stock_reservations r
       where r.order_id = ord.id and r.ended_at is null) then
    raise exception 'This order cannot accept a capture. Reconcile it manually.';
  end if;

  update public.orders set paypal_capture_id = p_capture_id,
    payment_status = 'Paid', status = 'Processing',
    paypal_verified_at = statement_timestamp(), paypal_verified_by = p_actor_id,
    paypal_verified_via = case when p_as_admin then 'admin' else 'customer' end
    where id = ord.id returning * into ord;
  return to_jsonb(ord);
end $function$;
REVOKE ALL ON FUNCTION public.jcn_paypal_settle_capture(p_order_id uuid, p_actor_id uuid, p_as_admin boolean, p_environment text, p_paypal_id text, p_capture_id text, p_amount_minor bigint, p_currency text) FROM PUBLIC, anon, authenticated, service_role;
-- Write RPC remains unavailable to application service_role pending compatibility and end-to-end tests.
