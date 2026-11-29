"""Export TrackNetV3 (MIT, qaz812345/TrackNetV3) to ONNX for the browser; lab only.

usage: python3 tracknet-export.py <out_dir>
Writes tracknet-fp32.onnx, tracknet-w16.onnx (fp16 weights stored, Cast to fp32,
so it computes in fp32 everywhere: WASM and any WebGPU) and tracknet-fp16.onnx
(fp16 compute, fp32 input/output; needs WebGPU shader-f16).
Input 1x27x288x512 float32 (median background RGB then 8 frames RGB, /255),
output 1x8x288x512 sigmoid heatmaps. Needs: pip3 install --user onnx onnxconverter-common
"""
import sys, os
import numpy as np, torch, onnx
from onnx import numpy_helper, helper, TensorProto  # noqa: F401
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lab-data/tracknet/repo"))
from model import TrackNet  # noqa: E402

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
ck = torch.load(os.path.join(HERE, "lab-data/tracknet/dl/ckpts/TrackNet_best.pt"), map_location="cpu", weights_only=True)
net = TrackNet(in_dim=27, out_dim=8)
net.load_state_dict(ck["model"]); net.eval()
f32 = os.path.join(out, "tracknet-fp32.onnx")
# Eval-mode export folds each BatchNorm into its Conv.
torch.onnx.export(net, torch.zeros(1, 27, 288, 512), f32, opset_version=17, input_names=["frames"],
                  output_names=["heatmaps"], do_constant_folding=True)

# onnxruntime-web's WebGPU Conv gives wrong results for some input channel
# counts (27, 9, 6 tested wrong; 28, 32, 3, 8 right; ORT web 1.31). Pad the
# 27 input channels to 28 with zeros (and the first Conv's weights to match).
m = onnx.load(f32)
g = m.graph
first = next(n for n in g.node if n.op_type == "Conv" and n.input[0] == "frames")
w = next(i for i in g.initializer if i.name == first.input[1])
wa = numpy_helper.to_array(w)
w.CopyFrom(numpy_helper.from_array(np.concatenate([wa, np.zeros_like(wa[:, :1])], 1), w.name))
g.initializer.append(numpy_helper.from_array(np.array([0, 0, 0, 0, 0, 1, 0, 0], np.int64), "pad28"))
g.node.insert(0, helper.make_node("Pad", ["frames", "pad28"], ["frames28"], mode="constant", name="pad28"))
first.input[0] = "frames28"
onnx.checker.check_model(m)
onnx.save(m, f32)

# fp16 weights + Cast: half the download, same fp32 maths at run time.
m = onnx.load(f32)
g = m.graph
casts = []
for init in g.initializer:
    if init.data_type != TensorProto.FLOAT or len(init.dims) == 0: continue
    a = numpy_helper.to_array(init)
    if a.size < 16: continue
    name = init.name
    h = numpy_helper.from_array(a.astype(np.float16), name + "_f16")
    init.CopyFrom(h)
    casts.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT, name=name + "_cast"))
for n in reversed(casts): g.node.insert(0, n)
onnx.checker.check_model(m)
onnx.save(m, os.path.join(out, "tracknet-w16.onnx"))

from onnxconverter_common import float16  # noqa: E402
m16 = float16.convert_float_to_float16(onnx.load(f32), keep_io_types=True)
onnx.save(m16, os.path.join(out, "tracknet-fp16.onnx"))
for f in sorted(os.listdir(out)):
    print(f, f"{os.path.getsize(os.path.join(out, f)) / 1e6:.1f} MB")
