import { requireAuth } from "~/lib/require-auth.server"
import type { Route } from "./+types/settings.notifications"
import { data } from "react-router"
import type { ApiKeySummary } from "#/types/settings"
import {
  createApiKey,
  getApiKeyPrefix,
  hashApiKey,
} from "~/lib/api-keys.server"

type CloudflareEnvWithSecret = {
  BETTER_AUTH_SECRET?: string
}

export async function loader({ context, request }: Route.LoaderArgs) {
  const database = context.cloudflare.env.DB
  await requireAuth(request, database)

  // Fetch global settings
  const settings = await database
    .prepare("SELECT * FROM settings WHERE id = 'global'")
    .first()

  const apiKeys = await database
    .prepare(`
      SELECT id, name, key_prefix, created_at, updated_at, last_used_at
      FROM api_keys
      ORDER BY created_at DESC
    `)
    .all<ApiKeySummary>()

  return data({
    settings: settings || null,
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

    const notification_email = formData.get("notification_email") as string
    const notification_email_password = formData.get("notification_email_password") as string
    const smtp_host = formData.get("smtp_host") as string
    const smtp_port = formData.get("smtp_port") as string

    // Validate required fields
    if (!notification_email || !notification_email_password || !smtp_host || !smtp_port) {
      return data(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      )
    }

    // Check if global settings already exist
    const existingSettings = await database
      .prepare("SELECT id FROM settings WHERE id = 'global'")
      .first()

    const updatedAt = Date.now()

    if (existingSettings) {
      // Update existing settings
      await database
        .prepare(`
          UPDATE settings
          SET notification_email = ?,
              notification_email_password = ?,
              smtp_host = ?,
              smtp_port = ?,
              smtp_secure = 1,
              updated_at = ?
          WHERE id = 'global'
        `)
        .bind(
          notification_email,
          notification_email_password,
          smtp_host,
          parseInt(smtp_port, 10),
          updatedAt
        )
        .run()
    } else {
      // Create new global settings
      await database
        .prepare(`
          INSERT INTO settings (
            id,
            notification_email,
            notification_email_password,
            smtp_host,
            smtp_port,
            smtp_secure,
            updated_at
          ) VALUES ('global', ?, ?, ?, ?, 1, ?)
        `)
        .bind(
          notification_email,
          notification_email_password,
          smtp_host,
          parseInt(smtp_port, 10),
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
