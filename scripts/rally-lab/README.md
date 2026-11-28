# Rally Analysis lab tools

Scripts used to test `/analysis` on real videos outside the app UI. They need the
app running locally (`npm run dev`) and Playwright's Chromium (`npx playwright install chromium`).
Keep all videos, frames and photos in `lab-data/` (git-ignored: personal data).

| Script | What it does |
|---|---|
| `analyse-segment.js` | Opens `/analysis`, marks the court with two short service lines (net-post view), analyses one range, saves the session JSON. `APP_URL` defaults to `http://localhost:3000`. |
| `head-boxes.ts` | From a session JSON: where each tracked player's head is in each 1-s frame (for face matching). |
| `whoswho.ts` + `whoswho.py` | Picture of each tracked player at four moments, to name them. |
| `faces.py` | Face matching against VACA profile photos (YuNet + SFace, OpenCV Zoo, Apache-2.0). See its `--help`. |

## Typical run (one 5-minute part)

```bash
# Playwright's Chromium can't play the iPhone's HEVC: convert first.
ffmpeg -i IMG_6054.MOV -vf scale=1280:720 -c:v libvpx-vp9 -b:v 2500k -deadline realtime -cpu-used 8 -c:a libopus lab-data/IMG_6054.webm

# analyse 0-300 s, court marked on the frame at 100 s (points in 1280x720 pixels)
node analyse-segment.js lab-data/IMG_6054.webm 0 300 100 '[[352,553],[530,429],[762,419],[928,527]]' lab-data/v54a-session.json

# who's who picture
npx tsx whoswho.ts lab-data/v54a-session.json > lab-data/v54a-who.json
(cd lab-data && python3 ../whoswho.py IMG_6054.webm v54a-who.json v54a-who.png)

# face matching (pip install opencv-python-headless==4.10.0.84 numpy)
curl -s https://vacabc.my/api/players > lab-data/vaca-players.json
python3 faces.py vaca --players lab-data/vaca-players.json
mkdir -p lab-data/frames/IMG_6054 && ffmpeg -i IMG_6054.MOV -t 300 -vf fps=1 lab-data/frames/IMG_6054/%04d.png
npx tsx head-boxes.ts lab-data/v54a-session.json lab-data/boxes-v54a.json
python3 faces.py video --frames lab-data/frames/IMG_6054 --boxes lab-data/boxes-v54a.json --name v54a
python3 faces.py match --name v54a
```

## Video-coach report (all named players)

Run analyses with `PW_CHANNEL=chrome` (installed Chrome plays the iPhone .MOV; Playwright's
Chromium can't). Parts must be 5 minutes or less. If a part is refused with "camera moves",
run `realign.py` to find where a propped-up phone was bumped and the court points after it.

```bash
npx tsx combine-coach.ts lab-data/names.json lab-data/coach.json   # names.json: which tracked slot is who, per part
npx tsx plan-clips.ts lab-data/coach.json > lab-data/clips.json
./render-clips.sh lab-data/clips.json lab-data/report/clips        # Telemetry overlay, 10 s each
python3 build-report.py lab-data/coach.json lab-data/clips.json report-template.html lab-data/report lab-data/report/p
```

**Check who's who before building reports.** Partners in similar tops get swapped by the
tracker. `npx tsx body-boxes.ts s.json bb.json && python3 id-sheet.py VIDEO.MOV bb.json far sheet.png 4`
shows slot 0 (top) and slot 1 every 4 s; mark the wrong times and fix with
`python3 swap-at.py s.json s.fixed.json far=56,62 null:far0=80` (swaps or blanks whole stretches
between close encounters). `fix-identities-face.py` tries this automatically from faces, but on
this footage it was only ~85% right, so check by eye.

Full parts: `cd lab-data && ../render-full.sh full-jobs.txt report/full` (960x540, ~8 MB per 5 min).

`lab-data/report/` holds faces and game footage: share it privately, never commit it.
