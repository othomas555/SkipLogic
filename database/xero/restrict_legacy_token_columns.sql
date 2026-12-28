-- Restrict legacy token columns without losing existing non-secret reads.
begin;
set local lock_timeout='4s';
set local statement_timeout='12s';
revoke select on public.subscribers from public,anon,authenticated;
revoke select(xero_access_token,xero_refresh_token) on public.subscribers from public,anon,authenticated;
do $migration$
declare safe_columns text;
begin
  select string_agg(quote_ident(column_name),',' order by ordinal_position) into safe_columns
  from information_schema.columns where table_schema='public' and table_name='subscribers'
    and column_name not in ('xero_access_token','xero_refresh_token');
  execute 'grant select ('||safe_columns||') on public.subscribers to anon, authenticated';
end
$migration$;
commit;
