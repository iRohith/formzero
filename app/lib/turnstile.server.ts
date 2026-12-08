/**
 * Cloudflare Turnstile verification for public form submissions.
 * Enabled by setting TURNSTILE_SECRET_KEY; the form then has to send the
 * token from the Turnstile widget as "cf-turnstile-response".
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */

export const TURNSTILE_FIELD = "cf-turnstile-response"

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

// Cloudflare's documented test secrets: their results always report
// hostname "example.com", so the hostname check is skipped for them
const TEST_SECRETS = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
])

type SiteverifyResult = {
  success: boolean
  hostname?: string
  "error-codes"?: string[]
}

export function turnstileSecret(env: unknown): string | null {
  return (env as { TURNSTILE_SECRET_KEY?: string }).TURNSTILE_SECRET_KEY?.trim() || null
}

/**
 * Checks a widget token with Cloudflare. Tokens are single-use and expire
 * after 5 minutes. When `allowedHostnames` is given, the token must have
 * been issued on one of those sites.
 */
export async function verifyTurnstile(
  token: unknown,
  secret: string,
  remoteIp: string | null,
  allowedHostnames: string[] | null,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (typeof token !== "string" || token.length === 0) {
    return { ok: false, reason: "missing token" }
  }
  if (token.length > 2048) {
    return { ok: false, reason: "token too long" }
  }

  const body = JSON.stringify({
    secret,
    response: token,
    ...(remoteIp && remoteIp !== "unknown" ? { remoteip: remoteIp } : {}),
    // Lets the retry below be recognised as the same check
    idempotency_key: crypto.randomUUID(),
  })

  let result: SiteverifyResult | null = null
  for (let attempt = 0; attempt < 2 && !result; attempt++) {
    try {
      const response = await fetch(SITEVERIFY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(8000),
      })
      const parsed = (await response.json()) as SiteverifyResult
      if (parsed["error-codes"]?.includes("internal-error") && attempt === 0) continue
      result = parsed
    } catch (error) {
      if (attempt === 1) {
        console.error("Turnstile verification request failed:", error)
      }
    }
  }

  if (!result) return { ok: false, reason: "verification unavailable" }
  if (!result.success) {
    return { ok: false, reason: (result["error-codes"] ?? []).join(", ") || "rejected" }
  }
  if (
    allowedHostnames &&
    !TEST_SECRETS.has(secret) &&
    (!result.hostname || !allowedHostnames.includes(result.hostname))
  ) {
    return { ok: false, reason: `issued for another site (${result.hostname})` }
  }
  return { ok: true }
}
