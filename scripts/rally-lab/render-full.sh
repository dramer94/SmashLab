#!/bin/bash
# Full parts with the Telemetry overlay, small enough to stream (960x540, 12 fps).
# usage (in lab-data): ../render-full.sh full-jobs.txt report/full   (id, video, session, from, to, names JSON; tab-separated)
export PW_CHANNEL=${PW_CHANNEL:-chrome} FPS=12 OUT_W=960 CRF=30
while IFS=$'\t' read -r id video sess from to names; do
  [ -s "$2/$id.mp4" ] && continue
  ( NAMES=$names node ../render-clip.js "$video.MOV" "$sess" "$from" "$to" "$2/$id.mp4" telemetry && echo "done $id" || echo "FAILED $id" ) &
  while [ "$(jobs -r | wc -l)" -ge 3 ]; do sleep 2; done
done < "$1"
wait
