import { requireAuth } from "~/lib/require-auth.server"
import type { Route } from "./+types/settings.notifications"
import { data } from "react-router"
import type { ApiKeySummary } from "#/types/settings"
import {
  createApiKey,
  getApiKeyPrefix,
  hashApiKey,
} from "~/lib/api-keys.server"
import { emailConfigFromForm, loadSettings, toPublicSettings } from "~/lib/email.server"
import { encryptSecret, getAppSecret } from "~/lib/secrets.server"

type CloudflareEnvWithSecret = {
  BETTER_AUTH_SECRET?: string
}

export async function loader({ context, request }: Route.LoaderArgs) {
  const database = context.cloudflare.env.DB
  await requireAuth(request, database)

  // Fetch global settings (credentials stay on the server)
  const settings = toPublicSettings(
    await loadSettings(database, getAppSecret(context.cloudflare.env))
  )

  const apiKeys = await database
    .prepare(`
      SELECT id, name, key_prefix, created_at, updated_at, last_used_at
      FROM api_keys
      ORDER BY created_at DESC
    `)
    .all<ApiKeySummary>()

  return data({
    settings,
    apiKeys: apiKeys.results,
  })
}

export async function action({ request, context }: Route.ActionArgs) {
  const database = context.cloudflare.env.DB

  await requireAuth(request, database)

  // Handle DELETE request - clear settings
  if (request.method === "DELETE") {
    try {
      await database
        .prepare("DELETE FROM settings WHERE id = 'global'")
        .run()

      return data({ success: true }, { status: 200 })
    } catch (error) {
      console.error("Error clearing settings:", error)
      return data(
        { success: false, error: "Failed to clear settings" },
        { status: 500 }
      )
    }
  }

  // Handle POST request - save settings or mutate API keys
  if (request.method !== "POST") {
    return data(
      { success: false, error: "Method not allowed" },
      { status: 405 }
    )
  }

  try {
    const formData = await request.formData()
    const intent = formData.get("intent") as string | null

    if (intent) {
      const secret = (context.cloudflare.env as CloudflareEnvWithSecret).BETTER_AUTH_SECRET
      if (!secret) {
        return data(
          { success: false, error: "Server is missing BETTER_AUTH_SECRET" },
          { status: 500 }
        )
      }

      if (intent === "create_api_key") {
        const name = (formData.get("name") as string)?.trim()
        if (!name) {
          return data(
            { success: false, error: "API key name is required" },
            { status: 400 }
          )
        }

        const plaintextKey = createApiKey()
        const keyHash = await hashApiKey(plaintextKey, secret)
        const keyPrefix = getApiKeyPrefix(plaintextKey)
        const keyId = crypto.randomUUID()
        const now = Date.now()

        await database
          .prepare(`
            INSERT INTO api_keys (id, name, key_prefix, key_hash, created_at, updated_at, last_used_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
          `)
          .bind(keyId, name, keyPrefix, keyHash, now, now)
          .run()

        return data(
          {
            success: true,
            intent,
            plaintextKey,
            apiKey: {
              id: keyId,
              name,
              key_prefix: keyPrefix,
              created_at: now,
              updated_at: now,
              last_used_at: null,
            } satisfies ApiKeySummary,
          },
          { status: 201 }
        )
      }

      if (intent === "delete_api_key") {
        const keyId = formData.get("keyId") as string
        if (!keyId) {
          return data(
            { success: false, error: "API key ID is required" },
            { status: 400 }
          )
        }

        await database
          .prepare("DELETE FROM api_keys WHERE id = ?")
          .bind(keyId)
          .run()

        return data({ success: true, intent, keyId }, { status: 200 })
      }

      if (intent === "refresh_api_key") {
        const keyId = formData.get("keyId") as string
        if (!keyId) {
          return data(
            { success: false, error: "API key ID is required" },
            { status: 400 }
          )
        }

        const existingKey = await database
          .prepare("SELECT id, name, created_at FROM api_keys WHERE id = ?")
          .bind(keyId)
          .first<{ id: string; name: string; created_at: number }>()

        if (!existingKey) {
          return data(
            { success: false, error: "API key not found" },
            { status: 404 }
          )
        }

        const plaintextKey = createApiKey()
        const keyHash = await hashApiKey(plaintextKey, secret)
        const keyPrefix = getApiKeyPrefix(plaintextKey)
        const now = Date.now()

        await database
          .prepare(`
            UPDATE api_keys
            SET key_hash = ?, key_prefix = ?, updated_at = ?, last_used_at = NULL
            WHERE id = ?
          `)
          .bind(keyHash, keyPrefix, now, keyId)
          .run()

        return data(
          {
            success: true,
            intent,
            plaintextKey,
            apiKey: {
              id: existingKey.id,
              name: existingKey.name,
              key_prefix: keyPrefix,
              created_at: existingKey.created_at,
              updated_at: now,
              last_used_at: null,
            } satisfies ApiKeySummary,
          },
          { status: 200 }
        )
      }

      return data(
        { success: false, error: "Unsupported intent" },
        { status: 400 }
      )
    }

    const appSecret = getAppSecret(context.cloudflare.env)
    const config = emailConfigFromForm(formData, await loadSettings(database, appSecret))

    // Validate required fields
    if (!config) {
      return data(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      )
    }

    const updatedAt = Date.now()

    // Create or update global settings. Only the chosen provider's fields are
    // written, so switching providers keeps the other provider's saved values.
    if (config.provider === "resend") {
      await database
        .prepare(`
          INSERT INTO settings (id, email_provider, notification_email, resend_api_key, resend_from, updated_at)
          VALUES ('global', 'resend', ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            email_provider = 'resend',
            notification_email = excluded.notification_email,
            resend_api_key = excluded.resend_api_key,
            resend_from = excluded.resend_from,
            updated_at = excluded.updated_at
        `)
        .bind(
          config.notification_email,
          await encryptSecret(config.resend_api_key, appSecret),
          config.resend_from,
          updatedAt
        )
        .run()
    } else {
      const provider = config.gmail ? "gmail" : "smtp"
      await database
        .prepare(`
          INSERT INTO settings (
            id, email_provider, notification_email, notification_email_password,
            smtp_host, smtp_port, smtp_secure, updated_at
          ) VALUES ('global', ?, ?, ?, ?, ?, 1, ?)
          ON CONFLICT(id) DO UPDATE SET
            email_provider = excluded.email_provider,
            notification_email = excluded.notification_email,
            notification_email_password = excluded.notification_email_password,
            smtp_host = excluded.smtp_host,
            smtp_port = excluded.smtp_port,
            smtp_secure = 1,
            updated_at = excluded.updated_at
        `)
        .bind(
          provider,
          config.notification_email,
          await encryptSecret(config.notification_email_password, appSecret),
          config.smtp_host,
          config.smtp_port,
          updatedAt
        )
        .run()
    }

    return data({ success: true }, { status: 200 })
  } catch (error) {
    console.error("Error saving settings:", error)
    return data(
      { success: false, error: "Failed to save settings" },
      { status: 500 }
    )
  }
}
