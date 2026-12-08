/**
 * Which websites may submit forms, from the ALLOWED_ORIGINS variable: a
 * comma-separated list such as "https://example.com,https://www.example.com".
 * When it's unset, any website may submit (the original behaviour).
 *
 * Browsers always send the page's origin with a cross-site POST, and pages
 * can't change it, so this stops other websites from posting to your forms
 * from their visitors' browsers. Scripts outside a browser can set any
 * Origin; rate limits, size limits and the honeypot cover those.
 */

export function allowedOrigins(env: unknown): string[] | null {
  const raw = (env as { ALLOWED_ORIGINS?: string }).ALLOWED_ORIGINS?.trim()
  if (!raw) return null

  const origins = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      try {
        return new URL(entry).origin
      } catch {
        console.error(`ALLOWED_ORIGINS: ignoring "${entry}", it isn't a URL like https://example.com`)
        return null
      }
    })
    .filter((origin): origin is string => Boolean(origin))

  return origins.length > 0 ? origins : null
}

/** The submitting page's origin: the Origin header, else the Referer's origin */
export function requestOrigin(request: Request): string | null {
  const origin = request.headers.get("origin")
  if (origin && origin !== "null") return origin

  const referer = request.headers.get("referer")
  if (referer) {
    try {
      return new URL(referer).origin
    } catch {
      return null
    }
  }
  return null
}

export function isOriginAllowed(origin: string | null, allowed: string[] | null) {
  if (!allowed) return true
  return origin !== null && allowed.includes(origin)
}
