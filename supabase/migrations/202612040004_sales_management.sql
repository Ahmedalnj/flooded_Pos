create or replace function public.update_sale(
  p_sale_id uuid,
  p_items jsonb,
  p_payments jsonb,
  p_created_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role text;
  v_item jsonb;
  v_payment jsonb;
  v_product public.products%rowtype;
  v_product_id uuid;
  v_product_name text;
  v_category text;
  v_original numeric(12,2);
  v_tier text;
  v_discount integer;
  v_price numeric(12,2);
  v_quantity integer;
  v_total numeric(12,2) := 0;
  v_paid numeric(12,2) := 0;
  v_account uuid;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') <> 'admin' then raise exception 'Only an admin can edit sales'; end if;
  perform 1 from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Sale not found'; end if;
  if p_created_at is null then raise exception 'Sale date is required'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'A sale must contain at least one product'; end if;
  if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then raise exception 'Add at least one payment'; end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id := nullif(v_item->>'product_id', '')::uuid;
    v_tier := upper(v_item->>'tier');
    v_quantity := (v_item->>'quantity')::integer;
    if v_tier not in ('A','B','D','F') or v_quantity <= 0 then raise exception 'Invalid product tier or quantity'; end if;
    if v_product_id is not null then
      select * into v_product from public.products where id = v_product_id;
      if not found then raise exception 'One selected product no longer exists'; end if;
      v_product_name := v_product.name;
      v_category := v_product.category;
      v_original := v_product.original_price;
    else
      v_product_name := nullif(trim(v_item->>'product_name'), '');
      v_category := coalesce(v_item->>'category', '');
      v_original := (v_item->>'original_unit_price')::numeric;
      if v_product_name is null or v_original is null or v_original <= 0 then raise exception 'Select a valid product for every sale line'; end if;
    end if;
    v_discount := case v_tier when 'A' then 40 when 'B' then 50 when 'D' then 70 when 'F' then 80 end;
    v_price := round((v_original * (100 - v_discount) / 100) / 5) * 5;
    v_total := v_total + v_price * v_quantity;
  end loop;

  for v_payment in select value from jsonb_array_elements(p_payments) loop
    if v_payment->>'method' not in ('cash','card','transfer') then raise exception 'Invalid payment method'; end if;
    if coalesce((v_payment->>'amount')::numeric, 0) <= 0 then raise exception 'Payment amounts must be greater than zero'; end if;
    if v_payment->>'method' = 'transfer' then
      v_account := nullif(v_payment->>'account_id','')::uuid;
      if v_account is null or not exists(select 1 from public.payment_accounts where id = v_account) then
        raise exception 'Choose a transfer account';
      end if;
    elsif nullif(v_payment->>'account_id','') is not null then
      raise exception 'Only transfers can use a transfer account';
    end if;
    v_paid := v_paid + (v_payment->>'amount')::numeric;
  end loop;
  if abs(v_paid - v_total) > 0.01 then raise exception 'Payment split must equal the sale total (%). Received: %', v_total, v_paid; end if;

  delete from public.sale_items where sale_id = p_sale_id;
  delete from public.payments where sale_id = p_sale_id;
  update public.sales set total = v_total, created_at = p_created_at where id = p_sale_id;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id := nullif(v_item->>'product_id', '')::uuid;
    v_tier := upper(v_item->>'tier');
    v_quantity := (v_item->>'quantity')::integer;
    if v_product_id is not null then
      select * into v_product from public.products where id = v_product_id;
      v_product_name := v_product.name;
      v_category := v_product.category;
      v_original := v_product.original_price;
    else
      v_product_name := trim(v_item->>'product_name');
      v_category := coalesce(v_item->>'category', '');
      v_original := (v_item->>'original_unit_price')::numeric;
    end if;
    v_discount := case v_tier when 'A' then 40 when 'B' then 50 when 'D' then 70 when 'F' then 80 end;
    v_price := round((v_original * (100 - v_discount) / 100) / 5) * 5;
    insert into public.sale_items(sale_id, product_id, product_name, category, tier, discount_percent, quantity, original_unit_price, unit_price)
    values(p_sale_id, v_product_id, v_product_name, v_category, v_tier, v_discount, v_quantity, v_original, v_price);
  end loop;

  for v_payment in select value from jsonb_array_elements(p_payments) loop
    insert into public.payments(sale_id, method, amount, account_id)
    values(p_sale_id, v_payment->>'method', (v_payment->>'amount')::numeric,
      case when v_payment->>'method' = 'transfer' then (v_payment->>'account_id')::uuid else null end);
  end loop;
end;
$$;

create or replace function public.delete_sale(p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role text;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') <> 'admin' then raise exception 'Only an admin can delete sales'; end if;
  delete from public.sales where id = p_sale_id;
  if not found then raise exception 'Sale not found'; end if;
end;
$$;

revoke all on function public.update_sale(uuid,jsonb,jsonb,timestamptz) from public;
revoke all on function public.delete_sale(uuid) from public;
grant execute on function public.update_sale(uuid,jsonb,jsonb,timestamptz) to authenticated;
grant execute on function public.delete_sale(uuid) to authenticated;
