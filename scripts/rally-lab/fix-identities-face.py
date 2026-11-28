"""Swap doubles partners back where the tracker mixed them up, using their faces.

usage: python3 fix-identities-face.py <video> <session.json> <bodyboxes.json> <out.json> side=NAME0,NAME1 [side=...]
NAME0 is who slot 0 should be (names.json), NAME1 the partner; both need a VACA photo
(lab-data/vaca-feats.npy from `faces.py vaca`). Faces are found at 2 fps in the head area
of each tracked player on the full-resolution video. In 5 s windows the faces vote whether
the slots are right or swapped; a window is changed only on a clear majority.
"""
import json, os, subprocess, sys
import cv2, numpy as np

video, sp, bp, out = sys.argv[1:5]
pairs = {a.split('=')[0]: a.split('=')[1].split(',') for a in sys.argv[5:] if not a.startswith('ok:')}
# ok:far=115-122,182-204 : stretches checked by eye where the slots are right. Faces from there
# become the references (same camera and light), instead of the VACA photos.
okspans = {}
for a in sys.argv[5:]:
    if a.startswith('ok:'):
        side, rest = a[3:].split('=')
        okspans[side] = [tuple(map(float, x.split('-'))) for x in rest.split(',')]
S = json.load(open(sp)); B = json.load(open(bp))
data = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lab-data')
vaca = np.load(os.path.join(data, 'vaca-feats.npy'), allow_pickle=True).item()
det = cv2.FaceDetectorYN.create(os.path.join(data, 'models/face_detection_yunet_2023mar.onnx'), '', (320, 320), 0.7, 0.3, 50)
rec = cv2.FaceRecognizerSF.create(os.path.join(data, 'models/face_recognition_sface_2021dec.onnx'), '')
unit = lambda v: v / np.linalg.norm(v)
ref = {side: [unit(vaca[n]) for n in names] for side, names in pairs.items()}

W, H = 1920, 1080; k = 1.5  # body boxes are in 1280x720
t0, t1 = B['range']['start'], B['range']['end']
by = {}
for b in B['boxes']: by.setdefault(round(b['t'] * 2) / 2, {})[b['key']] = b
proc = subprocess.Popen(['ffmpeg', '-loglevel', 'quiet', '-ss', str(t0), '-t', str(t1 - t0), '-i', video, '-vf', f'fps=2,scale={W}:{H}', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'], stdout=subprocess.PIPE)
votes = {side: {} for side in pairs}
faces_seen = {}   # side -> window -> list of +1 (right) / -1 (swapped)
n = 0
while True:
    raw = proc.stdout.read(W * H * 3)
    if len(raw) < W * H * 3: break
    t = round((t0 + n * 0.5) * 2) / 2; n += 1
    img = np.frombuffer(raw, np.uint8).reshape(H, W, 3)
    for side in pairs:
        for slot in (0, 1):
            b = by.get(t, {}).get(f'{side}{slot}')
            if not b: continue
            # Head area: top 35% of the body box, widened.
            x0 = int(max(0, (b['x'] - b['w'] * 0.4) * k)); x1 = int(min(W, (b['x'] + b['w'] * 1.4) * k))
            y0 = int(max(0, (b['y'] - b['h'] * 0.1) * k)); y1 = int(min(H, (b['y'] + b['h'] * 0.35) * k))
            if x1 - x0 < 24 or y1 - y0 < 24: continue
            crop = np.ascontiguousarray(img[y0:y1, x0:x1])
            det.setInputSize((crop.shape[1], crop.shape[0]))
            _, faces = det.detect(crop)
            if faces is None: continue
            f = max(faces, key=lambda r: r[2] * r[3])
            if f[2] < 14: continue
            v = unit(rec.feature(rec.alignCrop(crop, f)).flatten())
            faces_seen.setdefault(side, []).append((t, slot, v))

for side, rows in faces_seen.items():
    refs = ref[side]
    if side in okspans:
        inside = lambda t: any(a <= t <= b for a, b in okspans[side])
        A = [v for t, s, v in rows if s == 0 and inside(t)]
        Bv = [v for t, s, v in rows if s == 1 and inside(t)]
        if len(A) >= 3 and len(Bv) >= 3:
            refs = [unit(np.mean(A, 0)), unit(np.mean(Bv, 0))]
            print(f'{side}: references from {len(A)} + {len(Bv)} checked faces', file=sys.stderr)
    for t, slot, v in rows:
        sa, sb = float(v @ refs[0]), float(v @ refs[1])
        if abs(sa - sb) < 0.04: continue   # can't tell
        right = (sa > sb) == (slot == 0)
        votes[side].setdefault(t, []).append(1 if right else -1)

# The tracker can only mix partners up where they come close or one is lost, so split the
# timeline there; between two such moments the pairing stays the same and faces vote as one.
def stretches(side):
    cuts, prev = [t0], None
    for f in S['track']:
        p, q = f[side][0], f[side][1]
        close = (p is None or q is None) or ((p['x'] - q['x']) ** 2 + (p['y'] - q['y']) ** 2) ** 0.5 < 1.3
        if close and not prev: cuts.append(f['t'])
        prev = close
    cuts.append(t1 + 1)
    return list(zip(cuts[:-1], cuts[1:]))

report = {}
for side, win in votes.items():
    spans, decided = [], 0
    for a, b in stretches(side):
        vs = [x for t, xs in win.items() if a <= t < b for x in xs]
        if len(vs) >= 2 and np.mean(vs) <= -0.2: spans.append((a, b))
        if len(vs) >= 2: decided += 1
        if os.environ.get('DEBUG') == side: print(f'{a:7.1f}-{b:7.1f} votes {vs}', file=sys.stderr)
    for f in S['track']:
        if any(a <= f['t'] < b for a, b in spans): f[side] = [f[side][1], f[side][0]]
    allv = [x for vs in win.values() for x in vs]
    report[side] = {'faces': len(allv), 'right_before': round(float(np.mean(np.array(allv) > 0)), 2) if allv else None,
                    'stretches': len(stretches(side)), 'decided': decided, 'swapped_s': round(sum(b - a for a, b in spans), 1)}
json.dump(S, open(out, 'w'))
print(json.dumps(report))
