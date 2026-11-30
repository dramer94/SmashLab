"""Make public/models/rtmpose-s.onnx from OpenMMLab's official RTMPose ONNX export; lab only.

usage: python3 pose-export.py <end2end.onnx> <out.onnx>

Source (Apache-2.0, open-mmlab/mmpose, projects/rtmpose):
  https://download.openmmlab.com/mmpose/v1/projects/rtmposev1/onnx_sdk/rtmpose-s_simcc-body7_pt-body7_420e-256x192-acd4a1ef_20230504.zip
  unzip; the model is 20230831/rtmpose_onnx/<name>/end2end.onnx (fp32, 21.9 MB).
Input 1x3x256x192 RGB (mean 123.675/116.28/103.53, std 58.395/57.12/57.375),
outputs simcc_x (1x17x384) and simcc_y (1x17x512): argmax / 2 = pixel in the crop.

Like tracknet-export.py: weights are stored as fp16 with a Cast back to fp32, so
the download halves and the maths stays fp32 everywhere (WASM and any WebGPU).
"""
import sys
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

src, out = sys.argv[1], sys.argv[2]
m = onnx.load(src)
g = m.graph
casts = []
for init in g.initializer:
    if init.data_type != TensorProto.FLOAT or len(init.dims) == 0:
        continue
    a = numpy_helper.to_array(init)
    if a.size < 16:
        continue
    name = init.name
    init.CopyFrom(numpy_helper.from_array(a.astype(np.float16), name + "_f16"))
    casts.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT, name=name + "_cast"))
for n in reversed(casts):
    g.node.insert(0, n)
onnx.checker.check_model(m)
onnx.save(m, out)

# Parity check against the fp32 original on a random crop.
import onnxruntime as ort  # noqa: E402
x = np.random.default_rng(0).normal(size=(1, 3, 256, 192)).astype(np.float32)
a = ort.InferenceSession(src, providers=["CPUExecutionProvider"]).run(None, {"input": x})
b = ort.InferenceSession(out, providers=["CPUExecutionProvider"]).run(None, {"input": x})
same = [(np.argmax(p, -1) == np.argmax(q, -1)).mean() for p, q in zip(a, b)]
print("argmax agreement x/y:", [round(float(s), 3) for s in same], "max diff:", max(float(np.abs(p - q).max()) for p, q in zip(a, b)))
