import nodemailer from "nodemailer"
import type { EmailConfig, PublicSettings, Settings } from "#/types/settings"
import { decryptSecret } from "~/lib/secrets.server"
import type { SubmissionEmailData } from "#/types/submission"

export const GMAIL_SMTP_HOST = "smtp.gmail.com"
export const GMAIL_SMTP_PORT = 465

/** Google shows app passwords as four groups of four letters */
export function normalizeAppPassword(password: string) {
  return password.replace(/\s+/g, "")
}

type EmailMessage = {
  subject: string
  text: string
  html: string
  /** Lets the provider drop duplicate sends of the same message */
  idempotencyKey?: string
}

/**
 * Builds a complete email config from saved settings, or null when the
 * active provider is not fully configured
 */
export function emailConfigFromSettings(
  settings: Partial<Settings> | null | undefined
): EmailConfig | null {
  if (!settings?.notification_email) return null

  if (settings.email_provider === "gmail") {
    const appPassword = normalizeAppPassword(settings.notification_email_password || "")
    if (!appPassword) return null
    return {
      provider: "smtp",
      gmail: true,
      notification_email: settings.notification_email,
      notification_email_password: appPassword,
      smtp_host: GMAIL_SMTP_HOST,
      smtp_port: GMAIL_SMTP_PORT,
    }
  }

  if (settings.email_provider === "resend") {
    if (!settings.resend_api_key || !settings.resend_from) return null
    return {
      provider: "resend",
      notification_email: settings.notification_email,
      resend_api_key: settings.resend_api_key,
      resend_from: settings.resend_from,
    }
  }

  if (!settings.notification_email_password || !settings.smtp_host || !settings.smtp_port) {
    return null
  }
  return {
    provider: "smtp",
    notification_email: settings.notification_email,
    // Gmail app passwords never contain spaces, but Google shows them in groups
    notification_email_password:
      settings.smtp_host.trim().toLowerCase() === GMAIL_SMTP_HOST
        ? normalizeAppPassword(settings.notification_email_password)
        : settings.notification_email_password,
    smtp_host: settings.smtp_host,
    smtp_port: settings.smtp_port,
  }
}

/**
 * Reads the saved settings with their credentials decrypted
 */
export async function loadSettings(db: D1Database, secret: string): Promise<Settings | null> {
  const row = await db
    .prepare("SELECT * FROM settings WHERE id = 'global'")
    .first<Settings>()
  if (!row) return null

  return {
    ...row,
    notification_email_password: await decryptSecret(row.notification_email_password, secret),
    resend_api_key: await decryptSecret(row.resend_api_key, secret),
  }
}

/**
 * Settings as sent to the browser: credentials are never included, only
 * whether one is saved
 */
export function toPublicSettings(settings: Settings | null): PublicSettings | null {
  if (!settings) return null
  return {
    ...settings,
    notification_email_password: null,
    resend_api_key: null,
    has_password: Boolean(settings.notification_email_password),
    has_resend_api_key: Boolean(settings.resend_api_key),
  }
}

/**
 * Reads an email config from the settings form, or null when a field
 * required by the chosen provider is missing.
 *
 * The browser never receives saved credentials, so a blank password or API
 * key means "keep the saved one". A saved password is only reused for the
 * same provider, address and server it was saved for, so it can't be sent
 * to a different server.
 */
export function emailConfigFromForm(formData: FormData, saved: Settings | null): EmailConfig | null {
  const field = (name: string) => ((formData.get(name) as string | null) ?? "").trim()
  const port = parseInt(field("smtp_port"), 10)
  const provider = (["gmail", "resend"] as const).find((p) => p === field("email_provider")) ?? "smtp"
  const email = field("notification_email")
  const host = field("smtp_host")
  const smtpPort = Number.isNaN(port) ? null : port

  let password = (formData.get("notification_email_password") as string | null) ?? ""
  if (
    !password &&
    saved?.notification_email_password &&
    saved.email_provider === provider &&
    saved.notification_email === email &&
    (provider === "gmail" || (saved.smtp_host === host && saved.smtp_port === smtpPort))
  ) {
    password = saved.notification_email_password
  }

  // The Resend key is only ever sent to api.resend.com
  const resendApiKey = field("resend_api_key") || saved?.resend_api_key || ""

  return emailConfigFromSettings({
    email_provider: provider,
    notification_email: email,
    notification_email_password: password,
    smtp_host: host,
    smtp_port: smtpPort,
    resend_api_key: resendApiKey,
    resend_from: field("resend_from"),
  })
}

/**
 * Sends a message to the configured notification address through the
 * configured provider. Throws on failure.
 */
async function deliver(config: EmailConfig, message: EmailMessage): Promise<{ messageId?: string }> {
  if (config.provider === "resend") {
    return sendWithResend(config, message)
  }

  const transporter = nodemailer.createTransport({
    host: config.smtp_host,
    port: config.smtp_port,
    // Port 465 is TLS from the start; others upgrade with STARTTLS
    secure: config.smtp_port === 465,
    auth: {
      user: config.notification_email,
      pass: config.notification_email_password,
    },
  })

  const info = await transporter.sendMail({
    from: config.notification_email,
    to: config.notification_email,
    subject: message.subject,
    text: message.text,
    html: message.html,
  })

  return { messageId: info.messageId }
}

/**
 * Sends through the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email)
 */
async function sendWithResend(
  config: Extract<EmailConfig, { provider: "resend" }>,
  message: EmailMessage
): Promise<{ messageId?: string }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.resend_api_key}`,
    "Content-Type": "application/json",
    "User-Agent": "formzero",
  }
  if (message.idempotencyKey) {
    headers["Idempotency-Key"] = message.idempotencyKey
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: config.resend_from,
      to: [config.notification_email],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
  })

  const body = (await response.json().catch(() => null)) as
    | { id?: string; message?: string; name?: string }
    | null

  if (!response.ok) {
    throw new ResendError(response.status, body?.message || response.statusText)
  }

  return { messageId: body?.id }
}

/**
 * Turns Gmail's SMTP replies into steps the user can act on
 */
function gmailErrorMessage(message: string) {
  // https://support.google.com/a/answer/3726730 lists Gmail's SMTP error codes
  if (message.includes("5.7.9") || /application-specific password required/i.test(message)) {
    return "Gmail needs an app password here, not your regular Google password. Create one with the steps above."
  }
  if (message.includes("5.7.8") || /username and password not accepted/i.test(message)) {
    return "Gmail didn't accept this address and app password. Check the address, or create a new app password and paste it again."
  }
  if (message.includes("5.7.14") || /log in (via|with) your web browser/i.test(message)) {
    return "Google blocked the sign-in. Open Gmail in your browser, confirm it's you, then send the test again."
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timeout/i.test(message)) {
    return "Couldn't reach Gmail. Please try again in a moment."
  }
  return message
}

class ResendError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = "ResendError"
  }
}

/**
 * Sends a test email to verify SMTP settings
 */
export async function sendTestEmail(
  config: EmailConfig
): Promise<{ success: boolean; error?: string; messageId?: string }> {
  const providerName =
    config.provider === "resend" ? "Resend" : config.provider === "smtp" && config.gmail ? "Gmail" : "SMTP"

  try {
    const info = await deliver(config, {
      subject: "FormZero - Test Email",
      text: `This is a test email from FormZero. Your ${providerName} settings are working correctly!`,
      html: `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Test Email</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; border-radius: 10px; overflow: hidden; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);">

          <!-- Header -->
          <tr>
            <td style="background-color: #252525; padding: 32px; text-align: center; border-bottom: 1px solid rgba(0, 0, 0, 0.1);">
              <h1 style="margin: 0; color: #fafafa; font-size: 24px; font-weight: 600; letter-spacing: -0.5px;">
                Test Email
              </h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 32px;">
              <p style="margin: 0 0 16px 0; color: #252525; font-size: 16px; line-height: 1.6;">
                This is a test email from <strong>FormZero</strong>.
              </p>
              <p style="margin: 0; color: #252525; font-size: 16px; line-height: 1.6;">
                Your ${providerName} settings are working correctly!
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #fafafa; padding: 24px 32px; text-align: center; border-top: 1px solid #ebebeb;">
              <p style="margin: 0; color: #8e8e8e; font-size: 14px;">
                Sent by <strong style="color: #595959;">FormZero</strong>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim(),
    })

    return { success: true, messageId: info.messageId }
  } catch (error) {
    console.error("Error sending test email:", error)

    // Provide more specific error message
    let errorMessage = "Failed to send test email"
    if (error instanceof ResendError) {
      errorMessage = error.status === 401 || error.status === 403
        ? `Resend rejected the request: ${error.message}`
        : error.message
    } else if (error instanceof Error && config.provider === "smtp" && config.smtp_host === GMAIL_SMTP_HOST) {
      errorMessage = gmailErrorMessage(error.message)
    } else if (error instanceof Error) {
      if (error.message.includes("Invalid login")) {
        errorMessage = "Invalid email or password"
      } else if (error.message.includes("ENOTFOUND") || error.message.includes("ECONNREFUSED")) {
        errorMessage = "Cannot connect to SMTP server"
      } else {
        errorMessage = error.message
      }
    }

    return { success: false, error: errorMessage }
  }
}

/**
 * Sends a notification email when a new form submission is received
 */
export async function sendSubmissionNotification(
  config: EmailConfig,
  submission: SubmissionEmailData
): Promise<{ success: boolean; error?: string }> {
  try {
    // Format the submission data for email display
    const submissionHtml = formatSubmissionData(submission.data)
    const submissionText = formatSubmissionDataText(submission.data)

    // Format timestamp
    const timestamp = new Date(submission.createdAt).toLocaleString('en-US', {
      dateStyle: 'full',
      timeStyle: 'long',
    })

    // Send email
    await deliver(config, {
      idempotencyKey: `submission-${submission.id}`,
      subject: `New Submission for "${submission.formName}"`,
      text: `
FormZero - New Form Submission

You have received a new submission for your form "${submission.formName}".

SUBMISSION DETAILS
==================
Form: ${submission.formName}
Submission ID: ${submission.id}
Received: ${timestamp}

SUBMITTED DATA
==============
${submissionText}

---
This email was automatically sent by FormZero
      `.trim(),
      html: `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>New Form Submission</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; border-radius: 10px; overflow: hidden; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);">

          <!-- Header -->
          <tr>
            <td style="background-color: #252525; padding: 32px; text-align: center; border-bottom: 1px solid rgba(0, 0, 0, 0.1);">
              <h1 style="margin: 0; color: #fafafa; font-size: 24px; font-weight: 600; letter-spacing: -0.5px;">
                New Form Submission
              </h1>
              <p style="margin: 8px 0 0 0; color: #b4b4b4; font-size: 16px;">
                ${escapeHtml(submission.formName)}
              </p>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 32px;">

              <!-- Introduction -->
              <p style="margin: 0 0 24px 0; color: #252525; font-size: 16px; line-height: 1.6;">
                You have received a new submission for your form <strong>${escapeHtml(submission.formName)}</strong>.
              </p>

              <!-- Metadata -->
              <div style="background-color: #fafafa; border-left: 4px solid #252525; padding: 16px; margin-bottom: 32px; border-radius: 6px;">
                <table width="100%" cellpadding="4" cellspacing="0">
                  <tr>
                    <td style="color: #8e8e8e; font-size: 14px; font-weight: 500; padding: 4px 0;">Submission ID:</td>
                    <td style="color: #252525; font-size: 14px; font-family: 'Courier New', monospace; padding: 4px 0;">${submission.id}</td>
                  </tr>
                  <tr>
                    <td style="color: #8e8e8e; font-size: 14px; font-weight: 500; padding: 4px 0;">Received:</td>
                    <td style="color: #252525; font-size: 14px; padding: 4px 0;">${timestamp}</td>
                  </tr>
                </table>
              </div>

              <!-- Submission Data -->
              <h2 style="margin: 0 0 16px 0; color: #252525; font-size: 18px; font-weight: 600;">
                Submitted Data
              </h2>

              ${submissionHtml}

            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #fafafa; padding: 24px 32px; text-align: center; border-top: 1px solid #ebebeb;">
              <p style="margin: 0; color: #8e8e8e; font-size: 14px;">
                Sent by <strong style="color: #595959;">FormZero</strong>
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim(),
    })

    return { success: true }
  } catch (error) {
    console.error("Error sending notification email:", error)

    let errorMessage = "Failed to send notification email"
    if (error instanceof Error) {
      errorMessage = error.message
    }

    return { success: false, error: errorMessage }
  }
}

/**
 * Formats submission data as HTML table
 */
function formatSubmissionData(data: Record<string, any>): string {
  const entries = Object.entries(data)

  if (entries.length === 0) {
    return '<p style="color: #8e8e8e; font-style: italic;">No data submitted</p>'
  }

  const rows = entries
    .map(([key, value]) => {
      const displayKey = key
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (l) => l.toUpperCase())

      let displayValue = formatValue(value)

      return `
        <tr>
          <td style="padding: 12px 16px; border-bottom: 1px solid #ebebeb; color: #8e8e8e; font-size: 14px; font-weight: 500; vertical-align: top; width: 35%;">
            ${escapeHtml(displayKey)}
          </td>
          <td style="padding: 12px 16px; border-bottom: 1px solid #ebebeb; color: #252525; font-size: 14px; vertical-align: top;">
            ${displayValue}
          </td>
        </tr>
      `
    })
    .join('')

  return `
    <table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid #ebebeb; border-radius: 6px; overflow: hidden;">
      ${rows}
    </table>
  `
}

/**
 * Formats submission data as plain text
 */
function formatSubmissionDataText(data: Record<string, any>): string {
  const entries = Object.entries(data)

  if (entries.length === 0) {
    return 'No data submitted'
  }

  return entries
    .map(([key, value]) => {
      const displayKey = key
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (l) => l.toUpperCase())

      return `${displayKey}: ${formatValueText(value)}`
    })
    .join('\n')
}

/**
 * Formats a value for HTML display
 */
function formatValue(value: any): string {
  if (value === null || value === undefined) {
    return '<span style="color: #b4b4b4; font-style: italic;">Not provided</span>'
  }

  if (typeof value === 'boolean') {
    return value ? '✓ Yes' : '✗ No'
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '<span style="color: #b4b4b4; font-style: italic;">Empty list</span>'
    }
    return '<ul style="margin: 0; padding-left: 20px;">' +
      value.map(item => `<li>${escapeHtml(String(item))}</li>`).join('') +
      '</ul>'
  }

  if (typeof value === 'object') {
    return '<pre style="margin: 0; padding: 8px; background-color: #fafafa; border-radius: 6px; font-size: 13px; overflow-x: auto; color: #252525;">' +
      escapeHtml(JSON.stringify(value, null, 2)) +
      '</pre>'
  }

  // Check if it looks like a URL
  const stringValue = String(value)
  if (stringValue.match(/^https?:\/\//)) {
    return `<a href="${escapeHtml(stringValue)}" style="color: #252525; text-decoration: underline;">${escapeHtml(stringValue)}</a>`
  }

  // Check if it looks like an email
  if (stringValue.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
    return `<a href="mailto:${escapeHtml(stringValue)}" style="color: #252525; text-decoration: underline;">${escapeHtml(stringValue)}</a>`
  }

  return escapeHtml(stringValue)
}

/**
 * Formats a value for plain text display
 */
function formatValueText(value: any): string {
  if (value === null || value === undefined) {
    return '(Not provided)'
  }

  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '(Empty list)'
    }
    return '\n  - ' + value.map(item => String(item)).join('\n  - ')
  }

  if (typeof value === 'object') {
    return '\n' + JSON.stringify(value, null, 2)
  }

  return String(value)
}

/**
 * Escapes HTML special characters
 */
function escapeHtml(text: string): string {
  const map: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  }
  return text.replace(/[&<>"']/g, (m) => map[m])
}
