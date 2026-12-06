import { NextRequest, NextResponse } from "next/server"
import { readFile } from "fs/promises"
import path from "path"
import { POST_ASSETS_DIR } from "@/lib/post-generator"

const SIZES = new Set(["180", "192", "512"])

/** Icona dell'app del generatore (manifest, schermata Home, notifiche): pubblica, è il logo della società */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ size: string }> }) {
  const { size } = await params
  if (!SIZES.has(size)) return NextResponse.json({ error: "Non trovato" }, { status: 404 })
  const body = await readFile(path.join(POST_ASSETS_DIR, "icona", `icona-${size}.png`))
  return new NextResponse(new Uint8Array(body), {
    headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=604800" },
  })
}
