-- Kinlo backend: edge-case fixes (Dec 23 edge-case pass). Rollback: supabase/rollback/0011_down.sql.
--   * Age rules use the calendar date of the last time zone on Earth (UTC-12), not the server's time zone, so
--     nobody gets in (or past the under-13 block) before their birthday has begun where they live.
--     Done with a per-function time zone setting: a later `create or replace` of these functions must keep it.
--   * approve_application reads founding_limit after it holds the counter lock (a limit lowered while an
--     approval waited was ignored).
--   * creators.updated_at moves forward by at least a millisecond on every write. approve_application compares
--     it to the millisecond (browsers keep no more), so two writes in the same millisecond (or one transaction)
--     looked like one version and an edit made after the admin's look could be approved unseen.
--   * claim_outbox never sends an email about an inquiry that no longer exists (an account deleted while a
--     message was being written left a queued email to, or quoting, the deleted person).
begin;

alter function public.complete_profile(uuid, text, date) set timezone = 'Etc/GMT+12';
alter function public.require_verified_user(uuid, int) set timezone = 'Etc/GMT+12';
alter function public.require_adult_client(uuid) set timezone = 'Etc/GMT+12';
alter function public.record_consent(uuid, text, text, text, text) set timezone = 'Etc/GMT+12';
alter function public.admin_reset_age_gate(uuid, text, text) set timezone = 'Etc/GMT+12';

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := greatest(now(), old.updated_at + interval '1 millisecond');
  return new;
end $$;

create or replace function public.approve_application(p_admin_id uuid, p_creator_id uuid, p_seen_updated_at timestamptz) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v public.creators;
  v_next int;
  v_number int;
  v_trial_days int;
begin
  perform public.require_admin(p_admin_id);
  select * into v from public.creators where id = p_creator_id for update;
  if not found then raise exception using message = 'not_found'; end if;
  if v.status <> 'applied' then raise exception using message = 'invalid_state'; end if;
  if p_seen_updated_at is null or date_trunc('milliseconds', v.updated_at) <> date_trunc('milliseconds', p_seen_updated_at) then
    raise exception using message = 'changed_since_viewed';
  end if;

  v_number := v.founding_number;           -- a number, once given, is kept for good
  if v_number is null then
    select next_number into v_next from public.founding_counter where id for update;
    -- the limit as it is now, under the lock (it may have changed while this approval waited)
    if v_next <= least(public.setting_int('founding_limit', 100), 100) then
      v_number := v_next;
      update public.founding_counter set next_number = v_next + 1 where id;
    end if;
  end if;
  v_trial_days := case when v_number is not null
                       then public.setting_int('founding_trial_days', 90)
                       else public.setting_int('standard_trial_days', 30) end;

  update public.creators set status = 'approved', approved_at = now(), founding_number = v_number,
         reviewed_by = p_admin_id, reviewed_at = now(), reject_reason = null, canceled_reason = null
   where id = p_creator_id;
  update public.creator_billing set trial_days = v_trial_days,
         trial_ends_at = now() + make_interval(days => v_trial_days),          -- trial starts at approval
         approval_expires_at = now() + make_interval(days => public.setting_int('approval_expiry_days', 30))
   where creator_id = p_creator_id;

  perform public.enqueue_email(public.user_email(v.user_id), 'application_approved',
    jsonb_build_object('name', v.display_name, 'founding_number', v_number, 'trial_days', v_trial_days),
    'account', 'approved:' || p_creator_id || ':' || v.applications_count);
  perform public.log_admin(p_admin_id, 'approve', 'creator', p_creator_id::text,
    jsonb_build_object('founding_number', v_number, 'trial_days', v_trial_days));
  return jsonb_build_object('founding_number', v_number, 'trial_days', v_trial_days);
end $$;

create or replace function public.claim_outbox(p_limit int) returns setof public.email_outbox
language sql security definer set search_path = pg_catalog, public as $$
  -- an email about an inquiry that is gone (an account was deleted) is never sent
  update public.email_outbox o set status = 'dead', locked_at = null, last_error = 'inquiry deleted'
   where o.status in ('queued', 'failed') and o.payload ? 'inquiry_id'
     and not exists (select 1 from public.inquiries i where i.id::text = o.payload ->> 'inquiry_id');
  -- an email whose worker died six times is given up on, not retried for ever
  update public.email_outbox set status = 'dead', locked_at = null, last_error = coalesce(last_error, 'worker died')
   where status = 'sending' and locked_at < now() - interval '10 minutes' and attempts >= 6;
  update public.email_outbox o
     set status = 'sending', attempts = o.attempts + 1, locked_at = now()
   where o.id in (
     select id from public.email_outbox
      where ((status in ('queued', 'failed') and next_attempt_at <= now())
          or (status = 'sending' and locked_at < now() - interval '10 minutes'))
      order by created_at
      for update skip locked
      limit least(greatest(p_limit, 1), 100))
  returning o.*
$$;

commit;
