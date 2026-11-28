"""Check sheet: crops of a side's two slots every N seconds (columns = time), to verify identities by eye.
usage: python3 id-sheet.py <video> <bodyboxes.json> <side> <out.png> [every_s=10]"""
import json, subprocess, sys
import cv2, numpy as np
video, bp, side, out = sys.argv[1:5]; every = float(sys.argv[5]) if len(sys.argv) > 5 else 10
B = json.load(open(bp)); W, H = 1280, 720
by = {}
for b in B['boxes']: by.setdefault(round(b['t'] * 2) / 2, {})[b['key']] = b
t0, t1 = B['range']['start'], B['range']['end']
cols = []
t = t0 + 2
while t < t1:
    near = [tt for tt in by if abs(tt - t) <= 2 and f'{side}0' in by[tt] and f'{side}1' in by[tt]]
    if near:
        tt = min(near, key=lambda x: abs(x - t))
        raw = subprocess.check_output(['ffmpeg', '-loglevel', 'quiet', '-ss', str(tt), '-i', video, '-frames:v', '1', '-vf', f'scale={W}:{H}', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'])
        img = np.frombuffer(raw, np.uint8).reshape(H, W, 3)
        tiles = []
        for s in (0, 1):
            b = by[tt][f'{side}{s}']
            x0, y0 = max(0, b['x']), max(0, b['y']); x1, y1 = min(W, b['x'] + b['w']), min(H, b['y'] + b['h'])
            c = img[y0:y1, x0:x1] if x1 > x0 and y1 > y0 else np.zeros((10, 10, 3), np.uint8)
            tiles.append(cv2.resize(c, (60, 130)))
        col = np.vstack([np.full((16, 60, 3), 30, np.uint8)] + tiles)
        cv2.putText(col, str(int(tt)), (2, 12), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (255, 255, 255), 1)
        cols.append(col)
    t += every
rows = [np.hstack(cols[i:i + 15]) for i in range(0, len(cols), 15)]
wmax = max(r.shape[1] for r in rows)
rows = [np.hstack([r, np.zeros((r.shape[0], wmax - r.shape[1], 3), np.uint8)]) for r in rows]
cv2.imwrite(out, np.vstack([np.vstack([r, np.full((6, wmax, 3), 80, np.uint8)]) for r in rows]))
print(out, len(cols), 'columns; top tile = slot 0, bottom = slot 1')
