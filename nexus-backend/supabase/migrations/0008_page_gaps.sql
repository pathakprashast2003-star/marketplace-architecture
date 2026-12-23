-- Kinlo backend: reads and one write the app pages were missing (phase 4B).
--   * admin_moderation_queue: the moderation queue with the creator's name and slug on every item.
--   * admin_list_creators: adds hidden_note / hidden_at (the reason an admin typed when hiding).
--   * inquiry_thread: a client's view adds other.id (to report the creator) and `review` (can I review yet?).
--   * creator_reviews: the signed-in creator's own reviews, with their dispute state.
--   * delete_claim: a creator removes one of their own claims.
--   * list_saved_ids: every creator id I saved (up to 1000), for the hearts on public pages.
-- Same rules as before: server only (service role); the API proves who is calling and passes the id in.
-- Rollback: supabase/rollback/0008_down.sql (puts the 0006 versions back; no data is changed).
begin;

-- ── Admin: what is waiting for a person, with the creator each item belongs to ──
-- Same filters and caps as the old route: pending media, pending or disputed reviews, open reports,
-- unverified claims; oldest first, 100 of each. A report's creator is the creator it is about
-- (directly, or through the media, review, inquiry or message it names); null when that is gone.
create function public.admin_moderation_queue(p_admin_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
begin
  perform public.require_admin(p_admin_id);
  return jsonb_build_object(
    'media', coalesce((select jsonb_agg(jsonb_build_object(
        'id', m.id, 'creator_id', m.creator_id, 'kind', m.kind, 'storage_path', m.storage_path, 'url', m.url,
        'provider', m.provider, 'created_at', m.created_at,
        'creator', jsonb_build_object('id', c.id, 'display_name', c.display_name, 'slug', c.slug, 'status', c.status))
        order by m.created_at, m.id)
      from (select * from public.media where status = 'pending' order by created_at, id limit 100) m
      join public.creators c on c.id = m.creator_id), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'creator_id', r.creator_id, 'rating', r.rating, 'body', r.body, 'status', r.status,
        'suspect', r.suspect, 'dispute_reason', r.dispute_reason, 'dispute_open', r.dispute_open,
        'created_at', r.created_at,
        'creator', jsonb_build_object('id', c.id, 'display_name', c.display_name, 'slug', c.slug, 'status', c.status))
        order by r.created_at, r.id)
      from (select * from public.reviews where status = 'pending' or dispute_open
             order by created_at, id limit 100) r
      join public.creators c on c.id = r.creator_id), '[]'::jsonb),
    'reports', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'target_type', p.target_type, 'target_id', p.target_id, 'reason', p.reason,
        'created_at', p.created_at,
        'creator', case when c.id is null then null else
                   jsonb_build_object('id', c.id, 'display_name', c.display_name, 'slug', c.slug, 'status', c.status) end)
        order by p.created_at, p.id)
      from (select * from public.reports where status = 'open' order by created_at, id limit 100) p
      left join lateral (
        select x.* from public.creators x
         where x.id = case p.target_type
                 when 'creator' then p.target_id
                 when 'media' then (select creator_id from public.media where id = p.target_id)
                 when 'review' then (select creator_id from public.reviews where id = p.target_id)
                 when 'inquiry' then (select creator_id from public.inquiries where id = p.target_id)
                 when 'message' then (select i.creator_id from public.messages g
                                        join public.inquiries i on i.id = g.inquiry_id where g.id = p.target_id)
               end) c on true), '[]'::jsonb),
    'claims', coalesce((select jsonb_agg(jsonb_build_object(
        'id', k.id, 'creator_id', k.creator_id, 'claim', k.claim, 'created_at', k.created_at,
        'creator', jsonb_build_object('id', c.id, 'display_name', c.display_name, 'slug', c.slug, 'status', c.status))
        order by k.created_at, k.id)
      from (select * from public.creator_claims where not verified order by created_at, id limit 100) k
      join public.creators c on c.id = k.creator_id), '[]'::jsonb));
end $$;

-- ── Admin: every creator, any status (0006) + why an admin hid them ─────────
-- hidden_note / hidden_at: the reason typed on the latest "hide" in admin_log, only while the creator
-- is hidden by an admin (null otherwise, or when no reason was typed).
create or replace function public.admin_list_creators(p_admin_id uuid, p_q text, p_status text, p_limit int, p_offset int)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_q text := nullif(lower(btrim(left(coalesce(p_q, ''), 254))), '');
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 50);
  v_offset int := least(greatest(coalesce(p_offset, 0), 0), 100000);
  v_total bigint;
  v_items jsonb;
begin
  perform public.require_admin(p_admin_id);
  if p_status is not null and p_status not in
     ('applied', 'approved', 'trialing', 'active', 'past_due', 'hidden', 'canceled', 'rejected') then
    raise exception using message = 'invalid:status';
  end if;
  with m as (
    select c.id, c.slug, c.display_name, lower(u.email) as email, c.status::text as status, c.hidden_reason,
           c.canceled_reason, c.category_slug, c.city, c.founding_number, c.approved_at, c.needs_review,
           c.created_at, c.updated_at, b.stripe_status, b.trial_ends_at, b.past_due_since, b.cancel_at_period_end
      from public.creators c
      left join auth.users u on u.id = c.user_id
      left join public.creator_billing b on b.creator_id = c.id
     where (p_status is null or c.status::text = p_status)
       and (v_q is null or position(v_q in lower(c.display_name || ' ' || c.slug || ' ' || coalesce(u.email, ''))) > 0)
  ), page as (
    select m.*, count(*) over () as total from m order by m.created_at desc, m.id limit v_limit offset v_offset
  ), noted as (
    select p.*, h.note as hidden_note, h.at as hidden_at
      from page p
      left join lateral (
        select nullif(btrim(l.detail ->> 'reason'), '') as note, l.created_at as at
          from public.admin_log l
         where p.status = 'hidden' and p.hidden_reason = 'admin'
           and l.target_type = 'creator' and l.target_id = p.id::text and l.action = 'hide'
         order by l.created_at desc, l.id desc limit 1) h on true
  )
  select coalesce(max(total), 0), coalesce(jsonb_agg(to_jsonb(noted) - 'total' order by created_at desc, id), '[]'::jsonb)
    into v_total, v_items from noted;
  if v_total = 0 and v_offset > 0 then
    select count(*) into v_total from public.creators c left join auth.users u on u.id = c.user_id
     where (p_status is null or c.status::text = p_status)
       and (v_q is null or position(v_q in lower(c.display_name || ' ' || c.slug || ' ' || coalesce(u.email, ''))) > 0);
  end if;
  return jsonb_build_object('total', v_total, 'items', v_items);
end $$;

-- admin_log lookups by target (hide notes above, history in admin_creator_detail)
create index if not exists admin_log_target_idx on public.admin_log (target_type, target_id, created_at desc);

-- ── One conversation (0006) + other.id and review state for the client ──────
-- other.id: the creator's id, so the client can report the profile (POST /api/reports target_type 'creator').
-- review (client view only; null for the creator): the same rules as submit_review, worked out in advance.
--   already_reviewed: this client already reviewed this inquiry (status = that review's status).
--   eligible_from: when a review becomes possible (7 days after the inquiry and after the account was
--     made), or null when it never will (no reply yet, or not allowed).
--   can_review_now: true when POST /api/reviews would pass these checks right now.
--   reason: null | 'already_reviewed' | 'not_eligible' | 'too_early'. A blocked inquiry is just
--     'not_eligible', the same as one with no reply, so a client is never told they were blocked.
create or replace function public.inquiry_thread(p_user_id uuid, p_inquiry_id uuid, p_before uuid, p_limit int)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  i public.inquiries;
  c public.creators;
  v_as text;
  v_status text;
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 50);
  v_cur_at timestamptz;
  v_cur_id uuid;
  v_rows jsonb;
  v_more boolean;
  v_review jsonb;
  v_rev_status text;
  v_from timestamptz;
  v_reason text;
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select * into i from public.inquiries where id = p_inquiry_id;
  if not found then raise exception using message = 'not_found'; end if;
  select * into c from public.creators where id = i.creator_id;
  if c.user_id = p_user_id then v_as := 'creator';
  elsif i.client_user_id = p_user_id then v_as := 'client';
  else raise exception using message = 'not_found';
  end if;
  v_status := case when v_as = 'client' and i.status = 'blocked' then 'closed' else i.status end;

  if p_before is not null then
    select m.created_at, m.id into v_cur_at, v_cur_id from public.messages m
     where m.id = p_before and m.inquiry_id = p_inquiry_id;
    if v_cur_id is null then raise exception using message = 'invalid:before'; end if;
  end if;

  with page as (
    select m.id, m.sender_user_id, m.body, m.created_at from public.messages m
     where m.inquiry_id = p_inquiry_id
       and (v_cur_id is null or (m.created_at, m.id) < (v_cur_at, v_cur_id))
     order by m.created_at desc, m.id desc
     limit v_limit + 1
  ), numbered as (
    select p.*, row_number() over (order by p.created_at desc, p.id desc) as rn from page p
  )
  select coalesce(jsonb_agg(jsonb_build_object(
            'id', n.id,
            'sender', case when n.sender_user_id = p_user_id then 'me' else 'them' end,
            'body', n.body,
            'created_at', n.created_at) order by n.created_at, n.id) filter (where n.rn <= v_limit), '[]'::jsonb),
         coalesce(bool_or(n.rn > v_limit), false)
    into v_rows, v_more
    from numbered n;

  if v_as = 'client' then
    select r.status into v_rev_status from public.reviews r where r.inquiry_id = i.id and r.author_user_id = p_user_id;
    if v_rev_status is not null then
      v_reason := 'already_reviewed';
    elsif i.first_reply_at is null or i.status = 'blocked' then
      v_reason := 'not_eligible';
    else
      v_from := greatest(i.created_at, (select u.created_at from auth.users u where u.id = p_user_id)) + interval '7 days';
      if v_from > now() then v_reason := 'too_early'; end if;
    end if;
    v_review := jsonb_build_object(
      'already_reviewed', v_rev_status is not null,
      'status', v_rev_status,
      'eligible_from', v_from,
      'can_review_now', v_reason is null,
      'reason', v_reason);
  end if;

  return jsonb_build_object(
    'as', v_as,
    'inquiry', jsonb_build_object(
      'id', i.id, 'status', v_status, 'created_at', i.created_at, 'first_reply_at', i.first_reply_at,
      'brief', jsonb_build_object('event_date', i.event_date, 'date_flexible', i.date_flexible,
                                  'budget', i.budget, 'people_count', i.people_count,
                                  -- the phone number the client chose to give this creator
                                  'phone', i.phone)),
    'other', case when v_as = 'creator'
                  then jsonb_build_object('name', i.client_name)
                  else jsonb_build_object('id', c.id, 'name', c.display_name, 'slug', c.slug, 'avatar_path', c.avatar_path,
                                          'category_slug', c.category_slug, 'city', c.city,
                                          'available', c.status in ('trialing', 'active', 'past_due')) end,
    'can_reply', i.status not in ('blocked', 'closed'),
    'messages', v_rows,
    'has_more', v_more,
    'next_before', case when v_more then v_rows -> 0 ->> 'id' else null end,
    'review', v_review);
end $$;

-- ── The signed-in creator's own reviews, newest first ───────────────────────
-- Any creator status (a rejected applicant simply has none). `suspect` and the author's account stay
-- private; the reviewer is shown by the name they gave on the inquiry, as in the inbox.
-- can_dispute: the same rule as dispute_review (once, while pending or published).
create function public.creator_reviews(p_user_id uuid, p_limit int, p_offset int)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_creator uuid;
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset int := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_total bigint;
  v_items jsonb;
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select c.id into v_creator from public.creators c where c.user_id = p_user_id;
  if v_creator is null then raise exception using message = 'not_a_creator'; end if;
  select count(*) into v_total from public.reviews where creator_id = v_creator;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'inquiry_id', r.inquiry_id, 'rating', r.rating, 'body', r.body, 'status', r.status,
           'created_at', r.created_at, 'client_name', i.client_name,
           'disputed', r.disputed_at is not null, 'disputed_at', r.disputed_at,
           'dispute_reason', r.dispute_reason, 'dispute_open', r.dispute_open,
           'can_dispute', r.disputed_at is null and r.status in ('pending', 'published'))
           order by r.created_at desc, r.id), '[]'::jsonb)
    into v_items
    from (select * from public.reviews where creator_id = v_creator
           order by created_at desc, id limit v_limit offset v_offset) r
    join public.inquiries i on i.id = r.inquiry_id;
  -- published average, for the page header (rejected and pending ones do not count)
  return jsonb_build_object('total', v_total, 'items', v_items,
    'published', (select jsonb_build_object('count', count(*), 'average', round(avg(rating)::numeric, 2))
                    from public.reviews where creator_id = v_creator and status = 'published'));
end $$;
create index if not exists reviews_creator_all_idx on public.reviews (creator_id, created_at desc);

-- ── A creator deletes one of their own claims ───────────────────────────────
-- Someone else's claim (or one that does not exist) is not_found, so ids cannot be probed.
create function public.delete_claim(p_user_id uuid, p_claim_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
declare c public.creators;
begin
  c := public.creator_for_user(p_user_id);
  delete from public.creator_claims where id = p_claim_id and creator_id = c.id;
  if not found then raise exception using message = 'not_found'; end if;
end $$;

-- ── Every creator id I saved (newest first, at most 1000) ───────────────────
-- Ids only: public pages already have the cards; this just fills in the hearts.
create function public.list_saved_ids(p_user_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare v_total bigint; v_ids jsonb;
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select count(*) into v_total from public.saves where user_id = p_user_id;
  select coalesce(jsonb_agg(creator_id order by created_at desc, creator_id), '[]'::jsonb) into v_ids
    from (select creator_id, created_at from public.saves where user_id = p_user_id
           order by created_at desc, creator_id limit 1000) s;
  return jsonb_build_object('total', v_total, 'ids', v_ids, 'truncated', v_total > 1000);
end $$;

-- ── Server only ─────────────────────────────────────────────────────────────
revoke execute on function public.admin_moderation_queue(uuid),
  public.admin_list_creators(uuid, text, text, int, int), public.inquiry_thread(uuid, uuid, uuid, int),
  public.creator_reviews(uuid, int, int), public.delete_claim(uuid, uuid), public.list_saved_ids(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_moderation_queue(uuid),
  public.admin_list_creators(uuid, text, text, int, int), public.inquiry_thread(uuid, uuid, uuid, int),
  public.creator_reviews(uuid, int, int), public.delete_claim(uuid, uuid), public.list_saved_ids(uuid)
  to service_role;

commit;
