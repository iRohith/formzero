/**
 * Encryption for credentials stored in the database (SMTP/Gmail passwords,
 * Resend API keys), using AES-GCM with a key derived from BETTER_AUTH_SECRET.
 * A database dump or backup alone doesn't reveal them.
 *
 * Values saved before encryption was added are plain text; they're still read
 * as-is and get encrypted the next time settings are saved.
 */

const PREFIX = "enc:v1:"
const encoder = new TextEncoder()
const keys = new Map<string, Promise<CryptoKey>>()

export function getAppSecret(env: unknown): string {
  const secret = (env as { BETTER_AUTH_SECRET?: string }).BETTER_AUTH_SECRET
  if (!secret) {
    throw new Error("Server is missing BETTER_AUTH_SECRET")
  }
  return secret
}

function deriveKey(secret: string) {
  let key = keys.get(secret)
  if (!key) {
    key = crypto.subtle
      .importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"])
      .then((base) =>
        crypto.subtle.deriveKey(
          {
            name: "HKDF",
            hash: "SHA-256",
            salt: encoder.encode("formzero"),
            info: encoder.encode("settings-secrets"),
          },
          base,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ),
      )
    keys.set(secret, key)
  }
  return key
}

function toBase64(bytes: Uint8Array) {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function fromBase64(text: string) {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0))
}

export async function encryptSecret(value: string, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await deriveKey(secret),
    encoder.encode(value),
  )
  return `${PREFIX}${toBase64(iv)}:${toBase64(new Uint8Array(ciphertext))}`
}

/**
 * Decrypts a stored value. Returns null if it can't be decrypted (for
 * example after BETTER_AUTH_SECRET was changed), so it reads as "not set".
 */
export async function decryptSecret(value: string | null, secret: string) {
  if (!value || !value.startsWith(PREFIX)) return value

  try {
    const [iv, ciphertext] = value.slice(PREFIX.length).split(":")
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(iv) },
      await deriveKey(secret),
      fromBase64(ciphertext),
    )
    return new TextDecoder().decode(plaintext)
  } catch (error) {
    console.error("Couldn't decrypt a saved credential. Was BETTER_AUTH_SECRET changed?", error)
    return null
  }
}
