const encoder = new TextEncoder()

function toHex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

function randomHex(bytes = 24) {
  const randomBytes = new Uint8Array(bytes)
  crypto.getRandomValues(randomBytes)
  return Array.from(randomBytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

export function createApiKey() {
  return `fz_${randomHex(24)}`
}

export function getApiKeyPrefix(apiKey: string) {
  return apiKey.slice(0, 10)
}

export async function hashApiKey(apiKey: string, secret: string) {
  const data = encoder.encode(`${secret}:${apiKey}`)
  const digest = await crypto.subtle.digest("SHA-256", data)
  return toHex(digest)
}

export function extractApiKey(request: Request, payload?: Record<string, unknown>) {
  const fromHeader = request.headers.get("x-api-key")
  if (fromHeader) {
    return fromHeader.trim()
  }

  const authHeader = request.headers.get("authorization")
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim()
  }

  const fromPayload = payload?.api_key
  if (typeof fromPayload === "string" && fromPayload.trim()) {
    return fromPayload.trim()
  }

  return null
}
