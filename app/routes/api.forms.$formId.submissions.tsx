import type { Route } from "./+types/api.forms.$formId.submissions";
import { data, redirect } from "react-router";
import { emailConfigFromSettings, loadSettings, sendSubmissionNotification } from "~/lib/email.server";
import { extractApiKey, hashApiKey } from "~/lib/api-keys.server";
import { clientIp, isRateLimited } from "~/lib/rate-limit.server";
import { allowedOrigins, isOriginAllowed, requestOrigin } from "~/lib/allowed-origins.server";
import { TURNSTILE_FIELD, turnstileSecret, verifyTurnstile } from "~/lib/turnstile.server";

type CloudflareEnvWithSecret = {
  BETTER_AUTH_SECRET?: string;
};

// Hidden form field that people leave empty and spam bots tend to fill in
const HONEYPOT_FIELD = "_gotcha";

/**
 * CORS headers: any website when ALLOWED_ORIGINS is unset, otherwise only
 * the listed ones (other sites' pages then can't read the response either)
 */
function corsHeadersFor(request: Request, env: unknown): Record<string, string> {
  const allowed = allowedOrigins(env);
  const origin = requestOrigin(request);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, X-API-Key, CF-Turnstile-Response",
    "Access-Control-Max-Age": "86400",
  };
  if (!allowed) {
    headers["Access-Control-Allow-Origin"] = "*";
  } else {
    headers["Vary"] = "Origin";
    if (origin && allowed.includes(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
    }
  }
  return headers;
}

// Largest request body accepted (uploaded files count, but aren't stored)
const MAX_BODY_BYTES = 10 * 1024 * 1024;
// Largest submission stored, and most fields per submission
const MAX_STORED_BYTES = 64 * 1024;
const MAX_FIELDS = 100;

/**
 * Where to send the browser after an HTML form submission. Only http(s)
 * URLs and same-site paths are allowed, so the redirect can't run a
 * javascript: URL or similar.
 */
function safeRedirectTarget(target: string | null) {
  if (!target) return null;
  if (target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/\\")) {
    return target;
  }
  try {
    const url = new URL(target);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Converts form fields to a plain object. Fields sent more than once (like a
 * group of checkboxes) become arrays. Files aren't stored, only their names.
 */
function formDataToObject(formData: FormData): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, entry] of formData.entries()) {
    const value = typeof entry === "string" ? entry : entry.name;
    if (!(key in result)) {
      result[key] = value;
    } else if (Array.isArray(result[key])) {
      result[key].push(value);
    } else {
      result[key] = [result[key], value];
    }
  }
  return result;
}

function successResponse(
  request: Request,
  isJsonRequest: boolean,
  id: string,
  corsHeaders: Record<string, string>
) {
  if (isJsonRequest) {
    return data({ success: true, id }, { status: 201, headers: corsHeaders });
  }

  // Handle redirect for HTML form submissions
  const url = new URL(request.url);
  const redirectUrl =
    safeRedirectTarget(url.searchParams.get("redirect")) ??
    safeRedirectTarget(request.headers.get("referer")) ??
    "/success";

  return redirect(redirectUrl, 303);
}

// Handle preflight OPTIONS requests
export async function loader({ request, context }: Route.LoaderArgs) {
  const corsHeaders = corsHeadersFor(request, context.cloudflare.env);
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
  const corsHeaders = corsHeadersFor(request, context.cloudflare.env);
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

    // Limit per visitor IP across all forms, so made-up form IDs can't be used
    // to get a fresh allowance on every request
    if (await isRateLimited(context.cloudflare.env, "FORM_SUBMISSION_LIMITER", `submit:${clientIp(request)}`)) {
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

    // Only the websites in ALLOWED_ORIGINS may submit, when it's set
    if (!isOriginAllowed(requestOrigin(request), allowedOrigins(context.cloudflare.env))) {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Submissions from this website aren't allowed" },
          { status: 403, headers: corsHeaders }
        );
      }
      return redirect("/error?error=origin_not_allowed");
    }

    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (declaredLength > MAX_BODY_BYTES) {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Submission is too large" },
          { status: 413, headers: corsHeaders }
        );
      }
      return redirect("/error?error=too_large");
    }

    // Parse request body based on content type
    let submissionData: Record<string, any>;

    if (contentType.includes("application/json")) {
      let parsed: unknown;
      try {
        parsed = await request.json();
      } catch {
        parsed = undefined;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return data(
          { success: false, error: "Body must be a JSON object" },
          { status: 400, headers: corsHeaders }
        );
      }
      submissionData = parsed as Record<string, any>;
    } else if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const formData = await request.formData();
      submissionData = formDataToObject(formData);
    } else {
      if (isJsonRequest) {
        return data(
          { success: false, error: "Unsupported content type" },
          { status: 415, headers: corsHeaders }
        );
      }
      return redirect("/error?error=unsupported_content_type");
    }

    // A filled honeypot means a bot: answer as if it worked, store nothing
    const honeypot = submissionData[HONEYPOT_FIELD];
    if (typeof honeypot === "string" ? honeypot.trim() !== "" : honeypot != null && honeypot !== false) {
      return successResponse(request, isJsonRequest, crypto.randomUUID(), corsHeaders);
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

    // With TURNSTILE_SECRET_KEY set, every submission needs a valid
    // Turnstile token: this is what stops scripted spam
    const turnstileKey = turnstileSecret(context.cloudflare.env);
    if (turnstileKey) {
      const allowed = allowedOrigins(context.cloudflare.env);
      const verification = await verifyTurnstile(
        submissionData[TURNSTILE_FIELD] ?? request.headers.get(TURNSTILE_FIELD),
        turnstileKey,
        clientIp(request),
        allowed ? allowed.map((origin) => new URL(origin).hostname) : null
      );
      if (!verification.ok) {
        console.warn(`Turnstile rejected a submission to "${formId}": ${verification.reason}`);
        if (isJsonRequest) {
          return data(
            { success: false, error: "Verification failed. Please try again." },
            { status: 403, headers: corsHeaders }
          );
        }
        return redirect("/error?error=verification_failed");
      }
    }

    // Remove API key data, the (empty) honeypot and the Turnstile token from the stored payload
    delete submissionData.api_key;
    delete submissionData[HONEYPOT_FIELD];
    delete submissionData[TURNSTILE_FIELD];

    const fieldCount = Object.keys(submissionData).length;
    const storedSize = new TextEncoder().encode(JSON.stringify(submissionData)).length;
    if (fieldCount > MAX_FIELDS || storedSize > MAX_STORED_BYTES) {
      if (isJsonRequest) {
        return data(
          { success: false, error: `Submission is too large (max ${MAX_FIELDS} fields, ${MAX_STORED_BYTES / 1024} KB)` },
          { status: 413, headers: corsHeaders }
        );
      }
      return redirect("/error?error=too_large");
    }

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
          const globalSettings = await loadSettings(db, secret);

          // Check if email notifications are configured
          const emailConfig = emailConfigFromSettings(globalSettings);
          if (emailConfig) {
            // Fetch form name for email
            const formData = await db
              .prepare("SELECT name FROM forms WHERE id = ?")
              .bind(formId)
              .first<{ name: string }>();

            if (formData) {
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

    return successResponse(request, isJsonRequest, submissionId, corsHeaders);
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
