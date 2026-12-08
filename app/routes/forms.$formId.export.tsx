import type { Route } from "./+types/forms.$formId.export"
import { requireAuth } from "~/lib/require-auth.server"
import { buildSubmissionWhere, parseFilters } from "~/lib/submission-query.server"
import { submissionsToCsv } from "~/lib/csv"

const CHUNK_SIZE = 1000

/**
 * Downloads every submission matching the dashboard's search and filters as CSV
 */
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const database = context.cloudflare.env.DB
  await requireAuth(request, database)

  const url = new URL(request.url)
  const search = (url.searchParams.get("search") || "").trim()
  const filters = parseFilters(url.searchParams.get("filters"))
  const { sql, params: whereParams } = buildSubmissionWhere(params.formId, search, filters)

  const rows: { id: string; data: Record<string, unknown>; created_at: number }[] = []
  for (let offset = 0; ; offset += CHUNK_SIZE) {
    const chunk = await database
      .prepare(
        `SELECT id, data, created_at FROM submissions WHERE ${sql}
         ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...whereParams, CHUNK_SIZE, offset)
      .all<{ id: string; data: string; created_at: number }>()

    for (const row of chunk.results) {
      rows.push({ id: row.id, data: JSON.parse(row.data), created_at: row.created_at })
    }
    if (chunk.results.length < CHUNK_SIZE) break
  }

  // Show times in the browser's time zone, like the dashboard does
  let timeZone = "UTC"
  try {
    const requested = url.searchParams.get("tz")
    if (requested) {
      new Intl.DateTimeFormat("en-US", { timeZone: requested })
      timeZone = requested
    }
  } catch {
    // Unknown time zone: keep UTC
  }

  const csv = submissionsToCsv(rows, (timestamp) =>
    new Date(timestamp).toLocaleString("en-US", { timeZone }),
  )
  const date = new Date().toISOString().split("T")[0]

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="submissions-filtered-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  })
}
