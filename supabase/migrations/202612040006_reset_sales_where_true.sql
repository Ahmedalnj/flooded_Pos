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
