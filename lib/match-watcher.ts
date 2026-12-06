// Controllo periodico delle vittorie VBSM: quando una partita finisce vinta (dalla diretta o dal calendario)
// arriva una notifica a chi l'ha attivata nel generatore dei post, con il link al post già compilato.
// Avviato una volta all'avvio del server da instrumentation.ts.
import { getCalendar } from "@/lib/fipav-calendar"
import { getLive } from "@/lib/fipav-live"
import { isVbsmTeam } from "@/lib/matches-data"
import { getText, putFile } from "@/lib/storage"
import { countSubscriptions, notifyAll } from "@/lib/web-push"

const STATE_FILE = "push/notificate.json"
const INTERVAL_MS = 2 * 60 * 1000
/** Vittorie del calendario considerate "nuove" solo se giocate negli ultimi giorni */
const RECENT_DAYS = 4

type Win = { id: string; title: string; body: string; url: string }

let started = false
let running = false

export function startMatchWatcher() {
  if (started) return
  started = true
  setTimeout(tick, 60_000)
  setInterval(tick, INTERVAL_MS)
}

async function tick() {
  if (running) return
  running = true
  try {
    await check()
  } catch (err) {
    console.error("Avvisi vittorie:", err)
  } finally {
    running = false
  }
}

/** Ora italiana: di notte non si controlla (le partite finiscono entro mezzanotte) */
function romeHour() {
  return Number(new Intl.DateTimeFormat("it-IT", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Rome" }).format(new Date()))
}

async function check() {
  const hour = romeHour()
  if (hour < 8) return
  // senza iscritti non si scarica nulla
  if ((await countSubscriptions()) === 0) return

  const wins = await collectWins()
  const saved = await getText("post", STATE_FILE)
  const known: string[] = saved ? JSON.parse(saved) : []

  // primo avvio: le vittorie già presenti non vengono notificate
  if (!saved) {
    await putFile("post", STATE_FILE, JSON.stringify(wins.map((w) => w.id)), { contentType: "application/json" })
    return
  }

  const fresh = wins.filter((w) => !known.includes(w.id))
  if (!fresh.length) return
  for (const win of fresh) {
    const { sent } = await notifyAll({ title: win.title, body: win.body, url: win.url, tag: `vittoria-${win.id}` })
    console.log(`Avviso vittoria ${win.id} inviato a ${sent} dispositivi`)
  }
  const next = [...fresh.map((w) => w.id), ...known].slice(0, 1000)
  await putFile("post", STATE_FILE, JSON.stringify(next), { contentType: "application/json" })
}

function winMessage(id: string, vbsm: string, opp: string, v: number, o: number, campionato?: string): Win {
  return {
    id,
    title: `Vittoria ${v}-${o}! 🏐`,
    body: `${campionato ? `${campionato}\n` : ""}${vbsm} – ${opp}\nIl post è pronto: aggiungi la foto`,
    url: `/admin/post?gara=${encodeURIComponent(id)}`,
  }
}

async function collectWins(): Promise<Win[]> {
  const wins = new Map<string, Win>()
  const since = new Date(Date.now() - RECENT_DAYS * 864e5).toISOString().slice(0, 10)

  // partite terminate in diretta (più veloci del calendario)
  try {
    const live = await getLive()
    for (const m of live.matches) {
      if (m.status !== "terminata") continue
      const home = isVbsmTeam(m.home_team)
      const away = isVbsmTeam(m.away_team)
      if (home === away) continue
      const [v, o] = home ? [m.home_setwin, m.away_setwin] : [m.away_setwin, m.home_setwin]
      if (v > o) wins.set(m.id, winMessage(m.id, home ? m.home_team : m.away_team, home ? m.away_team : m.home_team, v, o))
    }
  } catch (err) {
    console.error("Avvisi vittorie: diretta non disponibile", err)
  }

  // risultati registrati nel calendario (anche CSI)
  const calendar = await getCalendar()
  for (const [campionato, list] of Object.entries(calendar)) {
    for (const m of list) {
      if (!m.played || m.date < since || m.home_setwin === null || m.away_setwin === null) continue
      const [v, o] = m.is_home ? [m.home_setwin, m.away_setwin] : [m.away_setwin, m.home_setwin]
      if (v <= o) continue
      const vbsm = m.is_home ? m.home_team.title : m.away_team.title
      const opp = m.is_home ? m.away_team.title : m.home_team.title
      wins.set(m.id, winMessage(m.id, vbsm, opp, v, o, campionato))
    }
  }
  return [...wins.values()]
}
