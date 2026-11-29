"""Run TrackNetV3 (MIT, qaz812345/TrackNetV3) over a video range; lab only.

usage: python3 tracknet-run.py <video> <from_s> <to_s> <out.json>
Needs lab-data/tracknet/repo (the project's code) and lab-data/tracknet/dl/ckpts/TrackNet_best.pt.
ONNX=<model.onnx> uses onnxruntime (CPU) instead of torch, to check an export.
Writes [{t, x, y, p}] with x,y normalised 0..1 for frames where the shuttle is seen.
"""
import sys, os, json, subprocess, time
import numpy as np, torch, cv2
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lab-data/tracknet/repo"))
from model import TrackNet  # noqa: E402

video, t0, t1, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
W, H, FPS, L = 512, 288, int(os.environ.get("FPS", 30)), 8
dev = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
ck = torch.load(os.path.join(HERE, "lab-data/tracknet/dl/ckpts/TrackNet_best.pt"), map_location="cpu", weights_only=True)
net = TrackNet(in_dim=(L + 1) * 3, out_dim=L)
net.load_state_dict(ck["model"]); net.to(dev).eval()
# ONNX=<file.onnx> runs the exported browser model instead (parity check, CPU).
sess = None
if os.environ.get("ONNX"):
    import onnxruntime as ort
    sess = ort.InferenceSession(os.environ["ONNX"], providers=["CPUExecutionProvider"])

def frames(a, b, fps=FPS):
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-ss", str(a), "-i", video, "-t", str(b - a), "-vf", f"scale={W}:{H},fps={fps}", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
    n = W * H * 3
    while True:
        buf = p.stdout.read(n)
        if len(buf) < n: break
        yield np.frombuffer(buf, np.uint8).reshape(H, W, 3)

# Median background from ~2 frames a second.
med = np.median(np.stack(list(frames(t0, t1, fps=0.5))), 0).astype(np.float32)
med = np.moveaxis(med, -1, 0) / 255.0
res, batch, idx, start = [], [], 0, time.time()
def run(batch, first):
    x = np.concatenate([med] + [np.moveaxis(f.astype(np.float32), -1, 0) / 255.0 for f in batch], 0)
    if sess is not None:
        y = sess.run(None, {"frames": x[None].astype(np.float32)})[0][0]
    else:
        with torch.no_grad():
            y = net(torch.from_numpy(x)[None].to(dev))[0].cpu().numpy()
    for k in range(len(batch)):
        hm = y[k]; pm = float(hm.max())
        if pm < 0.5: continue
        m = (hm > 0.5).astype(np.uint8)
        cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        x0, y0, w, h = max((cv2.boundingRect(c) for c in cnts), key=lambda r: r[2] * r[3])
        res.append({"t": round(t0 + (first + k) / FPS, 3), "x": round((x0 + w / 2) / W, 4), "y": round((y0 + h / 2) / H, 4), "p": round(pm, 2)})
for f in frames(t0, t1):
    batch.append(f)
    if len(batch) == L:
        run(batch, idx); idx += L; batch = []
        if idx % 900 == 0: print(f"{idx / FPS:.0f}s ({idx / (time.time() - start):.0f} fps)", file=sys.stderr)
if batch:
    n = len(batch); batch += [batch[-1]] * (L - n); run(batch, idx); res = [r for r in res if r["t"] < t0 + (idx + n) / FPS]
json.dump(res, open(out, "w"))
print("frames", idx + len(batch), "shuttle", len(res), f"{time.time() - start:.0f}s")
