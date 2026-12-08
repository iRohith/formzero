/** "gmail" is SMTP through smtp.gmail.com with an app password */
export type EmailProvider = "gmail" | "smtp" | "resend"

export type Settings = {
  id: string
  email_provider: EmailProvider
  notification_email: string | null
  notification_email_password: string | null
  smtp_host: string | null
  smtp_port: number | null
  smtp_secure: number
  resend_api_key: string | null
  resend_from: string | null
  updated_at: number
}

/** Settings as sent to the browser: credentials are replaced by "is one saved?" */
export type PublicSettings = Settings & {
  has_password: boolean
  has_resend_api_key: boolean
}

export type SmtpEmailConfig = {
  provider: "smtp"
  /** Set when configured through the Gmail option */
  gmail?: boolean
  notification_email: string
  notification_email_password: string
  smtp_host: string
  smtp_port: number
}

export type ResendEmailConfig = {
  provider: "resend"
  /** Recipient of notifications */
  notification_email: string
  resend_api_key: string
  /** Sender, e.g. "FormZero <forms@yourdomain.com>"; its domain must be verified in Resend */
  resend_from: string
}

export type EmailConfig = SmtpEmailConfig | ResendEmailConfig

export type ApiKeySummary = {
  id: string
  name: string
  key_prefix: string
  created_at: number
  updated_at: number
  last_used_at: number | null
}
