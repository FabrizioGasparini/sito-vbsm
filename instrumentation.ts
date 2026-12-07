// Eseguito una volta all'avvio del server Next.js
export async function register() {
  // L'import deve stare DENTRO il controllo sul runtime: così Next lo toglie dalla build "edge",
  // dove fs e crypto non esistono (un "return" anticipato non basta).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return
    // avvisi delle vittorie (vedi lib/match-watcher.ts); MATCH_WATCHER=off per disattivarli
    if (process.env.MATCH_WATCHER === "off") return
    const { startMatchWatcher } = await import("./lib/match-watcher")
    startMatchWatcher()
  }
}
