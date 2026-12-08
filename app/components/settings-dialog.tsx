import { useState, useEffect } from "react"
import { useFetcher } from "react-router"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "#/components/ui/card"
import { Input } from "#/components/ui/input"
import { Label } from "#/components/ui/label"
import { ResultButton } from "#/components/result-button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "#/components/ui/tooltip"
import { Mail, Lock, Server, Copy, Trash2, RotateCcw, KeyRound, Send, ExternalLink, CircleCheck } from "lucide-react"
import { Button } from "#/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "#/components/ui/tabs"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "#/components/ui/dialog"
import type { ApiKeySummary, EmailProvider, PublicSettings } from "#/types/settings"

// SMTP configurations for common email providers
const SMTP_CONFIGS: Record<string, { host: string; port: number; secure: boolean; hint: string }> = {
  "gmail.com": {
    host: "smtp.gmail.com",
    port: 587,
    secure: true,
    hint: "For Gmail, use an App Password instead of your regular password. Go to Google Account → Security → 2-Step Verification → App passwords."
  },
  "outlook.com": {
    host: "smtp-mail.outlook.com",
    port: 587,
    secure: true,
    hint: "For Outlook, use your regular Microsoft account password or an App Password if you have 2FA enabled."
  },
  "hotmail.com": {
    host: "smtp-mail.outlook.com",
    port: 587,
    secure: true,
    hint: "For Hotmail, use your regular Microsoft account password or an App Password if you have 2FA enabled."
  },
  "yahoo.com": {
    host: "smtp.mail.yahoo.com",
    port: 587,
    secure: true,
    hint: "For Yahoo, generate an App Password at: Account Info → Account Security → Generate app password."
  },
  "icloud.com": {
    host: "smtp.mail.me.com",
    port: 587,
    secure: true,
    hint: "For iCloud, use an App-Specific Password. Go to appleid.apple.com → Sign-In and Security → App-Specific Passwords."
  },
}

const APP_PASSWORD = /^[a-z]{16}$/i

/** Opens a Google account page for the given address when several accounts are signed in */
function googleAccountUrl(path: string, email: string) {
  const url = `https://myaccount.google.com/${path}`
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? `${url}?authuser=${encodeURIComponent(email)}`
    : url
}

function getEmailDomain(email: string): string | null {
  const match = email.match(/@(.+)$/)
  return match ? match[1].toLowerCase() : null
}

function formatTimestamp(timestamp: number | null) {
  if (!timestamp) {
    return "Never"
  }

  return new Date(timestamp).toLocaleString()
}

type SettingsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  settings: PublicSettings | null
  apiKeys: ApiKeySummary[]
}

export function SettingsDialog({ open, onOpenChange, settings, apiKeys }: SettingsDialogProps) {
  const fetcher = useFetcher()
  const testFetcher = useFetcher()
  const clearFetcher = useFetcher()
  const apiKeyFetcher = useFetcher()

  // Initialize with user's email if settings don't exist yet
  const [provider, setProvider] = useState<EmailProvider>(settings?.email_provider || "gmail")
  // Saved credentials never reach the browser; these hold only new input
  const [resendApiKey, setResendApiKey] = useState("")
  const [resendFrom, setResendFrom] = useState(settings?.resend_from || "")
  const [email, setEmail] = useState(settings?.notification_email || "")
  const [password, setPassword] = useState("")
  const [smtpHost, setSmtpHost] = useState(settings?.smtp_host || "")
  const [smtpPort, setSmtpPort] = useState(settings?.smtp_port?.toString() || "")

  const [apiKeyName, setApiKeyName] = useState("")
  const [visibleApiKey, setVisibleApiKey] = useState<string | null>(null)
  const [managedApiKeys, setManagedApiKeys] = useState<ApiKeySummary[]>(apiKeys)

  // Initialize emailDomain and smtpConfig from settings on mount
  const initialEmail = settings?.notification_email || ""
  const initialDomain = getEmailDomain(initialEmail)
  const initialConfig = initialDomain && SMTP_CONFIGS[initialDomain] ? SMTP_CONFIGS[initialDomain] : null

  const [emailDomain, setEmailDomain] = useState<string | null>(initialDomain)
  const [smtpConfig, setSmtpConfig] = useState<typeof SMTP_CONFIGS[string] | null>(initialConfig)
  const [testPassed, setTestPassed] = useState(false)
  const [testResultValid, setTestResultValid] = useState(true)

  // Update form when settings prop changes
  useEffect(() => {
    if (settings) {
      setProvider(settings.email_provider || "gmail")
      setResendApiKey("")
      setResendFrom(settings.resend_from || "")
      setEmail(settings.notification_email || "")
      setPassword("")
      setSmtpHost(settings.smtp_host || "")
      setSmtpPort(settings.smtp_port?.toString() || "")
    }
  }, [settings])

  useEffect(() => {
    setManagedApiKeys(apiKeys)
  }, [apiKeys])

  // Auto-detect SMTP settings based on email (debounced)
  useEffect(() => {
    const domain = getEmailDomain(email)

    if (!domain) {
      setEmailDomain(null)
      setSmtpConfig(null)
      return
    }

    const timer = setTimeout(() => {
      setEmailDomain(domain)

      if (SMTP_CONFIGS[domain]) {
        const config = SMTP_CONFIGS[domain]
        setSmtpConfig(config)
        setSmtpHost(config.host)
        setSmtpPort(config.port.toString())
      } else {
        setSmtpConfig(null)
        if (!settings?.smtp_host) {
          setSmtpHost("")
          setSmtpPort("")
        }
      }
    }, 500)

    return () => clearTimeout(timer)
  }, [email, settings?.smtp_host])

  // A blank field keeps the saved credential. The server reuses a saved
  // password only for the same provider, address and server.
  const savedPasswordUsable = Boolean(
    settings?.has_password &&
    settings.email_provider === provider &&
    settings.notification_email === email &&
    (provider === "gmail" ||
      (settings.smtp_host === smtpHost && String(settings.smtp_port ?? "") === smtpPort))
  )
  const savedResendKeyUsable = Boolean(settings?.has_resend_api_key)
  const usingSavedPassword = !password && savedPasswordUsable

  const appPasswordValid = APP_PASSWORD.test(password)
  const canTest = provider === "resend"
    ? Boolean(email && (resendApiKey || savedResendKeyUsable) && resendFrom)
    : provider === "gmail"
      ? Boolean(email && (appPasswordValid || usingSavedPassword))
      : Boolean(email && (password || savedPasswordUsable) && smtpHost && smtpPort)

  const isSaving = fetcher.state === "submitting"
  const isSaved = fetcher.state === "idle" && fetcher.data?.success

  const isTesting = testFetcher.state === "submitting"
  const testSuccess = testFetcher.state === "idle" && testFetcher.data?.success && testResultValid

  const isClearing = clearFetcher.state === "submitting"
  const isCleared = clearFetcher.state === "idle" && clearFetcher.data?.success

  const isMutatingApiKey = apiKeyFetcher.state === "submitting"

  useEffect(() => {
    if (testSuccess) {
      setTestPassed(true)
    }
  }, [testSuccess])

  useEffect(() => {
    setTestPassed(false)
    setTestResultValid(false)
  }, [provider, email, password, smtpHost, smtpPort, resendApiKey, resendFrom])

  useEffect(() => {
    if (clearFetcher.state === "idle" && clearFetcher.data?.success) {
      setProvider("gmail")
      setResendApiKey("")
      setResendFrom("")
      setEmail("")
      setPassword("")
      setSmtpHost("")
      setSmtpPort("")
      setEmailDomain(null)
      setSmtpConfig(null)
      setTestPassed(false)
      setTestResultValid(false)
    }
  }, [clearFetcher.state, clearFetcher.data])

  useEffect(() => {
    if (apiKeyFetcher.state !== "idle" || !apiKeyFetcher.data?.success) {
      return
    }

    if (apiKeyFetcher.data.intent === "create_api_key") {
      setVisibleApiKey(apiKeyFetcher.data.plaintextKey)
      setApiKeyName("")
      setManagedApiKeys((previous) => [apiKeyFetcher.data.apiKey, ...previous])
      return
    }

    if (apiKeyFetcher.data.intent === "delete_api_key") {
      setManagedApiKeys((previous) => previous.filter((key) => key.id !== apiKeyFetcher.data.keyId))
      return
    }

    if (apiKeyFetcher.data.intent === "refresh_api_key") {
      setVisibleApiKey(apiKeyFetcher.data.plaintextKey)
      setManagedApiKeys((previous) =>
        previous.map((key) =>
          key.id === apiKeyFetcher.data.apiKey.id
            ? {
                ...key,
                key_prefix: apiKeyFetcher.data.apiKey.key_prefix,
                updated_at: apiKeyFetcher.data.apiKey.updated_at,
                last_used_at: null,
              }
            : key
        )
      )
    }
  }, [apiKeyFetcher.state, apiKeyFetcher.data])

  const handleTestEmail = () => {
    setTestResultValid(true)

    const formData = new FormData()
    formData.append("email_provider", provider)
    formData.append("notification_email", email)
    if (provider === "resend") {
      formData.append("resend_api_key", resendApiKey)
      formData.append("resend_from", resendFrom)
    } else if (provider === "gmail") {
      formData.append("notification_email_password", password)
    } else {
      formData.append("notification_email_password", password)
      formData.append("smtp_host", smtpHost)
      formData.append("smtp_port", smtpPort)
    }

    testFetcher.submit(formData, {
      method: "post",
      action: "/settings/notifications/test"
    })
  }

  const handleDisableNotifications = () => {
    clearFetcher.submit(null, {
      method: "delete",
      action: "/settings/notifications"
    })
  }

  const handleCreateApiKey = () => {
    const formData = new FormData()
    formData.append("intent", "create_api_key")
    formData.append("name", apiKeyName)

    apiKeyFetcher.submit(formData, {
      method: "post",
      action: "/settings/notifications"
    })
  }

  const handleDeleteApiKey = (keyId: string) => {
    const formData = new FormData()
    formData.append("intent", "delete_api_key")
    formData.append("keyId", keyId)

    apiKeyFetcher.submit(formData, {
      method: "post",
      action: "/settings/notifications"
    })
  }

  const handleRefreshApiKey = (keyId: string) => {
    const formData = new FormData()
    formData.append("intent", "refresh_api_key")
    formData.append("keyId", keyId)

    apiKeyFetcher.submit(formData, {
      method: "post",
      action: "/settings/notifications"
    })
  }

  const handleCopyApiKey = async () => {
    if (!visibleApiKey) {
      return
    }

    await navigator.clipboard.writeText(visibleApiKey)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[90vw] h-[90vh] max-w-[90vw] sm:max-w-[90vw] max-h-[90vh] overflow-y-auto p-6 flex flex-col items-start">
        <DialogHeader className="mb-6 w-full">
          <DialogTitle>Settings</DialogTitle>
        </DialogHeader>

        <Card className="w-full">
          <CardHeader>
            <CardTitle>Email Notifications</CardTitle>
            <CardDescription>
              Configure email notifications for all form submissions
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <fetcher.Form method="post" action="/settings/notifications">
              <input type="hidden" name="email_provider" value={provider} />
              <div className="space-y-4">
                <Tabs value={provider} onValueChange={(value) => setProvider(value as EmailProvider)}>
                  <TabsList>
                    <TabsTrigger value="gmail">Gmail</TabsTrigger>
                    <TabsTrigger value="smtp">SMTP</TabsTrigger>
                    <TabsTrigger value="resend">Resend</TabsTrigger>
                  </TabsList>
                </Tabs>

                <div className="space-y-2">
                  <Label htmlFor="email" className="flex items-center gap-2">
                    <Mail className="h-4 w-4" />
                    {provider === "gmail" ? "Gmail Address" : "Your Email"}
                  </Label>
                  <Input
                    id="email"
                    name="notification_email"
                    type="email"
                    placeholder={provider === "gmail" ? "you@gmail.com" : "your.email@example.com"}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                  <p className="text-sm text-muted-foreground">
                    {provider === "resend"
                      ? "Notifications will be sent to this email"
                      : provider === "gmail"
                        ? "Notifications are sent from this address to itself"
                        : "This email will be used to send and receive notifications"}
                  </p>
                </div>

                {provider === "gmail" && (
                  <div className="space-y-4">
                    <ol className="space-y-3 rounded-md border p-4 text-sm">
                      <li className="space-y-2">
                        <p>
                          <span className="font-medium">1. Turn on 2-Step Verification</span>
                          <span className="text-muted-foreground"> — Google only offers app passwords when it's on.</span>
                        </p>
                        <Button asChild variant="outline" size="sm">
                          <a href={googleAccountUrl("signinoptions/twosv", email)} target="_blank" rel="noreferrer">
                            Open 2-Step Verification
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        </Button>
                      </li>
                      <li className="space-y-2">
                        <p>
                          <span className="font-medium">2. Create an app password</span>
                          <span className="text-muted-foreground"> — name it "FormZero" and click Create.</span>
                        </p>
                        <Button asChild variant="outline" size="sm">
                          <a href={googleAccountUrl("apppasswords", email)} target="_blank" rel="noreferrer">
                            Open App passwords
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        </Button>
                      </li>
                      <li>
                        <span className="font-medium">3. Paste it below</span>
                        <span className="text-muted-foreground">, then send a test email and save.</span>
                      </li>
                    </ol>

                    <div className="space-y-2">
                      <Label htmlFor="gmail-app-password" className="flex items-center gap-2">
                        <KeyRound className="h-4 w-4" />
                        App Password
                      </Label>
                      <Input
                        id="gmail-app-password"
                        name="notification_email_password"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={savedPasswordUsable ? "Saved. Leave blank to keep it" : "xxxx xxxx xxxx xxxx"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value.replace(/\s+/g, ""))}
                        className="font-mono"
                        required={!savedPasswordUsable}
                      />
                      {usingSavedPassword ? (
                        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                          <CircleCheck className="h-4 w-4" />
                          Using your saved app password
                        </p>
                      ) : password && appPasswordValid ? (
                        <p className="flex items-center gap-1.5 text-sm text-green-600 dark:text-green-500">
                          <CircleCheck className="h-4 w-4" />
                          Looks like an app password
                        </p>
                      ) : password ? (
                        <p className="text-sm text-destructive">
                          App passwords are 16 letters. Don't use your regular Google password.
                        </p>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          16 letters. Spaces are removed for you.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {provider === "resend" && (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="resend-api-key" className="flex items-center gap-2">
                        <KeyRound className="h-4 w-4" />
                        Resend API Key
                      </Label>
                      <Input
                        id="resend-api-key"
                        name="resend_api_key"
                        type="password"
                        placeholder={savedResendKeyUsable ? "Saved. Leave blank to keep it" : "re_..."}
                        value={resendApiKey}
                        onChange={(e) => setResendApiKey(e.target.value)}
                        required={!savedResendKeyUsable}
                      />
                      <p className="text-sm text-muted-foreground">
                        Create one at resend.com → API Keys. "Sending access" is enough.
                      </p>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="resend-from" className="flex items-center gap-2">
                        <Send className="h-4 w-4" />
                        From Address
                      </Label>
                      <Input
                        id="resend-from"
                        name="resend_from"
                        type="text"
                        placeholder="FormZero <forms@yourdomain.com>"
                        value={resendFrom}
                        onChange={(e) => setResendFrom(e.target.value)}
                        required
                      />
                      <p className="text-sm text-muted-foreground">
                        Must use a domain verified in Resend. For a quick test, onboarding@resend.dev works but only delivers to your Resend account's email.
                      </p>
                    </div>
                  </>
                )}

                {provider === "smtp" && emailDomain && (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="password" className="flex items-center gap-2">
                        <Lock className="h-4 w-4" />
                        SMTP Password
                      </Label>
                      <Input
                        id="password"
                        name="notification_email_password"
                        type="password"
                        placeholder={savedPasswordUsable ? "Saved. Leave blank to keep it" : "Enter your SMTP password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required={!savedPasswordUsable}
                      />
                      <p className="text-sm text-muted-foreground">
                        {smtpConfig ? smtpConfig.hint : "Use your email password or app-specific password"}
                      </p>
                    </div>

                    {!smtpConfig && (
                      <div className="space-y-4">
                        <div className="space-y-2">
                          <Label htmlFor="smtp-host" className="flex items-center gap-2">
                            <Server className="h-4 w-4" />
                            SMTP Host
                          </Label>
                          <Input
                            id="smtp-host"
                            name="smtp_host"
                            type="text"
                            placeholder="smtp.example.com"
                            value={smtpHost}
                            onChange={(e) => setSmtpHost(e.target.value)}
                            required
                          />
                          <p className="text-sm text-muted-foreground">
                            The SMTP server address for your email provider
                          </p>
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="smtp-port">SMTP Port</Label>
                          <Input
                            id="smtp-port"
                            name="smtp_port"
                            type="number"
                            placeholder="587"
                            value={smtpPort}
                            onChange={(e) => setSmtpPort(e.target.value)}
                            required
                          />
                          <p className="text-sm text-muted-foreground">
                            Common ports: 587 (TLS), 465 (SSL), 25 (Plain)
                          </p>
                        </div>
                      </div>
                    )}

                    {smtpConfig && (
                      <>
                        <input type="hidden" name="smtp_host" value={smtpHost} />
                        <input type="hidden" name="smtp_port" value={smtpPort} />
                      </>
                    )}
                  </>
                )}

                {(provider !== "smtp" || emailDomain) && (
                  <div className="pt-4 space-y-3">
                    {testFetcher.data?.error && testResultValid && (
                      <p className="text-sm text-destructive">
                        {testFetcher.data.error}
                      </p>
                    )}
                    <TooltipProvider>
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <div className="flex flex-col sm:flex-row gap-2">
                          <ResultButton
                            type="button"
                            variant="outline"
                            isSubmitting={isTesting}
                            isSuccess={testSuccess}
                            loadingText="Sending..."
                            successText="Test email sent!"
                            disabled={!canTest}
                            onClick={handleTestEmail}
                            className="w-full sm:w-auto"
                          >
                            Send test email
                          </ResultButton>
                          <Tooltip open={!testPassed ? undefined : false}>
                            <TooltipTrigger asChild>
                              <span className="w-full sm:w-auto">
                                <ResultButton
                                  type="submit"
                                  isSubmitting={isSaving}
                                  isSuccess={isSaved}
                                  loadingText="Saving..."
                                  successText="Saved!"
                                  disabled={!testPassed}
                                  className="w-full sm:w-auto"
                                >
                                  Save Settings
                                </ResultButton>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>
                              <p>Send a test email first to verify your settings</p>
                            </TooltipContent>
                          </Tooltip>
                        </div>
                        {settings && (
                          <ResultButton
                            type="button"
                            variant="outline"
                            isSubmitting={isClearing}
                            isSuccess={isCleared}
                            loadingText="Disabling..."
                            successText="Disabled!"
                            className="w-full sm:w-auto text-destructive hover:text-destructive"
                            onClick={handleDisableNotifications}
                          >
                            Disable Notifications
                          </ResultButton>
                        )}
                      </div>
                    </TooltipProvider>
                  </div>
                )}
              </div>
            </fetcher.Form>
          </CardContent>
        </Card>

        <Card className="w-full">
          <CardHeader>
            <CardTitle>API Keys</CardTitle>
            <CardDescription>
              Create and manage keys used for form submissions. Keys are shown only once when created or refreshed.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                placeholder="Key name (e.g. website-contact-form)"
                value={apiKeyName}
                onChange={(event) => setApiKeyName(event.target.value)}
              />
              <ResultButton
                type="button"
                isSubmitting={isMutatingApiKey}
                isSuccess={false}
                loadingText="Creating..."
                disabled={!apiKeyName.trim()}
                onClick={handleCreateApiKey}
                className="w-full sm:w-auto"
              >
                Create Key
              </ResultButton>
            </div>

            {apiKeyFetcher.state === "idle" && apiKeyFetcher.data?.error && (
              <p className="text-sm text-destructive">{apiKeyFetcher.data.error}</p>
            )}

            {visibleApiKey && (
              <div className="rounded-md border p-3 space-y-2">
                <p className="text-sm font-medium">New API key</p>
                <code className="block rounded bg-muted px-2 py-1 text-xs break-all">{visibleApiKey}</code>
                <div className="flex justify-end">
                  <ResultButton
                    type="button"
                    variant="outline"
                    isSubmitting={false}
                    isSuccess={false}
                    onClick={handleCopyApiKey}
                    className="w-full sm:w-auto"
                  >
                    <Copy className="h-4 w-4" />
                    Copy Key
                  </ResultButton>
                </div>
              </div>
            )}

            <div className="space-y-2">
              {managedApiKeys.length === 0 ? (
                <p className="text-sm text-muted-foreground">No API keys yet. Create one to enable form submissions.</p>
              ) : (
                managedApiKeys.map((key) => (
                  <div key={key.id} className="rounded-md border p-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <p className="text-sm font-medium">{key.name}</p>
                      <p className="text-xs text-muted-foreground">Prefix: {key.key_prefix}...</p>
                      <p className="text-xs text-muted-foreground">Created: {formatTimestamp(key.created_at)}</p>
                      <p className="text-xs text-muted-foreground">Last used: {formatTimestamp(key.last_used_at)}</p>
                    </div>
                    <div className="flex gap-2">
                      <ResultButton
                        type="button"
                        variant="outline"
                        isSubmitting={false}
                        isSuccess={false}
                        disabled={isMutatingApiKey}
                        onClick={() => handleRefreshApiKey(key.id)}
                        className="w-full sm:w-auto"
                      >
                        <RotateCcw className="h-4 w-4" />
                        Refresh
                      </ResultButton>
                      <ResultButton
                        type="button"
                        variant="outline"
                        isSubmitting={false}
                        isSuccess={false}
                        disabled={isMutatingApiKey}
                        onClick={() => handleDeleteApiKey(key.id)}
                        className="w-full sm:w-auto text-destructive hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                        Delete
                      </ResultButton>
                    </div>
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>
      </DialogContent>
    </Dialog>
  )
}
