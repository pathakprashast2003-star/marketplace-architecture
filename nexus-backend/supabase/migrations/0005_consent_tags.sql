-- Nexus backend 0005: terms consent record, adult confirmation for clients, admin reset of a
-- mistaken birth date, gear/specialty tags and Vimeo/YouTube links.
-- Rollback: supabase/rollback/0005_down.sql
begin;

insert into public.app_settings (key, value) values
  ('terms_version', '"2026-12-23"'),          -- bump when the Terms change; everyone accepts again
  ('adult_statement_version', '"v1"')         -- the wording of "I confirm I am 18 or older"
on conflict (key) do nothing;

-- ── Consent records: who accepted what, which version, when ────────────────
create table public.consents (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('terms', 'adult')),
  version text not null check (char_length(version) between 1 and 40),
  accepted_at timestamptz not null default now(),
  ip_hash text check (char_length(ip_hash) <= 128),
  source text check (char_length(source) <= 20),     -- where it was accepted: email_code, google, form, inquiry, apply
  primary key (user_id, kind, version)
);

-- Set by an admin reset: this person must type a real birth date; an "I'm 18+" tick is not enough.
alter table public.profiles add column dob_required boolean not null default false;
grant select (dob_required) on public.profiles to authenticated;

alter table public.consents enable row level security;
revoke all on public.consents from anon, authenticated, public;
grant select on public.consents to authenticated;
create policy consents_own on public.consents for select to authenticated using (user_id = (select auth.uid()));
grant all on public.consents to service_role;

create function public.has_consent(p_user_id uuid, p_kind text) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select exists (select 1 from public.consents
                  where user_id = p_user_id and kind = p_kind
                    and version = case p_kind when 'terms' then public.setting_text('terms_version', '')
                                              else public.setting_text('adult_statement_version', 'v1') end)
$$;

-- Records an acceptance. Only the version shown right now is accepted. A person whose birth date
-- says they are under 18 (or who is blocked) cannot confirm they are an adult.
create function public.record_consent(p_user_id uuid, p_kind text, p_version text, p_ip_hash text, p_source text)
returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_current text; v_gate public.age_gate; v_dob date; v_dob_required boolean;
begin
  if p_user_id is null or not exists (select 1 from auth.users where id = p_user_id) then
    raise exception using message = 'unauthenticated';
  end if;
  if p_kind is null or p_kind not in ('terms', 'adult') then raise exception using message = 'invalid:kind'; end if;
  v_current := case p_kind when 'terms' then public.setting_text('terms_version', '')
                           else public.setting_text('adult_statement_version', 'v1') end;
  if p_version is distinct from v_current then raise exception using message = 'terms_outdated'; end if;
  if p_kind = 'adult' then
    select age_gate, date_of_birth, dob_required into v_gate, v_dob, v_dob_required from public.profiles where id = p_user_id;
    if v_gate = 'blocked' or (v_gate = 'passed' and (v_dob is null or v_dob > current_date - interval '18 years')) then
      raise exception using message = 'age_restricted';
    end if;
    if v_gate = 'pending' and v_dob_required then raise exception using message = 'age_gate_required'; end if;
  end if;
  insert into public.consents (user_id, kind, version, ip_hash, source)
  values (p_user_id, p_kind, p_version, left(p_ip_hash, 128), left(p_source, 20))
  on conflict do nothing;
end $$;

create function public.require_current_terms(p_user_id uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, public as $$
begin
  if not public.has_consent(p_user_id, 'terms') then raise exception using message = 'terms_required'; end if;
end $$;

-- For clients (inquiries, contact details, reviews): a verified email, and either a birth date
-- showing 18+ or a confirmation "I am 18 or older". A birth date always wins over a confirmation.
-- Creators still go through require_verified_user (a real birth date) when they apply.
create function public.require_adult_client(p_user_id uuid) returns void
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare v_confirmed timestamptz; v_gate public.age_gate; v_dob date; v_dob_required boolean;
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select email_confirmed_at into v_confirmed from auth.users where id = p_user_id;
  if not found then raise exception using message = 'unauthenticated'; end if;
  if v_confirmed is null then raise exception using message = 'email_not_verified'; end if;
  select age_gate, date_of_birth, dob_required into v_gate, v_dob, v_dob_required from public.profiles where id = p_user_id;
  if v_gate = 'blocked' then raise exception using message = 'age_restricted'; end if;
  if v_gate = 'passed' then
    if v_dob is null or v_dob > current_date - interval '18 years' then
      raise exception using message = 'age_restricted';
    end if;
    return;
  end if;
  if v_dob_required then raise exception using message = 'age_gate_required'; end if;
  if not public.has_consent(p_user_id, 'adult') then
    raise exception using message = 'adult_confirmation_required';
  end if;
end $$;

-- ── Admin: undo a birth-date mistake ───────────────────────────────────────
-- Only for people the gate stopped (blocked, or a date under 18). They can then enter their date
-- once more, and must type a real date (an "I'm 18+" tick no longer counts for them). Any earlier
-- tick is deleted. The admin must give a reason (for example "sent ID, typed 2016 for 2006"); it is
-- logged with the earlier birth year. At most two resets per person.
create function public.admin_reset_age_gate(p_admin_id uuid, p_email text, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_uid uuid; v_n int; v public.profiles; v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public.require_admin(p_admin_id);
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then raise exception using message = 'invalid:reason'; end if;
  select count(*), min(id::text)::uuid into v_n, v_uid from auth.users where lower(email) = lower(btrim(coalesce(p_email, '')));
  if v_n = 0 then raise exception using message = 'not_found'; end if;
  if v_n > 1 then raise exception using message = 'invalid_state'; end if;   -- ambiguous: fix by hand
  if (select count(*) from public.admin_log where action = 'reset_age_gate' and target_id = v_uid::text) >= 2 then
    raise exception using message = 'limit_reached';
  end if;
  select * into v from public.profiles where id = v_uid for update;
  if not found then raise exception using message = 'not_found'; end if;
  if not (v.age_gate = 'blocked'
          or (v.age_gate = 'passed' and (v.date_of_birth is null or v.date_of_birth > current_date - interval '18 years'))) then
    raise exception using message = 'invalid_state';
  end if;
  update public.profiles set age_gate = 'pending', date_of_birth = null, dob_required = true where id = v_uid;
  delete from public.consents where user_id = v_uid and kind = 'adult';
  perform public.log_admin(p_admin_id, 'reset_age_gate', 'user', v_uid::text,
    jsonb_build_object('reason', v_reason, 'previous', v.age_gate::text,
                       'previous_birth_year', extract(year from v.date_of_birth)::int));
  perform public.enqueue_email(public.user_email(v_uid), 'age_gate_reset', '{}'::jsonb, 'account',
    'age_reset:' || v_uid || ':' || extract(epoch from clock_timestamp())::bigint);
end $$;

-- ── Tags (gear, specialties) and video links ──────────────────────────────
-- A tag: 2-40 characters, starts with a letter or digit; letters, digits, spaces and . + & ' / # -
create function public.tags_ok(p_tags text[]) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select p_tags is not null
     and cardinality(p_tags) <= 15
     and not exists (select 1 from unnest(p_tags) t
                      where t is null or t !~ '^[A-Za-z0-9][A-Za-z0-9 .+&''/#-]{1,39}$' or t ~ '\s$' or t ~ '\s\s')
     and (select count(distinct lower(t)) from unnest(p_tags) t) = cardinality(p_tags)
$$;

-- JSON array of strings → trimmed, single-spaced, first spelling of each kept. NULL if not an array of strings.
create function public.normalise_tags(p jsonb) returns text[]
language plpgsql immutable set search_path = pg_catalog as $$
declare v text[];
begin
  if p is null or jsonb_typeof(p) <> 'array' then return null; end if;
  if exists (select 1 from jsonb_array_elements(p) e where jsonb_typeof(e) <> 'string') then return null; end if;
  select coalesce(array_agg(t order by ord), '{}') into v
    from (select distinct on (lower(t)) t, ord
            from (select btrim(regexp_replace(e, '\s+', ' ', 'g')) as t, ord
                    from jsonb_array_elements_text(p) with ordinality as x(e, ord)) s
           where t <> ''
           order by lower(t), ord) d;
  return v;
end $$;

-- Links saved before this migration may contain characters the new safety rule refuses.
-- Percent-encode them first (same as a browser would), so adding the rule cannot fail on old rows.
create function public.encode_link_chars(p text) returns text
language sql immutable set search_path = pg_catalog as $$
  select replace(replace(replace(replace(replace(replace(p, '\', '%5C'), '"', '%22'), '''', '%27'), '<', '%3C'), '>', '%3E'), '`', '%60')
$$;
-- Without the touch trigger: this clean-up must not make every creator look recently active (ranking).
alter table public.creators disable trigger creators_touch;
update public.creators set
  portfolio_url = public.encode_link_chars(portfolio_url),
  website_url = public.encode_link_chars(website_url),
  instagram_url = public.encode_link_chars(instagram_url)
 where (coalesce(portfolio_url, '') || coalesce(website_url, '') || coalesce(instagram_url, '')) ~ '["''<>\\`]';
update public.creators set portfolio_key = public.portfolio_key(portfolio_url)
 where portfolio_url is not null and portfolio_key is distinct from public.portfolio_key(portfolio_url);
alter table public.creators enable trigger creators_touch;
drop function public.encode_link_chars(text);

alter table public.creators
  add column tags text[] not null default '{}',
  add column vimeo_url text check (vimeo_url ~* '^https://(www\.|player\.)?vimeo\.com/[^\s]+$' and char_length(vimeo_url) <= 300),
  add column youtube_url text check (youtube_url ~* '^https://((www|m)\.)?(youtube\.com|youtu\.be)/[^\s]+$' and char_length(youtube_url) <= 300),
  add constraint creators_tags_ok check (public.tags_ok(tags)),
  -- no link may contain a quote, angle bracket or backslash (cannot break out of an HTML attribute)
  add constraint creators_links_safe check (
    (coalesce(portfolio_url, '') || coalesce(website_url, '') || coalesce(instagram_url, '')
     || coalesce(vimeo_url, '') || coalesce(youtube_url, '')) !~ '["''<>\\`]');

grant select (tags, vimeo_url, youtube_url) on public.creators to authenticated;

-- ── Changed rules: the 0002 versions plus the new checks ─────────────────────
create or replace function public.submit_application(
  p_user_id uuid, p_display_name text, p_category text, p_city text, p_region text, p_country text,
  p_portfolio_url text, p_works_remote boolean, p_starting_price_cents int, p_headline text,
  p_utm_source text, p_ref_code text, p_ip_hash text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_existing public.creators;
  v_id uuid;
  v_key text := public.portfolio_key(p_portfolio_url);
  v_dup uuid;
begin
  perform public.require_verified_user(p_user_id, 18);
  perform public.require_current_terms(p_user_id);
  if v_key is null then raise exception using message = 'invalid:portfolio_url'; end if;
  if not exists (select 1 from public.categories where slug = p_category) then
    raise exception using message = 'invalid:category';
  end if;

  select * into v_existing from public.creators where user_id = p_user_id for update;
  select id into v_dup from public.creators
   where portfolio_key = v_key and user_id <> p_user_id order by created_at limit 1;

  if v_existing.id is not null then
    if not (v_existing.status = 'rejected'
            or (v_existing.status = 'canceled' and v_existing.canceled_reason = 'approval_expired')) then
      raise exception using message = 'already_applied';
    end if;
    if v_existing.applications_count >= 3 then
      raise exception using message = 'too_many_applications';
    end if;
    update public.creators set
      status = 'applied', canceled_reason = null, reject_reason = null,
      display_name = btrim(p_display_name), category_slug = p_category, city = btrim(p_city),
      region = nullif(btrim(p_region), ''), country = nullif(btrim(p_country), ''),
      portfolio_url = btrim(p_portfolio_url), portfolio_key = v_key, duplicate_of = v_dup,
      works_remote = coalesce(p_works_remote, false), starting_price_cents = p_starting_price_cents,
      headline = nullif(btrim(p_headline), ''), applications_count = applications_count + 1
    where id = v_existing.id;
    update public.creator_billing set apply_ip_hash = p_ip_hash where creator_id = v_existing.id;
    v_id := v_existing.id;
  else
    begin
      insert into public.creators (user_id, slug, display_name, category_slug, city, region, country,
        portfolio_url, portfolio_key, duplicate_of, works_remote, starting_price_cents, headline, utm_source, ref_code)
      values (p_user_id, public.make_slug(p_display_name), btrim(p_display_name), p_category, btrim(p_city),
        nullif(btrim(p_region), ''), nullif(btrim(p_country), ''), btrim(p_portfolio_url), v_key, v_dup,
        coalesce(p_works_remote, false), p_starting_price_cents, nullif(btrim(p_headline), ''),
        nullif(btrim(p_utm_source), ''), nullif(btrim(p_ref_code), ''))
      returning id into v_id;
    exception when unique_violation then
      raise exception using message = 'already_applied';
    end;
    insert into public.creator_billing (creator_id, apply_ip_hash) values (v_id, p_ip_hash);
  end if;

  update public.user_roles set role = 'creator', updated_at = now()
   where user_id = p_user_id and role = 'client';
  perform public.enqueue_email(public.user_email(p_user_id), 'application_received',
    jsonb_build_object('name', btrim(p_display_name)), 'account', 'app_received:' || v_id || ':' ||
    (select applications_count from public.creators where id = v_id));
  return v_id;
end $$;

create or replace function public.send_inquiry(
  p_user_id uuid, p_creator_id uuid, p_name text, p_event_date date, p_date_flexible boolean,
  p_budget text, p_phone text, p_people int, p_message text, p_ip_hash text
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.creators; v_id uuid; v_body text := btrim(coalesce(p_message, ''));
begin
  perform public.require_adult_client(p_user_id);
  perform public.require_current_terms(p_user_id);
  select * into c from public.creators where id = p_creator_id;
  if not found or c.status not in ('trialing', 'active', 'past_due') then
    raise exception using message = 'not_found';
  end if;
  if c.user_id = p_user_id then raise exception using message = 'forbidden'; end if;
  if exists (select 1 from public.blocks where creator_id = p_creator_id and blocked_user_id = p_user_id) then
    raise exception using message = 'forbidden';
  end if;
  if char_length(v_body) < 20 then raise exception using message = 'invalid:message'; end if;
  if not public.check_rate_limit('inq:pair:' || p_user_id || ':' || p_creator_id, 1, 86400)
     or not public.check_rate_limit('inq:user:' || p_user_id, 10, 86400)
     or not public.check_rate_limit('inq:creator:' || p_creator_id, 60, 86400) then
    raise exception using message = 'rate_limited';
  end if;

  insert into public.inquiries (creator_id, client_user_id, client_name, event_date, date_flexible,
    budget, phone, people_count, ip_hash)
  values (p_creator_id, p_user_id, btrim(p_name), p_event_date, coalesce(p_date_flexible, false),
    nullif(btrim(p_budget), ''), nullif(btrim(p_phone), ''), p_people, p_ip_hash)
  returning id into v_id;
  insert into public.messages (inquiry_id, sender_user_id, body) values (v_id, p_user_id, v_body);

  -- Saved first; the email is queued and retried separately. The inbox is the backup.
  perform public.enqueue_email(public.user_email(c.user_id), 'inquiry_new',
    jsonb_build_object('inquiry_id', v_id, 'creator_name', c.display_name, 'client_name', btrim(p_name),
      'event_date', p_event_date, 'budget', nullif(btrim(p_budget), ''), 'snippet', left(v_body, 240)),
    'inquiry', 'inquiry:' || v_id);
  return v_id;
end $$;

create or replace function public.get_creator_contact(p_user_id uuid, p_creator_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare b public.creator_billing;
begin
  perform public.require_adult_client(p_user_id);
  perform public.require_current_terms(p_user_id);
  if not public.is_creator_visible(p_creator_id) then raise exception using message = 'not_found'; end if;
  if not public.check_rate_limit('contact:user:' || p_user_id, 30, 86400) then
    raise exception using message = 'rate_limited';
  end if;
  select * into b from public.creator_billing where creator_id = p_creator_id;
  return jsonb_build_object('email', b.contact_email, 'phone', b.contact_phone);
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

create or replace function public.submit_review(p_user_id uuid, p_inquiry_id uuid, p_rating int, p_body text, p_ip_hash text)
returns uuid
language plpgsql security definer set search_path = pg_catalog, public as $$
declare i public.inquiries; c public.creators; v_id uuid; v_suspect boolean;
begin
  perform public.require_adult_client(p_user_id);
  select * into i from public.inquiries where id = p_inquiry_id;
  if not found or i.client_user_id <> p_user_id then raise exception using message = 'not_found'; end if;
  select * into c from public.creators where id = i.creator_id;
  if c.user_id = p_user_id then raise exception using message = 'forbidden'; end if;
  if i.first_reply_at is null or i.status = 'blocked' then raise exception using message = 'not_eligible'; end if;
  if i.created_at > now() - interval '7 days' then raise exception using message = 'too_early'; end if;
  if (select created_at from auth.users where id = p_user_id) > now() - interval '7 days' then
    raise exception using message = 'too_early';
  end if;
  select exists (select 1 from public.creator_billing b
                  where b.creator_id = i.creator_id and b.apply_ip_hash is not null
                    and b.apply_ip_hash in (p_ip_hash, i.ip_hash)) into v_suspect;
  begin
    insert into public.reviews (inquiry_id, creator_id, author_user_id, rating, body, suspect)
    values (p_inquiry_id, i.creator_id, p_user_id, p_rating, nullif(btrim(p_body), ''), v_suspect)
    returning id into v_id;
  exception when unique_violation then
    raise exception using message = 'already_reviewed';
  end;
  return v_id;
end $$;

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

drop function public.search_creators(text, text, text, boolean, int, int, int, int);
create function public.search_creators(
  p_q text default null, p_category text default null, p_city text default null,
  p_remote boolean default null, p_min_price int default null, p_max_price int default null,
  p_limit int default 24, p_offset int default 0, p_tag text default null
) returns table (
  id uuid, slug text, display_name text, headline text, category_slug text, city text, region text,
  works_remote boolean, starting_price_cents int, price_on_request boolean, avatar_path text,
  cover_path text, founding_number int, tags text[], total bigint
)
language sql stable security definer set search_path = pg_catalog, public as $$
  select c.id, c.slug, c.display_name, c.headline, c.category_slug, c.city, c.region, c.works_remote,
         c.starting_price_cents, c.price_on_request, c.avatar_path, c.cover_path, c.founding_number, c.tags,
         count(*) over () as total
    from public.creators c
    join public.creator_rank r on r.creator_id = c.id
   where c.status in ('trialing', 'active', 'past_due')
     and r.completeness >= public.setting_int('min_completeness', 40)
     and (p_category is null or c.category_slug = p_category)
     and (p_city is null or lower(c.city) = lower(btrim(left(p_city, 80))))
     and (p_remote is null or c.works_remote = p_remote)
     and (p_min_price is null or c.starting_price_cents >= p_min_price)
     and (p_max_price is null or c.starting_price_cents <= p_max_price)
     and (p_tag is null or btrim(p_tag) = '' or exists (
            select 1 from unnest(c.tags) t where lower(t) = lower(btrim(regexp_replace(left(p_tag, 80), '\s+', ' ', 'g')))))
     and (p_q is null or btrim(p_q) = '' or position(lower(btrim(left(p_q, 80))) in
            lower(c.display_name || ' ' || coalesce(c.headline, '') || ' ' || c.category_slug || ' ' || c.city || ' ' || array_to_string(c.tags, ' '))) > 0)
   order by case when public.setting_text('ranking_mode', 'launch') = 'weighted'
                 then r.weighted_score else r.launch_score end desc, c.id
   limit least(greatest(coalesce(p_limit, 24), 1), 50)
  offset least(greatest(coalesce(p_offset, 0), 0), 5000)
$$;

create or replace function public.creator_public(p_slug text) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare c public.creators;
begin
  select * into c from public.creators where slug = p_slug;
  if not found then return jsonb_build_object('state', 'not_found'); end if;
  if c.status not in ('trialing', 'active', 'past_due') then
    if c.status in ('hidden', 'canceled') and c.canceled_reason is distinct from 'approval_expired' then
      return jsonb_build_object('state', 'unavailable');
    end if;
    return jsonb_build_object('state', 'not_found');
  end if;
  return jsonb_build_object(
    'state', 'visible',
    'creator', jsonb_build_object('id', c.id, 'slug', c.slug, 'display_name', c.display_name,
      'headline', c.headline, 'about', c.about, 'category_slug', c.category_slug, 'city', c.city,
      'region', c.region, 'country', c.country, 'works_remote', c.works_remote,
      'starting_price_cents', c.starting_price_cents, 'price_on_request', c.price_on_request,
      'website_url', c.website_url, 'instagram_url', c.instagram_url,
      'vimeo_url', c.vimeo_url, 'youtube_url', c.youtube_url, 'tags', to_jsonb(c.tags), 'portfolio_url', c.portfolio_url,
      'avatar_path', c.avatar_path, 'cover_path', c.cover_path, 'founding_number', c.founding_number),
    'services', coalesce((select jsonb_agg(to_jsonb(s) - 'creator_id' order by s.sort, s.created_at)
                            from public.services s where s.creator_id = c.id), '[]'),
    'media', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'storage_path', m.storage_path,
                              'url', m.url, 'provider', m.provider) order by m.sort, m.created_at)
                         from public.media m where m.creator_id = c.id and m.status = 'approved'), '[]'),
    'claims', coalesce((select jsonb_agg(jsonb_build_object('claim', k.claim, 'verified', k.verified))
                          from public.creator_claims k where k.creator_id = c.id), '[]'),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('rating', v.rating, 'body', v.body, 'created_at', v.created_at)
                               order by v.created_at desc)
                           from public.reviews v where v.creator_id = c.id and v.status = 'published'), '[]'));
end $$;

-- ── Who may call what ──────────────────────────────────────────────────────
revoke execute on function public.has_consent(uuid, text), public.record_consent(uuid, text, text, text, text),
  public.require_current_terms(uuid), public.require_adult_client(uuid),
  public.admin_reset_age_gate(uuid, text, text), public.tags_ok(text[]), public.normalise_tags(jsonb),
  public.search_creators(text, text, text, boolean, int, int, int, int, text)
  from public, anon, authenticated;
grant execute on function public.search_creators(text, text, text, boolean, int, int, int, int, text) to anon, authenticated;
grant execute on function public.has_consent(uuid, text), public.record_consent(uuid, text, text, text, text),
  public.require_current_terms(uuid), public.require_adult_client(uuid),
  public.admin_reset_age_gate(uuid, text, text), public.tags_ok(text[]), public.normalise_tags(jsonb),
  public.search_creators(text, text, text, boolean, int, int, int, int, text)
  to service_role;

commit;
