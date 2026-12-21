-- BQ SQWAD TV: Postgres document store (replaces Firestore for all server data).
-- Apply this as ONE Lovable Cloud migration. It is idempotent (safe to re-run).
-- Firebase Authentication is NOT affected. Video files are NOT stored here.
--
-- Every Firestore document becomes one row. `path` is the full Firestore
-- document path (for example `wallets/uid123` or `sessions/s1/heartbeats/2`).
-- Data is JSONB; money stays exactly as the app writes it (minor-unit strings
-- or integers), so BigInt billing maths is unchanged.

create table if not exists public.fs_documents (
  path text primary key,
  parent_path text not null default '',
  collection_id text not null,
  doc_id text not null,
  data jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists fs_documents_collection_idx
  on public.fs_documents (parent_path, collection_id, path);
create index if not exists fs_documents_data_gin
  on public.fs_documents using gin (data jsonb_path_ops);
-- Speeds up "newest first" style listings and the data copy cursor.
create index if not exists fs_documents_updated_idx
  on public.fs_documents (parent_path, collection_id, updated_at desc);
-- Planner statistics for the JSONB filters.
analyze public.fs_documents;

-- Paths deleted after the switch, so old Firestore copies are never re-imported.
create table if not exists public.fs_tombstones (
  path text primary key,
  deleted_at timestamptz not null default now()
);

alter table public.fs_documents enable row level security;
alter table public.fs_tombstones enable row level security;
revoke all on public.fs_tombstones from anon, authenticated;
grant all on public.fs_tombstones to service_role;
-- No policies: only the server (service role) can read or write.
revoke all on public.fs_documents from anon, authenticated;
grant all on public.fs_documents to service_role;

-- Sets a value at a nested path, creating intermediate objects.
create or replace function public.fs_jsonb_set_deep(target jsonb, keys text[], value jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  head text;
  child jsonb;
begin
  if keys is null or array_length(keys, 1) is null then
    return value;
  end if;
  head := keys[1];
  if target is null or jsonb_typeof(target) <> 'object' then
    target := '{}'::jsonb;
  end if;
  if array_length(keys, 1) = 1 then
    return target || jsonb_build_object(head, value);
  end if;
  child := target -> head;
  return target || jsonb_build_object(
    head,
    public.fs_jsonb_set_deep(child, keys[2:array_length(keys, 1)], value)
  );
end;
$$;

-- Reads many documents with their versions (0 = document does not exist).
create or replace function public.fs_get_many(p_paths text[])
returns table (path text, data jsonb, version bigint)
language sql
stable
security definer
set search_path = public
as $$
  select d.path, d.data, d.version
  from public.fs_documents d
  where d.path = any (p_paths);
$$;

-- Returns which of the given paths were deleted after the switch.
create or replace function public.fs_tombstoned(p_paths text[])
returns setof text
language sql
stable
security definer
set search_path = public
as $$
  select t.path from public.fs_tombstones t where t.path = any (p_paths);
$$;

-- Applies writes atomically, Firestore-commit style.
-- p_checks: [{ "path": text, "version": int }]  (version 0 = must not exist)
-- p_writes: array of
--   { "op":"set", "path", "parent", "collection", "id", "data": {...},
--     "mask": null | [{ "keys": [..], "value": any, "remove": bool }],
--     "exists": null | true | false }
--   { "op":"delete", "path", "exists": null | true | false }
--   { "op":"transform", "path", "parent", "collection", "id",
--     "transforms": [{ "keys": [..], "increment": "number-as-text" } | { "keys": [..], "serverTime": true }] }
-- Raises SQLSTATE 'P0409' on any precondition failure (mapped to HTTP 409).
create or replace function public.fs_commit(p_writes jsonb, p_checks jsonb default '[]'::jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  lock_path text;
  chk jsonb;
  w jsonb;
  m jsonb;
  t jsonb;
  cur_version bigint;
  cur_data jsonb;
  new_data jsonb;
  op text;
  existing_number numeric;
  now_text text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  -- Serialise every touched document in a fixed order (no deadlocks).
  for lock_path in
    select distinct p from (
      select x ->> 'path' as p from jsonb_array_elements(coalesce(p_writes, '[]'::jsonb)) x
      union
      select x ->> 'path' as p from jsonb_array_elements(coalesce(p_checks, '[]'::jsonb)) x
    ) s where p is not null order by p
  loop
    perform pg_advisory_xact_lock(hashtextextended('fs:' || lock_path, 0));
  end loop;

  for chk in select * from jsonb_array_elements(coalesce(p_checks, '[]'::jsonb)) loop
    select d.version into cur_version from public.fs_documents d where d.path = chk ->> 'path';
    if coalesce(cur_version, 0) <> (chk ->> 'version')::bigint then
      raise exception 'fs_conflict: % changed', chk ->> 'path' using errcode = 'P0409';
    end if;
    cur_version := null;
  end loop;

  for w in select * from jsonb_array_elements(coalesce(p_writes, '[]'::jsonb)) loop
    op := w ->> 'op';
    cur_data := null;
    cur_version := null;
    select d.data, d.version into cur_data, cur_version
      from public.fs_documents d where d.path = w ->> 'path';

    if (w ->> 'exists') = 'false' and cur_version is not null then
      raise exception 'fs_conflict: % already exists', w ->> 'path' using errcode = 'P0409';
    end if;
    if (w ->> 'exists') = 'true' and cur_version is null then
      raise exception 'fs_conflict: % does not exist', w ->> 'path' using errcode = 'P0409';
    end if;

    if op = 'delete' then
      delete from public.fs_documents where path = w ->> 'path';
      insert into public.fs_tombstones (path) values (w ->> 'path')
        on conflict (path) do update set deleted_at = now();
      continue;
    end if;

    if op = 'set' then
      if w -> 'mask' is null or jsonb_typeof(w -> 'mask') <> 'array' then
        new_data := coalesce(w -> 'data', '{}'::jsonb);
      else
        new_data := coalesce(cur_data, '{}'::jsonb);
        for m in select * from jsonb_array_elements(w -> 'mask') loop
          if coalesce((m ->> 'remove')::boolean, false) then
            new_data := new_data #- array(select jsonb_array_elements_text(m -> 'keys'));
          else
            new_data := public.fs_jsonb_set_deep(
              new_data, array(select jsonb_array_elements_text(m -> 'keys')), m -> 'value');
          end if;
        end loop;
      end if;
    elsif op = 'transform' then
      new_data := coalesce(cur_data, '{}'::jsonb);
      for t in select * from jsonb_array_elements(coalesce(w -> 'transforms', '[]'::jsonb)) loop
        if t ? 'increment' then
          existing_number := null;
          if jsonb_typeof(new_data #> array(select jsonb_array_elements_text(t -> 'keys'))) = 'number' then
            existing_number := (new_data #>> array(select jsonb_array_elements_text(t -> 'keys')))::numeric;
          end if;
          new_data := public.fs_jsonb_set_deep(
            new_data, array(select jsonb_array_elements_text(t -> 'keys')),
            to_jsonb(coalesce(existing_number, 0) + (t ->> 'increment')::numeric));
        elsif coalesce((t ->> 'serverTime')::boolean, false) then
          new_data := public.fs_jsonb_set_deep(
            new_data, array(select jsonb_array_elements_text(t -> 'keys')), to_jsonb(now_text));
        end if;
      end loop;
    else
      raise exception 'fs_commit: unknown op %', op;
    end if;

    if cur_version is null then
      delete from public.fs_tombstones where path = w ->> 'path';
      insert into public.fs_documents (path, parent_path, collection_id, doc_id, data)
      values (w ->> 'path', coalesce(w ->> 'parent', ''), w ->> 'collection', w ->> 'id', new_data);
    else
      update public.fs_documents
        set data = new_data, version = cur_version + 1, updated_at = now()
        where path = w ->> 'path';
    end if;
  end loop;
end;
$$;

-- Firestore-style structured query on one collection.
-- p_filters: [{ "keys": [..], "op": "EQUAL"|"LESS_THAN"|"GREATER_THAN"|"GREATER_THAN_OR_EQUAL"|"ARRAY_CONTAINS", "value": any }]
create or replace function public.fs_query(
  p_parent text,
  p_collection text,
  p_filters jsonb default '[]'::jsonb,
  p_order_keys text[] default null,
  p_descending boolean default false,
  p_limit integer default null,
  p_after_value jsonb default null,
  p_after_path text default null
)
returns table (path text, doc_id text, data jsonb, version bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  sql text;
  f jsonb;
  field_expr text;
  order_expr text;
  dir text := case when p_descending then 'desc' else 'asc' end;
  cmp text := case when p_descending then '<' else '>' end;
begin
  sql := format(
    'select d.path, d.doc_id, d.data, d.version from public.fs_documents d where d.parent_path = %L and d.collection_id = %L',
    coalesce(p_parent, ''), p_collection);

  for f in select * from jsonb_array_elements(coalesce(p_filters, '[]'::jsonb)) loop
    field_expr := format('(d.data #> %L::text[])', array(select jsonb_array_elements_text(f -> 'keys')));
    case f ->> 'op'
      when 'EQUAL' then
        -- Scalar equality also uses JSONB containment so the GIN index
        -- (fs_documents_data_gin) narrows rows instead of scanning the collection.
        if jsonb_typeof(f -> 'value') in ('string', 'number', 'boolean') then
          sql := sql || format(' and d.data @> %L::jsonb',
            public.fs_jsonb_set_deep('{}'::jsonb, array(select jsonb_array_elements_text(f -> 'keys')), f -> 'value'));
        end if;
        sql := sql || format(' and %s = %L::jsonb', field_expr, f -> 'value');
      when 'LESS_THAN' then
        sql := sql || format(' and jsonb_typeof(%s) = %L and %s < %L::jsonb', field_expr, jsonb_typeof(f -> 'value'), field_expr, f -> 'value');
      when 'GREATER_THAN' then
        sql := sql || format(' and jsonb_typeof(%s) = %L and %s > %L::jsonb', field_expr, jsonb_typeof(f -> 'value'), field_expr, f -> 'value');
      when 'GREATER_THAN_OR_EQUAL' then
        sql := sql || format(' and jsonb_typeof(%s) = %L and %s >= %L::jsonb', field_expr, jsonb_typeof(f -> 'value'), field_expr, f -> 'value');
      when 'ARRAY_CONTAINS' then
        sql := sql || format(' and d.data @> %L::jsonb',
          public.fs_jsonb_set_deep('{}'::jsonb, array(select jsonb_array_elements_text(f -> 'keys')), jsonb_build_array(f -> 'value')));
        sql := sql || format(' and jsonb_typeof(%s) = ''array'' and %s @> jsonb_build_array(%L::jsonb)', field_expr, field_expr, f -> 'value');
      else
        raise exception 'fs_query: unsupported op %', f ->> 'op';
    end case;
  end loop;

  if p_order_keys is not null and array_length(p_order_keys, 1) is not null then
    order_expr := format('(d.data #> %L::text[])', p_order_keys);
    sql := sql || format(' and %s is not null and %s <> ''null''::jsonb', order_expr, order_expr);
    if p_after_value is not null and p_after_path is not null then
      sql := sql || format(' and (%s, d.path) %s (%L::jsonb, %L)', order_expr, cmp, p_after_value, p_after_path);
    end if;
    sql := sql || format(' order by %s %s, d.path %s', order_expr, dir, dir);
  else
    if p_after_path is not null then
      sql := sql || format(' and d.path > %L', p_after_path);
    end if;
    sql := sql || ' order by d.path asc';
  end if;

  if p_limit is not null and p_limit > 0 then
    sql := sql || format(' limit %s', p_limit);
  end if;

  return query execute sql;
end;
$$;

-- Copies a document only if it is not already in Postgres (used by the
-- Firestore -> Postgres sync and read-through). Never overwrites newer data.
create or replace function public.fs_import_many(p_docs jsonb)
returns integer
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  inserted integer;
begin
  insert into public.fs_documents (path, parent_path, collection_id, doc_id, data)
  select x ->> 'path', coalesce(x ->> 'parent', ''), x ->> 'collection', x ->> 'id', coalesce(x -> 'data', '{}'::jsonb)
  from jsonb_array_elements(coalesce(p_docs, '[]'::jsonb)) x
  where not exists (select 1 from public.fs_tombstones t where t.path = x ->> 'path')
  on conflict (path) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function public.fs_jsonb_set_deep(jsonb, text[], jsonb) from public, anon, authenticated;
revoke all on function public.fs_get_many(text[]) from public, anon, authenticated;
revoke all on function public.fs_commit(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.fs_query(text, text, jsonb, text[], boolean, integer, jsonb, text) from public, anon, authenticated;
revoke all on function public.fs_import_many(jsonb) from public, anon, authenticated;
revoke all on function public.fs_tombstoned(text[]) from public, anon, authenticated;
grant execute on function public.fs_tombstoned(text[]) to service_role;
grant execute on function public.fs_jsonb_set_deep(jsonb, text[], jsonb) to service_role;
grant execute on function public.fs_get_many(text[]) to service_role;
grant execute on function public.fs_commit(jsonb, jsonb) to service_role;
grant execute on function public.fs_query(text, text, jsonb, text[], boolean, integer, jsonb, text) to service_role;
grant execute on function public.fs_import_many(jsonb) to service_role;
