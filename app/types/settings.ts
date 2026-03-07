export type Settings = {
  id: string
  notification_email: string | null
  notification_email_password: string | null
  smtp_host: string | null
  smtp_port: number | null
  smtp_secure: number
  updated_at: number
}

export type EmailConfig = {
  notification_email: string
  notification_email_password: string
  smtp_host: string
  smtp_port: number
}

export type ApiKeySummary = {
  id: string
  name: string
  key_prefix: string
  created_at: number
  updated_at: number
  last_used_at: number | null
}
