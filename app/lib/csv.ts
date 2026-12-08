type CsvSubmission = {
  id: string
  data: Record<string, unknown>
  created_at: number
}

const FORMULA_START = /^[=+\-@\t\r]/
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

function escapeCsv(value: unknown) {
  let text =
    value === undefined || value === null
      ? ""
      : typeof value === "object" && !Array.isArray(value)
        ? JSON.stringify(value)
        : String(value)

  // Spreadsheet apps run cells starting with these characters as formulas.
  // Submitted text is untrusted, so keep it as text (numbers like -5 are fine).
  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) {
    text = `'${text}`
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

/**
 * Builds a CSV with ID, Created At and one column per submitted field
 */
export function submissionsToCsv(
  rows: CsvSubmission[],
  formatDate: (timestamp: number) => string,
) {
  const keys = new Set<string>()
  rows.forEach((row) => {
    Object.keys(row.data).forEach((key) => keys.add(key))
  })
  const dataKeys = Array.from(keys).sort()

  const headers = ["ID", "Created At", ...dataKeys].map(escapeCsv)
  const csvRows = rows.map((row) => {
    const values = dataKeys.map((key) => escapeCsv(row.data[key]))
    return [escapeCsv(row.id), escapeCsv(formatDate(row.created_at)), ...values].join(",")
  })

  return [headers.join(","), ...csvRows].join("\n")
}
