export interface Championship {
  id: string;
  parent: string;
  title: string;
  "title-short": string;
}

export interface Match {
  id: string;
  day: string;
  date: string;
  time: string;
  stadium: string;
  "lat-stadium": string;
  "lng-stadium": string;
  ng: string;
  played: string;
  "team1-setwin": string;
  "team2-setwin": string;
  "pt_a": string | string[];
  "pt_b": string | string[];
  team1: Team;
  team2: Team;
}

export interface Team {
  id: string;
  title: string;
  nome_societa: string;
  cod_aff_societa: string;
  logo: string;
}

export const SOCIETY_ID = "080410047";

// ---------------------------------------------------------------------------
// Formato attuale di tuttoincodice.com (giornate.php)
// ---------------------------------------------------------------------------

/** Partita così come restituita da https://www.tuttoincodice.com/livescore/read/giornate.php */
export interface RawFipavMatch {
  gara: string;
  id_real: string | null;
  girone: string;
  commettee: string;
  sqcasa: string | null;
  sqtras: string | null;
  risultato: string | null; // "3-1" oppure "-" se non giocata
  parziali: string | null; // "25-19 25-20 25-20"
  data: string | null; // "2026-12-04 20:00:00"
  palestra: string | null;
  latitude: string | null;
  longitude: string | null;
  title: string | null;
  logo1: string | null;
  logo2: string | null;
}

// ---------------------------------------------------------------------------
// Formato di Risultati Volley Live (https://risultativolleylive-62af0.web.app/api)
// ---------------------------------------------------------------------------

/** Girone restituito da /gironi_comitato/{idComitato} */
export interface RvlGirone {
  id: string;
  title: string; // "U19 FEMMINILE - Girone B", "CM - Girone A"
  parent?: string | null; // "CAMPIONATO UNDER 19 FEMMINILE", "Serie C Maschile"
  "sub-title"?: string | null; // "Girone B"
  "commettee-id"?: string;
}

export interface RvlTeam {
  id?: string;
  title?: string | null;
  logo?: string | null;
  cod_aff_societa?: string | null; // "080410047" per VBSM
  nome_societa?: string | null;
}

/** Gara restituita da /calendario_girone/{idGirone} */
export interface RvlMatch {
  id: string | number;
  date?: string | null; // "27/11/2026"
  time?: string | null; // "20.45"
  stadium?: string | null; // "Impianto - Indirizzo - CITTÀ (RE)"
  played?: boolean | number | string | null;
  "team1-setwin"?: number | string | null;
  "team2-setwin"?: number | string | null;
  pt_a?: Array<number | string> | number | string | null;
  pt_b?: Array<number | string> | number | string | null;
  team1?: RvlTeam | null;
  team2?: RvlTeam | null;
}

export interface CalendarTeam {
  title: string;
  logo: string | null;
  is_vbsm: boolean;
}

/** Partita normalizzata restituita da /api/fipav */
export interface CalendarMatch {
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  /** "Palestra - Città (PR) - Indirizzo": le parti mancanti vengono omesse */
  location: string;
  /** Testo da usare per la ricerca su Google Maps */
  maps_query: string;
  played: boolean;
  result: string | null; // "3-1"
  home_setwin: number | null;
  away_setwin: number | null;
  sets: string[]; // ["25 - 19", ...]
  /** true se la squadra VBSM gioca in casa */
  is_home: boolean;
  home_team: CalendarTeam;
  away_team: CalendarTeam;
  /** Girone di provenienza, stabile anche se cambia il nome ("fipav:93664", "csi:CSI_284033_79") */
  championship_id?: string;
  /** Nome breve del campionato nella fonte ("CM - Girone A"), se diverso dalla chiave della risposta */
  championship_alias?: string;
}

/** Set di una partita in diretta */
export interface LiveSet {
  home: number;
  away: number;
  /** false per il set in corso */
  finished: boolean;
}

/** Partita in corso o appena terminata, restituita da /api/fipav/live (stesso id delle gare del calendario) */
export interface LiveMatch {
  id: string;
  status: "in_corso" | "terminata";
  home_setwin: number;
  away_setwin: number;
  current_set: number | null;
  sets: LiveSet[];
  /** Nomi delle squadre (casa / ospite) come li riporta la diretta */
  home_team: string;
  away_team: string;
  updated_at: string | null;
}

export interface LiveResponse {
  updated: string;
  matches: LiveMatch[];
}

/** Risposta di /api/fipav: partite raggruppate per nome del campionato */
export type CalendarResponse = Record<string, CalendarMatch[]>;

/**
 * Le squadre della società sono riconoscibili dal nome:
 * contiene "VBSM" oppure "VOLLEY BALL SAN MARTINO" (anche scritto "VOLLEYBALL SAN MARTINO")
 */
export function isVbsmTeam(name: string | null | undefined) {
  return /\bVBSM\b|\bVOLLEY\s*BALL\s+SAN\s+MARTINO\b/i.test(name || "");
}
