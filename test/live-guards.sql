-- The live database's mt_db_put and mt_db_del (they protect staff records; schema.sql has older versions).
create or replace function mt_db_put(p_token text, p_shop uuid, p_col text, p_id text, p_data jsonb) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare cur mt_docs; r bigint;
begin
  perform _mt_check(p_token);
  perform pg_advisory_xact_lock(hashtext(p_shop::text));
  select * into cur from mt_docs where shop_id = p_shop and c = p_col and id = p_id;
  if found and not cur.x and cur.d = p_data then return jsonb_build_object('ok', true, 'rev', cur.rev, 'same', true); end if;
  if p_col = 'shop' and p_id = 'main' and found and not cur.x
     and jsonb_typeof(cur.d->'staff') = 'array' and jsonb_array_length(cur.d->'staff') > 0
     and (p_data is null or jsonb_typeof(p_data->'staff') is distinct from 'array' or jsonb_array_length(p_data->'staff') = 0) then
    r := _mt_rev(p_shop);
    update mt_docs set rev = r where shop_id = p_shop and c = p_col and id = p_id;
    return jsonb_build_object('ok', true, 'rev', r, 'kept', true);
  end if;
  r := _mt_rev(p_shop);
  insert into mt_docs (shop_id, c, id, d, x, rev) values (p_shop, p_col, p_id, p_data, false, r)
  on conflict (shop_id, c, id) do update set d = excluded.d, x = false, rev = excluded.rev;
  return jsonb_build_object('ok', true, 'rev', r);
end $$;
create or replace function mt_db_del(p_token text, p_shop uuid, p_col text, p_id text) returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r bigint;
begin
  perform _mt_check(p_token);
  perform pg_advisory_xact_lock(hashtext(p_shop::text));
  if not exists (select 1 from mt_docs where shop_id = p_shop and c = p_col and id = p_id and not x) then return jsonb_build_object('ok', true, 'rev', null); end if;
  if p_col = 'shop' and p_id = 'main' and exists (select 1 from mt_docs where shop_id = p_shop and c = 'shop' and id = 'main' and not x and jsonb_typeof(d->'staff') = 'array' and jsonb_array_length(d->'staff') > 0) then
    r := _mt_rev(p_shop);
    update mt_docs set rev = r where shop_id = p_shop and c = p_col and id = p_id;
    return jsonb_build_object('ok', true, 'rev', r, 'kept', true);
  end if;
  r := _mt_rev(p_shop);
  update mt_docs set x = true, d = null, rev = r where shop_id = p_shop and c = p_col and id = p_id;
  return jsonb_build_object('ok', true, 'rev', r);
end $$;
