// The creator plan's monthly price, as the pages show it. Stripe holds the real price; this is display only.
/** Default monthly price ($19.99, the Stripe price in the README) when app_settings has none or a bad one. */
export const DEFAULT_MONTHLY_CENTS = 1999

/** app_settings.monthly_price_cents (jsonb: a number or a numeric string) as whole cents, else 1999. */
export function monthlyPriceCents(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,9}$/.test(value.trim()) ? Number(value) : NaN
  return Number.isSafeInteger(n) && n > 0 && n <= 100_000_000 ? n : DEFAULT_MONTHLY_CENTS
}
