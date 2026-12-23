-- Kinlo backend: read functions for the app pages (inbox, thread, saved list, admin tables, analytics).
-- Like every other function here they run as the server only (service role). The API route first proves
-- who is calling (requireUser / requireAdmin) and passes that id in; each function returns only rows that
-- person may see. They exist because row-level security alone cannot show a client the name of the
-- creator they wrote to (creator rows are private to their owner), nor an admin a creator's sign-in email.
-- Nothing here changes data.
begin;

-- ── Inbox: the caller's inquiries, newest activity first ────────────────────
-- p_as: 'creator' (inquiries sent to my creator profile) or 'client' (inquiries I sent);
-- null = 'creator' if I have a creator profile, else 'client'.
-- A client never sees 'blocked': it shows as 'closed' (a blocked person is not told they were blocked).
create function public.list_inquiries(p_user_id uuid, p_as text, p_status text, p_limit int, p_offset int)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_as text := p_as;
  v_creator uuid;
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_offset int := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_total bigint;
  v_items jsonb;
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select c.id into v_creator from public.creators c where c.user_id = p_user_id;
  if v_as is null then v_as := case when v_creator is not null then 'creator' else 'client' end; end if;
  if v_as not in ('creator', 'client') then raise exception using message = 'invalid:as'; end if;
  if p_status is not null and p_status not in ('new', 'replied', 'closed', 'blocked') then
    raise exception using message = 'invalid:status';
  end if;
  if v_as = 'creator' and v_creator is null then raise exception using message = 'not_a_creator'; end if;

  with base as (
    select i.id, i.created_at, i.event_date, i.date_flexible, i.budget, i.people_count, i.client_name,
           c.display_name as creator_name, c.slug as creator_slug, c.avatar_path as creator_avatar,
           case when v_as = 'client' and i.status = 'blocked' then 'closed' else i.status end as shown_status
      from public.inquiries i
      join public.creators c on c.id = i.creator_id
     where (v_as = 'creator' and i.creator_id = v_creator)
        or (v_as = 'client' and i.client_user_id = p_user_id)
  ), filtered as (
    select b.*, lm.body as last_body, lm.created_at as last_at, lm.sender_user_id as last_sender
      from base b
      left join lateral (
        select m.body, m.created_at, m.sender_user_id from public.messages m
         where m.inquiry_id = b.id order by m.created_at desc, m.id desc limit 1) lm on true
     where p_status is null or b.shown_status = p_status
  ), counted as (
    select f.*, count(*) over () as total from filtered f
     order by coalesce(f.last_at, f.created_at) desc, f.id
     limit v_limit offset v_offset
  )
  select coalesce(max(total), 0),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', id,
           'status', shown_status,
           'created_at', created_at,
           'last_message_at', coalesce(last_at, created_at),
           'other', case when v_as = 'creator'
                         then jsonb_build_object('name', client_name)
                         else jsonb_build_object('name', creator_name, 'slug', creator_slug, 'avatar_path', creator_avatar) end,
           'brief', jsonb_build_object('event_date', event_date, 'date_flexible', date_flexible,
                                       'budget', budget, 'people_count', people_count),
           'last_message', case when last_at is null then null else jsonb_build_object(
                             'preview', left(last_body, 140),
                             'from', case when last_sender = p_user_id then 'me' else 'them' end) end)
           order by coalesce(last_at, created_at) desc, id), '[]'::jsonb)
    into v_total, v_items
    from counted;
  -- an offset past the end gives no rows, so the window count is lost; count again
  if v_total = 0 and v_offset > 0 then
    select count(*) into v_total from public.inquiries i
     where ((v_as = 'creator' and i.creator_id = v_creator) or (v_as = 'client' and i.client_user_id = p_user_id))
       and (p_status is null
            or (case when v_as = 'client' and i.status = 'blocked' then 'closed' else i.status end) = p_status);
  end if;
  return jsonb_build_object('as', v_as, 'total', v_total, 'items', v_items);
end $$;

-- ── One conversation. Only the client who sent it or the creator it was sent to; anyone else gets
-- not_found (never forbidden, so ids cannot be probed). Messages: the newest page, oldest first;
-- p_before (a message id from this thread) loads the page before it.
create function public.inquiry_thread(p_user_id uuid, p_inquiry_id uuid, p_before uuid, p_limit int)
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
                  else jsonb_build_object('name', c.display_name, 'slug', c.slug, 'avatar_path', c.avatar_path,
                                          'category_slug', c.category_slug, 'city', c.city,
                                          'available', c.status in ('trialing', 'active', 'past_due')) end,
    'can_reply', i.status not in ('blocked', 'closed'),
    'messages', v_rows,
    'has_more', v_more,
    'next_before', case when v_more then v_rows -> 0 ->> 'id' else null end);
end $$;

-- ── Saved creators, newest save first. Cards use the same fields as search_creators.
-- A creator who is no longer public keeps only id/slug/name and available=false, so it can be un-saved.
create function public.list_saves(p_user_id uuid, p_limit int, p_offset int)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 24), 1), 50);
  v_offset int := least(greatest(coalesce(p_offset, 0), 0), 10000);
  v_total bigint;
  v_items jsonb;
begin
  if p_user_id is null then raise exception using message = 'unauthenticated'; end if;
  select count(*) into v_total from public.saves where user_id = p_user_id;
  select coalesce(jsonb_agg(card order by saved_at desc, id), '[]'::jsonb) into v_items from (
    select c.id, s.created_at as saved_at,
           case when c.status in ('trialing', 'active', 'past_due')
             then jsonb_build_object('id', c.id, 'slug', c.slug, 'display_name', c.display_name,
                    'headline', c.headline, 'category_slug', c.category_slug, 'city', c.city, 'region', c.region,
                    'works_remote', c.works_remote, 'starting_price_cents', c.starting_price_cents,
                    'price_on_request', c.price_on_request, 'avatar_path', c.avatar_path,
                    'cover_path', c.cover_path, 'founding_number', c.founding_number, 'tags', to_jsonb(c.tags),
                    'available', true, 'saved_at', s.created_at)
             else jsonb_build_object('id', c.id, 'slug', c.slug, 'display_name', c.display_name,
                    'available', false, 'saved_at', s.created_at) end as card
      from public.saves s join public.creators c on c.id = s.creator_id
     where s.user_id = p_user_id
     order by s.created_at desc, c.id
     limit v_limit offset v_offset) x;
  return jsonb_build_object('total', v_total, 'items', v_items);
end $$;

-- ── Admin: every creator, any status, searchable by name, slug or sign-in email ──
create function public.admin_list_creators(p_admin_id uuid, p_q text, p_status text, p_limit int, p_offset int)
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
  )
  select coalesce(max(total), 0), coalesce(jsonb_agg(to_jsonb(page) - 'total' order by created_at desc, id), '[]'::jsonb)
    into v_total, v_items from page;
  if v_total = 0 and v_offset > 0 then
    select count(*) into v_total from public.creators c left join auth.users u on u.id = c.user_id
     where (p_status is null or c.status::text = p_status)
       and (v_q is null or position(v_q in lower(c.display_name || ' ' || c.slug || ' ' || coalesce(u.email, ''))) > 0);
  end if;
  return jsonb_build_object('total', v_total, 'items', v_items);
end $$;

-- ── Admin: one creator in full, for the review panel ─────────────────────────
-- creator.updated_at is returned at full precision; send it back as seen_updated_at when approving.
create function public.admin_creator_detail(p_admin_id uuid, p_creator_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare c public.creators; b public.creator_billing;
begin
  perform public.require_admin(p_admin_id);
  select * into c from public.creators where id = p_creator_id;
  if not found then raise exception using message = 'not_found'; end if;
  select * into b from public.creator_billing where creator_id = c.id;
  return jsonb_build_object(
    'creator', to_jsonb(c) - 'portfolio_key',
    'email', public.user_email(c.user_id),
    'billing', jsonb_build_object('trial_days', b.trial_days, 'trial_ends_at', b.trial_ends_at,
        'approval_expires_at', b.approval_expires_at, 'stripe_customer_id', b.stripe_customer_id,
        'stripe_subscription_id', b.stripe_subscription_id, 'stripe_status', b.stripe_status,
        'cancel_at_period_end', b.cancel_at_period_end, 'past_due_since', b.past_due_since,
        'had_trial', b.had_trial, 'trial_abuse', b.trial_abuse,
        'contact_email', b.contact_email, 'contact_phone', b.contact_phone),
    'services', coalesce((select jsonb_agg(to_jsonb(s) - 'creator_id' order by s.sort, s.created_at)
                            from (select * from public.services where creator_id = c.id
                                   order by sort, created_at limit 100) s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'storage_path', m.storage_path,
                              'url', m.url, 'provider', m.provider, 'status', m.status, 'created_at', m.created_at)
                              order by m.sort, m.created_at)
                         from (select * from public.media where creator_id = c.id
                                order by sort, created_at limit 200) m), '[]'::jsonb),
    'claims', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'claim', k.claim, 'verified', k.verified,
                              'created_at', k.created_at) order by k.created_at)
                          from public.creator_claims k where k.creator_id = c.id), '[]'::jsonb),
    'duplicate', (select jsonb_build_object('id', d.id, 'slug', d.slug, 'display_name', d.display_name, 'status', d.status)
                    from public.creators d where d.id = c.duplicate_of),
    'history', coalesce((select jsonb_agg(jsonb_build_object('action', l.action, 'detail', l.detail,
                               'created_at', l.created_at) order by l.created_at desc)
                           from (select * from public.admin_log
                                  where target_type = 'creator' and target_id = c.id::text
                                  order by created_at desc limit 50) l), '[]'::jsonb));
end $$;

-- ── Admin: the numbers on the dashboard ─────────────────────────────────────
-- Price: app_settings 'monthly_price_cents' if set, else $19.99 (the Stripe price in the README).
create function public.admin_analytics(p_admin_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v_price int := public.setting_int('monthly_price_cents', 1999);
  v_paying bigint;
begin
  perform public.require_admin(p_admin_id);
  select count(*) into v_paying from public.creators where status in ('active', 'past_due');
  return jsonb_build_object(
    'creators_by_status', coalesce((select jsonb_object_agg(s, n) from (
        select status::text as s, count(*) as n from public.creators group by status) x), '{}'::jsonb),
    'hidden_by_reason', jsonb_build_object(
        'payment', (select count(*) from public.creators where status = 'hidden' and hidden_reason = 'payment'),
        'admin', (select count(*) from public.creators where status = 'hidden' and hidden_reason = 'admin')),
    'founding', jsonb_build_object(
        'claimed', (select count(*) from public.creators where founding_number is not null),
        'total', least(public.setting_int('founding_limit', 100), 100),
        'open', public.founding_spots_open()),
    'trials_ending_7d', (select count(*) from public.creators c join public.creator_billing b on b.creator_id = c.id
                          where c.status = 'trialing' and b.trial_ends_at >= now() and b.trial_ends_at < now() + interval '7 days'),
    'approved_not_activated', (select count(*) from public.creators where status = 'approved'),
    'past_due', (select count(*) from public.creators where status = 'past_due'),
    'mrr', jsonb_build_object('paying_creators', v_paying, 'price_cents', v_price, 'estimated_cents', v_paying * v_price),
    'inquiries', jsonb_build_object(
        'last_7d', (select count(*) from public.inquiries where created_at >= now() - interval '7 days'),
        'last_30d', (select count(*) from public.inquiries where created_at >= now() - interval '30 days')),
    'applications_7d', (select count(*) from public.creators where created_at >= now() - interval '7 days'),
    'renewals_14d', (select jsonb_build_object('count', count(*), 'items',
        coalesce(jsonb_agg(jsonb_build_object('id', id, 'slug', slug, 'display_name', display_name,
                 'founding_number', founding_number, 'trial_ends_at', trial_ends_at) order by trial_ends_at)
                 filter (where rn <= 50), '[]'::jsonb))
        from (select c.id, c.slug, c.display_name, c.founding_number, b.trial_ends_at,
                     row_number() over (order by b.trial_ends_at, c.id) as rn
                from public.creators c join public.creator_billing b on b.creator_id = c.id
               where c.status = 'trialing' and b.trial_ends_at >= now() and b.trial_ends_at < now() + interval '14 days') r),
    'generated_at', now());
end $$;

-- ── Server only ─────────────────────────────────────────────────────────────
revoke execute on function public.list_inquiries(uuid, text, text, int, int),
  public.inquiry_thread(uuid, uuid, uuid, int), public.list_saves(uuid, int, int),
  public.admin_list_creators(uuid, text, text, int, int), public.admin_creator_detail(uuid, uuid),
  public.admin_analytics(uuid)
  from public, anon, authenticated;
grant execute on function public.list_inquiries(uuid, text, text, int, int),
  public.inquiry_thread(uuid, uuid, uuid, int), public.list_saves(uuid, int, int),
  public.admin_list_creators(uuid, text, text, int, int), public.admin_creator_detail(uuid, uuid),
  public.admin_analytics(uuid)
  to service_role;

-- Inbox lists sort by the latest message per inquiry.
create index if not exists messages_inquiry_latest_idx on public.messages (inquiry_id, created_at desc, id desc);
create index if not exists saves_user_created_idx on public.saves (user_id, created_at desc);

commit;
