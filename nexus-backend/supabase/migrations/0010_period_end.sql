-- Kinlo backend: renewal date.
--   * creator_billing.current_period_end: when the current Stripe billing period ends (the next renewal, or
--     the last day when cancel_at_period_end is set). The creator reads it on their own row (GET /api/me).
--   * apply_billing_state takes it as a new last argument (default null). It is written under the same
--     newest-read-wins rule as the status, so out-of-order or repeated webhooks cannot put an older date back.
--     Cleared when there is no subscription, or it is canceled / incomplete_expired.
-- Deploy this BEFORE the app code that sends p_current_period_end (older app code keeps working with it).
-- Server only (service role) except the column read. Rollback: supabase/rollback/0010_down.sql.
begin;

alter table public.creator_billing add column current_period_end timestamptz;
grant select (current_period_end) on public.creator_billing to authenticated;

-- A new argument is a new function in Postgres; drop the old one so calls are never ambiguous.
drop function public.apply_billing_state(uuid, text, text, boolean, bigint);
create function public.apply_billing_state(
  p_creator_id uuid, p_subscription_id text, p_stripe_status text,
  p_cancel_at_period_end boolean, p_gen bigint, p_current_period_end timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  c public.creators;
  b public.creator_billing;
  v_new public.creator_status;
  v_status public.creator_status;
  v_hidden_reason text;
  v_canceled_reason text;
begin
  select * into c from public.creators where id = p_creator_id for update;
  if not found then raise exception using message = 'not_found'; end if;
  select * into b from public.creator_billing where creator_id = p_creator_id for update;
  if p_gen < b.sync_gen or p_gen <= b.applied_gen then
    -- covered = a read that started after ours has already been written, so nothing is lost
    return jsonb_build_object('changed', false, 'stale', true, 'covered', b.applied_gen > p_gen,
                              'status', c.status, 'slug', c.slug);
  end if;
  if (c.status in ('applied', 'rejected') or c.approved_at is null)
     and p_stripe_status in ('trialing', 'active', 'past_due', 'unpaid') then
    update public.creator_billing set applied_gen = p_gen, synced_at = now() where creator_id = p_creator_id;
    return jsonb_build_object('changed', false, 'orphan', true, 'status', c.status, 'slug', c.slug);
  end if;

  v_status := c.status; v_hidden_reason := c.hidden_reason; v_canceled_reason := c.canceled_reason;
  v_new := public.billing_status_for(p_stripe_status);

  -- Only creators who were approved can have a billing-driven status.
  if c.status in ('applied', 'rejected') or c.approved_at is null then
    v_new := null;
  end if;
  -- No subscription at Stripe: an approved creator keeps waiting; anyone who had one is canceled.
  if p_stripe_status is null and c.status in ('trialing', 'active', 'past_due')
     then v_new := 'canceled'; end if;
  if p_stripe_status is null and c.status = 'hidden' and c.hidden_reason = 'payment'
     then v_new := 'canceled'; end if;
  -- A first checkout that never completed must not cost an approved creator their approval.
  if c.status = 'approved' and v_new = 'canceled' then v_new := null; end if;

  if v_new is not null then
    if c.status = 'hidden' and c.hidden_reason = 'admin' then
      null;                                            -- admin hide wins; remember billing only
    elsif c.status = 'hidden' and c.hidden_reason = 'payment' and v_new = 'past_due' then
      null;                                            -- still unpaid: stay hidden
    elsif c.status = 'canceled' and c.canceled_reason = 'approval_expired' and v_new in ('canceled', 'past_due') then
      null;
    else
      v_status := v_new;
      v_hidden_reason := null;
      v_canceled_reason := case when v_new = 'canceled' then 'subscription_ended' else null end;
    end if;
  end if;

  update public.creator_billing set
    stripe_subscription_id = coalesce(p_subscription_id, stripe_subscription_id),
    stripe_status = p_stripe_status,
    cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
    current_period_end = case
      when p_stripe_status is null or p_stripe_status in ('canceled', 'incomplete_expired') then null
      else p_current_period_end end,
    synced_at = now(), applied_gen = p_gen,
    had_trial = had_trial or coalesce(p_stripe_status = 'trialing', false),
    past_due_since = case
      when p_stripe_status in ('past_due', 'unpaid') then coalesce(past_due_since, now())
      else null end
  where creator_id = p_creator_id;

  if v_status is distinct from c.status or v_hidden_reason is distinct from c.hidden_reason then
    update public.creators set status = v_status, hidden_reason = v_hidden_reason,
           canceled_reason = v_canceled_reason where id = p_creator_id;
    if v_status in ('trialing', 'active', 'past_due') then perform public.refresh_rank(p_creator_id); end if;
    return jsonb_build_object('changed', true, 'status', v_status, 'slug', c.slug);
  end if;
  return jsonb_build_object('changed', false, 'status', c.status, 'slug', c.slug);
end $$;

revoke execute on function public.apply_billing_state(uuid, text, text, boolean, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_billing_state(uuid, text, text, boolean, bigint, timestamptz) to service_role;

commit;
