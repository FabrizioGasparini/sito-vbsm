// Fonti esterne dei risultati, condivise da /api/fipav e /api/fipav/live

/**
 * Campionati FIPAV: API di Risultati Volley Live (stessi dati del portale FIPAV, con codice società e loghi).
 * 08041 = C.T. Reggio Emilia, 08000 = C.R. Emilia-Romagna (serie C e D). Sovrascrivibili con FIPAV_COMMITTEES="08041,08000".
 */
export const RVL_BASE_URL = "https://risultativolleylive-62af0.web.app/api"
export const FIPAV_COMMITTEE_IDS = envList("FIPAV_COMMITTEES", ["08041", "08000"])

/** Campionati CSI: non sono sulla nuova API, restano su tuttoincodice.com. Sovrascrivibili con CSI_COMMITTEES */
export const CSI_BASE_URL = "https://www.tuttoincodice.com/livescore/read"
export const CSI_COMMITTEE_IDS = envList("CSI_COMMITTEES", ["1000007"])

function envList(name: string, fallback: string[]) {
  const list = (process.env[name] || "").split(",").map((s) => s.trim()).filter(Boolean)
  return list.length ? list : fallback
}
