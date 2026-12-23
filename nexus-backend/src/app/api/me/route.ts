import { requireUser } from '@/lib/auth'
import { adminClient } from '@/lib/db'
import { json, route } from '@/lib/http'
import { monthlyPriceCents } from '@/lib/price'
import { serverClient } from '@/lib/supabase-server'

// Everything the dashboard needs about the signed-in person. Read with their own permissions (RLS).
export const GET = route(async () => {
  const user = await requireUser()
  const supabase = await serverClient()
  const [profile, role, creator] = await Promise.all([
    supabase.from('profiles').select('display_name, age_gate, dob_required, signup_intent').eq('id', user.id).maybeSingle(),
    supabase.from('user_roles').select('role').eq('user_id', user.id).maybeSingle(),
    supabase
      .from('creators')
      .select('id, slug, status, hidden_reason, canceled_reason, display_name, founding_number, approved_at, reject_reason, needs_review, referral_code, created_at, submitted_at')
      .eq('user_id', user.id)
      .maybeSingle(),
  ])
  const billing = creator.data
    ? await supabase
        .from('creator_billing')
        .select('trial_days, trial_ends_at, approval_expires_at, stripe_status, cancel_at_period_end, current_period_end, past_due_since')
        .eq('creator_id', creator.data.id)
        .maybeSingle()
    : { data: null }
  // Which Terms version is current, and has this person accepted it? The pages ask again when not.
  // Also the monthly price shown on creator pages (same source as admin analytics).
  const [settings, consents] = await Promise.all([
    adminClient().from('app_settings').select('key, value').in('key', ['terms_version', 'adult_statement_version', 'monthly_price_cents']),
    supabase.from('consents').select('kind, version').eq('user_id', user.id),
  ])
  if (settings.error) throw new Error(`settings read failed: ${settings.error.message}`)
  if (consents.error) throw new Error(`consents read failed: ${consents.error.message}`)
  const setting = (k: string) => String(settings.data?.find((r) => r.key === k)?.value ?? '')
  const has = (kind: string, version: string) => Boolean(version) && (consents.data ?? []).some((c) => c.kind === kind && c.version === version)
  return json({
    email_verified: Boolean(user.email_confirmed_at),
    terms: { current_version: setting('terms_version'), accepted: has('terms', setting('terms_version')) },
    adult_confirmed: has('adult', setting('adult_statement_version')),
    adult_statement_version: setting('adult_statement_version'),
    profile: profile.data,
    role: role.data?.role ?? 'client',
    creator: creator.data,
    billing: billing.data,
    price: { monthly_cents: monthlyPriceCents(settings.data?.find((r) => r.key === 'monthly_price_cents')?.value) },
  })
})
