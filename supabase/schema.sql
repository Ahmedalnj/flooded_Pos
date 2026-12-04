create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  role text not null check (role in ('admin','pos','accounting','customer_service')),
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  category text not null,
  name text not null unique,
  original_price numeric(12,2) not null check (original_price > 0),
  legacy_sold jsonb not null default '{"A":0,"B":0,"D":0,"F":0}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists products_name_search_idx on public.products using gin (to_tsvector('simple', name || ' ' || category));

create table if not exists public.payment_accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
insert into public.payment_accounts(name) values ('Transfer Account 1'),('Transfer Account 2') on conflict (name) do nothing;

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  sold_by uuid not null references public.profiles(id),
  total numeric(12,2) not null check (total >= 0),
  created_at timestamptz not null default now()
);
create index if not exists sales_created_at_idx on public.sales(created_at desc);

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  product_name text not null,
  category text not null,
  tier text not null check (tier in ('A','B','D','F')),
  discount_percent integer not null check (discount_percent in (40,50,70,80)),
  quantity integer not null check (quantity > 0),
  original_unit_price numeric(12,2) not null,
  unit_price numeric(12,2) not null,
  line_total numeric(12,2) generated always as (quantity * unit_price) stored
);
create index if not exists sale_items_sale_idx on public.sale_items(sale_id);
create index if not exists sale_items_product_idx on public.sale_items(product_id);

alter table public.profiles add column if not exists email text;
update public.profiles as p set email = u.email
from auth.users as u where p.id = u.id and p.email is null;
create unique index if not exists profiles_email_unique_idx on public.profiles (lower(email)) where email is not null;

create or replace view public.product_sales_summary with (security_invoker = true) as
select product_id,
  coalesce(sum(quantity), 0)::bigint as sold_units,
  coalesce(sum(quantity) filter (where tier = 'A'), 0)::bigint as sold_a,
  coalesce(sum(quantity) filter (where tier = 'B'), 0)::bigint as sold_b,
  coalesce(sum(quantity) filter (where tier = 'D'), 0)::bigint as sold_d,
  coalesce(sum(quantity) filter (where tier = 'F'), 0)::bigint as sold_f,
  coalesce(sum(line_total), 0)::numeric(14,2) as revenue_lyd
from public.sale_items
where product_id is not null
group by product_id;

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  method text not null check (method in ('cash','card','transfer')),
  amount numeric(12,2) not null check (amount > 0),
  account_id uuid references public.payment_accounts(id),
  check ((method = 'transfer' and account_id is not null) or (method <> 'transfer' and account_id is null))
);
create index if not exists payments_sale_idx on public.payments(sale_id);

create or replace function public.current_staff_role()
returns text language sql stable security definer set search_path = public
as $$ select role from public.profiles where id = auth.uid() $$;

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.payment_accounts enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.payments enable row level security;

create policy "staff can read own profile" on public.profiles for select to authenticated using (id = auth.uid() or public.current_staff_role() = 'admin');
create policy "admin manages profiles" on public.profiles for all to authenticated using (public.current_staff_role() = 'admin') with check (public.current_staff_role() = 'admin');
create policy "staff can view active catalog" on public.products for select to authenticated using (active or public.current_staff_role() = 'admin');
create policy "admin manages catalog" on public.products for all to authenticated using (public.current_staff_role() = 'admin') with check (public.current_staff_role() = 'admin');
create policy "staff can view transfer destinations" on public.payment_accounts for select to authenticated using (active or public.current_staff_role() = 'admin');
create policy "admin manages transfer destinations" on public.payment_accounts for all to authenticated using (public.current_staff_role() = 'admin') with check (public.current_staff_role() = 'admin');
create policy "accounting and admins read sales" on public.sales for select to authenticated using (public.current_staff_role() in ('admin','accounting'));
create policy "accounting and admins read sale items" on public.sale_items for select to authenticated using (public.current_staff_role() in ('admin','accounting'));
create policy "accounting and admins read payments" on public.payments for select to authenticated using (public.current_staff_role() in ('admin','accounting'));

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
grant select on public.products, public.payment_accounts, public.profiles, public.sales, public.sale_items, public.payments to authenticated;
grant select on public.product_sales_summary to authenticated;
grant insert, update, delete on public.products, public.payment_accounts, public.profiles to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'products') then
    execute 'alter publication supabase_realtime add table public.products';
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sales') then
    execute 'alter publication supabase_realtime add table public.sales';
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'payment_accounts') then
    execute 'alter publication supabase_realtime add table public.payment_accounts';
  end if;
end $$;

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

create or replace function public.reset_sales()
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_role text;
  v_deleted integer;
begin
  select role into v_role from public.profiles where id = auth.uid();
  if coalesce(v_role, '') <> 'admin' then raise exception 'Only an admin can reset sales'; end if;

  -- Wait for current checkouts to finish; new checkouts may continue after the reset commits.
  lock table public.sales in access exclusive mode;
  delete from public.sales where true;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.reset_sales() from public;
grant execute on function public.reset_sales() to authenticated;

alter table public.sale_items drop constraint if exists sale_items_tier_check;
alter table public.sale_items drop constraint if exists sale_items_discount_percent_check;
alter table public.sale_items add constraint sale_items_tier_check check (tier in ('A','B','D','F','CUSTOM'));
alter table public.sale_items add constraint sale_items_discount_percent_check check (discount_percent in (0,40,50,70,80));

create or replace view public.product_sales_summary with (security_invoker = true) as
select product_id,
  coalesce(sum(quantity), 0)::bigint as sold_units,
  coalesce(sum(quantity) filter (where tier = 'A'), 0)::bigint as sold_a,
  coalesce(sum(quantity) filter (where tier = 'B'), 0)::bigint as sold_b,
  coalesce(sum(quantity) filter (where tier = 'D'), 0)::bigint as sold_d,
  coalesce(sum(quantity) filter (where tier = 'F'), 0)::bigint as sold_f,
  coalesce(sum(line_total), 0)::numeric(14,2) as revenue_lyd,
  coalesce(sum(quantity) filter (where tier = 'CUSTOM'), 0)::bigint as sold_custom
from public.sale_items
where product_id is not null
group by product_id;

grant select on public.product_sales_summary to authenticated;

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
  v_custom_price numeric(12,2);
  v_quantity integer;
  v_total numeric(12,2) := 0;
  v_paid numeric(12,2) := 0;
  v_account uuid;
begin
  select role into v_role from public.profiles where id = v_staff;
  if coalesce(v_role,'') not in ('admin','pos') then raise exception 'You are not allowed to record sales'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Add at least one product'; end if;
  if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then raise exception 'Enter payment amounts'; end if;

  for v_item in select value from jsonb_array_elements(p_items) order by value->>'product_id' loop
    if (v_item->>'product_id') is null then raise exception 'Invalid product'; end if;
    perform 1 from public.products where id = (v_item->>'product_id')::uuid and active for update;
    if not found then raise exception 'Product is unavailable'; end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_tier := upper(v_item->>'tier');
    v_quantity := (v_item->>'quantity')::integer;
    if v_tier not in ('B','D','CUSTOM') or v_quantity <= 0 then raise exception 'Choose tier B, tier D, or a valid custom price'; end if;
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid and active;
    if not found then raise exception 'Product is unavailable'; end if;
    if v_tier = 'CUSTOM' then
      v_custom_price := nullif(v_item->>'custom_price','')::numeric;
      if v_custom_price is null or v_custom_price <= 0 then raise exception 'Enter a custom price greater than zero'; end if;
      v_discount := 0;
      v_price := round(v_custom_price, 2);
    else
      v_discount := case v_tier when 'B' then 50 when 'D' then 70 end;
      v_price := round((v_product.original_price * (100 - v_discount) / 100) / 5) * 5;
    end if;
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
    v_tier := upper(v_item->>'tier');
    v_quantity := (v_item->>'quantity')::integer;
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid and active;
    if v_tier = 'CUSTOM' then
      v_discount := 0;
      v_price := round((v_item->>'custom_price')::numeric, 2);
    else
      v_discount := case v_tier when 'B' then 50 when 'D' then 70 end;
      v_price := round((v_product.original_price * (100 - v_discount) / 100) / 5) * 5;
    end if;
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

create or replace function public.update_sale(
  p_sale_id uuid,
  p_items jsonb,
  p_payments jsonb,
  p_created_at timestamptz
)
returns void language plpgsql security definer set search_path = public, auth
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
  v_custom_price numeric(12,2);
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
    if v_tier not in ('A','B','D','F','CUSTOM') or v_quantity <= 0 then raise exception 'Invalid product tier or quantity'; end if;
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
    if v_tier = 'CUSTOM' then
      v_custom_price := nullif(v_item->>'custom_price','')::numeric;
      if v_custom_price is null or v_custom_price <= 0 then raise exception 'Enter a custom price greater than zero'; end if;
      v_discount := 0;
      v_price := round(v_custom_price, 2);
    else
      v_discount := case v_tier when 'A' then 40 when 'B' then 50 when 'D' then 70 when 'F' then 80 end;
      v_price := round((v_original * (100 - v_discount) / 100) / 5) * 5;
    end if;
    v_total := v_total + v_price * v_quantity;
  end loop;

  for v_payment in select value from jsonb_array_elements(p_payments) loop
    if v_payment->>'method' not in ('cash','card','transfer') then raise exception 'Invalid payment method'; end if;
    if coalesce((v_payment->>'amount')::numeric, 0) <= 0 then raise exception 'Payment amounts must be greater than zero'; end if;
    if v_payment->>'method' = 'transfer' then
      v_account := nullif(v_payment->>'account_id','')::uuid;
      if v_account is null or not exists(select 1 from public.payment_accounts where id = v_account) then raise exception 'Choose a transfer account'; end if;
    elsif nullif(v_payment->>'account_id','') is not null then raise exception 'Only transfers can use a transfer account';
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
    if v_tier = 'CUSTOM' then
      v_discount := 0;
      v_price := round((v_item->>'custom_price')::numeric, 2);
    else
      v_discount := case v_tier when 'A' then 40 when 'B' then 50 when 'D' then 70 when 'F' then 80 end;
      v_price := round((v_original * (100 - v_discount) / 100) / 5) * 5;
    end if;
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

revoke all on function public.checkout_sale(jsonb,jsonb) from public;
grant execute on function public.checkout_sale(jsonb,jsonb) to authenticated;
revoke all on function public.update_sale(uuid,jsonb,jsonb,timestamptz) from public;
grant execute on function public.update_sale(uuid,jsonb,jsonb,timestamptz) to authenticated;
