import { NextRequest, NextResponse } from "next/server"
import { readFile } from "fs/promises"
import { isAuthenticated } from "@/lib/auth"
import { mimeOf, POST_ASSETS_DIR, safeJoin } from "@/lib/post-generator"

/** Grafica del template inclusa nel progetto (post-generator/assets) */
export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  if (!isAuthenticated(req)) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 })
  const { path: parts } = await params
  // immagini del template, più libreria e modello del riconoscimento dei volti in modelli/
  // (nomi con più punti, es. face-api.esm.js; nessun segmento può iniziare con un punto)
  const valid = parts.every((p) => /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(p) && (!p.includes(".") || /\.(png|js|json|bin)$/.test(p)))
  const file = valid ? safeJoin(POST_ASSETS_DIR, ...parts) : null
  if (!file) return NextResponse.json({ error: "Non trovato" }, { status: 404 })
  try {
    const body = await readFile(file)
    return new NextResponse(new Uint8Array(body), { headers: { "Content-Type": mimeOf(file), "Cache-Control": "private, max-age=86400" } })
  } catch {
    // es. sfondo-femminile.png opzionale: assenza normale
    return NextResponse.json({ error: "Non trovato" }, { status: 404 })
  }
}
