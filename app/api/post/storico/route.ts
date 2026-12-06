import { NextRequest, NextResponse } from "next/server"
import { isAdmin, isAuthenticated } from "@/lib/auth"
import { getText, putFile } from "@/lib/storage"
import { decodeDataUrl, MAX_POST_UPLOAD, slug } from "@/lib/post-generator"

/**
 * Storico dei post fatti: una voce per partita (scaricata, condivisa o pubblicata su Instagram),
 * con una copia JPEG dell'immagine. Se la stessa partita viene rifatta, la voce si aggiorna.
 */

export const dynamic = "force-dynamic"

const FILE = "storico.json"
const MAX_VOCI = 1000

type VoceStorico = {
  id: string
  gara: string | null
  data: string | null
  squadra: string
  avversario: string
  risultato: string
  canale: string
  immagine: string | null
  creato: string
}

async function readStorico(): Promise<VoceStorico[]> {
  const text = await getText("post", FILE)
  if (!text) return []
  try {
    const list = JSON.parse(text)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

const writeStorico = (list: VoceStorico[]) =>
  putFile("post", FILE, JSON.stringify(list.slice(0, MAX_VOCI), null, 2), { contentType: "application/json" })

const text = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "")

export async function GET(req: NextRequest) {
  if (!isAuthenticated(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  try {
    return NextResponse.json({ voci: await readStorico() }, { headers: { "Cache-Control": "no-store" } })
  } catch (err) {
    console.error("Storico post:", err)
    return NextResponse.json({ error: "Storico non disponibile" }, { status: 502 })
  }
}

export async function POST(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "Immagine troppo grande o richiesta non valida" }, { status: 413 })
  }
  try {
    const gara = text(body.gara, 80) || null
    const squadra = text(body.squadra)
    const avversario = text(body.avversario)
    let immagine: string | null = null
    const buffer = decodeDataUrl(body.dataUrl)
    if (buffer && buffer.length <= MAX_POST_UPLOAD) {
      const name = `storico-${slug(`${squadra} ${avversario}`)}-${Date.now().toString(36)}.jpg`
      await putFile("post", `file/${name}`, buffer, { contentType: "image/jpeg" })
      immagine = `/api/post/file/${name}`
    }
    const voce: VoceStorico = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      gara,
      data: /^\d{4}-\d{2}-\d{2}$/.test(text(body.data, 10)) ? text(body.data, 10) : null,
      squadra,
      avversario,
      risultato: text(body.risultato, 10),
      canale: text(body.canale, 20) || "scaricato",
      immagine,
      creato: new Date().toISOString(),
    }
    const list = await readStorico()
    const previous = gara ? list.find((v) => v.gara === gara) : null
    // stessa partita: resta una voce sola, con l'ultima immagine (e l'immagine precedente se questa manca)
    if (previous && !voce.immagine) voce.immagine = previous.immagine
    await writeStorico([voce, ...list.filter((v) => !gara || v.gara !== gara)])
    return NextResponse.json({ voce })
  } catch (err) {
    console.error("Storico post:", err)
    return NextResponse.json({ error: "Storico non aggiornato" }, { status: 500 })
  }
}

/** ?id=…: toglie una voce (es. segnata per sbaglio) */
export async function DELETE(req: NextRequest) {
  if (!isAdmin(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  const id = req.nextUrl.searchParams.get("id")
  if (!id) return NextResponse.json({ error: "Richiesta non valida" }, { status: 400 })
  try {
    const list = await readStorico()
    await writeStorico(list.filter((v) => v.id !== id))
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error("Storico post:", err)
    return NextResponse.json({ error: "Storico non aggiornato" }, { status: 500 })
  }
}
