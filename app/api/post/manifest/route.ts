// Manifest della pagina del generatore: permette di aggiungerla alla schermata Home come app
// (su iPhone è l'unico modo per ricevere le notifiche). Pubblico: i browser lo scaricano senza cookie.
export function GET() {
  return Response.json(
    {
      name: "Matchday · Volleyball San Martino",
      short_name: "Matchday",
      description: "Post dei risultati delle partite VBSM",
      start_url: "/admin/post",
      scope: "/admin/",
      display: "standalone",
      background_color: "#0b0b0d",
      theme_color: "#0b0b0d",
      icons: [
        { src: "/api/post/icona/192", sizes: "192x192", type: "image/png" },
        { src: "/api/post/icona/512", sizes: "512x512", type: "image/png" },
      ],
    },
    { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=86400" } }
  )
}
