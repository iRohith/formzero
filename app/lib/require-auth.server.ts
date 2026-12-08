import { data, redirect } from "react-router"
import { getAuth } from "~/lib/auth.server"

/**
 * Requires authentication for a route. Redirects to /login if not authenticated.
 * Returns the authenticated user.
 *
 * Changes (anything but GET/HEAD) must come from this site: a request whose
 * Origin is another site is refused, on top of the SameSite session cookie.
 */
export async function requireAuth(request: Request, db: D1Database) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    const origin = request.headers.get("origin")
    if (origin && origin !== new URL(request.url).origin) {
      throw data({ success: false, error: "Cross-site request refused" }, { status: 403 })
    }
  }

  const auth = getAuth({ database: db })
  const session = await auth.api.getSession({
    headers: request.headers
  })

  if (!session?.user) {
    throw redirect("/login")
  }

  return session.user
}
