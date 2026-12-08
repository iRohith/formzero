import {
  data,
  Link,
  useFetcher,
  useLoaderData,
} from "react-router";
import type { Route } from "./+types/forms.$formId.submissions";
import {
  createColumns,
  inferFieldTypes,
} from "./forms.$formId.submissions/columns";
import type { Submission } from "./forms.$formId.submissions/columns";
import { DataTable } from "./forms.$formId.submissions/data-table";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "~/components/ui/chart";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Inbox, TrendingDown, TrendingUp } from "lucide-react";
import type { ChartConfig } from "~/components/ui/chart";
import { requireAuth } from "~/lib/require-auth.server";
import { buildSubmissionWhere, parseFilters } from "~/lib/submission-query.server";
import { useMemo } from "react";
import type { SubmissionFieldType } from "./forms.$formId.submissions/columns";

const PAGE_SIZE = 50;
function parsePositiveInt(value: string | null, fallback: number) {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export const meta: Route.MetaFunction = () => {
  return [
    { title: `Submissions | FormZero` },
    { name: "description", content: "View and manage form submissions" },
  ];
};

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const { formId } = params;
  const database = context.cloudflare.env.DB;
  const url = new URL(request.url);
  const search = (url.searchParams.get("search") || "").trim();
  const filters = parseFilters(url.searchParams.get("filters"));
  const page = parsePositiveInt(url.searchParams.get("page"), 1);

  await requireAuth(request, database);

  const { sql: whereSql, params: whereParams } = buildSubmissionWhere(
    formId,
    search,
    filters,
  );
  const countResult = await database
    .prepare(`SELECT COUNT(*) as count FROM submissions WHERE ${whereSql}`)
    .bind(...whereParams)
    .first<{ count: number }>();

  const total = countResult?.count || 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const offset = (currentPage - 1) * PAGE_SIZE;

  const submissions = await database
    .prepare(
      `SELECT id, form_id, data, created_at, COALESCE(is_read, 0) as is_read, COALESCE(is_done, 0) as is_done
       FROM submissions
       WHERE ${whereSql}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(...whereParams, PAGE_SIZE, offset)
    .all();

  // Parse the JSON data field for each submission
  const parsedSubmissions: Submission[] = submissions.results.map(
    (row: any) => ({
      id: row.id,
      form_id: row.form_id,
      data: JSON.parse(row.data),
      created_at: row.created_at,
      is_read: row.is_read,
      is_done: row.is_done,
    }),
  );

  // Calculate stats (global for form, not limited by current filter/page)
  const allCreatedRows = await database
    .prepare("SELECT created_at FROM submissions WHERE form_id = ?")
    .bind(formId)
    .all<{ created_at: number }>();

  const allCreatedAt = allCreatedRows.results.map((row) => row.created_at);
  const now = Date.now();
  const oneWeekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const twoWeeksAgo = now - 14 * 24 * 60 * 60 * 1000;
  const oneMonthAgo = now - 30 * 24 * 60 * 60 * 1000;
  const twoMonthsAgo = now - 60 * 24 * 60 * 60 * 1000;

  const thisWeek = allCreatedAt.filter(
    (createdAt) => createdAt >= oneWeekAgo,
  ).length;
  const previousWeek = allCreatedAt.filter(
    (createdAt) => createdAt >= twoWeeksAgo && createdAt < oneWeekAgo,
  ).length;
  const thisMonth = allCreatedAt.filter(
    (createdAt) => createdAt >= oneMonthAgo,
  ).length;
  const previousMonth = allCreatedAt.filter(
    (createdAt) => createdAt >= twoMonthsAgo && createdAt < oneMonthAgo,
  ).length;

  // Calculate trends
  const weekTrend =
    previousWeek === 0
      ? thisWeek > 0
        ? 100
        : 0
      : Math.round(((thisWeek - previousWeek) / previousWeek) * 100);
  const monthTrend =
    previousMonth === 0
      ? thisMonth > 0
        ? 100
        : 0
      : Math.round(((thisMonth - previousMonth) / previousMonth) * 100);

  // Calculate daily submissions for the past 30 days
  const dailySubmissions: { date: string; count: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const date = new Date(now - i * 24 * 60 * 60 * 1000);
    const startOfDay = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
    ).getTime();
    const endOfDay = startOfDay + 24 * 60 * 60 * 1000;

    const count = allCreatedAt.filter(
      (createdAt) => createdAt >= startOfDay && createdAt < endOfDay,
    ).length;

    dailySubmissions.push({
      date: date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      }),
      count,
    });
  }

  return {
    submissions: parsedSubmissions,
    stats: {
      total: allCreatedAt.length,
      thisWeek,
      thisMonth,
      weekTrend,
      monthTrend,
    },
    chartData: dailySubmissions,
    query: {
      search,
      filters,
      page: currentPage,
      pageSize: PAGE_SIZE,
      total,
      totalPages,
    },
  };
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== "DELETE" && request.method !== "POST") {
    return data(
      { success: false, error: "Method not allowed" },
      { status: 405 },
    );
  }

  const { formId } = params;
  const database = context.cloudflare.env.DB;
  await requireAuth(request, database);

  try {
    if (request.method === "POST") {
      const formData = await request.formData();
      const intent = formData.get("intent");

      if (intent !== "update_status") {
        return data(
          { success: false, error: "Unsupported intent" },
          { status: 400 },
        );
      }

      const submissionId = formData.get("submissionId");
      const field = formData.get("field");
      const value = formData.get("value");

      if (
        typeof submissionId !== "string" ||
        typeof field !== "string" ||
        typeof value !== "string"
      ) {
        return data(
          { success: false, error: "Invalid status update payload" },
          { status: 400 },
        );
      }

      if (field !== "is_read" && field !== "is_done") {
        return data(
          { success: false, error: "Invalid status field" },
          { status: 400 },
        );
      }

      if (value !== "0" && value !== "1") {
        return data(
          { success: false, error: "Invalid status value" },
          { status: 400 },
        );
      }

      const numericValue = value === "1" ? 1 : 0;
      const query =
        field === "is_read"
          ? "UPDATE submissions SET is_read = ? WHERE id = ? AND form_id = ?"
          : "UPDATE submissions SET is_done = ? WHERE id = ? AND form_id = ?";

      await database
        .prepare(query)
        .bind(numericValue, submissionId, formId)
        .run();

      return data(
        {
          success: true,
          submissionId,
          field,
          value: numericValue,
        },
        { status: 200 },
      );
    }

    const formData = await request.formData();
    const idsRaw = formData.get("ids");
    const parsedIds = typeof idsRaw === "string" ? JSON.parse(idsRaw) : [];

    if (
      !Array.isArray(parsedIds) ||
      parsedIds.length === 0 ||
      !parsedIds.every((id: unknown) => typeof id === "string")
    ) {
      return data(
        { success: false, error: "Invalid submission IDs" },
        { status: 400 },
      );
    }

    // SQLite (and therefore D1) has a limit on bound variables per statement.
    // Keep chunks well under the default 999 variable limit (1 is used by formId).
    const uniqueIds = Array.from(new Set(parsedIds as string[]));
    const CHUNK_SIZE = 50;
    let deletedCount = 0;

    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");
      const result = await database
        .prepare(
          `DELETE FROM submissions WHERE form_id = ? AND id IN (${placeholders})`,
        )
        .bind(formId, ...chunk)
        .run();

      deletedCount += result.meta.changes || 0;
    }

    return data({ success: true, deleted: deletedCount }, { status: 200 });
  } catch (error) {
    console.error("Failed to delete submissions:", error);
    return data(
      { success: false, error: "Failed to delete submissions" },
      { status: 500 },
    );
  }
}

const chartConfig = {
  count: {
    label: "Submissions",
    color: "var(--chart-2)",
  },
} satisfies ChartConfig;

export default function SubmissionsPage() {
  const { submissions, stats, chartData, query } = useLoaderData<typeof loader>();
  const deleteFetcher = useFetcher<typeof action>();
  const statusFetcher = useFetcher<typeof action>();

  // Generate columns based on submission data
  const statusUpdating = statusFetcher.state === "submitting";
  const columns = useMemo(() => createColumns(submissions, {
    statusUpdating,
    onToggleRead: (submission, nextValue) => {
      const formData = new FormData();
      formData.append("intent", "update_status");
      formData.append("submissionId", submission.id);
      formData.append("field", "is_read");
      formData.append("value", nextValue ? "1" : "0");
      statusFetcher.submit(formData, { method: "post" });
    },
    onToggleDone: (submission, nextValue) => {
      const formData = new FormData();
      formData.append("intent", "update_status");
      formData.append("submissionId", submission.id);
      formData.append("field", "is_done");
      formData.append("value", nextValue ? "1" : "0");
      statusFetcher.submit(formData, { method: "post" });
    },
  }), [submissions, statusUpdating, statusFetcher.submit]);
  const fieldTypes = useMemo<Record<string, SubmissionFieldType>>(() => ({
    ...inferFieldTypes(submissions),
    created_at: "date",
    is_read: "boolean",
    is_done: "boolean",
  }), [submissions]);

  const handleDeleteSelected = (ids: string[]) => {
    const formData = new FormData();
    formData.append("ids", JSON.stringify(ids));
    deleteFetcher.submit(formData, { method: "delete" });
  };

  return (
    <div className="flex flex-1 flex-col gap-2 min-w-0">
      <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-3 min-w-0">
        <div className="rounded-lg border bg-card p-4">
          <h3 className="text-sm font-medium text-muted-foreground">
            Total Submissions
          </h3>
          <p className="text-2xl font-bold mt-1">{stats.total}</p>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <h3 className="text-sm font-medium text-muted-foreground">
            This Week
          </h3>
          <div className="flex items-end gap-2 mt-1">
            <p className="text-2xl font-bold">{stats.thisWeek}</p>
            <div
              className={`flex items-center gap-1 text-xs font-medium pb-0.5 ${stats.weekTrend > 0 ? "text-green-600 dark:text-green-500" : stats.weekTrend < 0 ? "text-red-600 dark:text-red-500" : "text-muted-foreground"}`}
            >
              {stats.weekTrend > 0 ? (
                <TrendingUp className="h-3 w-3" />
              ) : stats.weekTrend < 0 ? (
                <TrendingDown className="h-3 w-3" />
              ) : (
                <TrendingUp className="h-3 w-3" />
              )}
              <span>
                {stats.weekTrend > 0 ? "+" : ""}
                {stats.weekTrend}%
              </span>
            </div>
          </div>
        </div>
        <div className="rounded-lg border bg-card p-4">
          <h3 className="text-sm font-medium text-muted-foreground">
            This Month
          </h3>
          <div className="flex items-end gap-2 mt-1">
            <p className="text-2xl font-bold">{stats.thisMonth}</p>
            <div
              className={`flex items-center gap-1 text-xs font-medium pb-0.5 ${stats.monthTrend > 0 ? "text-green-600 dark:text-green-500" : stats.monthTrend < 0 ? "text-red-600 dark:text-red-500" : "text-muted-foreground"}`}
            >
              {stats.monthTrend > 0 ? (
                <TrendingUp className="h-3 w-3" />
              ) : stats.monthTrend < 0 ? (
                <TrendingDown className="h-3 w-3" />
              ) : (
                <TrendingUp className="h-3 w-3" />
              )}
              <span>
                {stats.monthTrend > 0 ? "+" : ""}
                {stats.monthTrend}%
              </span>
            </div>
          </div>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Last 30 Days</CardTitle>
        </CardHeader>
        <CardContent className="pb-4">
          <ChartContainer config={chartConfig} className="h-35 w-full">
            <LineChart
              accessibilityLayer
              data={chartData}
              margin={{ left: -20, right: 10 }}
            >
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="date"
                tickLine={false}
                tickMargin={8}
                axisLine={false}
                interval="preserveStartEnd"
                minTickGap={50}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                allowDecimals={false}
              />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line
                type="linear"
                dataKey="count"
                stroke="var(--color-count)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ChartContainer>
        </CardContent>
      </Card>

      {stats.total === 0 ? (
        <div className="flex flex-1 items-center justify-center min-w-0 py-12">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Inbox className="h-10 w-10" />
              </EmptyMedia>
              <EmptyTitle>No submissions yet</EmptyTitle>
              <EmptyDescription>
                Get started by sending your first submission to this form.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button asChild>
                <Link to="../integration">Integrate</Link>
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={submissions}
          fieldTypes={fieldTypes}
          search={query.search}
          filters={query.filters}
          page={query.page}
          totalPages={query.totalPages}
          total={query.total}
          onDeleteSelected={handleDeleteSelected}
          isDeletingSelected={deleteFetcher.state === "submitting"}
        />
      )}
    </div>
  );
}
