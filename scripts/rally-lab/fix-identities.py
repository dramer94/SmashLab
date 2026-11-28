"""Swap doubles partners back where the tracker mixed them up, using how they look.

usage: python3 fix-identities.py <video> <session.json> <bodyboxes.json> <out_session.json> [side=t:ok|swap,...]
With anchors (checked by eye: at time t the slots are right, or swapped) the two looks are
learnt from crops within 3 s of those times instead of being guessed by k-means.
Each player is described by colour histograms of the shirt and the legs (shorts vs
leggings, bare arms vs sleeves). Per side, all crops are split into two looks
(k-means); slot 0 keeps the look it had most of the time. Wherever the two slots wear
each other's look for a while (median over ~4 s), their track positions are swapped.
"""
import json, subprocess, sys
import cv2, numpy as np

video, sess_path, box_path, out_path = sys.argv[1:5]
anchors = {}
for a in sys.argv[5:]:
    side, rest = a.split('=')
    anchors[side] = [(float(x.split(':')[0]), x.split(':')[1] == 'swap') for x in rest.split(',')]
S = json.load(open(sess_path)); B = json.load(open(box_path))
W, H = 1280, 720
t0, t1 = S['range']['start'], S['range']['end']
by_t = {}
for b in B['boxes']:
    by_t.setdefault(round(b['t'] * 2) / 2, {})[b['key']] = b

# Decode at 2 fps (times t0, t0+0.5, ...).
proc = subprocess.Popen(['ffmpeg', '-loglevel', 'quiet', '-ss', str(t0), '-t', str(t1 - t0), '-i', video, '-vf', f'fps=2,scale={W}:{H}', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'], stdout=subprocess.PIPE)
def feat(img, b):
    x, y, w, h = b['x'], b['y'], b['w'], b['h']
    x0, y0, x1, y1 = max(0, x), max(0, y), min(W, x + w), min(H, y + h)
    if x1 - x0 < 8 or y1 - y0 < 30: return None
    crop = img[y0:y1, x0:x1]
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    hh = crop.shape[0]
    parts = [hsv[int(hh * .18):int(hh * .5)], hsv[int(hh * .5):int(hh * .9)]]
    v = []
    for p in parts:
        hist = cv2.calcHist([p], [0, 1, 2], None, [6, 3, 3], [0, 180, 0, 256, 0, 256]).flatten()
        v.append(hist / (hist.sum() + 1e-6))
    return np.concatenate(v)

samples = {}  # (side) -> list of (t, slot, feature)
k = 0
while True:
    raw = proc.stdout.read(W * H * 3)
    if len(raw) < W * H * 3: break
    t = round((t0 + k * 0.5) * 2) / 2; k += 1
    img = np.frombuffer(raw, np.uint8).reshape(H, W, 3)
    for key, b in by_t.get(t, {}).items():
        f = feat(img, b)
        if f is not None: samples.setdefault(key[:-1], []).append((t, int(key[-1]), f))

report = {}
for side, rows in samples.items():
    X = np.float32([r[2] for r in rows])
    if len(X) < 40: continue
    if side in anchors:
        # Look A = the player slot 0 should be (names.json), look B = the partner.
        A, Bk = [], []
        for (t, s, f) in rows:
            for at, sw in anchors[side]:
                if abs(t - at) <= 3:
                    ((Bk if s == 0 else A) if sw else (A if s == 0 else Bk)).append(f)
        cent = np.float32([np.mean(A, 0), np.mean(Bk, 0)])
        dist = lambda f, c: float(np.sum((f - c) ** 2 / (f + c + 1e-6)))
        lab = np.array([0 if dist(f, cent[0]) < dist(f, cent[1]) else 1 for f in X])
        look0 = 0
    else:
        _, lab, cent = cv2.kmeans(X, 2, None, (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 100, 1e-4), 8, cv2.KMEANS_PP_CENTERS)
        lab = lab.flatten()
    slots = np.array([r[1] for r in rows])
    if side not in anchors:
        a0 = np.mean(lab[slots == 0] == 0) if (slots == 0).any() else .5
        look0 = 0 if a0 >= .5 else 1
    sep = float(np.linalg.norm(cent[0] - cent[1]))
    agree = float(np.mean((lab == look0) == (slots == 0)))
    # Per time: +1 if slots look right, -1 if swapped.
    vote = {}
    for (t, s, _), l in zip(rows, lab):
        right = (l == look0) == (s == 0)
        vote.setdefault(t, []).append(1 if right else -1)
    ts = sorted(vote)
    sig = np.array([np.mean(vote[t]) for t in ts])
    smooth = np.array([np.median(sig[max(0, i - 4):i + 5]) for i in range(len(sig))])
    swapped = [t for t, v in zip(ts, smooth) if v < 0]
    # Turn swapped sample times into stretches.
    spans = []
    for t in swapped:
        if spans and t - spans[-1][1] <= 1.0: spans[-1][1] = t
        else: spans.append([t, t])
    spans = [(a - 0.25, b + 0.25) for a, b in spans if b - a >= 1.5]
    report[side] = {'agree_before': round(agree, 2), 'separation': round(sep, 3), 'swapped_s': round(sum(b - a for a, b in spans), 1), 'spans': [(round(a, 1), round(b, 1)) for a, b in spans]}
    if sep < 0.15: report[side]['note'] = 'looks too similar; not changed'; continue
    for f in S['track']:
        if any(a <= f['t'] <= b for a, b in spans):
            f[side] = [f[side][1], f[side][0]]

json.dump(S, open(out_path, 'w'))
print(json.dumps(report))
