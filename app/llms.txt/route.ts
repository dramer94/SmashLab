import { buildLlmsTxt } from '@/lib/ai-markdown/serve-markdown'
import { getMalaysianPlayers } from '@/lib/queries'

export const revalidate = 86400

const SITE = 'https://smashlab.rallylah.win'

// Wording comes from the site's own metadata (app/layout.tsx and each page's description).
export async function GET() {
  let players: { name: string; slug: string }[] = []
  try {
    players = await getMalaysianPlayers()
  } catch {
    // database unavailable: still serve the static part
  }

  const body = buildLlmsTxt({
    name: 'SmashLab',
    summary:
      "Complete global badminton database. Head-to-head records, career stats, form trends, and tournament results for players worldwide. Malaysia's deepest analytics hub.",
    sections: [
      {
        title: 'Pages',
        links: [
          { title: 'Players', url: `${SITE}/players`, note: 'Browse badminton player profiles from around the world. Stats, head-to-head records, and tournament performance.' },
          { title: 'Tournaments', url: `${SITE}/tournaments`, note: 'Badminton tournament results tracked on SmashLab. BWF World Tour events, Olympics, and more.' },
          { title: 'Head-to-Head', url: `${SITE}/head-to-head`, note: 'Compare head-to-head records between badminton players. See match history and rivalry stats.' },
          { title: 'Compare', url: `${SITE}/compare` },
          { title: 'Records & Stats', url: `${SITE}/stats`, note: 'All-time badminton records: career leaders, greatest rivalries, country rankings, and match statistics.' },
          { title: 'Countries', url: `${SITE}/countries`, note: 'Browse badminton players by country.' },
          { title: 'Player Generations', url: `${SITE}/generations`, note: "Explore badminton's greatest generations." },
          { title: 'Olympic Badminton History', url: `${SITE}/olympics`, note: 'Complete Olympic badminton results from 1992 Barcelona to 2024 Paris.' },
          { title: 'Thomas / Uber / Sudirman Cup History', url: `${SITE}/team-cups`, note: 'Historical Thomas, Uber, and Sudirman Cup results.' },
        ],
      },
      {
        title: 'Malaysian players',
        links: players.map((p) => ({ title: p.name, url: `${SITE}/players/${p.slug}` })),
      },
    ],
  })
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600, s-maxage=86400' } })
}
