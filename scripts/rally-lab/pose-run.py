"""Run the browser pose model (public/models/rtmpose-s.onnx) on a real video; lab only.

usage: python3 pose-run.py <video> <session.json> <from_s> <to_s> <out_dir> [fps=7.5]
OFFSET=<s> when <video> is a clip cut from the session's video at that time
(e.g. lab-data/answer-key/clips, see answer-key/cuts.txt); times stay the original's.

The lab twin of lib/analysis/pose.ts: no person detector; each player's crop comes
from the foot track (Session.track, metres) through the court homography, box
1.75 m tall x the floor scale at the feet, padded 25 %, 3:4 like the model's
256x192 input. Writes <out_dir>/pose-<from_s>.json ({t, side, slot, kp: [[x, y, conf]x13]})
and 5 frames with the skeletons drawn (check-*.jpg). Prints model speed on the
CPU and, when onnxruntime has it, CoreML (the Mac's GPU/ANE).
"""
import json, os, subprocess, sys, time
import numpy as np, cv2, onnxruntime as ort

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HERE, "../../public/models/rtmpose-s.onnx")
video, sess_path, t0, t1, out = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
FPS = float(sys.argv[6]) if len(sys.argv) > 6 else 7.5
os.makedirs(out, exist_ok=True)
S = json.load(open(sess_path))
OFFSET = float(os.environ.get("OFFSET", 0))
W, H = (int(v) for v in subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", video]).decode().strip().split(",")[:2])

# The 13 kept joints (COCO ids): nose, shoulders, elbows, wrists, hips, knees, ankles.
KEEP = [0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
BONES = [(1, 2), (1, 3), (3, 5), (2, 4), (4, 6), (1, 7), (2, 8), (7, 8), (7, 9), (9, 11), (8, 10), (10, 12)]
MEAN = np.array([123.675, 116.28, 103.53], np.float32)
STD = np.array([58.395, 57.12, 57.375], np.float32)
CONF = 0.3
COLORS = {"near": (255, 225, 34), "far": (154, 61, 255)}  # BGR of the overlay neons

# Court (metres) -> image (normalised), as overlay.ts: markPoints(marks) -> corners.
LINES = {"farBase": 0, "farLong": 0.76, "farShort": 6.7 - 1.98, "net": 6.7, "nearShort": 6.7 + 1.98, "nearLong": 13.4 - 0.76, "nearBase": 13.4}
marks = S.get("marks") or {"top": "farBase", "bottom": "nearBase"}
ty, by = LINES[marks["top"]], LINES[marks["bottom"]]
src = np.float32([[0, ty], [6.1, ty], [6.1, by], [0, by]])
dst = np.float32([[c["x"], c["y"]] for c in S["corners"]])
Hm = cv2.getPerspectiveTransform(src, dst)

def to_img(x, y):
    v = Hm @ np.array([x, y, 1.0])
    return v[0] / v[2] * W, v[1] / v[2] * H

def crop_box(p):
    fx, fy = to_img(p["x"], p["y"])
    def scale(dx, dy):
        a, b = to_img(p["x"] - dx, p["y"] - dy), to_img(p["x"] + dx, p["y"] + dy)
        return np.hypot(b[0] - a[0], b[1] - a[1])
    ppm = max(scale(0.5, 0), scale(0, 0.5))
    h = 1.75 * ppm * 1.25
    w = h * 192 / 256
    cy = fy - 0.95 * ppm
    return fx - w / 2, cy - h / 2, w, h

def position_at(side, slot, t):
    tr = S["track"]
    if t <= tr[0]["t"]: return tr[0][side][slot]
    if t >= tr[-1]["t"]: return tr[-1][side][slot]
    lo, hi = 0, len(tr) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if tr[mid]["t"] <= t: lo = mid
        else: hi = mid
    a, b = tr[lo][side][slot], tr[hi][side][slot]
    if not a or not b: return a or b
    f = (t - tr[lo]["t"]) / ((tr[hi]["t"] - tr[lo]["t"]) or 1)
    return {"x": a["x"] + (b["x"] - a["x"]) * f, "y": a["y"] + (b["y"] - a["y"]) * f}

def frames():
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-ss", str(t0 - OFFSET), "-i", video, "-t", str(t1 - t0), "-vf", f"fps={FPS}", "-pix_fmt", "bgr24", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    n, k = W * H * 3, 0
    while True:
        buf = p.stdout.read(n)
        if len(buf) < n: break
        yield t0 + k / FPS, np.frombuffer(buf, np.uint8).reshape(H, W, 3)
        k += 1

def crop(img, box):
    x, y, w, h = box
    M = np.float32([[192 / w, 0, -x * 192 / w], [0, 256 / h, -y * 256 / h]])
    c = cv2.warpAffine(img, M, (192, 256), flags=cv2.INTER_LINEAR, borderValue=(0, 0, 0))
    rgb = c[:, :, ::-1].astype(np.float32)
    return np.moveaxis((rgb - MEAN) / STD, -1, 0)

def decode(sx, sy, box):
    x, y, w, h = box
    ix, iy = sx.argmax(-1), sy.argmax(-1)
    conf = np.minimum(sx.max(-1), sy.max(-1))
    return [[float((x + ix[j] / 2 * w / 192) / W), float((y + iy[j] / 2 * h / 256) / H), float(conf[j])] for j in KEEP]

providers = [["CPUExecutionProvider"]] + ([["CoreMLExecutionProvider", "CPUExecutionProvider"]] if "CoreMLExecutionProvider" in ort.get_available_providers() else [])
sessions = {pr[0]: ort.InferenceSession(MODEL, providers=pr) for pr in providers}
cpu = sessions["CPUExecutionProvider"]
speed = {k: [0, 0.0] for k in sessions}
players = [(s, i) for s in ("near", "far") for i in range(len(S["track"][0][s]))]
res, pick = [], []
nfr = int((t1 - t0) * FPS)
want = {int(nfr * f) for f in (0.05, 0.27, 0.5, 0.73, 0.95)}
for fi, (t, img) in enumerate(frames()):
    items = [(s, i, crop_box(p)) for s, i in players if (p := position_at(s, i, t))]
    if not items: continue
    x = np.stack([crop(img, b) for _, _, b in items])
    for name, sess in sessions.items():
        a = time.time(); y = sess.run(None, {"input": x}); speed[name][0] += len(items); speed[name][1] += time.time() - a
        if name == "CPUExecutionProvider": sx, sy = y
    for k, (s, i, b) in enumerate(items):
        res.append({"t": round(t, 3), "side": s, "slot": i, "kp": [[round(v, 4) for v in j] for j in decode(sx[k], sy[k], b)], "box": [round(v) for v in b]})
    if fi in want: pick.append((t, img.copy()))

# Five frames spread over the stretch, skeletons drawn.
for t, img in pick:
    for r in (r for r in res if r["t"] == round(t, 3)):
        c = COLORS[r["side"]]
        x, y, w, h = r["box"]
        cv2.rectangle(img, (x, y), (x + w, y + h), (128, 128, 128), 1)
        pts = [(int(j[0] * W), int(j[1] * H)) if j[2] >= CONF else None for j in r["kp"]]
        for a, b in BONES:
            if pts[a] and pts[b]: cv2.line(img, pts[a], pts[b], c, 3, cv2.LINE_AA)
        for p in pts:
            if p: cv2.circle(img, p, 4, (255, 255, 255), -1, cv2.LINE_AA)
    cv2.imwrite(os.path.join(out, f"check-{t:06.1f}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 85])
json.dump(res, open(os.path.join(out, f"pose-{t0:g}.json"), "w"))
confs = np.array([j[2] for r in res for j in r["kp"]])
print(f"player-frames {len(res)}, joints seen (conf>={CONF}) {np.mean(confs >= CONF):.0%}, median conf {np.median(confs):.2f}")
for k, (n, s) in speed.items(): print(f"{k}: {n / s:.1f} crops/s ({1000 * s / n:.1f} ms a crop, batches of {len(players)})")
