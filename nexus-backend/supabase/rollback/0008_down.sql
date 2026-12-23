-- Rolls back 0008: removes the new functions and puts back the 0006 versions of inquiry_thread and
-- admin_list_creators (without other.id / review / hidden_note). No data is changed.
-- Take GET /api/creator/reviews, DELETE /api/creator/claims/[id] and GET /api/saves?ids_only=1 down first,
-- and put back the 0006-era GET /api/admin/moderation route.
begin;
drop function if exists public.admin_moderation_queue(uuid);
drop function if exists public.creator_reviews(uuid, int, int);
drop function if exists public.delete_claim(uuid, uuid);
drop function if exists public.list_saved_ids(uuid);
drop index if exists public.admin_log_target_idx;
drop index if exists public.reviews_creator_all_idx;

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

revoke execute on function public.inquiry_thread(uuid, uuid, uuid, int),
  public.admin_list_creators(uuid, text, text, int, int) from public, anon, authenticated;
grant execute on function public.inquiry_thread(uuid, uuid, uuid, int),
  public.admin_list_creators(uuid, text, text, int, int) to service_role;
commit;
