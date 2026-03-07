import type { Route } from "./+types/api.forms.$formId.submissions";
import { data, redirect } from "react-router";
import { sendSubmissionNotification } from "~/lib/email.server";
import type { EmailConfig } from "#/types/settings";
import { extractApiKey, hashApiKey } from "~/lib/api-keys.server";

type RateLimiterBinding = {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
};

type CloudflareEnvWithSecret = {
  BETTER_AUTH_SECRET?: string;
};

// CORS headers to allow submissions from any domain
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, X-API-Key",
  "Access-Control-Max-Age": "86400",
};

function getRateLimitKey(request: Request, formId: string) {
  const cfConnectingIp = request.headers.get("cf-connecting-ip");
  const forwardedFor = request.headers.get("x-forwarded-for");
  const forwardedIp = forwardedFor?.split(",")[0]?.trim();
  const ip = cfConnectingIp || forwardedIp || "unknown";
  return `form:${formId}:ip:${ip}`;
}

// Handle preflight OPTIONS requests
export async function loader({ request }: Route.LoaderArgs) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  // For non-OPTIONS requests to this endpoint, return method not allowed
  return data(
    { error: "Method not allowed" },
    { status: 405, headers: corsHeaders }
  );
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const { formId } = params;
  const db = context.cloudflare.env.DB;
  const rateLimiter = (context.cloudflare.env as { FORM_SUBMISSION_LIMITER?: RateLimiterBinding })
    .FORM_SUBMISSION_LIMITER;
  const secret = (context.cloudflare.env as CloudflareEnvWithSecret).BETTER_AUTH_SECRET;

  // Determine if this is a JSON request (used throughout)
  const contentType = request.headers.get("content-type") || "";
  const acceptHeader = request.headers.get("accept") || "";
  const isJsonRequest =
    acceptHeader.includes("application/json") ||
    contentType.includes("application/json");

  try {
    if (!secret) {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Server configuration error" },
          { status: 500, headers: corsHeaders }
        );
      }
      return redirect("/error?error=internal_error");
    }

    if (rateLimiter) {
      const rateLimitResult = await rateLimiter.limit({
        key: getRateLimitKey(request, formId),
      });

      if (!rateLimitResult.success) {
        if (isJsonRequest) {
          return data(
            { success: false, error: "Rate limit exceeded. Please try again in a minute." },
            {
              status: 429,
              headers: {
                ...corsHeaders,
                "Retry-After": "60",
              },
            }
          );
        }
        return redirect("/error?error=rate_limited");
      }
    }

    // Parse request body based on content type
    let submissionData: Record<string, any>;

    if (contentType.includes("application/json")) {
      submissionData = await request.json();
    } else if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const formData = await request.formData();
      submissionData = Object.fromEntries(formData);
    } else {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Unsupported content type" },
          { status: 415, headers: corsHeaders }
        );
      }
      return redirect("/error?error=unsupported_content_type");
    }

    const providedApiKey = extractApiKey(request, submissionData);
    if (!providedApiKey) {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Missing API key" },
          { status: 401, headers: corsHeaders }
        );
      }
      return redirect("/error?error=invalid_api_key");
    }

    const apiKeyHash = await hashApiKey(providedApiKey, secret);
    const matchedApiKey = await db
      .prepare("SELECT id FROM api_keys WHERE key_hash = ?")
      .bind(apiKeyHash)
      .first<{ id: string }>();

    if (!matchedApiKey) {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Invalid API key" },
          { status: 401, headers: corsHeaders }
        );
      }
      return redirect("/error?error=invalid_api_key");
    }

    // Remove API key data from stored submission payload
    delete submissionData.api_key;

    // Check if form exists
    const form = await db
      .prepare("SELECT id FROM forms WHERE id = ?")
      .bind(formId)
      .first();

    if (!form) {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Form not found" },
          { status: 404, headers: corsHeaders }
        );
      }
      return redirect("/error?error=form_not_found");
    }

    // Generate submission ID and timestamp
    const submissionId = crypto.randomUUID();
    const createdAt = Date.now();

    // Store submission in database
    await db
      .prepare(
        "INSERT INTO submissions (id, form_id, data, created_at, api_key_id) VALUES (?, ?, ?, ?, ?)"
      )
      .bind(
        submissionId,
        formId,
        JSON.stringify(submissionData),
        createdAt,
        matchedApiKey.id
      )
      .run();

    await db
      .prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
      .bind(createdAt, matchedApiKey.id)
      .run();

    // Send email notification asynchronously (don't await to avoid blocking response)
    // This runs in the background after the response is sent
    context.cloudflare.ctx.waitUntil(
      (async () => {
        try {
          // Fetch global settings
          const globalSettings = await db
            .prepare(
              "SELECT notification_email, notification_email_password, smtp_host, smtp_port FROM settings WHERE id = 'global'"
            )
            .first<{
              notification_email: string | null
              notification_email_password: string | null
              smtp_host: string | null
              smtp_port: number | null
            }>();

          // Check if email notifications are configured
          if (
            globalSettings?.notification_email &&
            globalSettings?.notification_email_password &&
            globalSettings?.smtp_host &&
            globalSettings?.smtp_port
          ) {
            // Fetch form name for email
            const formData = await db
              .prepare("SELECT name FROM forms WHERE id = ?")
              .bind(formId)
              .first<{ name: string }>();

            if (formData) {
              // Type-safe email config (null checks already done above)
              const emailConfig: EmailConfig = {
                notification_email: globalSettings.notification_email,
                notification_email_password: globalSettings.notification_email_password,
                smtp_host: globalSettings.smtp_host,
                smtp_port: globalSettings.smtp_port,
              };

              await sendSubmissionNotification(emailConfig, {
                id: submissionId,
                formId: formId,
                formName: formData.name,
                data: submissionData,
                createdAt: createdAt,
              });
            }
          }
        } catch (error) {
          // Log error but don't fail the request
          console.error("Failed to send email notification:", error);
        }
      })()
    );

    if (isJsonRequest) {
      // Return JSON response
      return data(
        { success: true, id: submissionId },
        { status: 201, headers: corsHeaders }
      );
    } else {
      // Handle redirect for HTML form submissions
      const url = new URL(request.url);
      const redirectParam = url.searchParams.get("redirect");
      const referer = request.headers.get("referer");

      let redirectUrl: string;

      if (redirectParam) {
        redirectUrl = redirectParam;
      } else if (referer) {
        redirectUrl = referer;
      } else {
        redirectUrl = "/success";
      }

      return redirect(redirectUrl, 303);
    }
  } catch (error) {
    console.error("Error processing form submission:", error);

    if (isJsonRequest) {
      return data(
        { success: false, error: "Failed to process submission" },
        { status: 500, headers: corsHeaders }
      );
    } else {
      return redirect("/error?error=internal_error");
    }
  }
}
