import { NextRequest, NextResponse } from "next/server"
import { getAuthContext, isAdmin, isAuthenticated } from "@/lib/auth"
import {
  addSubscription,
  countSubscriptions,
  getVapid,
  hasSubscription,
  isValidSubscription,
  removeSubscription,
  sendPush,
} from "@/lib/web-push"

export const dynamic = "force-dynamic"

/** Chiave pubblica per iscriversi e, se indicato l'endpoint, se questo dispositivo è già iscritto */
export async function GET(req: NextRequest) {
  if (!isAuthenticated(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  try {
    const endpoint = req.nextUrl.searchParams.get("endpoint")
    const [vapid, iscrizioni, iscritto] = await Promise.all([
      getVapid(),
      countSubscriptions(),
      endpoint ? hasSubscription(endpoint) : Promise.resolve(false),
    ])
    return NextResponse.json({ publicKey: vapid.publicKey, iscrizioni, iscritto }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    console.error("Notifiche push:", err)
    return NextResponse.json({ error: "Notifiche non disponibili" }, { status: 500 })
  }
}

/** { subscription } per iscriversi · { prova: subscription } per una notifica di prova a questo dispositivo */
export async function POST(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  let body: { subscription?: unknown; prova?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "Richiesta non valida" }, { status: 400 })
  }
  try {
    if (body.prova !== undefined) {
      if (!isValidSubscription(body.prova)) return NextResponse.json({ error: "Iscrizione non valida" }, { status: 400 })
      const status = await sendPush(body.prova, {
        title: "Notifiche attive 🏐",
        body: "Quando una squadra VBSM vince ti arriva un avviso con il post già pronto.",
        url: "/admin/post",
        tag: "prova",
      })
      if (status < 200 || status >= 300) return NextResponse.json({ error: `Il servizio push ha risposto ${status}` }, { status: 502 })
      return NextResponse.json({ ok: true })
    }
    if (!isValidSubscription(body.subscription)) return NextResponse.json({ error: "Iscrizione non valida" }, { status: 400 })
    await addSubscription(body.subscription, getAuthContext(req).username, req.headers.get("user-agent") || "")
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("Notifiche push:", err)
    return NextResponse.json({ error: "Operazione non riuscita" }, { status: 500 })
  }
}

/** { endpoint }: disiscrive questo dispositivo */
export async function DELETE(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  try {
    const { endpoint } = await req.json()
    if (typeof endpoint !== "string") return NextResponse.json({ error: "Richiesta non valida" }, { status: 400 })
    await removeSubscription(endpoint)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("Notifiche push:", err)
    return NextResponse.json({ error: "Operazione non riuscita" }, { status: 500 })
  }
}
