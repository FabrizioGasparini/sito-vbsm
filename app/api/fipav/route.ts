import { NextResponse } from "next/server";
import { CSI_BASE_URL, CSI_COMMITTEE_IDS, FIPAV_COMMITTEE_IDS, RVL_BASE_URL } from "@/lib/fipav-source";
import {
  isVbsmTeam,
  SOCIETY_ID,
  type CalendarMatch,
  type CalendarResponse,
  type RawFipavMatch,
  type RvlGirone,
  type RvlMatch,
  type RvlTeam,
} from "@/lib/matches-data";

// Fonti: campionati FIPAV da Risultati Volley Live, campionati CSI da tuttoincodice.com (vedi lib/fipav-source.ts)

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_PARALLEL_REQUESTS = 6;

/** Esegue `worker` su tutti gli elementi con al massimo `limit` operazioni in parallelo */
async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

// La stagione sportiva inizia ad agosto: da agosto a dicembre vale l'anno corrente, altrimenti il precedente.
// Sovrascrivibile con FIPAV_SEASON_YEAR se il servizio esterno usa una convenzione diversa.
function currentSeasonYear() {
  const override = Number(process.env.FIPAV_SEASON_YEAR);
  if (Number.isInteger(override) && override > 2000) return override;
  const now = new Date();
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}

// Cache in memoria: evita decine di richieste ai servizi esterni per ogni visita al calendario
const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: { data: CalendarResponse; expires: number } | null = null;

/** Un campionato (girone) da scaricare, indipendentemente dalla fonte */
type Championship = {
  /** Chiave univoca tra le fonti ("fipav:93664", "csi:CSI_284033_79") */
  key: string;
  /** Nome mostrato e usato per raggruppare */
  name: string;
  /** Nome breve della fonte, se diverso ("CM - Girone A"): serve a riconoscere abbinamenti fatti in passato */
  alias: string | null;
  /** Partite VBSM del campionato; `null` se la richiesta è fallita (diverso da "nessuna partita") */
  load: () => Promise<CalendarMatch[] | null>;
};

// ---------------------------------------------------------------------------
// Pulizia del testo
// ---------------------------------------------------------------------------

/** Spazi doppi e testo codificato due volte in UTF-8 ("1Â°" → "1°") */
function tidy(value: string | null | undefined) {
  let text = (value || "").trim();
  if (/[ÂÃ]/.test(text)) {
    const decoded = Buffer.from(text, "latin1").toString("utf8");
    if (!decoded.includes("�")) text = decoded;
  }
  return text.replace(/\s+/g, " ");
}

/**
 * Corregge i difetti di codifica di tuttoincodice.com:
 * - testo codificato due volte in UTF-8 ("1Â°" → "1°")
 * - entità HTML ridotte al solo codice numerico ("NELL39EMILIA" → "NELL'EMILIA", "Libert224" → "Libertà")
 */
function cleanText(value: string | null | undefined) {
  return tidy(value)
    .replace(/([A-Za-z])39/g, "$1'")
    .replace(
      /([A-Za-z])(19[2-9]|2[0-4]\d|25[0-5])(?![0-9])/g,
      (_, letter: string, code: string) =>
        letter + String.fromCharCode(Number(code))
    )
    .replace(
      /^Pallavolo\s+\d{4}\/\d{4}\s+(.+?)\s+-\s+\1\s+/i,
      "CSI $1 "
    );
}

function cleanLogo(url: string | null | undefined) {
  if (!url || /no-image/i.test(decodeURIComponent(url))) return null;
  return url.startsWith("https://") ? url : null;
}

function sortByDate(matches: CalendarMatch[]) {
  return matches.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}

// ---------------------------------------------------------------------------
// Fonte FIPAV: Risultati Volley Live
// ---------------------------------------------------------------------------

const pad = (n: string) => n.padStart(2, "0");

/** "27/11/2026" + "20.45" → { date: "2026-11-27", time: "20:45" } */
function parseItalianDateTime(date: string | null | undefined, time: string | null | undefined) {
  const d = (date || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!d) return null;
  const t = (time || "").trim().match(/^(\d{1,2})[.:](\d{2})/);
  return { date: `${d[3]}-${pad(d[2])}-${pad(d[1])}`, time: t ? `${pad(t[1])}:${t[2]}` : "" };
}

/**
 * "Pal. Sc. Medie Arceto - Via Spallanzani, 1 - Arceto - SCANDIANO (RE)":
 * impianto, indirizzo (eventualmente con la frazione), città con la sigla della provincia
 */
function parseStadium(raw: string | null | undefined) {
  const parts = tidy(raw).split(/\s+-\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return { venue: parts[0] ?? "", city: "", address: "" };
  const last = parts[parts.length - 1];
  const hasCity = /\([A-Z]{2}\)$/.test(last);
  return {
    venue: parts[0],
    city: hasCity ? last : "",
    address: (hasCity ? parts.slice(1, -1) : parts.slice(1)).join(", "),
  };
}

const toNumber = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const toList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]);

function isVbsmRvlTeam(team: RvlTeam | null | undefined) {
  return team?.cod_aff_societa === SOCIETY_ID || isVbsmTeam(team?.title);
}

function normalizeRvlMatch(raw: RvlMatch): CalendarMatch | null {
  const when = parseItalianDateTime(raw.date, raw.time);
  if (!when) return null;

  const homeSets = toNumber(raw["team1-setwin"]);
  const awaySets = toNumber(raw["team2-setwin"]);
  const totalSets = homeSets + awaySets;
  const playedFlag = raw.played === true || raw.played === 1 || raw.played === "1" || raw.played === "true";
  const played = playedFlag && totalSets > 0;

  const pointsHome = toList(raw.pt_a);
  const pointsAway = toList(raw.pt_b);
  const sets = played
    ? pointsHome.slice(0, totalSets).map((points, i) => `${points} - ${pointsAway[i] ?? ""}`)
    : [];

  const { venue, city, address } = parseStadium(raw.stadium);
  const homeIsVbsm = isVbsmRvlTeam(raw.team1);
  const awayIsVbsm = isVbsmRvlTeam(raw.team2);

  return {
    id: String(raw.id),
    date: when.date,
    time: when.time,
    location: [venue, city, address].filter(Boolean).join(" - "),
    maps_query: [venue, address, city].filter(Boolean).join(", "),
    played,
    result: played ? `${homeSets}-${awaySets}` : null,
    home_setwin: played ? homeSets : null,
    away_setwin: played ? awaySets : null,
    sets,
    is_home: homeIsVbsm,
    home_team: { title: tidy(raw.team1?.title), logo: cleanLogo(raw.team1?.logo), is_vbsm: homeIsVbsm },
    away_team: { title: tidy(raw.team2?.title), logo: cleanLogo(raw.team2?.logo), is_vbsm: awayIsVbsm },
  };
}

/**
 * Nome del girone: i titoli abbreviati del regionale diventano estesi
 * ("CM - Girone A" → "Serie C Maschile - Girone A", "15FA" → "Under 15F ER - 15FA")
 */
function gironeName(girone: RvlGirone) {
  const title = tidy(girone.title);
  const parent = tidy(girone.parent);
  const sub = tidy(girone["sub-title"]);
  if (parent && /^[A-Z0-9]{1,4}\s+-\s+/.test(title)) return sub ? `${parent} - ${sub}` : parent;
  if (parent && /^[A-Z0-9]{2,6}$/.test(title) && !parent.toUpperCase().includes(title)) return `${parent} - ${title}`;
  return title || parent || String(girone.id);
}

/** Gironi FIPAV di un comitato; `null` se la richiesta è fallita */
async function fetchFipavChampionships(committeeId: string): Promise<Championship[] | null> {
  try {
    const json = (await fetchJson(`${RVL_BASE_URL}/gironi_comitato/${encodeURIComponent(committeeId)}`)) as { data?: unknown };
    const list = Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : null;
    if (!list) throw new Error("risposta senza elenco dei gironi");
    return (list as RvlGirone[])
      .filter((g) => g?.id)
      .map((g) => {
        const name = gironeName(g);
        const short = tidy(g.title);
        return {
          key: `fipav:${g.id}`,
          name,
          alias: short && short !== name ? short : null,
          load: () => fetchFipavMatches(String(g.id)),
        };
      });
  } catch (error) {
    console.error(`FIPAV: gironi del comitato ${committeeId} non disponibili`, error);
    return null;
  }
}

async function fetchFipavMatches(gironeId: string): Promise<CalendarMatch[] | null> {
  try {
    const json = (await fetchJson(`${RVL_BASE_URL}/calendario_girone/${encodeURIComponent(gironeId)}`)) as {
      data?: { matches?: unknown };
    };
    const raw = Array.isArray(json?.data?.matches) ? (json.data.matches as RvlMatch[]) : [];
    return raw
      // Solo le gare delle squadre della società (codice di affiliazione, oppure "VBSM" nel nome)
      .filter((match) => isVbsmRvlTeam(match.team1) || isVbsmRvlTeam(match.team2))
      .map(normalizeRvlMatch)
      .filter((match): match is CalendarMatch => match !== null);
  } catch (error) {
    console.error(`FIPAV: partite del girone ${gironeId} non disponibili`, error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Fonte CSI: tuttoincodice.com
// ---------------------------------------------------------------------------

type RawCsiChampionship = { id: string; title: string; eliminato?: string };

const STREET_WORDS = "VIA|VIALE|PIAZZA|PIAZZALE|STRADA|CORSO|LARGO|VICOLO|LOCALITA|LOC|FRAZIONE|STR"

/**
 * Il campo "palestra" arriva come "Pal Einaudi CORREGGIO REPiazzale 2 Agosto":
 * nome impianto, città in maiuscolo, sigla della provincia attaccata all'indirizzo.
 */
function parseCsiVenue(raw: string | null) {
  const text = cleanText(raw);

  // Caso tipico: nome impianto in minuscolo, città in maiuscolo, "RE" + indirizzo con iniziale maiuscola
  const mixed = text.match(/^(.*?)\s+((?:[A-Z][A-Z']+\s+)*[A-Z][A-Z']+)\s+([A-Z]{2})(?=[A-Z][a-z]|\d|$)(.*)$/);
  if (mixed && /[a-z]/.test(mixed[1])) {
    const [, venue, city, province, address] = mixed;
    return { venue: venue.trim(), city: `${city.trim()} (${province})`, address: address.trim() };
  }

  // Testo tutto in maiuscolo ("PALESTRA COMUNALE CAVEZZO MOVIA ALLENDE"): impianto e città non sono
  // separabili, ma la sigla della provincia è attaccata alla parola che apre l'indirizzo
  const upper = text.match(new RegExp(`^(.*?)\\s+([A-Z]{2})((?:${STREET_WORDS})\\b.*)$`, "i"))
  if (upper && /^[A-Z]{2}$/.test(upper[2])) {
    const [, venueAndCity, province, address] = upper;
    return { venue: `${venueAndCity.trim()} (${province})`, city: "", address: address.trim() };
  }

  return { venue: text, city: "", address: "" };
}

/** "2026-12-04 20:00:00" → { date: "2026-12-04", time: "20:00" } */
function parseDateTime(raw: string | null) {
  const match = (raw || "").match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!match) return null;
  return { date: match[1], time: match[2] ? `${match[2]}:${match[3]}` : "" };
}

function parseScore(raw: string | null) {
  const match = (raw || "").trim().match(/^(\d+)\s*-\s*(\d+)$/);
  if (!match) return null;
  return { home: Number(match[1]), away: Number(match[2]) };
}

function parseSets(raw: string | null) {
  return (raw || "")
    .split(/\s+/)
    .map((set) => set.match(/^(\d+)-(\d+)$/))
    .filter((set): set is RegExpMatchArray => set !== null)
    .map((set) => `${set[1]} - ${set[2]}`);
}

function normalizeCsiMatch(raw: RawFipavMatch): CalendarMatch | null {
  const when = parseDateTime(raw.data);
  if (!when) return null;

  const homeTitle = cleanText(raw.sqcasa);
  const awayTitle = cleanText(raw.sqtras);
  const score = parseScore(raw.risultato);
  // "0-0" indica una gara non ancora disputata
  const played = Boolean(score && score.home + score.away > 0);
  const { venue, city, address } = parseCsiVenue(raw.palestra);

  return {
    id: raw.id_real || raw.gara,
    date: when.date,
    time: when.time,
    location: [venue, city, address].filter(Boolean).join(" - "),
    maps_query: [venue, address, city].filter(Boolean).join(", "),
    played,
    result: played && score ? `${score.home}-${score.away}` : null,
    home_setwin: played && score ? score.home : null,
    away_setwin: played && score ? score.away : null,
    sets: played ? parseSets(raw.parziali) : [],
    is_home: isVbsmTeam(homeTitle),
    home_team: { title: homeTitle, logo: cleanLogo(raw.logo1), is_vbsm: isVbsmTeam(homeTitle) },
    away_team: { title: awayTitle, logo: cleanLogo(raw.logo2), is_vbsm: isVbsmTeam(awayTitle) },
  };
}

/** Campionati CSI di un comitato; `null` se la richiesta è fallita */
async function fetchCsiChampionships(committeeId: string, seasonYear: number): Promise<Championship[] | null> {
  try {
    const json = await fetchJson(`${CSI_BASE_URL}/campionati.php?anno=${seasonYear}&comitato=${encodeURIComponent(committeeId)}`);
    if (!Array.isArray(json)) throw new Error("risposta senza elenco dei campionati");
    return (json as RawCsiChampionship[])
      .filter((c) => Boolean(c?.id) && c.eliminato !== "1")
      .map((c) => ({ key: `csi:${c.id}`, name: cleanText(c.title), alias: null, load: () => fetchCsiMatches(c.id) }));
  } catch (error) {
    console.error(`CSI: campionati del comitato ${committeeId} non disponibili`, error);
    return null;
  }
}

async function fetchCsiMatches(championshipId: string): Promise<CalendarMatch[] | null> {
  try {
    const json = await fetchJson(`${CSI_BASE_URL}/giornate.php`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ campionato: championshipId }),
    });
    const raw = Array.isArray(json) ? (json as RawFipavMatch[]) : [];
    return raw
      .filter((match) => isVbsmTeam(match.sqcasa) || isVbsmTeam(match.sqtras))
      .map(normalizeCsiMatch)
      .filter((match): match is CalendarMatch => match !== null);
  } catch (error) {
    console.error(`CSI: partite del campionato ${championshipId} non disponibili`, error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Chiamate ai servizi esterni
// ---------------------------------------------------------------------------

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, {
    ...init,
    headers: { Accept: "application/json", ...(init?.headers || {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${url} ha risposto ${res.status}`);
  return res.json();
}

// Un solo aggiornamento alla volta, condiviso tra le richieste che arrivano nel frattempo
let inflight: Promise<CalendarResponse> | null = null;

function refreshCalendar() {
  if (!inflight) {
    inflight = buildCalendar().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

export async function GET() {
  if (cache) {
    // Dati scaduti: rispondiamo subito con l'ultima versione e aggiorniamo in background
    if (cache.expires <= Date.now()) refreshCalendar().catch((err) => console.error("❌ Errore API FIPAV:", err));
    return NextResponse.json(cache.data, { status: 200, headers: corsHeaders });
  }

  try {
    const data = await refreshCalendar();
    return NextResponse.json(data, { status: 200, headers: corsHeaders });
  } catch (err) {
    console.error("❌ Errore API FIPAV:", err);
    return NextResponse.json({ error: "Error fetching championships" }, { status: 500 });
  }
}

// Negli aggiornamenti ordinari si scaricano solo i campionati in cui gioca una squadra VBSM (più quelli nuovi);
// periodicamente si ripete la scansione completa per accorgersi di squadre iscritte a nuovi gironi.
const FULL_SCAN_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastFullScan = 0;
/** Campionati già controllati almeno una volta */
const scannedChampionships = new Set<string>();
/** Ultime partite VBSM trovate per campionato (solo quelli che ne contengono) */
const vbsmMatchesByChampionship = new Map<string, CalendarMatch[]>();
/** Ultimo elenco dei campionati per comitato: se un comitato non risponde si riusa questo */
const championshipsByCommittee = new Map<string, Championship[]>();

async function listChampionships(): Promise<Championship[]> {
  const seasonYear = currentSeasonYear();
  const sources = [
    ...FIPAV_COMMITTEE_IDS.map((id) => ({ key: `fipav:${id}`, fetch: () => fetchFipavChampionships(id) })),
    ...CSI_COMMITTEE_IDS.map((id) => ({ key: `csi:${id}`, fetch: () => fetchCsiChampionships(id, seasonYear) })),
  ];
  const lists = await Promise.all(
    sources.map(async (source) => {
      const list = await source.fetch();
      if (list) championshipsByCommittee.set(source.key, list);
      return list ?? championshipsByCommittee.get(source.key) ?? [];
    })
  );
  return lists.flat();
}

async function buildCalendar(): Promise<CalendarResponse> {
    const championships = await listChampionships();

    // Se nessun servizio ha risposto non sovrascriviamo la cache con una risposta vuota
    if (championships.length === 0) {
      if (cache) return cache.data;
      throw new Error("Nessun campionato ricevuto dai servizi esterni");
    }

    const fullScan = Date.now() - lastFullScan > FULL_SCAN_INTERVAL_MS;
    const toFetch = championships.filter(
      (c) => fullScan || vbsmMatchesByChampionship.has(c.key) || !scannedChampionships.has(c.key)
    );

    let failures = 0;
    await mapWithConcurrency(toFetch, MAX_PARALLEL_REQUESTS, async (championship) => {
        const matches = await championship.load();
        // Errore di rete: si mantengono i dati precedenti di questo campionato
        if (matches === null) {
          failures++;
          return;
        }
        scannedChampionships.add(championship.key);
        if (matches.length > 0) vbsmMatchesByChampionship.set(championship.key, matches);
        else vbsmMatchesByChampionship.delete(championship.key);
    });

    if (fullScan && failures === 0) lastFullScan = Date.now();

    const data: CalendarResponse = {};
    for (const championship of championships) {
      const matches = vbsmMatchesByChampionship.get(championship.key);
      if (!matches?.length) continue;
      const tagged = matches.map((match) => ({
        ...match,
        championship_id: championship.key,
        ...(championship.alias ? { championship_alias: championship.alias } : {}),
      }));
      // Campionati con lo stesso nome in comitati diversi vengono uniti
      data[championship.name] = sortByDate([...(data[championship.name] ?? []), ...tagged]);
    }

    cache = { data, expires: Date.now() + CACHE_TTL_MS };
    return data;
}

const corsHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "https://volleyballsanmartino.it",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Credentials": "true",
};
