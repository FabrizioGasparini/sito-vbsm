import { NextResponse } from "next/server"
import { FIPAV_COMMITTEE_IDS, RVL_BASE_URL } from "@/lib/fipav-source"
import type { LiveMatch, LiveResponse } from "@/lib/matches-data"

/**
 * Partite in corso (e appena terminate) dei comitati FIPAV, con il punteggio set per set.
 * Il calendario le abbina alle sue gare tramite l'id, che è lo stesso.
 */

const CACHE_TTL_MS = 20_000
const REQUEST_TIMEOUT_MS = 10_000

let cache: { data: LiveResponse; expires: number } | null = null
let inflight: Promise<LiveResponse> | null = null
/** Ultima risposta valida per comitato: se uno non risponde si riusa questa */
const lastByCommittee = new Map<string, LiveMatch[]>()

type RawLiveSet = { pt_a?: unknown; pt_b?: unknown; fine?: string | null }
type RawLiveMatch = {
  id?: string | number
  stato?: string
  "team1-setwin"?: unknown
  "team2-setwin"?: unknown
  set_corrente?: unknown
  sets?: RawLiveSet[]
  ultimo_aggiornamento?: string | null
}

const toNumber = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function normalize(raw: RawLiveMatch): LiveMatch | null {
  if (raw?.id === undefined || raw.id === null) return null
  const status = raw.stato === "in_corso" || raw.stato === "terminata" ? raw.stato : null
  if (!status) return null
  const sets = (Array.isArray(raw.sets) ? raw.sets : []).map((set) => ({
    home: toNumber(set?.pt_a),
    away: toNumber(set?.pt_b),
    finished: Boolean(set?.fine) || status === "terminata",
  }))
  const current = Number(raw.set_corrente)
  return {
    id: String(raw.id),
    status,
    home_setwin: toNumber(raw["team1-setwin"]),
    away_setwin: toNumber(raw["team2-setwin"]),
    current_set: Number.isInteger(current) && current > 0 ? current : null,
    sets,
    updated_at: raw.ultimo_aggiornamento || null,
  }
}

async function fetchCommittee(committeeId: string): Promise<LiveMatch[] | null> {
  try {
    const res = await fetch(`${RVL_BASE_URL}/gare_live_comitato/${encodeURIComponent(committeeId)}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`risposta ${res.status}`)
    const json = (await res.json()) as { data?: { matches?: unknown } }
    const raw = Array.isArray(json?.data?.matches) ? (json.data.matches as RawLiveMatch[]) : []
    return raw.map(normalize).filter((match): match is LiveMatch => match !== null)
  } catch (error) {
    console.error(`FIPAV live: comitato ${committeeId} non disponibile`, error)
    return null
  }
}

async function load(): Promise<LiveResponse> {
  const lists = await Promise.all(FIPAV_COMMITTEE_IDS.map(async (id) => ({ id, list: await fetchCommittee(id) })))
  if (lists.every(({ list }) => list === null) && cache) return cache.data
  const matches = lists.flatMap(({ id, list }) => {
    if (list) lastByCommittee.set(id, list)
    return list ?? lastByCommittee.get(id) ?? []
  })
  const data: LiveResponse = { updated: new Date().toISOString(), matches }
  cache = { data, expires: Date.now() + CACHE_TTL_MS }
  return data
}

export async function GET() {
  if (cache && cache.expires > Date.now()) return reply(cache.data)
  try {
    if (!inflight) inflight = load().finally(() => (inflight = null))
    return reply(await inflight)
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
