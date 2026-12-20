-- Isolated PostgreSQL only. The outer harness must create a synthetic MAIN-shaped fixture.
BEGIN;
SET LOCAL plpgsql.check_asserts = on;
DO $$ BEGIN
 IF current_user <> 'jcn_local_test' OR inet_server_addr() <> '127.0.0.1'::inet
    OR current_database()<>'postgres' THEN RAISE EXCEPTION 'Use disposable localhost only'; END IF;
END $$;
INSERT INTO admin_users(id,status,role) VALUES
 ('10000000-0000-4000-8000-000000000001','active','inventory_staff'),
 ('10000000-0000-4000-8000-000000000002','active','admin'),
 ('10000000-0000-4000-8000-000000000003','active','cashier');
DO $$
DECLARE
 actor uuid:='10000000-0000-4000-8000-000000000001'; adm uuid:='10000000-0000-4000-8000-000000000002';
 k uuid; prior jsonb; response jsonb; cells jsonb; original_sizes jsonb; restore jsonb; after_sizes jsonb;
 buyer uuid:=gen_random_uuid(); oid uuid; request_key uuid; reserved jsonb; ordered jsonb; n int;
 draft_id uuid; d jsonb; new_product jsonb:='{"title":"Synthetic Tee","price":100,"category":"T-Shirt","colors":["Gold","Black"],"sizes":[{"size":"S","length":"23"},{"size":"M"}]}';
BEGIN
 ASSERT NOT has_function_privilege('authenticated','public.jcn_variant_matrix_v2(text,uuid,uuid,jsonb)','execute');
 ASSERT NOT has_function_privilege('anon','public.jcn_variant_matrix_v2(text,uuid,uuid,jsonb)','execute');
 ASSERT has_function_privilege('service_role','public.jcn_variant_matrix_v2(text,uuid,uuid,jsonb)','execute');
 ASSERT NOT has_function_privilege('service_role','jcn_order_private.approve_variant_v2(uuid,bigint,jsonb,jsonb,text)','execute');
 ASSERT NOT has_table_privilege('service_role','jcn_order_private.variant_approval_v2','insert');
 BEGIN
  PERFORM public.jcn_variant_matrix_v2('ready','10000000-0000-4000-8000-000000000003',null,'{}');
  RAISE EXCEPTION 'Cashier unexpectedly accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 cells:='[{"size":"S","color":"Gold","quantity":3},{"size":"S","color":"Black","quantity":9},{"size":"M","color":"Gold","quantity":8},{"size":"M","color":"Black","quantity":0}]';
 BEGIN
  PERFORM public.jcn_variant_matrix_v2('create',actor,null,jsonb_build_object('product',new_product,'rows',cells-3));
  RAISE EXCEPTION 'Missing combination accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 ASSERT NOT EXISTS(SELECT 1 FROM public.products);
 response:=public.jcn_variant_matrix_v2('create',actor,null,jsonb_build_object('product',new_product,'rows',cells));
 k:=(response#>>'{product,id}')::uuid;
 ASSERT response->>'mode'='variant' AND response#>>'{product,quantity}'='20';
 prior:=public.jcn_variant_matrix_v2('read',adm,k,'{}');
 ASSERT prior=public.jcn_variant_matrix_v2('read',actor,k,'{}');
 ASSERT prior->'rows' @> cells AND prior#>>'{snapshot,sizes,0,qty}'='12';
 cells:=cells||'[{"size":"S","color":"Red","quantity":1},{"size":"M","color":"Red","quantity":0},{"size":"L","color":"Red","quantity":0},{"size":"L","color":"Black","quantity":0},{"size":"L","color":"Gold","quantity":2}]'::jsonb;
 new_product:=new_product||'{"colors":["Gold","Black","Red"],"sizes":[{"size":"S","length":"23"},{"size":"M"},{"size":"L"}]}'::jsonb;
 response:=public.jcn_variant_matrix_v2('edit',adm,k,prior||jsonb_build_object('product',new_product,'rows',cells));
 ASSERT response#>>'{product,quantity}'='23' AND response#>>'{product,sizes,0,length}'='23';
 BEGIN
  PERFORM public.jcn_variant_matrix_v2('edit',actor,k,prior||jsonb_build_object('product',new_product,'rows',cells));
  RAISE EXCEPTION 'Stale edit accepted';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 PERFORM public.jcn_variant_adjust_v1(k,actor,'S','Red','add',2,2,1,'counted');
 prior:=public.jcn_variant_matrix_v2('read',adm,k,'{}');
 ASSERT prior#>>'{snapshot,quantity}'='25' AND prior->'rows' @> '[{"size":"S","color":"Red","quantity":3}]';
 ASSERT EXISTS(SELECT 1 FROM public.jcn_variant_stock_history WHERE product_id=k AND size='S' AND color='Red' AND quantity_after=3);
 original_sizes:=prior#>'{snapshot,sizes}';
 BEGIN
  PERFORM public.jcn_variant_apply_checkout_v1(k,'[{"size":"S","color":"Gold","quantity":2},{"size":"S","color":"Gold","quantity":2},{"size":"S","color":"Black","quantity":6}]',jsonb_set(original_sizes,'{0,qty}','5'),15);
  RAISE EXCEPTION 'Oversold one color';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 ASSERT prior=public.jcn_variant_matrix_v2('read',adm,k,'{}');
 after_sizes:=jsonb_set(original_sizes,'{0,qty}','5');
 ASSERT public.jcn_variant_apply_checkout_v1(k,'[{"size":"S","color":"Gold","quantity":2},{"size":"S","color":"Black","quantity":8}]',after_sizes,15);
 UPDATE public.products SET quantity=15,sizes=after_sizes WHERE id=k;
 ASSERT (public.jcn_variant_matrix_v2('read',actor,k,'{}')->'rows') @> '[{"size":"S","color":"Gold","quantity":1},{"size":"S","color":"Black","quantity":1},{"size":"M","color":"Gold","quantity":8}]';
 restore:='[{"size":"S","color":"gold","quantity":2,"jcn_stock_mode":"variant"},{"size":"S","color":"black","quantity":8,"jcn_stock_mode":"variant"}]';
 ASSERT public.jcn_variant_apply_restock_v1(k,restore,original_sizes,25);
 UPDATE public.products SET quantity=25,sizes=original_sizes WHERE id=k;
 ASSERT public.jcn_variant_matrix_v2('read',actor,k,'{}')->'rows'=prior->'rows';
 -- Exercise the installed manual cancellation routines, including their replay checks.
 INSERT INTO public.customer_users VALUES(buyer,'active');
 FOR scenario IN 1..3 LOOP
   oid:=gen_random_uuid(); request_key:=gen_random_uuid();
   n:=CASE WHEN scenario=3 THEN 10 ELSE 2 END;
   SELECT jsonb_agg(r||jsonb_build_object('product_id',k)) INTO reserved
   FROM jsonb_array_elements(restore) r WHERE scenario=3 OR r->>'color'='gold';
   SELECT jsonb_agg(r||jsonb_build_object('price',100)||CASE WHEN scenario=1 THEN '{}'::jsonb ELSE
    jsonb_build_object('source','studio-v2','is_customized',true,'approved_design_id',request_key,
      'custom_design_request_id',request_key,'approved_design_version',1) END) INTO ordered
   FROM jsonb_array_elements(reserved) r;
   response:=public.jcn_inventory_create_order(jsonb_build_object('items',ordered,'user_id',buyer,
     'shipping_address','Synthetic address','payment_method','PayPal','total_amount',100*n,'subtotal',100*n,
     'delivery_fee',0,'total_weight_grams',220*n));
   oid:=(response->>'id')::uuid;
   ASSERT (SELECT quantity FROM public.products WHERE id=k)=25-n;
   ASSERT NOT EXISTS(SELECT 1 FROM jsonb_array_elements(response->'inventory_items') x
      WHERE x->>'jcn_stock_mode' IS DISTINCT FROM 'variant');
   UPDATE public.orders SET checkout_request_id=request_key,stock_reserved_at=now(),inventory_preparation='Queued'
     WHERE id=oid;
   INSERT INTO jcn_order_private.stock_reservations(order_id,customer_id,request_id,fingerprint,items,payment_expires_at)
     VALUES(oid,buyer,request_key,CASE WHEN scenario=1 THEN jcn_order_private.regular_paypal_fingerprint_v1(buyer,request_key)
       ELSE 'studio-v2:'||request_key::text||':1' END,reserved,now()+interval '1 hour');
   IF scenario=3 THEN
     INSERT INTO jcn_order_private.bulk_payment_plans(order_id,custom_quantity,environment,subtotal_minor,shipping_minor,total_minor)
       VALUES(oid,n,'live',10000*n,0,10000*n);
   ELSE
     UPDATE public.orders SET paypal_pricing_policy=CASE WHEN scenario=1 THEN 'regular-paypal-one-peso-v1'
       ELSE 'studio-v2-paypal-one-peso-v1' END,paypal_order_id='FIXTURE',paypal_discount_minor=10000*n-100,
       paypal_payable_minor=100,paypal_started_at=now(),paypal_environment='live',paypal_amount_minor=100 WHERE id=oid;
   END IF;
   FOR repeat_count IN 1..2 LOOP
     CASE scenario
       WHEN 1 THEN PERFORM public.jcn_regular_paypal_cancel_verified_v1(oid,buyer,'cancel','FIXTURE');
       WHEN 2 THEN PERFORM public.jcn_studio_v2_paypal_cancel_verified_v1(oid,buyer,'cancel','FIXTURE');
       WHEN 3 THEN PERFORM jcn_order_private.bulk_cancel_unattempted_v1(oid,buyer,'cancel');
     END CASE;
     ASSERT (SELECT status FROM public.orders WHERE id=oid)='Cancelled';
     ASSERT (SELECT end_action FROM jcn_order_private.stock_reservations WHERE order_id=oid)='cancel';
     ASSERT public.jcn_variant_matrix_v2('read',actor,k,'{}')->'rows'=prior->'rows';
     ASSERT (SELECT quantity FROM public.products WHERE id=k)=25;
   END LOOP;
 END LOOP;
 INSERT INTO public.products(title,quantity,sizes,colors) VALUES('Legacy',2,'[{"size":"S","qty":2}]',ARRAY['Black']) RETURNING id INTO draft_id;
 d:=public.jcn_variant_matrix_v2('read',actor,draft_id,'{}');
 PERFORM public.jcn_variant_matrix_v2('edit',actor,draft_id,d||'{"rows":[{"size":"S","color":"Black","quantity":2}],"product":{"sizes":[{"size":"S"}],"colors":["Black"]}}');
 d:=public.jcn_variant_matrix_v2('read',actor,draft_id,'{}');
 ASSERT d->>'mode'='legacy';
 BEGIN
   UPDATE public.jcn_product_variant_config SET inventory_mode='variant' WHERE product_id=draft_id;
   RAISE EXCEPTION 'Unapproved mode flip';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 INSERT INTO jcn_order_private.stock_reservations(items) VALUES(jsonb_build_array(jsonb_build_object('product_id',draft_id)));
 BEGIN
   PERFORM jcn_order_private.approve_variant_v2(draft_id,1,d->'snapshot',d->'rows','fixture');
   RAISE EXCEPTION 'Approved with unended order';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 UPDATE jcn_order_private.stock_reservations SET ended_at=now();
 UPDATE public.products SET quantity=1,sizes='[{"size":"S","qty":1}]' WHERE id=draft_id;
 ASSERT (public.jcn_variant_matrix_v2('read',adm,draft_id,'{}')->>'stale')::boolean;
 BEGIN
   PERFORM jcn_order_private.approve_variant_v2(draft_id,1,d->'snapshot',d->'rows','fixture');
   RAISE EXCEPTION 'Approved stale draft';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 d:=public.jcn_variant_matrix_v2('read',actor,draft_id,'{}');
 BEGIN
   PERFORM public.jcn_variant_matrix_v2('edit',actor,draft_id,d||'{"rows":[{"size":"S","color":"Black","quantity":1}],"product":{"sizes":[{"size":"S"}],"colors":["Black"]}}');
   RAISE EXCEPTION 'Stale draft overwritten';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 PERFORM public.jcn_variant_matrix_v2('edit',actor,draft_id,d||jsonb_build_object('previousRows',d->'rows')||
   '{"recount":true,"reason":"Test recount","rows":[{"size":"S","color":"Black","quantity":1}],"product":{"sizes":[{"size":"S"}],"colors":["Black"]}}');
 ASSERT (SELECT previous_rows FROM jcn_order_private.variant_recount_v2 WHERE product_id=draft_id)=d->'rows';
 d:=public.jcn_variant_matrix_v2('read',actor,draft_id,'{}');
 ASSERT d->>'mode'='legacy' AND d#>>'{rows,0,quantity}'='1';
 PERFORM jcn_order_private.approve_variant_v2(draft_id,2,d->'snapshot',d->'rows','fixture');
 ASSERT public.jcn_variant_matrix_v2('read',adm,draft_id,'{}')->>'mode'='variant';
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
ROLLBACK;
