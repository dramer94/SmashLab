"""Swap a doubles pair's labels in the stretches (between close encounters) that contain given times.
usage: python3 swap-at.py <session.json> <out.json> far=74,92,175 [near=...] [null:far0=80,...]
null:<side><slot>=times blanks that slot in the stretches holding those times (the tracker
followed the partner with both labels; better no label than a wrong one).
Times are checked by eye on an id-sheet.py sheet. A stretch runs from one moment the two
partners came within 1.3 m (or one was lost) to the next: the tracker can't swap in between.
"""
import json, sys
S = json.load(open(sys.argv[1]))
t0, t1 = S['range']['start'], S['range']['end']
def stretches(side):
    cuts, prev = [t0], None
    for f in S['track']:
        p, q = f[side][0], f[side][1]
        close = (p is None or q is None) or ((p['x'] - q['x']) ** 2 + (p['y'] - q['y']) ** 2) ** 0.5 < 1.3
        if close and not prev: cuts.append(f['t'])
        prev = close
    cuts.append(t1 + 1)
    return list(zip(cuts[:-1], cuts[1:]))
for arg in sys.argv[3:]:
    if arg.startswith('null:'):
        key, ts = arg[5:].split('=')
        side, slot = key[:-1], int(key[-1])
        spans = {s for s in stretches(side) for t in map(float, ts.split(',')) if s[0] <= t < s[1]}
        for f in S['track']:
            if any(a <= f['t'] < b for a, b in spans): f[side][slot] = None
        print(key, 'blanked', sorted((round(a, 1), round(b, 1)) for a, b in spans), file=sys.stderr)
        continue
    side, ts = arg.split('=')
    ts = [float(x) for x in ts.split(',') if x]
    spans = {s for s in stretches(side) for t in ts if s[0] <= t < s[1]}
    for f in S['track']:
        if any(a <= f['t'] < b for a, b in spans): f[side] = [f[side][1], f[side][0]]
    print(side, 'swapped', sorted((round(a, 1), round(b, 1)) for a, b in spans), file=sys.stderr)
json.dump(S, open(sys.argv[2], 'w'))
