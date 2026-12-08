import type { SubmissionFieldType } from "~/routes/forms.$formId.submissions/columns"

export const MAX_FILTERS = 6

export type SubmissionFilter = {
  field: string
  type: SubmissionFieldType
  operator: string
  value?: string
  /** Browser's UTC offset in minutes (east positive), used for "Received" dates */
  tz?: number
}

type SqlParam = string | number

function isSafeFieldName(value: string) {
  return /^[a-zA-Z0-9_-]+$/.test(value)
}

function normalizeFieldType(value: string | null): SubmissionFieldType {
  if (value === "number" || value === "boolean" || value === "date") {
    return value
  }
  return "string"
}

export function parseFilters(raw: string | null): SubmissionFilter[] {
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    return parsed
      .slice(0, MAX_FILTERS)
      .filter((item): item is SubmissionFilter => {
        return (
          item &&
          typeof item === "object" &&
          typeof item.field === "string" &&
          typeof item.operator === "string"
        )
      })
      .map((item) => ({
        field: item.field.trim(),
        type: normalizeFieldType(item.type || null),
        operator: item.operator.trim(),
        value: typeof item.value === "string" ? item.value : "",
        ...(Number.isInteger(item.tz) && Math.abs(item.tz as number) <= 14 * 60
          ? { tz: item.tz }
          : {}),
      }))
      .filter((item) => item.field && item.operator && isSafeFieldName(item.field))
  } catch {
    return []
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const HAS_ZONE = /(z|[+-]\d{2}:?\d{2})$/i

/**
 * Compares a time expression (in Unix seconds) against a filter value.
 * A date-only value ("2026-03-07") covers that whole day, so "= day" matches
 * anything on that day and "<= day" includes it. Other values are matched to
 * the second. `offsetMinutes` shifts zone-less values from local time to UTC.
 */
function dateCondition(
  expr: string,
  exprParams: SqlParam[],
  operator: string,
  value: string,
  offsetMinutes: number | null,
): { sql: string; params: SqlParam[] } | null {
  const shift = offsetMinutes && !HAS_ZONE.test(value) ? `${-offsetMinutes} minutes` : "+0 minutes"
  const start = { sql: "unixepoch(?, ?)", params: [value, shift] }
  const end = DATE_ONLY.test(value)
    ? { sql: "unixepoch(?, '+1 day', ?)", params: [value, shift] }
    : { sql: "(unixepoch(?, ?) + 1)", params: [value, shift] }

  const compare = (op: string, bound: { sql: string; params: SqlParam[] }) => ({
    sql: `${expr} ${op} ${bound.sql}`,
    params: [...exprParams, ...bound.params],
  })

  switch (operator) {
    case "eq": {
      const from = compare(">=", start)
      const to = compare("<", end)
      return { sql: `(${from.sql} AND ${to.sql})`, params: [...from.params, ...to.params] }
    }
    case "gt":
      return compare(">=", end)
    case "gte":
      return compare(">=", start)
    case "lt":
      return compare("<", start)
    case "lte":
      return compare("<", end)
    default:
      return null
  }
}

/**
 * Builds the WHERE clause (without the keyword) for a form's submissions,
 * applying the dashboard's search box and filters
 */
export function buildSubmissionWhere(
  formId: string,
  search: string,
  filters: SubmissionFilter[],
): { sql: string; params: SqlParam[] } {
  const whereClauses = ["form_id = ?"]
  const whereParams: SqlParam[] = [formId]

  if (search) {
    whereClauses.push("LOWER(data) LIKE ?")
    whereParams.push(`%${search.toLowerCase()}%`)
  }

  for (const filter of filters) {
    const filterField = filter.field
    const filterOperator = filter.operator
    const filterType = filter.type
    const filterValue = (filter.value || "").trim()

    if (
      (filterField === "is_read" || filterField === "is_done") &&
      filterType === "boolean"
    ) {
      if (filterOperator === "is_true") {
        whereClauses.push(`${filterField} = 1`)
      } else if (filterOperator === "is_false") {
        whereClauses.push(`${filterField} = 0`)
      }
      continue
    }

    if (filterField === "created_at" && filterType === "date" && filterValue) {
      const condition = dateCondition(
        "created_at / 1000.0",
        [],
        filterOperator,
        filterValue,
        filter.tz ?? null,
      )
      if (condition) {
        whereClauses.push(condition.sql)
        whereParams.push(...condition.params)
      }
      continue
    }

    const jsonPath = `$.${filterField}`

    if (filterType === "number" && filterValue) {
      const numericValue = Number(filterValue)
      const sqlOperator = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" }[filterOperator]
      if (!Number.isNaN(numericValue) && sqlOperator) {
        whereClauses.push(`CAST(json_extract(data, ?) AS REAL) ${sqlOperator} ?`)
        whereParams.push(jsonPath, numericValue)
      }
    } else if (filterType === "date" && filterValue) {
      // Submitted dates carry no time zone, so compare them as written
      const condition = dateCondition(
        "unixepoch(json_extract(data, ?))",
        [jsonPath],
        filterOperator,
        filterValue,
        null,
      )
      if (condition) {
        whereClauses.push(condition.sql)
        whereParams.push(...condition.params)
      }
    } else if (filterType === "boolean") {
      if (filterOperator === "is_true") {
        whereClauses.push(
          "LOWER(COALESCE(CAST(json_extract(data, ?) AS TEXT), '')) IN ('1', 'true')",
        )
        whereParams.push(jsonPath)
      } else if (filterOperator === "is_false") {
        whereClauses.push(
          "LOWER(COALESCE(CAST(json_extract(data, ?) AS TEXT), '')) IN ('0', 'false')",
        )
        whereParams.push(jsonPath)
      }
    } else if (filterValue) {
      const loweredValue = filterValue.toLowerCase()
      const text = "LOWER(COALESCE(CAST(json_extract(data, ?) AS TEXT), ''))"
      if (filterOperator === "contains") {
        whereClauses.push(`${text} LIKE ?`)
        whereParams.push(jsonPath, `%${loweredValue}%`)
      } else if (filterOperator === "equals") {
        whereClauses.push(`${text} = ?`)
        whereParams.push(jsonPath, loweredValue)
      } else if (filterOperator === "starts_with") {
        whereClauses.push(`${text} LIKE ?`)
        whereParams.push(jsonPath, `${loweredValue}%`)
      } else if (filterOperator === "ends_with") {
        whereClauses.push(`${text} LIKE ?`)
        whereParams.push(jsonPath, `%${loweredValue}`)
      }
    }
  }

  return { sql: whereClauses.join(" AND "), params: whereParams }
}
