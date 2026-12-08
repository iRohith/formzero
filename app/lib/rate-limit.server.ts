/**
 * Rate limiting with Cloudflare's Rate Limiting bindings (see wrangler.jsonc).
 * Counters are kept by Cloudflare per location, so they hold across all
 * Worker instances there, unlike in-memory counters.
 */

type RateLimiter = {
  limit: (options: { key: string }) => Promise<{ success: boolean }>
}

export type RateLimitBindings = {
  FORM_SUBMISSION_LIMITER?: RateLimiter
  AUTH_LIMITER?: RateLimiter
  EMAIL_TEST_LIMITER?: RateLimiter
}

const warned = new Set<string>()

/**
 * The visitor's IP as seen by Cloudflare. Cloudflare sets cf-connecting-ip
 * itself and overwrites any value a client sends, so it can't be spoofed.
 * X-Forwarded-For is deliberately not used: clients control it.
 */
export function clientIp(request: Request) {
  return request.headers.get("cf-connecting-ip")?.trim() || "unknown"
}

/**
 * Counts one request against `name` for `key` and reports whether the limit
 * is exceeded. If the binding is missing or errors, the request is allowed
 * and the problem is logged, so a config mistake can't lock everyone out.
 */
export async function isRateLimited(
  env: unknown,
  name: keyof RateLimitBindings,
  key: string,
): Promise<boolean> {
  const limiter = (env as RateLimitBindings)[name]
  if (!limiter) {
    if (!warned.has(name)) {
      warned.add(name)
      console.error(`Rate limiting disabled: binding ${name} is missing from wrangler.jsonc`)
    }
    return false
  }

  try {
    const { success } = await limiter.limit({ key })
    return !success
  } catch (error) {
    console.error(`Rate limiter ${name} failed:`, error)
    return false
  }
}

export function tooManyRequests(message: string, headers: HeadersInit = {}) {
  return Response.json(
    { success: false, error: message },
    { status: 429, headers: { ...Object.fromEntries(new Headers(headers)), "Retry-After": "60" } },
  )
}
