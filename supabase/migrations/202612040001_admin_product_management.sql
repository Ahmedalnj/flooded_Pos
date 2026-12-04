alter table public.profiles add column if not exists email text;

update public.profiles as p
set email = u.email
from auth.users as u
where p.id = u.id and p.email is null;

create unique index if not exists profiles_email_unique_idx
on public.profiles (lower(email)) where email is not null;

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

grant select on public.product_sales_summary to authenticated;
