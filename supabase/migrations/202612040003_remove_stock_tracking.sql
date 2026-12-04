create or replace function public.checkout_sale(p_items jsonb, p_payments jsonb)
returns uuid language plpgsql security definer set search_path = public, auth
as $$
declare
  v_sale_id uuid := gen_random_uuid();
  v_staff uuid := auth.uid();
  v_role text;
  v_item jsonb;
  v_payment jsonb;
  v_product public.products%rowtype;
  v_tier text;
  v_discount integer;
  v_price numeric(12,2);
  v_quantity integer;
  v_total numeric(12,2) := 0;
  v_paid numeric(12,2) := 0;
  v_account uuid;
begin
  select role into v_role from public.profiles where id = v_staff;
  if coalesce(v_role,'') not in ('admin','pos') then raise exception 'You are not allowed to record sales'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Add at least one product'; end if;
  if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then raise exception 'Enter payment amounts'; end if;

  -- Lock active catalog rows so a product cannot be removed during checkout.
  for v_item in select value from jsonb_array_elements(p_items) order by value->>'product_id' loop
    if (v_item->>'product_id') is null then raise exception 'Invalid product'; end if;
    perform 1 from public.products where id = (v_item->>'product_id')::uuid and active for update;
    if not found then raise exception 'Product is unavailable'; end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_tier := upper(v_item->>'tier');
    v_quantity := (v_item->>'quantity')::integer;
    if v_tier not in ('A','B','D','F') or v_quantity <= 0 then raise exception 'Invalid tier or quantity'; end if;
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid and active;
    if not found then raise exception 'Product is unavailable'; end if;
    v_discount := case v_tier when 'A' then 40 when 'B' then 50 when 'D' then 70 when 'F' then 80 end;
    v_price := round((v_product.original_price * (100 - v_discount) / 100) / 5) * 5;
    v_total := v_total + v_price * v_quantity;
  end loop;

  for v_payment in select value from jsonb_array_elements(p_payments) loop
    if v_payment->>'method' not in ('cash','card','transfer') then raise exception 'Invalid payment method'; end if;
    if coalesce((v_payment->>'amount')::numeric, 0) <= 0 then raise exception 'Payment amounts must be greater than zero'; end if;
    if v_payment->>'method' = 'transfer' then
      v_account := nullif(v_payment->>'account_id','')::uuid;
      if v_account is null or not exists(select 1 from public.payment_accounts where id = v_account and active) then
        raise exception 'Select one of the active transfer accounts';
      end if;
    elsif nullif(v_payment->>'account_id','') is not null then
      raise exception 'Only transfers can use a transfer account';
    end if;
    v_paid := v_paid + (v_payment->>'amount')::numeric;
  end loop;
  if abs(v_paid - v_total) > 0.01 then raise exception 'Payment split must equal sale total (%). Received: %', v_total, v_paid; end if;

  insert into public.sales(id, sold_by, total) values (v_sale_id, v_staff, v_total);
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_tier := upper(v_item->>'tier'); v_quantity := (v_item->>'quantity')::integer;
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid and active;
    if not found then raise exception 'Product is unavailable'; end if;
    v_discount := case v_tier when 'A' then 40 when 'B' then 50 when 'D' then 70 when 'F' then 80 end;
    v_price := round((v_product.original_price * (100 - v_discount) / 100) / 5) * 5;
    insert into public.sale_items(sale_id, product_id, product_name, category, tier, discount_percent, quantity, original_unit_price, unit_price)
    values(v_sale_id, v_product.id, v_product.name, v_product.category, v_tier, v_discount, v_quantity, v_product.original_price, v_price);
  end loop;
  for v_payment in select value from jsonb_array_elements(p_payments) loop
    insert into public.payments(sale_id, method, amount, account_id)
    values(v_sale_id, v_payment->>'method', (v_payment->>'amount')::numeric,
      case when v_payment->>'method' = 'transfer' then (v_payment->>'account_id')::uuid else null end);
  end loop;
  return v_sale_id;
end;
$$;

revoke all on function public.checkout_sale(jsonb,jsonb) from public;
grant execute on function public.checkout_sale(jsonb,jsonb) to authenticated;
