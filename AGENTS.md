# SmashLab: notes for AI assistants

Malaysian badminton stats site (Next.js 16, React 19, Tailwind 4, Prisma on a Neon
Postgres **shared with the VACA site**). Start with `RALLY_ANALYSIS_HANDOFF.md` for the
rally-analysis feature and `RALLY_ANALYSIS_DEPLOY.md` before any deploy.

## Hard rules

- **Never `prisma db push`** (or `npm run db:push`): it would offer to drop VACA's tables.
  Schema changes go through SQL files in `prisma/migrations/` run with `prisma db execute`.
- **Videos stay on the device in the app.** `/analysis` runs in the browser; only results
  (JSON) are ever sent, and only when the user presses Share.
- **Never commit** `scripts/rally-lab/lab-data/` (videos, frames, faces, VACA photos,
  model checkpoints). It is git-ignored.
- **Deploy only when Amer says**: run the accounts SQL first, then `./deploy.sh update`.
  `main` is the release; work on a branch.
- Secrets come from env or `~/.config/...`, never from the repo.

## Commands

```bash
npm run dev            # http://localhost:3000/analysis works without a database
npx tsc --noEmit && npx next build
npx tsx scripts/rally-lab/flight-check.ts   # rally finding vs the 30-rally answer key (expect 18/28)
```

## Rally analysis in one paragraph

Hits from sound (`lib/analysis/audio.ts`) → rallies by gaps (`engine.ts`) → optional
shuttle-scan rules (`lib/analysis/flight.ts`, TrackNetV3 ONNX in `public/models/`,
runner `lib/analysis/tracknet.ts`) → the user's tap-sheet fixes win last
(`Session.rallyFixes`, `Session.endings`, `components/analysis/rally-sheet.tsx`) →
commentary (`lib/analysis/commentary.ts`) and coach (`coach.ts`, `scout.ts`).
Measured weak spots: ~1 in 4 hits missed, who-hit-it in doubles, shot types; automatic
rally endings 11/28 sound-only, 18/28 with the shuttle scan; split rallies are not rejoined.

## Club videos: the standard flow

When Amer asks to scan / analyse a club video:

1. **YouTube first.** If it isn't on YouTube yet, upload it **unlisted** with
   `python3 scripts/rally-lab/youtube-upload.py <video> "<title>"` (title style:
   `Badminton 25 Nov 2026 · Game 1 · A & B vs C & D`). The script skips files it already
   uploaded and prints the link. Credentials live in `~/.config/smashlab-youtube/`
   (Google Cloud project `smashlab-uploader`, account amer2594). The approval lasts
   7 days (Google "testing" mode): when it lapses the script opens a browser page and
   Amer presses Allow. Quota: about 6 uploads a day.
2. **Analyse on the Mac** in Chrome at `/analysis` (the shuttle scan is fast there:
   ~25 frames/s), check rallies in the rally sheet, name players (VACA recognition).
3. **Share** with the YouTube link pasted in, so players watch the video and tap rallies.

Videos live in Amer's Google Drive "Badminton Video" folder, symlinked into
`scripts/rally-lab/lab-data/`. Drive can drop local copies: `cat file > /dev/null` first.

## Stats on the video

- One renderer: `lib/analysis/overlay.ts` → `telemetry.ts` (layouts `full`, `compact` < 600 px, `vertical` 9:16;
  `HudFrame.frame` = where the video frame sits on the canvas, so the homography lines up after crops/letterboxing).
- Shared page: `components/analysis/stats-canvas.tsx` over `youtube-player.tsx` (clock = YouTube time − `offsetS`,
  extrapolated between the API's coarse updates). Owner view: `video-review.tsx`, which also records
  "Download for social" clips (16:9 1920×1080 / 9:16 1080×1920, MP4 H.264+AAC in Chrome and Safari, else WebM, ≤ 60 s).
- 9:16 shows the FULL frame width (1080×608, a little above centre, blurred copy behind) so all four
  doubles players are in shot; "Zoom in (vertical)" is the optional ~70 % crop. On-picture marks scale with
  the picture (`HudFrame.worldUnit`), the HUD with the canvas (`unit`).
- Never draw empty values (0 m, 0.0 km/h, —); shot speeds only via `speed.ts`.
