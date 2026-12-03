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
Who hit it (`lib/analysis/hitter.ts`, `buildResult(s, { hitter })`): default `"moved"` = sides
alternate, the partner who moved more in the 0.4 s before, never a tracked "player" > 1 m outside
the court (spectator). Opt-in `"shuttle"`: side = the shuttle's side of the net line in the picture
at the hit (camera at the net post), partner = body/wrist nearest the shuttle. Not on by default:
`npx tsx scripts/rally-lab/hitter-check.ts` (11 last-shot labels + 9 hits judged from frames in
`lab-data/hitter-key.json`) shows only +1 side / +1 partner, within noise; TrackNet false points
on players and missing tracks (a player untracked for seconds) break it. Pure pose reading is in
`pose-data.ts` (re-exported by `pose.ts`) so the engine never imports the model code.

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

Player feet (`vision.ts` `detectBlobs`): foot = bottom of each moving blob. On a glossy floor the player's
reflection hangs under the shoes as part of the same blob; a narrow "neck" row in the blob's lower half (≤ 40 % of
the rows around it, ≥ 3 rows below, no more below than above) is taken as the floor line and the rest dropped.
IMG_6224: rings were up to 0.6 m low before. Bench to check changes on real frames: `.work/rings/cbench.js` (not committed).

## Stats on the video

- One renderer: `lib/analysis/overlay.ts` → `telemetry.ts` (layouts `full`, `compact` < 600 px, `vertical` 9:16;
  `HudFrame.frame` = where the video frame sits on the canvas, so the homography lines up after crops/letterboxing).
- Shared page: `components/analysis/stats-canvas.tsx` over `youtube-player.tsx` (clock = YouTube time − `offsetS`,
  extrapolated between the API's coarse updates). Owner view: `video-review.tsx`, which also records
  "Download for social" clips (16:9 1920×1080 / 9:16 1080×1920, MP4 H.264+AAC in Chrome and Safari, else WebM, ≤ 60 s).
- 9:16 shows the FULL frame width (1080×608, a little above centre, blurred copy behind) so all four
  doubles players are in shot; "Zoom in (vertical)" is the optional ~70 % crop. On-picture marks scale with
  the picture (`HudFrame.worldUnit`), the HUD with the canvas (`unit`).
- TV-style fixed corners, all from `hudSlots(layout, W, H, u)` in `telemetry.ts`. `full`: scorebug top-left,
  pressure meter top-centre, minimap top-right, player cards stacked down the left, flight graph bottom-left,
  shot call-out bottom-right, honesty tag bottom-centre. `compact`: same corners, no player cards, smaller
  boxes. `vertical`: score / pressure / minimap above the video band, call-out + flight graph under it.
  Name tags are pushed out of those boxes (smallest move), then separated from each other.
- On the picture: rings + name tags, body lines (`drawPose` in `pose-draw.ts`, toggle "Body lines"), the shuttle's
  flight since the last hit in the hitter's colour, zone % marks between rallies (`zones.ts`: where each side
  sent it = where the reply was hit, else `rally.landing`; 4 zones a half; ≥ 4 placed shots per side).
  Zone marks are drawn after the players and nudged wholly inside the video frame, out of the HUD boxes, name
  tags and each other (hidden if no spot within ~2 mark widths). The flight graph fades out 1 s after the
  rally's last hit, so nothing stale shows between rallies.
- Shuttle data: the scan keeps `Session.shuttlePath` (`shuttle-path.ts` `packShuttle`: moving points only, 15 fps,
  runs in 1/1000 of the frame, ~8–10 KB JSON per 5 min). `model.shuttle` = that path, else the old sparse
  `Session.shuttle` (short trail only, no graph). `findLanding` still reads only `Session.shuttle`.
  The flight graph is the shuttle's height IN THE PICTURE (no units) over 3 s; hidden with < 8 points.
  Drawing uses `cleanShuttle` (overlay model only): drops out-and-back spikes, ruler-straight gap fills that
  bridge to a false point (a ceiling light), and short or still islands fenced by false jumps (`isJump`: > 0.18
  frame per 1/15 s). Removes 5–20 % of points on IMG_6224. The hitter pick keeps the RAW points (cleaning cost it
  12/18 → 9/18 sides on hitter-check).
- Body lines: optional slow "pose scan" (`components/analysis/pose-scan.tsx`, `lib/analysis/pose.ts`, RTMPose-s ONNX
  11 MB, Apache-2.0, in `public/models/`). Crops come from the tracked foot positions (no person detector), so
  players on other courts are never drawn. `Session.pose` lives in IndexedDB (`pose-store.ts`), never in
  localStorage; shares go through `share-fit.ts` (halves the rate, then drops pose, to stay under 380 KB).
  Lab runner: `scripts/rally-lab/pose-run.py`; check: `npx tsx scripts/rally-lab/pose-check.ts`.
- Results page (Kreeda-style): `score.ts` (score /100 + level from reply time, movement, known endings; never
  shot types; anchors checked by `scripts/rally-lab/score-check.ts`), `shot-cards.tsx` (real thumbnails only from
  a local video, drawn cards otherwise), `coverage.ts` + `coverage-intensity.tsx`, `flight-panels.tsx`.
- Never draw empty values (0 m, 0.0 km/h, 0 %, —) or empty boxes; shot speeds only via `speed.ts`.
