// Notifiche push del browser (Web Push con chiavi VAPID), senza librerie esterne:
// firma VAPID (RFC 8292) e cifratura aes128gcm del contenuto (RFC 8291).
// Chiavi e iscrizioni stanno nell'area "post" dell'archivio (vedi lib/storage.ts).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "crypto"
import { getText, putFile } from "@/lib/storage"

const VAPID_FILE = "push/vapid.json"
const SUBS_FILE = "push/iscrizioni.json"
const JSON_TYPE = { contentType: "application/json" }

export type PushKeys = { p256dh: string; auth: string }
export type PushSubscriptionData = { endpoint: string; keys: PushKeys }
type StoredSubscription = PushSubscriptionData & { creata: string; utente: string | null; dispositivo: string }
type Vapid = { publicKey: string; privateKey: string }

export type PushMessage = { title: string; body: string; url?: string; tag?: string }

const b64u = (b: Buffer) => b.toString("base64url")
const fromB64u = (s: string) => Buffer.from(s, "base64url")

// ---------------------------------------------------------------------------
// Chiavi VAPID: generate una volta e salvate (oppure da VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY)
// ---------------------------------------------------------------------------

let vapidCache: Promise<Vapid> | null = null

export function getVapid(): Promise<Vapid> {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return Promise.resolve({ publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY })
  }
  if (!vapidCache) {
    vapidCache = (async () => {
      const saved = await getText("post", VAPID_FILE)
      if (saved) return JSON.parse(saved) as Vapid
      const ecdh = createECDH("prime256v1")
      ecdh.generateKeys()
      const vapid = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) }
      await putFile("post", VAPID_FILE, JSON.stringify(vapid), JSON_TYPE)
      return vapid
    })().catch((err) => {
      vapidCache = null
      throw err
    })
  }
  return vapidCache
}

function vapidAuthorization(endpoint: string, vapid: Vapid) {
  const pub = fromB64u(vapid.publicKey)
  const key = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: "jwk",
  })
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })))
  const claims = b64u(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: process.env.VAPID_SUBJECT || "https://volleyballsanmartino.it",
      })
    )
  )
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" })
  return `vapid t=${header}.${claims}.${b64u(signature)}, k=${vapid.publicKey}`
}

/** Cifra il contenuto per il browser destinatario (Content-Encoding: aes128gcm, un solo record) */
export function encryptPayload(payload: Buffer, keys: PushKeys, salt = randomBytes(16)) {
  const uaPublic = fromB64u(keys.p256dh)
  const authSecret = fromB64u(keys.auth)
  const serverKeys = createECDH("prime256v1")
  serverKeys.generateKeys()
  const asPublic = serverKeys.getPublicKey()
  const shared = serverKeys.computeSecret(uaPublic)
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic])
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, keyInfo, 32))
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16))
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12))
  const cipher = createCipheriv("aes-128-gcm", cek, nonce)
  // 0x02 = ultimo (e unico) record
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(4096)
  return Buffer.concat([salt, recordSize, Buffer.from([asPublic.length]), asPublic, body])
}

/** Invia una notifica a un'iscrizione; restituisce lo stato HTTP del servizio push */
export async function sendPush(sub: PushSubscriptionData, message: PushMessage) {
  const vapid = await getVapid()
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      TTL: String(24 * 3600),
      Urgency: "high",
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      Authorization: vapidAuthorization(sub.endpoint, vapid),
    },
    body: new Uint8Array(encryptPayload(Buffer.from(JSON.stringify(message)), sub.keys)),
    signal: AbortSignal.timeout(15_000),
  })
  return res.status
}

// ---------------------------------------------------------------------------
// Iscrizioni (un browser / telefono ciascuna)
// ---------------------------------------------------------------------------

async function readSubscriptions(): Promise<StoredSubscription[]> {
  const text = await getText("post", SUBS_FILE)
  if (!text) return []
  try {
    const list = JSON.parse(text)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

const writeSubscriptions = (list: StoredSubscription[]) => putFile("post", SUBS_FILE, JSON.stringify(list, null, 2), JSON_TYPE)

export function isValidSubscription(value: unknown): value is PushSubscriptionData {
  const s = value as PushSubscriptionData
  return (
    Boolean(s) &&
    typeof s.endpoint === "string" &&
    /^https:\/\//.test(s.endpoint) &&
    typeof s.keys?.p256dh === "string" &&
    typeof s.keys?.auth === "string" &&
    fromB64u(s.keys.p256dh).length === 65 &&
    fromB64u(s.keys.auth).length >= 16
  )
}

export async function addSubscription(sub: PushSubscriptionData, utente: string | null, dispositivo: string) {
  const list = (await readSubscriptions()).filter((s) => s.endpoint !== sub.endpoint)
  list.push({ endpoint: sub.endpoint, keys: sub.keys, creata: new Date().toISOString(), utente, dispositivo: dispositivo.slice(0, 160) })
  await writeSubscriptions(list.slice(-50))
}

export async function removeSubscription(endpoint: string) {
  const list = await readSubscriptions()
  const next = list.filter((s) => s.endpoint !== endpoint)
  if (next.length !== list.length) await writeSubscriptions(next)
}

export async function countSubscriptions() {
  return (await readSubscriptions()).length
}

export async function hasSubscription(endpoint: string) {
  return (await readSubscriptions()).some((s) => s.endpoint === endpoint)
}

/** Invia a tutti gli iscritti; le iscrizioni scadute (404/410) vengono tolte */
export async function notifyAll(message: PushMessage) {
  const list = await readSubscriptions()
  const expired: string[] = []
  let sent = 0
  await Promise.all(
    list.map(async (sub) => {
      try {
        const status = await sendPush(sub, message)
        if (status === 404 || status === 410) expired.push(sub.endpoint)
        else if (status >= 200 && status < 300) sent++
        else console.error(`Notifica push: risposta ${status} da ${new URL(sub.endpoint).host}`)
      } catch (err) {
        console.error("Notifica push non inviata:", err)
      }
    })
  )
  if (expired.length) await writeSubscriptions(list.filter((s) => !expired.includes(s.endpoint)))
  return { sent, expired: expired.length }
}
