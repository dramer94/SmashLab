"""Fill the video-coach report page with coach.json + rendered clips.

usage: python3 build-report.py <coach.json> <clips.json> <template.html> <out_dir> [photos_dir]
Writes out_dir/index.html; clips are referenced as clips/<id>.mp4 and photos as p/<name>.jpg
(copy them next to the page). Player data stays local: never commit out_dir.
"""
import json, os, sys

coach = json.load(open(sys.argv[1]))
clips = json.load(open(sys.argv[2]))
tpl = open(sys.argv[3]).read()
out = sys.argv[4]
photos = sys.argv[5] if len(sys.argv) > 5 else None

order = ["AMER"]  # Amer first, then the rest by shots credited
players = sorted(coach, key=lambda p: (p["name"] not in order, -p["totals"]["shots"]))
data = {"players": [], "notes": [
    "Each tip is a pattern only when it shows up in several parts.|A tip seen in 1 part is something to watch for, not a clear fault.",
    "Hits are found from sound.|In a noisy hall about 3 in 4 hits are caught during rallies; shot counts and the shot mix are estimates.",
    "Who hit a shot is the weakest part in doubles.|Some of your shots may be credited to your partner and the other way round. Check the clips before acting on shot advice.",
    "Smash pace is a comparison, not a speed.|It is how long the shuttle took to reach the other side; km/h can't be measured reliably from a phone at the net post.",
    "Skill bars rank you against the other 9 players in these videos,|not against club or national standards.",
    "Partner and opponent plans come from the same numbers.|They are starting points to try in your next game, not certainties.",
    "Errors and winners are left out|because who won each rally hasn't been set.",
]}
for p in players:
    mine = [c for c in clips if c["player"] == p["name"] and os.path.exists(os.path.join(out, "clips", c["id"] + ".mp4"))]
    notes = []
    if len(p["parts"]) == 1:
        notes.append("Only one 5-minute part.|Everything here comes from a single stretch of play.")
    if p["totals"]["shots"] < 15:
        notes.append(f"Only {p['totals']['shots']} shots were credited to you,|so the shot advice is thin.")
    imp = p["improve"][0] if p["improve"] else None
    PHRASE = {"movement": "getting around the court", "net": "net play", "attack": "keeping the shuttle down", "smash": "smashing often", "pace": "a fast smash", "spacing": "spacing with your partner"}
    strong = [PHRASE[t["key"]] for t in p["traits"]["strengths"][:2]]
    head = (f"Strongest at {' and '.join(strong)}. " if strong else "") + (f"First thing to work on: {imp['title'].lower()}." if imp else "Nothing clear to fix in these videos.")
    if p.get("thin"): head = "Too little of your play was tracked to judge much. " + head
    data["players"].append({
        "name": p["name"], "videos": p["videos"], "parts": p["parts"], "totals": p["totals"], "heat": p["heat"],
        "improve": p["improve"], "strengths": p["strengths"], "headline": head, "notes": notes,
        "skills": p["skills"], "traits": p["traits"], "partners": p["partners"], "opponents": p["opponents"], "thin": p.get("thin", False),
        "photo": f"p/{p['name'].lower()}.jpg" if photos and os.path.exists(os.path.join(photos, p["name"].lower() + ".jpg")) else None,
        "clips": [{"src": f"clips/{c['id']}.mp4", "title": c["title"], "label": c["label"], "kind": c["kind"]} for c in mine],
    })
# Full parts (render-full.sh): lab-data/full-jobs.txt lists id, video, session, from, to, names.
data["full"] = []
jobs = os.path.join(os.path.dirname(sys.argv[2]), "full-jobs.txt")
if os.path.exists(jobs):
    for line in open(jobs):
        fid, video, _, a, b, names = line.rstrip("\n").split("\t")
        if not os.path.exists(os.path.join(out, "full", fid + ".mp4")): continue
        n = json.loads(names)
        mm = lambda x: f"{int(float(x)) // 60}:{int(float(x)) % 60:02d}"
        data["full"].append({"src": f"full/{fid}.mp4", "title": f"{video} {mm(a)}–{mm(b)}",
                             "teams": f"{n['far0']} / {n['far1']}  vs  {n['near0']} / {n['near1']}", "players": list(n.values())})
blob = json.dumps(data, separators=(",", ":")).replace("<", "\\u003c")
open(os.path.join(out, "index.html"), "w").write(tpl.replace("__DATA__", blob))
print(f"{len(data['players'])} players, {sum(len(p['clips']) for p in data['players'])} clips, {len(blob)//1024} KB data")
