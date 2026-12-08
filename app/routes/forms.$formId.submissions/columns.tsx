import type { ColumnDef } from "@tanstack/react-table"
import { ArrowUpDown, Check, Eye, EyeOff, X } from "lucide-react"
import { formatDistanceToNow } from "date-fns"
import { Button } from "#/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "#/components/ui/tooltip"

export type Submission = {
  id: string
  form_id: string
  data: Record<string, any>
  created_at: number
  is_read: number
  is_done: number
}

export type SubmissionFieldType = "string" | "number" | "boolean" | "date"

type FieldTypeCounts = Record<SubmissionFieldType, number>

// ISO-style dates as sent by date/datetime inputs. Date.parse alone is too
// lenient: it reads text like "Flat 12" as a date.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i

function parseDateValue(value: unknown) {
  if (typeof value !== "string" || !ISO_DATE.test(value.trim())) return null
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? null : timestamp
}

function sortValueForType(value: unknown, type: SubmissionFieldType) {
  if (value === null || value === undefined) return null

  if (type === "number") {
    const numeric = Number(value)
    return Number.isNaN(numeric) ? null : numeric
  }

  if (type === "boolean") {
    if (typeof value === "boolean") return value ? 1 : 0
    if (typeof value === "string") {
      if (value.toLowerCase() === "true") return 1
      if (value.toLowerCase() === "false") return 0
    }
    return null
  }

  if (type === "date") {
    return parseDateValue(value)
  }

  return String(value).toLowerCase()
}

export function inferFieldTypes(submissions: Submission[]): Record<string, SubmissionFieldType> {
  const countsByField: Record<string, FieldTypeCounts> = {}

  for (const submission of submissions) {
    for (const [field, value] of Object.entries(submission.data)) {
      if (value === null || value === undefined || value === "") continue

      if (!countsByField[field]) {
        countsByField[field] = { string: 0, number: 0, boolean: 0, date: 0 }
      }

      if (typeof value === "number") {
        countsByField[field].number += 1
      } else if (typeof value === "boolean") {
        countsByField[field].boolean += 1
      } else if (typeof value === "string") {
        const lowered = value.toLowerCase()
        if (lowered === "true" || lowered === "false") {
          countsByField[field].boolean += 1
        } else if (value.trim() !== "" && !Number.isNaN(Number(value))) {
          countsByField[field].number += 1
        } else if (parseDateValue(value) !== null) {
          countsByField[field].date += 1
        } else {
          countsByField[field].string += 1
        }
      } else {
        countsByField[field].string += 1
      }
    }
  }

  const types: Record<string, SubmissionFieldType> = {}
  for (const [field, counts] of Object.entries(countsByField)) {
    const entries = Object.entries(counts) as [SubmissionFieldType, number][]
    entries.sort((a, b) => b[1] - a[1])
    const [type] = entries[0] || ["string"]
    types[field] = type
  }

  return types
}

type CreateColumnsOptions = {
  statusUpdating?: boolean
  onToggleRead?: (submission: Submission, nextValue: boolean) => void
  onToggleDone?: (submission: Submission, nextValue: boolean) => void
}

export function createColumns(
  submissions: Submission[],
  options?: CreateColumnsOptions,
): ColumnDef<Submission>[] {
  const fieldTypes = inferFieldTypes(submissions)

  const readColumn: ColumnDef<Submission> = {
    id: "is_read",
    enableSorting: false,
    header: "Read",
    cell: ({ row }) => {
      const isRead = !!row.original.is_read
      return (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={options?.statusUpdating}
          onClick={() => options?.onToggleRead?.(row.original, !isRead)}
          className={isRead ? "text-green-600" : "text-muted-foreground"}
        >
          {isRead ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
        </Button>
      )
    },
  }

  const doneColumn: ColumnDef<Submission> = {
    id: "is_done",
    enableSorting: false,
    header: "Done",
    cell: ({ row }) => {
      const isDone = !!row.original.is_done
      return (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={options?.statusUpdating}
          onClick={() => options?.onToggleDone?.(row.original, !isDone)}
          className={isDone ? "text-green-600" : "text-muted-foreground"}
        >
          {isDone ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}
        </Button>
      )
    },
  }

  // Time column comes after status columns
  const timeColumn: ColumnDef<Submission> = {
    accessorKey: "created_at",
    header: ({ column }) => {
      return (
        <Button
          variant="ghost"
          onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
        >
          Time
          <ArrowUpDown className="ml-2 h-4 w-4" />
        </Button>
      )
    },
    cell: ({ row }) => {
      const timestamp = row.getValue("created_at") as number
      const date = new Date(timestamp)
      const relativeTime = formatDistanceToNow(date, {
        addSuffix: true,
      })
      const exactTime = date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "medium",
      })
      return (
        <TooltipProvider delayDuration={1000}>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="text-sm text-muted-foreground">
                {relativeTime}
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p>{exactTime}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )
    },
  }

  // Extract all unique field names from submission data
  const fieldNames = new Set<string>()
  submissions.forEach((submission) => {
    Object.keys(submission.data).forEach((key) => fieldNames.add(key))
  })

  // Sort field names: email first if exists, then alphabetically
  const sortedFields = Array.from(fieldNames).sort((a, b) => {
    if (a === "email") return -1
    if (b === "email") return 1
    return a.localeCompare(b)
  })

  // Create columns for each field
  const dataColumns: ColumnDef<Submission>[] = sortedFields.map((fieldName) => {
    const fieldType = fieldTypes[fieldName] || "string"
    const label = fieldName === "email"
      ? "Email"
      : fieldName.charAt(0).toUpperCase() + fieldName.slice(1)

    return {
      id: fieldName,
      accessorFn: (row) => row.data[fieldName],
      header: ({ column }) => {
        return (
          <Button
            variant="ghost"
            onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
          >
            {label}
            <ArrowUpDown className="ml-2 h-4 w-4" />
          </Button>
        )
      },
      sortingFn: (rowA, rowB, columnId) => {
        const valueA = sortValueForType(rowA.getValue(columnId), fieldType)
        const valueB = sortValueForType(rowB.getValue(columnId), fieldType)

        if (valueA === null && valueB === null) return 0
        if (valueA === null) return 1
        if (valueB === null) return -1

        if (typeof valueA === "number" && typeof valueB === "number") {
          return valueA - valueB
        }

        return String(valueA).localeCompare(String(valueB))
      },
      cell: ({ row }) => {
        const value = row.original.data[fieldName]
        return <div className="text-sm">{value?.toString() || ""}</div>
      },
    }
  })

  return [readColumn, doneColumn, timeColumn, ...dataColumns]
}
