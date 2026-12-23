-- Kinlo backend: phase 5 hardening.
--   * Avatar / cover: must be one of the creator's own APPROVED gallery images. The public image check
--     (public_image_ok) and the storage read rule (is_public_file) serve only approved gallery images, so a
--     profile photo can never skip moderation. Existing avatar/cover paths that are not approved images are
--     registered as pending gallery images (for a person to check) and taken off the profile.
--     Deleting the gallery image that is the avatar/cover also takes it off the profile.
--   * Storage uploads: refused while the creator's application is rejected.
--   * post_message: at most 30 messages an hour per person per thread; at most one "new message" email
--     per thread per recipient every 15 minutes (table message_notify).
--   * founding_status(): open spots and the real total in one read.
--   * creators.submitted_at: when the latest application was sent (set on every submit; old rows = created_at).
--   * profiles.signup_intent: 'creator' | 'client' | null, the sign-up path the person last chose.
-- Server only (service role) unless noted. Rollback: supabase/rollback/0009_down.sql.
begin;

-- ── submitted_at ─────────────────────────────────────────────────────────────
alter table public.creators add column submitted_at timestamptz;
alter table public.creators disable trigger creators_touch;
update public.creators set submitted_at = created_at where submitted_at is null;
alter table public.creators enable trigger creators_touch;
alter table public.creators alter column submitted_at set default now(), alter column submitted_at set not null;
grant select (submitted_at) on public.creators to authenticated;

-- submit_application is the only thing that moves a creator into 'applied' (new row: the default above).
create function public.creators_mark_submitted() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.status = 'applied' and old.status is distinct from 'applied' then
    new.submitted_at := now();
  end if;
  return new;
end $$;
create trigger creators_submitted before update of status on public.creators
  for each row execute function public.creators_mark_submitted();

-- ── signup_intent ────────────────────────────────────────────────────────────
alter table public.profiles add column signup_intent text check (signup_intent in ('creator', 'client'));
grant select (signup_intent) on public.profiles to authenticated;

create function public.set_signup_intent(p_user_id uuid, p_intent text) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_intent is null or p_intent not in ('creator', 'client') then
    raise exception using message = 'invalid:intent';
  end if;
  update public.profiles set signup_intent = p_intent
   where id = p_user_id and signup_intent is distinct from p_intent;
end $$;

-- ── Founding: open and total together ────────────────────────────────────────
create function public.founding_status() returns jsonb
language sql stable security definer set search_path = pg_catalog, public as $$
  select jsonb_build_object(
    'open', greatest(0, least(public.setting_int('founding_limit', 100), 100) - (next_number - 1)),
    'total', greatest(0, least(public.setting_int('founding_limit', 100), 100)))
    from public.founding_counter where id
$$;

-- ── Images: avatar / cover only from approved gallery images ─────────────────
create function public.is_approved_image(p_creator_id uuid, p_path text) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (select 1 from public.media m
                  where m.creator_id = p_creator_id and m.kind = 'image'
                    and m.storage_path = p_path and m.status = 'approved')
$$;

create or replace function public.update_creator_profile(p_user_id uuid, p_patch jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.creators; v_big boolean; v_key text; v_tags text[];
begin
  c := public.creator_for_user(p_user_id);
  if p_patch ? 'category_slug' and not exists
     (select 1 from public.categories where slug = p_patch ->> 'category_slug') then
    raise exception using message = 'invalid:category';
  end if;
  -- Avatar and cover: only one of this creator's own APPROVED gallery images (or null to remove).
  -- Upload it as a gallery image first (POST /api/creator/media); once a person approves it, it can be picked.
  if p_patch ? 'avatar_path' and p_patch ->> 'avatar_path' is not null
     and not public.is_approved_image(c.id, p_patch ->> 'avatar_path') then
    raise exception using message = 'image_not_approved';
  end if;
  if p_patch ? 'cover_path' and p_patch ->> 'cover_path' is not null
     and not public.is_approved_image(c.id, p_patch ->> 'cover_path') then
    raise exception using message = 'image_not_approved';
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

-- Deleting the gallery image that is the avatar or cover also takes it off the profile (it could no longer
-- be shown), and the file is then deleted like any other.
create or replace function public.delete_media(p_user_id uuid, p_media_id uuid) returns text
language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.creators; v_path text;
begin
  c := public.creator_for_user(p_user_id);
  delete from public.media where id = p_media_id and creator_id = c.id returning storage_path into v_path;
  if not found then raise exception using message = 'not_found'; end if;
  if v_path is not null and (c.avatar_path = v_path or c.cover_path = v_path) then
    update public.creators set avatar_path = nullif(avatar_path, v_path), cover_path = nullif(cover_path, v_path)
     where id = c.id;
  end if;
  perform public.refresh_rank(c.id);
  if v_path is not null and public.is_file_in_use(v_path) then v_path := null; end if;
  return v_path;
end $$;

-- Public = an approved gallery image of a live creator (the avatar and cover are always one of those).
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
       and public.is_approved_image(c.id, p_path));
end $$;

create or replace function public.is_public_file(p_name text) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (
    select 1 from public.creators c
      join public.media m on m.creator_id = c.id
     where c.status in ('trialing', 'active', 'past_due')
       and m.kind = 'image' and m.storage_path = p_name and m.status = 'approved')
$$;

-- Existing avatar/cover paths that are not approved images: register the file as a pending gallery image
-- (so a person checks it) and take it off the profile. updated_at is left alone (it guards admin reviews).
insert into public.media (creator_id, kind, storage_path, status)
select distinct c.id, 'image', p.path, 'pending'
  from public.creators c
  cross join lateral (values (c.avatar_path), (c.cover_path)) as p(path)
 where p.path is not null
   and p.path like c.id || '/%' and p.path not like c.id || '/%/%' and p.path not like '%..%'
   and public.file_exists(p.path)
   and not exists (select 1 from public.media m where m.storage_path = p.path)
on conflict do nothing;
alter table public.creators disable trigger creators_touch;
update public.creators c set
  avatar_path = case when public.is_approved_image(c.id, c.avatar_path) then c.avatar_path end,
  cover_path = case when public.is_approved_image(c.id, c.cover_path) then c.cover_path end
 where (c.avatar_path is not null and not public.is_approved_image(c.id, c.avatar_path))
    or (c.cover_path is not null and not public.is_approved_image(c.id, c.cover_path));
alter table public.creators enable trigger creators_touch;

-- ── Storage: no uploads while the application is rejected ────────────────────
-- Answers only about the caller's own creator row (it runs inside the caller's storage request).
create function public.creator_can_upload(p_creator_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (select 1 from public.creators
                  where id = p_creator_id and user_id = (select auth.uid()) and status <> 'rejected')
$$;

drop policy media_owner_insert on storage.objects;
create policy media_owner_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'media'
    and public.owns_creator(public.storage_creator_id(name))
    and public.creator_can_upload(public.storage_creator_id(name))
    and public.media_file_count(public.storage_creator_id(name)) < 60
    and not public.is_path_referenced(name)   -- never upload under a name already in use or under review
  );

-- ── Messages: notification throttle + per-thread cap ─────────────────────────
create table public.message_notify (
  inquiry_id uuid not null references public.inquiries (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  last_sent_at timestamptz not null,
  primary key (inquiry_id, recipient_id)
);
create index message_notify_recipient_idx on public.message_notify (recipient_id);
alter table public.message_notify enable row level security;   -- server only: no policies
revoke all on public.message_notify from anon, authenticated, public;
grant all on public.message_notify to service_role;

create or replace function public.post_message(p_user_id uuid, p_inquiry_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare i public.inquiries; c public.creators; v_id uuid; v_is_creator boolean; v_to uuid; v_notify boolean;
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
  -- and at most 30 messages an hour from one person in one thread
  if not public.check_rate_limit('msg:thread:' || p_inquiry_id || ':' || p_user_id, 30, 3600) then
    raise exception using message = 'rate_limited';
  end if;

  insert into public.messages (inquiry_id, sender_user_id, body) values (p_inquiry_id, p_user_id, v_body)
  returning id into v_id;
  if v_is_creator and i.first_reply_at is null then      -- response speed counts real replies only
    update public.inquiries set first_reply_at = now(), status = 'replied' where id = p_inquiry_id;
  end if;
  v_to := case when v_is_creator then i.client_user_id else c.user_id end;
  -- At most one "new message" email per thread per recipient every 15 minutes. The inquiry row is locked
  -- above, so two messages at the same moment cannot both claim the slot.
  insert into public.message_notify as n (inquiry_id, recipient_id, last_sent_at)
  values (p_inquiry_id, v_to, now())
  on conflict (inquiry_id, recipient_id) do update set last_sent_at = now()
   where n.last_sent_at <= now() - interval '15 minutes'
  returning true into v_notify;
  if v_notify then
    perform public.enqueue_email(public.user_email(v_to), 'message_new',
      jsonb_build_object('inquiry_id', p_inquiry_id, 'from_name',
        case when v_is_creator then c.display_name else i.client_name end, 'snippet', left(v_body, 240)),
      'inquiry', 'message:' || v_id);
  end if;
  return v_id;
end $$;

-- ── Grants ───────────────────────────────────────────────────────────────────
revoke execute on function public.creators_mark_submitted(), public.set_signup_intent(uuid, text),
  public.founding_status(), public.is_approved_image(uuid, text), public.creator_can_upload(uuid)
  from public, anon, authenticated;
grant execute on function public.set_signup_intent(uuid, text), public.founding_status(),
  public.is_approved_image(uuid, text), public.creator_can_upload(uuid) to service_role;
-- The storage insert rule runs as the uploading user.
grant execute on function public.creator_can_upload(uuid) to authenticated;
-- create or replace keeps the existing grants of update_creator_profile, delete_media, public_image_ok,
-- is_public_file (anon + authenticated: storage read rule) and post_message.

commit;
