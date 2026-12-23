-- Rolls back 0009: puts back the 0005 update_creator_profile and post_message, the 0002 delete_media and
-- is_public_file, the 0007 public_image_ok and the 0004 storage insert rule; drops message_notify,
-- founding_status, set_signup_intent, creators.submitted_at and profiles.signup_intent.
-- Data note: the throttle rows, submitted_at and signup_intent are dropped (both are hints; submitted_at
-- falls back to created_at in old code). Avatar/cover paths that 0009 took off profiles are NOT put back
-- (they stay as pending gallery images). Take /api/founding's `total`, /api/me's submitted_at / signup_intent
-- and the sign-in intent writes down first (they call the dropped function/columns).
begin;

create or replace function public.update_creator_profile(p_user_id uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.creators; v_big boolean; v_key text; v_tags text[];
begin
  c := public.creator_for_user(p_user_id);
  if p_patch ? 'category_slug' and not exists
     (select 1 from public.categories where slug = p_patch ->> 'category_slug') then
    raise exception using message = 'invalid:category';
  end if;
  if p_patch ? 'avatar_path' and p_patch ->> 'avatar_path' is not null
     and (p_patch ->> 'avatar_path' not like c.id || '/%' or p_patch ->> 'avatar_path' like c.id || '/%/%'
          or not public.file_exists(p_patch ->> 'avatar_path')) then
    raise exception using message = 'invalid:avatar_path';
  end if;
  if p_patch ? 'cover_path' and p_patch ->> 'cover_path' is not null
     and (p_patch ->> 'cover_path' not like c.id || '/%' or p_patch ->> 'cover_path' like c.id || '/%/%'
          or not public.file_exists(p_patch ->> 'cover_path')) then
    raise exception using message = 'invalid:cover_path';
  end if;
  if p_patch ? 'tags' then
    v_tags := public.normalise_tags(p_patch -> 'tags');
    if v_tags is null or not public.tags_ok(v_tags) then raise exception using message = 'invalid:tags'; end if;
  end if;
  v_big := c.approved_at is not null and (   -- any time after a person approved it, live or not
       (p_patch ? 'display_name' and p_patch ->> 'display_name' is distinct from c.display_name)
    or (p_patch ? 'headline' and p_patch ->> 'headline' is distinct from c.headline)
    or (p_patch ? 'about' and p_patch ->> 'about' is distinct from c.about)
    or (p_patch ? 'category_slug' and p_patch ->> 'category_slug' is distinct from c.category_slug)
    or (p_patch ? 'portfolio_url' and public.portfolio_key(p_patch ->> 'portfolio_url') is distinct from public.portfolio_key(c.portfolio_url))
    or (p_patch ? 'website_url' and public.portfolio_key(p_patch ->> 'website_url') is distinct from public.portfolio_key(c.website_url))
    or (p_patch ? 'avatar_path' and p_patch ->> 'avatar_path' is distinct from c.avatar_path)
    or (p_patch ? 'cover_path' and p_patch ->> 'cover_path' is distinct from c.cover_path)
    or (p_patch ? 'tags' and v_tags is distinct from c.tags)
    or (p_patch ? 'vimeo_url' and public.portfolio_key(p_patch ->> 'vimeo_url') is distinct from public.portfolio_key(c.vimeo_url))
    or (p_patch ? 'youtube_url' and public.portfolio_key(p_patch ->> 'youtube_url') is distinct from public.portfolio_key(c.youtube_url)));
  v_key := case when p_patch ? 'portfolio_url' then public.portfolio_key(p_patch ->> 'portfolio_url') else c.portfolio_key end;
  if p_patch ? 'portfolio_url' and v_key is null then raise exception using message = 'invalid:portfolio_url'; end if;

  update public.creators set
    display_name = case when p_patch ? 'display_name' then btrim(p_patch ->> 'display_name') else display_name end,
    headline = case when p_patch ? 'headline' then nullif(btrim(p_patch ->> 'headline'), '') else headline end,
    about = case when p_patch ? 'about' then nullif(btrim(p_patch ->> 'about'), '') else about end,
    category_slug = case when p_patch ? 'category_slug' then p_patch ->> 'category_slug' else category_slug end,
    city = case when p_patch ? 'city' then btrim(p_patch ->> 'city') else city end,
    region = case when p_patch ? 'region' then nullif(btrim(p_patch ->> 'region'), '') else region end,
    country = case when p_patch ? 'country' then nullif(btrim(p_patch ->> 'country'), '') else country end,
    works_remote = case when p_patch ? 'works_remote' then (p_patch ->> 'works_remote')::boolean else works_remote end,
    starting_price_cents = case when p_patch ? 'starting_price_cents' then (p_patch ->> 'starting_price_cents')::int else starting_price_cents end,
    price_on_request = case when p_patch ? 'price_on_request' then (p_patch ->> 'price_on_request')::boolean else price_on_request end,
    portfolio_url = case when p_patch ? 'portfolio_url' then btrim(p_patch ->> 'portfolio_url') else portfolio_url end,
    portfolio_key = v_key,
    website_url = case when p_patch ? 'website_url' then nullif(btrim(p_patch ->> 'website_url'), '') else website_url end,
    instagram_url = case when p_patch ? 'instagram_url' then nullif(btrim(p_patch ->> 'instagram_url'), '') else instagram_url end,
    vimeo_url = case when p_patch ? 'vimeo_url' then nullif(btrim(p_patch ->> 'vimeo_url'), '') else vimeo_url end,
    youtube_url = case when p_patch ? 'youtube_url' then nullif(btrim(p_patch ->> 'youtube_url'), '') else youtube_url end,
    tags = case when p_patch ? 'tags' then v_tags else tags end,
    avatar_path = case when p_patch ? 'avatar_path' then p_patch ->> 'avatar_path' else avatar_path end,
    cover_path = case when p_patch ? 'cover_path' then p_patch ->> 'cover_path' else cover_path end,
    needs_review = needs_review or v_big
  where id = c.id;
  if p_patch ? 'contact_email' or p_patch ? 'contact_phone' then
    update public.creator_billing set
      contact_email = case when p_patch ? 'contact_email' then nullif(lower(btrim(p_patch ->> 'contact_email')), '') else contact_email end,
      contact_phone = case when p_patch ? 'contact_phone' then nullif(btrim(p_patch ->> 'contact_phone'), '') else contact_phone end
    where creator_id = c.id;
  end if;
  perform public.refresh_rank(c.id);
end $$;

create or replace function public.post_message(p_user_id uuid, p_inquiry_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare i public.inquiries; c public.creators; v_id uuid; v_is_creator boolean; v_to uuid;
        v_body text := btrim(coalesce(p_body, ''));
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select * into i from public.inquiries where id = p_inquiry_id for update;
  if not found then raise exception using message = 'not_found'; end if;
  select * into c from public.creators where id = i.creator_id;
  v_is_creator := (c.user_id = p_user_id);
  if not v_is_creator and i.client_user_id <> p_user_id then raise exception using message = 'not_found'; end if;
  if not v_is_creator then perform public.require_adult_client(p_user_id); end if;   -- a client who turns out to be under 18 stops here
  if i.status in ('blocked', 'closed') then raise exception using message = 'forbidden'; end if;
  if char_length(v_body) < 1 then raise exception using message = 'invalid:body'; end if;
  if not public.check_rate_limit('msg:user:' || p_user_id, 60, 3600) then
    raise exception using message = 'rate_limited';
  end if;

  insert into public.messages (inquiry_id, sender_user_id, body) values (p_inquiry_id, p_user_id, v_body)
  returning id into v_id;
  if v_is_creator and i.first_reply_at is null then      -- response speed counts real replies only
    update public.inquiries set first_reply_at = now(), status = 'replied' where id = p_inquiry_id;
  end if;
  v_to := case when v_is_creator then i.client_user_id else c.user_id end;
  perform public.enqueue_email(public.user_email(v_to), 'message_new',
    jsonb_build_object('inquiry_id', p_inquiry_id, 'from_name',
      case when v_is_creator then c.display_name else i.client_name end, 'snippet', left(v_body, 240)),
    'inquiry', 'message:' || v_id);
  return v_id;
end $$;

create or replace function public.delete_media(p_user_id uuid, p_media_id uuid) returns text
language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.creators; v_path text;
begin
  c := public.creator_for_user(p_user_id);
  delete from public.media where id = p_media_id and creator_id = c.id returning storage_path into v_path;
  if not found then raise exception using message = 'not_found'; end if;
  perform public.refresh_rank(c.id);
  -- still the avatar or cover: keep the file (the caller deletes only what is returned)
  if v_path is not null and public.is_file_in_use(v_path) then v_path := null; end if;
  return v_path;
end $$;

create or replace function public.is_public_file(p_name text) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (
    select 1 from public.creators c
     where c.status in ('trialing', 'active', 'past_due')
       and (c.avatar_path = p_name or c.cover_path = p_name
            or exists (select 1 from public.media m
                        where m.creator_id = c.id and m.storage_path = p_name and m.status = 'approved')))
$$;

create or replace function public.public_image_ok(p_path text) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare v_creator uuid;
begin
  if p_path is null or p_path !~
     '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    return false;
  end if;
  v_creator := split_part(p_path, '/', 1)::uuid;
  return exists (
    select 1 from public.creators c
     where c.id = v_creator
       and c.status in ('trialing', 'active', 'past_due')
       and (c.avatar_path = p_path
            or c.cover_path = p_path
            or exists (select 1 from public.media m
                        where m.creator_id = c.id and m.kind = 'image'
                          and m.storage_path = p_path and m.status = 'approved')));
end $$;

revoke execute on function public.public_image_ok(text) from public, anon, authenticated;

drop policy if exists media_owner_insert on storage.objects;
create policy media_owner_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'media'
    and public.owns_creator(public.storage_creator_id(name))
    and public.media_file_count(public.storage_creator_id(name)) < 60
    and not public.is_path_referenced(name)   -- never upload under a name already in use or under review
  );

drop table if exists public.message_notify;
drop function if exists public.creator_can_upload(uuid);
drop function if exists public.is_approved_image(uuid, text);
drop function if exists public.founding_status();
drop function if exists public.set_signup_intent(uuid, text);
drop trigger if exists creators_submitted on public.creators;
drop function if exists public.creators_mark_submitted();
alter table public.creators drop column if exists submitted_at;
alter table public.profiles drop column if exists signup_intent;

commit;
