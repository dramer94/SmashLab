#!/bin/bash
# Like render-full.sh for one part, but in 60 s pieces with a 4-minute limit and one retry each
# (Chrome's video decoder occasionally hangs on long renders), then joined without re-encoding.
# usage (in lab-data): ../render-chunked.sh VIDEO SESSION FROM TO OUT.mp4 'NAMES_JSON'
video=$1 sess=$2 from=$3 to=$4 out=$5 names=$6
export PW_CHANNEL=${PW_CHANNEL:-chrome} FPS=12 OUT_W=960 CRF=30 NAMES=$names
tmp=$(mktemp -d .chunks-XXXX); : > "$tmp/list.txt"
for ((a=from; a<to; a+=60)); do
  b=$(( a + 60 < to ? a + 60 : to )); piece="$tmp/$a.mp4"
  for try in 1 2; do
    perl -e 'alarm shift; exec @ARGV' 240 node ../render-clip.js "$video.MOV" "$sess" "$a" "$(echo "$b - 0.04" | bc)" "$piece" telemetry >/dev/null 2>&1 && break
    rm -f "$piece"; echo "retry $a" >&2
  done
  [ -s "$piece" ] && echo "file '$(basename "$piece")'" >> "$tmp/list.txt"
done
ffmpeg -loglevel error -y -f concat -safe 0 -i "$tmp/list.txt" -c copy -movflags +faststart "$out" && rm -rf "$tmp" && echo "done $out"
