import { rpc } from './db'
import { report } from './observe'

/**
 * Records acceptance of the current Terms when someone signs in with an email code or Google.
 * The sign-in and sign-up pages say "By continuing, you agree to the Terms and Privacy Policy"
 * right beside those buttons, so finishing sign-in is the acceptance. Never blocks sign-in:
 * if this fails the person is asked again (POST /api/consent) before applying or sending an inquiry.
 */
export async function acceptTermsOnSignIn(userId: string, ipHash: string, source: 'email_code' | 'google'): Promise<void> {
  try {
    const version = await rpc<string>('setting_text', { p_key: 'terms_version', p_default: '' })
    if (version) await rpc('record_consent', { p_user_id: userId, p_kind: 'terms', p_version: version, p_ip_hash: ipHash, p_source: source })
  } catch (e) {
    report(e, 'consent.sign_in')
  }
}
