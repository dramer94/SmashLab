# SmashLab — AI Agent Notes

Public badminton player/tournament statistics site (smashlab.vacabc.my). Data tables are `sl_*` in a Neon Postgres **shared with the VACA site**.

## Stack
- Next.js 16 App Router (repo root, `app/`), React 19, Tailwind 4, Prisma (`prisma/schema.prisma`, client in `lib/prisma.ts`, queries in `lib/queries.ts`)
- Data sync from badmintonstatistics.net: `npm run data:sync` (see `CODEX_HANDOFF.md`)

## Commands
```bash
npm run dev            # http://localhost:3000, needs DATABASE_URL in .env
npx tsc --noEmit
npm run build          # do not run casually on the Mac
```
⛔ Never `prisma db push` / `npm run db:push`: it can drop VACA's tables in the shared database.

## Deploy (from `deploy.sh`; `main` is the release)
`./deploy.sh update` SSHes to the VPS (`/var/www/smashlab`): `git pull origin main`, `npm ci`, `npx prisma generate`, `npm run build`, `pm2 restart smashlab` (port 3006, `ecosystem.config.js`, `max_memory_restart` 512M). `full` also seeds and recreates the pm2 app. Deploy only when the owner says so.

## AI text version + /llms.txt + JSON-LD
- Any visitor that **asks** for markdown (`Accept: text/markdown`, or `/page.md`, `/index.md`) gets the same public page as plain text. Content negotiation only: **never look at User-Agent, never add text the HTML lacks, never forward cookies/Authorization** to the internal fetch.
- Files: `lib/ai-markdown/{html-to-markdown,serve-markdown}.ts` (shared, copied from `~/Claude-work/ai-visibility/shared/`, only the import path differs; fix there, then recopy), `config.ts` (hosts, deny `/api`; robots allows everything), `html-to-markdown.test.ts` (`npx tsx --test lib/ai-markdown/html-to-markdown.test.ts`), `app/ai-md/route.ts`, `app/llms.txt/route.ts`, `beforeFiles` rewrites in `next.config.ts`.
- The converter fetches the page itself (15 s timeout): a page whose database queries take longer returns 502 to the markdown ask only. The player page took 4-60 s from a Mac over the Neon link in dev.
- `/llms.txt` wording comes from `app/layout.tsx` and page metadata; the Malaysian player list is the home page's own `getMalaysianPlayers()`.
- Home page has one JSON-LD block (`WebSite` + `Organization`) using only name, URL and description from the layout metadata. Do not add claims the site does not already make.
