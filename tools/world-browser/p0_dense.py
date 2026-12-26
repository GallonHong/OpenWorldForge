"""Repeatable Java street sampling. Never select by recognition outcomes.

Run with -B. Pass a root directory for private manifests outside both
repository and input, plus a local control manifest of excluded scopes.
The latter is a JSON array of objects with inclusive XYZ bounds. The outputs
are inputs for p0_scope.py measure. The compact control is deliberately
separate from the six dense strata. Avoid pooling repeated geometries or
using these targeted windows as a population estimate.
"""
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from pathlib import Path
import argparse
import json

import p0_scope as qa


def dense(sample):
    if len(sample["tiles"]) != 9:
        return None
    center = sample["center"]
    hx, hz = [16 * n + 8 for n in center]
    cols = {(cx*16+i%16, cz*16+i//16): (h, ids[i])
            for cx, cz, top, ids in sample["tiles"]
            for i, h in enumerate(top) if h != -2147483648}
    if len(cols) != 2304:
        return None
    heights = sorted(h for h, _ in cols.values())
    bottom = heights[len(heights)//10]
    base, count = Counter(h for h in heights if bottom <= h <= bottom + 6).most_common(1)[0]
    if count < 100 or base > 50:
        return None
    high = {p for p, (h, _) in cols.items() if h >= base + 4}
    regions = []
    while high:
        queue = [high.pop()]
        for x, z in queue:
            for n in ((x-1, z), (x+1, z), (x, z-1), (x, z+1)):
                if n in high:
                    high.remove(n)
                    queue.append(n)
        if len(queue) < 64:
            continue
        xs, zs = zip(*queue)
        footprint = [min(xs), min(zs), max(xs), max(zs)]
        material = sum(cols[p][1] >= 2 for p in queue)
        if min(max(xs)-min(xs), max(zs)-min(zs)) < 5 or material < 12:
            continue
        bands = Counter(cols[p][0] for p in queue)
        modes = [h for h, freq in bands.items() if freq >= 24]
        regions.append(dict(foot=footprint, n=len(queue), materials=material,
                            top=max(bands), tiers=len(modes), src=queue,
                            rise=max(modes, default=0)-min(modes, default=0)))
    regions.sort(key=lambda r: (-r["n"], r["foot"]))
    score = sum(r["materials"] for r in regions)
    if score < 140 or sum(r["n"] for r in regions)/2304 < .23:
        return None
    top = regions[0]
    a, b, c, e = top["foot"]
    close = 0
    for r in regions[1:]:
        u, v, s, t = r["foot"]
        close += int(max(0, u-c, a-s, v-e, b-t) <= 8)
    if close:
        group = "adjacent"
    elif top["n"] >= 600 and top["tiers"] >= 3 and top["rise"] >= 4:
        group = "joined"
    else:
        return None
    peak = max(r["top"] for r in regions)
    # Preserve roof and base margins when possible. Intentionally clipped
    # towers are a separate stress stratum, not complete low-rise examples.
    if peak-base <= 23:
        width, top_y, tier = 48, peak+2, "low"
    elif peak-base <= 35:
        width, top_y, tier = 40, peak+2, "mid"
    else:
        width, top_y, tier = 40, base+37, "tall"
    lo = [hx-width//2, base-2, hz-width//2]
    hi = [lo[0]+width-1, top_y, lo[2]+width-1]
    coverage = [sum(lo[0] <= x <= hi[0] and lo[2] <= z <= hi[2]
                    for x, z in r["src"]) for r in regions]
    if group == "adjacent" and sum(v >= 48 for v in coverage) < 2:
        return None
    return dict(group=group+"-"+tier, bounds=[lo, hi], center=center, base=base,
                high=peak, coverage=coverage, score=score, major=top["n"],
                heightBands=top["tiers"], rise=top["rise"],
                ratio=round(sum(coverage)/width/width, 3), close=close)


def overlaps(box, used):
    return any(all(lo[k] <= box[1][k] and box[0][k] <= hi[k] for k in (0, 2))
               for lo, hi in used)


def pick(pool, used):
    picked, seen = [], set()
    for tier in ("low", "mid", "tall"):
        for style in ("adjacent", "joined"):
            group = style + "-" + tier
            ordered = sorted((r for r, _ in pool if r["group"] == group),
                             key=lambda r: (-r["close"], -r["heightBands"],
                                            -r["score"], -r["ratio"], r["center"]))
            regions = set()
            count = 0
            for diversify in (True, False):
                for r in ordered:
                    if count == 4:
                        break
                    region = tuple(v//32 for v in r["center"])
                    shape = (r["high"]-r["base"], r["major"], r["score"])
                    if diversify and region in regions:
                        continue
                    if overlaps(r["bounds"], used) or shape in seen:
                        continue
                    used.append(r["bounds"])
                    picked.append(r)
                    seen.add(shape)
                    regions.add(region)
                    count += 1
    return picked


def compact(pool, used):
    pairs = []
    for item, rings in pool:
        if item["group"].endswith("tall") or overlaps(item["bounds"], used):
            continue
        for r in rings:
            a, b, c, e = r["foot"]
            if r["margin"] < 1 or min(c-a+1, e-b+1) < 7 or r["area"] < 100:
                continue
            if not 5 <= r["high"]-r["base"] <= 34:
                continue
            for alt in rings:
                if alt is r or alt["margin"] < 1 or alt["area"] < 80:
                    continue
                x, z, y, t = alt["foot"]
                if max(0, x-c, a-y, z-e, b-t) > 6:
                    continue
                pad = min(2, r["margin"], alt["margin"])
                top = max(r["high"], alt["high"])
                bounds = [[min(a,x)-pad, r["base"]-2, min(b,z)-pad],
                          [max(c,y)+pad, top+2, max(e,t)+pad]]
                if qa.prod(v-u+1 for u, v in zip(*bounds)) > 65536 or overlaps(bounds, used):
                    continue
                pairs.append(dict(center=item["center"], bounds=bounds, group="near-pair",
                                  area=r["area"]+alt["area"], margin=pad,
                                  roof=r["roof"]+alt["roof"], high=top-r["base"]))
    pairs.sort(key=lambda r: (-r["margin"], -r["area"], -r["roof"], r["center"]))
    if pairs:
        return [pairs[0]]
    return []


def freeze(source, exe, output, controls):
    repo = Path(__file__).resolve().parents[2]
    if output.resolve().is_relative_to(repo) or output.resolve().is_relative_to(source.resolve()):
        raise ValueError("Keep the private manifests outside the repository and input")
    used = [row["bounds"] for row in json.loads(controls.read_text(encoding="utf-8-sig"))]
    opened = qa.open_world(source)

    def probe(center):
        view = qa.window(source, center)
        columns = dict(qa.invoke(exe, opened, view, columns=1))["columns"]
        r = dense(columns)
        return (r, list(qa.propose(columns))) if r else None

    centers = qa.centers(source, 768)
    with ThreadPoolExecutor(max_workers=2) as workers:
        pool = list(filter(None, workers.map(probe, centers)))
    batch = pick(pool, used)
    pairs = compact(pool, used)
    print("Surface windows:", len(centers), "eligible:", len(pool))
    output.mkdir(exist_ok=True, parents=True)
    for name, rows in [("dense", batch), ("compact", pairs)]:
        for r in rows:
            r["digest"] = qa.identity(opened, qa.window(source, r["center"]), r["bounds"])
        with (output/(name+".json")).open("x", encoding="utf8") as f:
            json.dump(rows, f, indent=2)
        print(name, len(rows), dict(Counter(r["group"] for r in rows)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source", "exe", "output", "controls"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    freeze(args.source, args.exe, args.output, args.controls)
