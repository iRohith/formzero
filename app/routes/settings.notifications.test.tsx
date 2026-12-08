import type { Route } from "./+types/settings.notifications.test"
import { data } from "react-router"
import { emailConfigFromForm, loadSettings, sendTestEmail } from "~/lib/email.server"
import { clientIp, isRateLimited } from "~/lib/rate-limit.server"
import { getAppSecret } from "~/lib/secrets.server"
import { requireAuth } from "~/lib/require-auth.server"

export async function action({ context, request }: Route.ActionArgs) {
  const database = context.cloudflare.env.DB

  await requireAuth(request, database)

  if (request.method !== "POST") {
    return data(
      { success: false, error: "Method not allowed" },
      { status: 405 }
    )
  }

  // Each test sends a real email; keep someone from using this to send many
  if (await isRateLimited(context.cloudflare.env, "EMAIL_TEST_LIMITER", `email-test:${clientIp(request)}`)) {
    return data(
      { success: false, error: "Too many test emails. Please wait a minute and try again." },
      { status: 429, headers: { "Retry-After": "60" } }
    )
  }

  try {
    const formData = await request.formData()
    const saved = await loadSettings(database, getAppSecret(context.cloudflare.env))
    const config = emailConfigFromForm(formData, saved)

    // Validate required fields
    if (!config) {
      return data(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      )
    }

    // Send test email using the email service
    const result = await sendTestEmail(config)

    if (result.success) {
      return data(
        { success: true, messageId: result.messageId },
        { status: 200 }
      )
    } else {
      return data(
        { success: false, error: result.error },
        { status: 400 }
      )
    }
  } catch (error) {
    console.error("Error testing email settings:", error)

    return data(
      { success: false, error: "Failed to send test email" },
      { status: 500 }
    )
  }
}
