import * as React from "react"
import type { ColumnDef, SortingState } from "@tanstack/react-table"
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table"
import { useNavigate, useParams, useSearchParams } from "react-router"
import { submissionsToCsv } from "~/lib/csv"

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/components/ui/table"
import { Input } from "~/components/ui/input"
import { Button } from "~/components/ui/button"
import type { SubmissionFieldType } from "./columns"

type SubmissionRow = {
  id: string
  data: Record<string, any>
  created_at: number
}

type FilterOperator =
  | "contains"
  | "equals"
  | "starts_with"
  | "ends_with"
  | "eq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "is_true"
  | "is_false"

export type TableFilter = {
  field: string
  type: SubmissionFieldType
  operator: string
  value?: string
  tz?: number
}

type OperatorOption = { value: FilterOperator; label: string }

const stringOperators: OperatorOption[] = [
  { value: "contains", label: "Contains" },
  { value: "equals", label: "Equals" },
  { value: "starts_with", label: "Starts with" },
  { value: "ends_with", label: "Ends with" },
]

const numberOperators: OperatorOption[] = [
  { value: "eq", label: "=" },
  { value: "gt", label: ">" },
  { value: "gte", label: ">=" },
  { value: "lt", label: "<" },
  { value: "lte", label: "<=" },
]

const dateOperators = numberOperators

const booleanOperators: OperatorOption[] = [
  { value: "is_true", label: "Is true" },
  { value: "is_false", label: "Is false" },
]

function getOperatorsForType(type: SubmissionFieldType): OperatorOption[] {
  if (type === "number") return numberOperators
  if (type === "date") return dateOperators
  if (type === "boolean") return booleanOperators
  return stringOperators
}

function IndeterminateCheckbox({
  checked,
  indeterminate,
  onChange,
  ariaLabel,
}: {
  checked: boolean
  indeterminate: boolean
  onChange: (checked: boolean, shiftKey: boolean) => void
  ariaLabel: string
}) {
  const ref = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate
    }
  }, [indeterminate])

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={(event) =>
        onChange(event.target.checked, (event.nativeEvent as MouseEvent).shiftKey)}
      aria-label={ariaLabel}
      className="h-4 w-4 rounded border border-input bg-background"
    />
  )
}

function downloadCsv(rows: SubmissionRow[], filenamePrefix: string) {
  if (rows.length === 0) return

  const csv = submissionsToCsv(rows, (timestamp) => new Date(timestamp).toLocaleString())
  const blob = new Blob([csv], { type: "text/csv" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `${filenamePrefix}-${new Date().toISOString().split("T")[0]}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

interface DataTableProps<TData extends SubmissionRow, TValue> {
  columns: ColumnDef<TData, TValue>[]
  data: TData[]
  fieldTypes: Record<string, SubmissionFieldType>
  search: string
  filters: TableFilter[]
  page: number
  totalPages: number
  total: number
  onDeleteSelected?: (ids: string[]) => void
  isDeletingSelected?: boolean
}

export function DataTable<TData extends SubmissionRow, TValue>({
  columns,
  data,
  fieldTypes,
  search,
  filters,
  page,
  totalPages,
  total,
  onDeleteSelected,
  isDeletingSelected = false,
}: DataTableProps<TData, TValue>) {
  const navigate = useNavigate()
  const { formId } = useParams()
  const [searchParams] = useSearchParams()
  // Read after hydration so the server-rendered link matches the first client render
  const [timeZone, setTimeZone] = React.useState<string | null>(null)
  React.useEffect(() => {
    setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
  }, [])

  const [sorting, setSorting] = React.useState<SortingState>([
    { id: "created_at", desc: true },
  ])
  const [rowSelection, setRowSelection] = React.useState<Record<string, boolean>>({})
  const [lastSelectedRowId, setLastSelectedRowId] = React.useState<string | null>(null)

  const filterableFields = React.useMemo(() => Object.keys(fieldTypes).sort(), [fieldTypes])

  const [draftSearch, setDraftSearch] = React.useState(search)
  const [draftFilters, setDraftFilters] = React.useState<TableFilter[]>(
    filters.length > 0
      ? filters
      : filterableFields.length > 0
        ? [{
            field: filterableFields[0],
            type: fieldTypes[filterableFields[0]] || "string",
            operator: getOperatorsForType(fieldTypes[filterableFields[0]] || "string")[0].value,
            value: "",
          }]
        : [],
  )

  React.useEffect(() => {
    setDraftSearch(search)
    if (filters.length > 0) {
      setDraftFilters(filters)
    } else if (filterableFields.length > 0) {
      const firstField = filterableFields[0]
      const firstType = fieldTypes[firstField] || "string"
      setDraftFilters([{
        field: firstField,
        type: firstType,
        operator: getOperatorsForType(firstType)[0].value,
        value: "",
      }])
    } else {
      setDraftFilters([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, JSON.stringify(filters), filterableFields.join("\n")])

  // Keep selected rows that are still shown (e.g. after marking one as read)
  React.useEffect(() => {
    const ids = new Set(data.map((row) => row.id))
    setRowSelection((previous) => {
      const next: Record<string, boolean> = {}
      for (const id of Object.keys(previous)) {
        if (previous[id] && ids.has(id)) next[id] = true
      }
      return next
    })
    setLastSelectedRowId((previous) => (previous && ids.has(previous) ? previous : null))
  }, [data])

  const table = useReactTable({
    data,
    columns,
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => row.id,
    state: {
      sorting,
    },
  })

  const visibleRows = table.getRowModel().rows
  const visibleRowIds = visibleRows.map((row) => row.original.id)
  const selectedIds = Object.keys(rowSelection).filter((id) => rowSelection[id])
  const selectedVisibleCount = visibleRowIds.filter((id) => rowSelection[id]).length
  const allVisibleSelected = visibleRows.length > 0 && selectedVisibleCount === visibleRows.length
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected

  const selectedRows = data.filter((row) => rowSelection[row.id])

  // Server-side export of every row matching the applied search and filters
  const exportParams = new URLSearchParams()
  if (search) exportParams.set("search", search)
  if (filters.length > 0) exportParams.set("filters", JSON.stringify(filters))
  if (timeZone) exportParams.set("tz", timeZone)
  const exportHref = `/forms/${encodeURIComponent(formId ?? "")}/export?${exportParams.toString()}`

  const updateQueryParams = (updates: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams)

    for (const [key, value] of Object.entries(updates)) {
      if (!value) {
        next.delete(key)
      } else {
        next.set(key, value)
      }
    }

    navigate(`?${next.toString()}`)
  }

  const addFilter = () => {
    if (filterableFields.length === 0 || draftFilters.length >= 6) return
    const defaultField = filterableFields[0]
    const defaultType = fieldTypes[defaultField] || "string"
    setDraftFilters((previous) => [
      ...previous,
      {
        field: defaultField,
        type: defaultType,
        operator: getOperatorsForType(defaultType)[0].value,
        value: "",
      },
    ])
  }

  const removeFilter = (index: number) => {
    setDraftFilters((previous) => previous.filter((_, idx) => idx !== index))
  }

  const updateFilter = (index: number, patch: Partial<TableFilter>) => {
    setDraftFilters((previous) => {
      return previous.map((filter, idx) => {
        if (idx !== index) return filter
        const next = { ...filter, ...patch }
        if (patch.type) {
          next.operator = getOperatorsForType(patch.type)[0].value
          next.value = ""
        }
        return next
      })
    })
  }

  const applyFilters = () => {
    const normalizedFilters = draftFilters
      .filter((filter) => filter.field && filter.operator)
      .map((filter) => {
        const type = fieldTypes[filter.field] || filter.type || "string"
        const value = type === "boolean" ? "" : (filter.value || "").trim()
        return {
          field: filter.field,
          type,
          operator: filter.operator,
          value,
          // "Received" dates are entered in local time
          ...(filter.field === "created_at" && value
            ? { tz: -new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00` : value).getTimezoneOffset() || 0 }
            : {}),
        } satisfies TableFilter
      })

    updateQueryParams({
      search: draftSearch.trim() || null,
      filters: normalizedFilters.length > 0 ? JSON.stringify(normalizedFilters) : null,
      page: "1",
    })
  }

  const clearFilters = () => {
    setDraftSearch("")
    if (filterableFields.length > 0) {
      const firstField = filterableFields[0]
      const firstType = fieldTypes[firstField] || "string"
      setDraftFilters([{
        field: firstField,
        type: firstType,
        operator: getOperatorsForType(firstType)[0].value,
        value: "",
      }])
    } else {
      setDraftFilters([])
    }

    updateQueryParams({
      search: null,
      filters: null,
      page: "1",
    })
  }

  const goToPage = (nextPage: number) => {
    updateQueryParams({
      page: String(Math.max(1, Math.min(nextPage, totalPages))),
    })
  }

  const handleToggleAllVisibleRows = (checked: boolean) => {
    setRowSelection((previous) => {
      const next = { ...previous }
      for (const rowId of visibleRowIds) {
        if (checked) {
          next[rowId] = true
        } else {
          delete next[rowId]
        }
      }
      return next
    })
    setLastSelectedRowId(null)
  }

  const handleToggleRow = (rowId: string, checked: boolean, shiftKey: boolean) => {
    setRowSelection((previous) => {
      const next = { ...previous }

      if (shiftKey && lastSelectedRowId) {
        const startIndex = visibleRowIds.indexOf(lastSelectedRowId)
        const endIndex = visibleRowIds.indexOf(rowId)

        if (startIndex !== -1 && endIndex !== -1) {
          const [from, to] = startIndex <= endIndex ? [startIndex, endIndex] : [endIndex, startIndex]
          for (let index = from; index <= to; index += 1) {
            const rangeRowId = visibleRowIds[index]
            if (checked) {
              next[rangeRowId] = true
            } else {
              delete next[rangeRowId]
            }
          }
          return next
        }
      }

      if (checked) {
        next[rowId] = true
      } else {
        delete next[rowId]
      }

      return next
    })

    setLastSelectedRowId(rowId)
  }

  return (
    <div className="space-y-2 min-w-0">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="Search submissions..."
            value={draftSearch}
            onChange={(event) => setDraftSearch(event.target.value)}
            className="w-full sm:max-w-sm"
          />

          <Button type="button" variant="outline" size="sm" className="h-9 text-xs" onClick={applyFilters}>
            Apply Filters
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-9 text-xs" onClick={clearFilters}>
            Clear
          </Button>

          {onDeleteSelected && (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isDeletingSelected || selectedIds.length === 0}
              onClick={() => onDeleteSelected(selectedIds)}
              className="h-9 text-xs"
            >
              {isDeletingSelected ? "Deleting..." : `Delete Selected (${selectedIds.length})`}
            </Button>
          )}

          {total === 0 ? (
            <Button type="button" variant="outline" size="sm" className="h-9 text-xs" disabled>
              Export Filtered
            </Button>
          ) : (
            <Button asChild variant="outline" size="sm" className="h-9 text-xs">
              <a href={exportHref} download>
                Export Filtered
              </a>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 text-xs"
            disabled={selectedRows.length === 0}
            onClick={() => downloadCsv(selectedRows, "submissions-selected")}
          >
            Export Selected
          </Button>
        </div>

        <div className="space-y-2">
          {draftFilters.map((filter, index) => {
            const operators = getOperatorsForType(filter.type)
            const canRemove = draftFilters.length > 1

            return (
              <div key={`${filter.field}-${index}`} className="flex flex-wrap items-center gap-2">
                <select
                  value={filter.field}
                  onChange={(event) => {
                    const nextField = event.target.value
                    const nextType = fieldTypes[nextField] || "string"
                    updateFilter(index, {
                      field: nextField,
                      type: nextType,
                    })
                  }}
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                >
                  {filterableFields.map((field) => (
                    <option key={field} value={field}>
                      {field}
                    </option>
                  ))}
                </select>

                <select
                  value={filter.operator}
                  onChange={(event) => updateFilter(index, { operator: event.target.value as FilterOperator })}
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                >
                  {operators.map((operator) => (
                    <option key={operator.value} value={operator.value}>
                      {operator.label}
                    </option>
                  ))}
                </select>

                {filter.type !== "boolean" && (
                  <Input
                    placeholder={filter.type === "date" ? "e.g. 2026-03-07" : "Filter value"}
                    value={filter.value || ""}
                    onChange={(event) => updateFilter(index, { value: event.target.value })}
                    className="w-full sm:max-w-xs"
                  />
                )}

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs"
                  disabled={!canRemove}
                  onClick={() => removeFilter(index)}
                >
                  Remove
                </Button>
              </div>
            )
          })}

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 text-xs"
            onClick={addFilter}
            disabled={draftFilters.length >= 6 || filterableFields.length === 0}
          >
            Add Filter
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                <TableHead>
                  <IndeterminateCheckbox
                    checked={allVisibleSelected}
                    indeterminate={someVisibleSelected}
                    onChange={handleToggleAllVisibleRows}
                    ariaLabel="Select all rows"
                  />
                </TableHead>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.length ? (
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id} data-state={rowSelection[row.original.id] && "selected"}>
                  <TableCell>
                    <IndeterminateCheckbox
                      checked={!!rowSelection[row.original.id]}
                      indeterminate={false}
                      onChange={(checked, shiftKey) =>
                        handleToggleRow(row.original.id, checked, shiftKey)}
                      ariaLabel="Select row"
                    />
                  </TableCell>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={columns.length + 1} className="h-24 text-center">
                  No submissions found.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>
          {data.length} row(s) on this page, {total} total matching row(s)
        </span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            Previous
          </Button>
          <span>
            Page {page} of {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            disabled={page >= totalPages}
            onClick={() => goToPage(page + 1)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  )
}
