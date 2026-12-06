import { NextResponse } from "next/server"
import { getLive } from "@/lib/fipav-live"
import type { LiveResponse } from "@/lib/matches-data"

/** Partite in corso (e appena terminate) dei comitati FIPAV: il calendario le abbina alle sue gare tramite l'id */
export async function GET() {
  try {
    return reply(await getLive())
  } catch (err) {
    console.error("❌ Errore API FIPAV live:", err)
    return NextResponse.json({ error: "Dati in diretta non disponibili" }, { status: 502 })
  }
}

function reply(data: LiveResponse) {
  return NextResponse.json(data, {
    status: 200,
    headers: {
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "https://volleyballsanmartino.it",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
    },
  })
}
