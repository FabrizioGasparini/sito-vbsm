import type { Metadata } from "next"
import { pageMetadata } from "@/lib/seo"
import PostGenerator from "./client"

export const metadata: Metadata = {
  ...pageMetadata({
    title: "Post partite",
    description: "Generatore dei post con i risultati delle partite.",
    path: "/admin/post",
    noIndex: true,
  }),
  // aggiungibile alla schermata Home come app (necessario su iPhone per le notifiche)
  manifest: "/api/post/manifest",
  appleWebApp: { capable: true, title: "Matchday", statusBarStyle: "black-translucent" },
  icons: { apple: "/api/post/icona/180" },
}

export default function PostGeneratorPage() {
  return <PostGenerator />
}
