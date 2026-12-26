"""Offline, read-only QA adapter for the ignored p0_local_recognition test.

Raw IPC frames stay in memory. Keep the local manifest and per-window report
outside the repository. No paths or coordinates are needed in the QA document.

For the district action pass a private JSON array. Each item has platform
(Java or Bedrock), bounds (inclusive XYZ corners), and optional subtract boxes.
Run separately per platform. Requires Node.js 24 and workspace dependencies.
The paired observations are from the same immutable window; orderStable checks
the entire public inspection response, not a hidden asset mask. readMs starts
after publishing the initial window and includes tile encoding; inspectMs only
times the first native analysis. Neither measures interactive extraction time.
"""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from math import prod
import os
from pathlib import Path
import re
import struct
import subprocess
import zipfile
import zlib


def prefix(payload):
    return struct.pack("<I", len(payload)) + payload


def frame(meta, parts):
    return prefix(json.dumps(meta, separators=(",", ":")).encode()) + b"".join(parts)


def open_world(path):
    files = []
    if path.is_file():
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist():
                match = re.fullmatch(r"(?:[^/]+/)?db/([^/]+)", item.filename)
                if match and match[1] not in ("LOCK", "LOG", "LOG.old"):
                    if item.file_size > 32 << 20 or sum(len(v) for _,v in files) + item.file_size > 64 << 20:
                        raise ValueError("Use a small isolated Bedrock archive")
                    files.append((match[1], archive.read(item)))
        if not files:
            raise ValueError("No Bedrock database members")
    elif not (path / "region").is_dir():
        raise ValueError("Expected a Java world with a region directory")
    return frame(dict(generation=1, bedrock=bool(files),
                      files=[[name,len(data)] for name,data in files]), (v for _,v in files))


def record(source, x, z):
    path = source / "region" / f"r.{x // 32}.{z // 32}.mca"
    if not path.is_file():
        return None
    with path.open("rb") as f:
        f.seek((x % 32 + z % 32 * 32) * 4)
        word = int.from_bytes(f.read(4), "big")
        if not word:
            return None
        offset, count = divmod(word, 256)
        if offset < 2 or not count or (offset + count) * 4096 > path.stat().st_size:
            raise ValueError("Bad region slot")
        f.seek(offset * 4096)
        header = f.read(4)
        size = int.from_bytes(header, "big")
        if not 1 <= size <= count * 4096 - 4:
            raise ValueError("Bad record length")
        return header + f.read(size)


def window(source, center):
    records, parts = [], []
    if source.is_dir():
        for z in range(center[1]-1, center[1]+2):
            for x in range(center[0]-1, center[0]+2):
                data = record(source,x,z)
                if data:
                    records.append([[x,z],len(data)])
                    parts.append(data)
    return frame(dict(generation=2, token=1, center=center, mesh=False, records=records), parts)


def invoke(exe, opened, view, bounds=(), extra_frames=(), **options):
    env = {k:v for k,v in os.environ.items() if not k.startswith("OWF_LOCAL_")}
    env["OWF_LOCAL_REVIEW"] = json.dumps(bounds)
    env.update({"OWF_LOCAL_" + k.upper(): str(v) for k,v in options.items()})
    result = subprocess.run([str(exe), "--ignored", "--nocapture", "--exact", "review_loaded_window"],
                            input=prefix(opened)+prefix(view)+b"".join(map(prefix,extra_frames)),
                            env=env, capture_output=True, timeout=240)
    if result.returncode:
        raise RuntimeError("Native QA failed; verify the local inputs and test executable")
    for line in result.stdout.decode("utf8").splitlines():
        kind, _, data = line.partition(" ")
        if kind in ("columns","index","surface","review","observation","audit","relation","guide","migration","district","pins"):
            yield kind, json.loads(data)


def centers(source,budget):
    # Java prefilter is a material hint, never a block decoder or verdict.
    pool=[]
    paths=sorted((source/"region").glob("r.*.*.mca"),key=lambda p:(-p.stat().st_size,p.name))
    for path in paths[:40]:
        rx,rz=map(int,path.name.split('.')[1:3])
        with path.open("rb") as f:
            slots=f.read(4096)
            for i in range(1024):
                offset=int.from_bytes(slots[i*4:i*4+3],"big")*4096
                if offset < 8192:
                    continue
                f.seek(offset)
                size=int.from_bytes(f.read(4),"big")
                if not 2 <= size <= slots[i*4+3]*4096-4 or f.read(1)!=b'\x02':
                    continue
                try:
                    raw=zlib.decompressobj().decompress(f.read(size-1),2<<20)
                except zlib.error:
                    continue
                if all(hint in raw for hint in (b'glass',b'_door',b'stairs')):
                    pool.append([rx*32+i%32,rz*32+i//32])
    return [pool[i*len(pool)//budget] for i in range(budget)] if len(pool)>budget else pool


def propose(sample):
    center=sample["center"]
    cols={(cx*16+i%16,cz*16+i//16):(h,ids[i]) for cx,cz,top,ids in sample["tiles"]
          for i,h in enumerate(top) if h!=-2147483648}
    if len(cols)<1200:
        return
    base=sorted(h for h,_ in cols.values())[len(cols)//5]
    cells={p for p,(h,t) in cols.items() if h>=base+4}
    while cells:
        group=[cells.pop()]
        for x,z in group:
            for n in ((x-1,z),(x+1,z),(x,z-1),(x,z+1)):
                if n in cells:
                    cells.remove(n)
                    group.append(n)
        if len(group)<32:
            continue
        l,r=min(x for x,z in group),max(x for x,z in group)
        t,b=min(z for x,z in group),max(z for x,z in group)
        if min(r-l,b-t)<4: continue
        high=max(cols[p][0] for p in group)
        roof=[p for p in group if cols[p][1]>=2]
        if len(roof)<12: continue
        steps=sum(cols[p][1]==3 for p in roof)
        x,z=min(roof,key=lambda p:(-cols[p][0],abs(2*p[0]-l-r)+abs(2*p[1]-t-b),p))
        pad=min(l-16*(center[0]-1),t-16*(center[1]-1),16*(center[0]+2)-1-r,16*(center[1]+2)-1-b)
        margin=0
        for m in range(1,min(3,pad)+1):
            ring=[cols.get((x,z)) for x in range(l-m,r+m+1) for z in range(t-m,b+m+1)
                  if not (l<=x<=r and t<=z<=b)]
            if not all(c and c[0]<base+4 for c in ring):
                break
            margin=m
        yield dict(center=center,seed=[x,cols[x,z][0],z],foot=[l,t,r,b],base=base,high=high,
                   pad=pad,margin=margin,area=len(group),roof=len(roof),steps=steps)


def discover(exe,source,budget):
    opened=open_world(source)
    opts=dict(columns=1)
    if source.is_dir():
        candidates=centers(source,budget)
    else:
        candidates=[[0,0]]
        opts["survey"]=budget
    def read(c):
        found = []
        for kind, data in invoke(exe,opened,window(source,c),**opts):
            if kind=="columns":
                found.extend(propose(data))
        return found
    with ThreadPoolExecutor(max_workers=3) as pool:
        for rows in pool.map(read,candidates):
            yield from rows


def expand(exe,source,rows):
    seeds={tuple(r["center"]) for r in rows}
    nearby=sorted({(x+dx,z+dz) for x,z in seeds for dx in range(-3,4) for dz in range(-3,4)} - seeds,
                  key=lambda c:(min((x-c[0])**2+(z-c[1])**2 for x,z in seeds),c))[:192]
    if nearby:
        for kind,data in invoke(exe,open_world(source),window(source,[0,0]),columns=1,survey=len(nearby),centers=json.dumps(nearby)):
            if kind=="columns":
                yield from propose(data)


def choose(rows, holdout=()):
    """Prefer distinct low contours. Keep boundary stress controls separate."""
    used = []
    shapes = {}
    for group, limit in (("low", 6), ("cut", 2)):
        ranked = sorted(rows, key=lambda r: (-r["margin"], -r["pad"], -r["steps"],
                                             -r["area"], r["seed"], r["center"]))
        picked = 0
        for item in ranked:
            if picked == limit:
                break
            base, high = item["base"], item["high"]
            x, _, z = item["seed"]
            left, top, right, bottom = item["foot"]
            shape = (right-left, bottom-top, high-base, item["area"])
            if group == "low":
                m = item["margin"]
                if not m or high-base > 25 or shapes.get(shape, 0) >= 2:
                    continue
                bounds = [[left-m,base-2,top-m],[right+m,high+3,bottom+m]]
            else:
                if item["pad"] or not 8 <= high-base <= 35 or item["area"] < 200:
                    continue
                cx, cz = item["center"]
                l = max(cx*16-16, min(x-16, cx*16))
                t = max(cz*16-16, min(z-16, cz*16))
                bounds = [[l,base-2,t],[l+31,high+3,t+31]]
            lo, hi = bounds
            if any(lo[0]<=x<=hi[0] and lo[2]<=z<=hi[2] for x,_,z in holdout):
                continue
            if prod(b-a+1 for a,b in zip(lo,hi))>65536:
                continue
            if any(all(a[k]<=hi[k] and lo[k]<=b[k] for k in (0,2)) for a,b in used):
                continue
            used.append(bounds)
            shapes[shape]=shapes.get(shape,0)+1
            picked += 1
            yield dict(group=group,center=item["center"],bounds=bounds,seed=item["seed"],
                       margin=item["margin"] if group=="low" else 0)


def identity(opened, view, bounds):
    h = hashlib.sha256(opened)
    h.update(view)
    h.update(json.dumps(bounds).encode())
    return h.hexdigest()


def freeze(source, rows, manifest, holdout=()):
    repo = Path(__file__).resolve().parents[2]
    if manifest.resolve().is_relative_to(repo) or manifest.resolve().is_relative_to(source.resolve()):
        raise ValueError("Use a new manifest outside both repository and world")
    data = list(choose(rows, holdout))
    if not data:
        raise ValueError("No sample matched. Check discovery executable and source coverage.")
    opened = open_world(source)
    for item in data:
        item["digest"] = identity(opened, window(source,item["center"]), item["bounds"])
    with manifest.open("x",encoding="utf8") as f:
        json.dump(data, f, indent=2)
    print("Frozen windows:",len(data))


def inspect(data,bounds):
    if data.get("rejected"):
        return {"observationRejected":1}
    proc=subprocess.run(["node",str(Path(__file__).with_name("p0-observation.mjs"))],
                        input=json.dumps(dict(data,bounds=bounds)).encode(),capture_output=True,timeout=30)
    if proc.returncode:
        raise RuntimeError("Desktop preflight failed, check Node version and workspace dependencies")
    return dict(json.loads(proc.stdout),observed=1,scanFailed=int(data["scanFailed"]))


def migration(source, exe, manifest):
    """Report classifier and in-memory codec outcomes separately. No asset writes."""
    opened = open_world(source)
    data = json.loads(manifest.read_text(encoding="utf8"))
    modes = ("lossless",) if source.is_dir() else ("lossless", "building", "training")
    for mode in modes:
        totals = Counter()
        for item in data:
            view = window(source, item["center"])
            bounds = item["bounds"]
            if identity(opened, view, bounds) != item["digest"]:
                raise ValueError("Source or scope changed")
            result = dict(invoke(exe, opened, view, [bounds], mode=mode))
            report = result["review"]
            if report["bounds"] != bounds:
                raise ValueError("Native scope mismatch")
            if "migration" in result:
                info = result["migration"]
                totals["windows"] += 1
                totals["restricted"] += info.get("restricted", sum(info.get("blocked", {}).values()))
                totals["kept"] += info["kept"]
                if not source.is_dir():
                    totals["stripped"] += info["stripped"]
                    totals["copyVerified"] += int(info["verified"])
            if "rejected" in report:
                totals["recognitionRejected" if "stage" in report else "unavailable"] += 1
            else:
                totals["eligibleGeometry"] += report["ready"]
                totals["pending"] += report["pending"]
                totals["clipped"] += report["incomplete"]
                totals.update(report["counts"])
        print(json.dumps(dict(mode=mode, frames=len(data), **totals)), flush=True)


def measure(source,exe,manifest,observe,pins=False):
    opened=open_world(source)
    data=json.loads(manifest.read_text(encoding="utf8"))
    prior = []
    for n,item in enumerate(data,1):
        view=window(source,item["center"])
        bounds=item["bounds"]
        if identity(opened,view,bounds)!=item["digest"]:
            raise ValueError(f"Source or scope changed in window {n}")
        options = {"observe":1} if observe else {}
        if pins:
            options["pins"] = 1
        events = list(invoke(exe, opened, view, [bounds], audit=1, relation=1, **options))
        results = dict(events)
        review=results["review"]
        if review["bounds"]!=bounds:
            raise ValueError("Native scope mismatch")
        row=dict(group=item["group"],number=n)
        if review.get("stage") == "recognition":
            row.update(strictAccepted=1, recognitionRejected=1)
        elif "rejected" in review:
            row.update(strictRejected=1)
            if observe:
                row.update(inspect(results["observation"],bounds))
        else:
            row.update(strictAccepted=1,counts=review["counts"],incomplete=review["incomplete"],
                       ready=review["ready"],pending=review["pending"])
            if pins:
                row["pinTrials"] = results["pins"]
            roots = [event for kind,event in events if kind == "audit"]
            shapes = [event for kind,event in events if kind == "relation"]
            if len(roots) != len(shapes):
                raise ValueError("Missing shape comparison")
            for root, shape in zip(roots, shapes):
                absolute = frozenset(map(tuple,shape["members"]))
                relative = frozenset(tuple(axis-base for axis,base in zip(p,shape["origin"]))
                                     for p in absolute)
                root["samePositionsAs"] = [i for i,a,_ in prior if i != n and a == absolute]
                root["sameGeometryAs"] = [i for i,_,r in prior if i != n and r == relative]
                prior.append((n,absolute,relative))
            if roots:
                row["readyRoots"]=roots
        print(json.dumps(row,ensure_ascii=True),flush=True)


def compare(source, exe, local):
    """Replay a desktop seed, its suggested box and optional wider controls."""
    opened = open_world(source)
    trial = json.loads(local.read_text(encoding="utf8"))
    x, top, z = trial["seed"]
    center = [x // 16, z // 16]
    floor = max(top - 4, top // 16 * 16)
    small = [[x - 2, floor, z - 2], [x + 2, top, z + 2]]
    boxes = [small, trial["suggested"], *trial.get("controls", [])]
    if len(boxes) > 16:
        raise ValueError("At most 14 additional boxes")
    for lo, hi in boxes:
        if not all(lo[k] <= trial["seed"][k] <= hi[k] for k in range(3)):
            raise ValueError("Seed must belong to every box")
        if any(abs(p[a] // 16 - c) > 1 for p in (lo, hi) for a, c in zip((0, 2), center)):
            raise ValueError("All boxes must fit the same published 3x3 window")
    number = 0
    audits = []
    for kind, data in invoke(exe, opened, window(source, center), boxes, audit=1, columns=1):
        if kind == "columns":
            source_top = next(h[x % 16 + 16 * (z % 16)] for u, v, h, _ in data["tiles"]
                              if [u, v] == center)
            if source_top != top:
                raise ValueError("Seed height disagrees with the current terrain")
        elif kind == "audit":
            audits.append(data)
        elif kind == "review":
            if data["bounds"] != boxes[number]:
                raise ValueError("Unexpected review order")
            row = {k: data[k] for k in ("counts", "pending", "ready", "incomplete", "doors", "glass")
                   if k in data}
            row.update(number=number+1, rejected="rejected" in data, roots=audits)
            print(json.dumps(row))
            number += 1
            audits = []
    if number != len(boxes):
        raise ValueError("Missing native review")


def guide(source, exe, local):
    """Exercise signed 3D pins on one strict IPC window, changing only the prompts or scope."""
    trial = json.loads(local.read_text(encoding="utf-8-sig"))
    bounds = trial["bounds"]
    center = trial["center"]
    lo, hi = bounds
    if any(abs(p[a] // 16 - c) > 1 for p in bounds for a, c in zip((0, 2), center)):
        raise ValueError("The box must fit the supplied 3x3 chunk window")
    pins = {k: trial[k] for k in ("positive", "negative", "shared")}
    if [len(v) for v in pins.values()] != [2, 1, 1]:
        raise ValueError("This control needs two positives, one negative and one shared pin")
    points = pins["positive"] + pins["negative"] + pins["shared"]
    if any(len(p) != 3 or any(type(x) is not int or not lo[i] <= x <= hi[i]
                             for i, x in enumerate(p)) for p in points):
        raise ValueError("All pins must be integer XYZ positions inside the box")
    a, *rest = points
    u, v, w = [[p[i] - a[i] for i in range(3)] for p in rest]
    determinant = sum(u[i] * (v[(i+1) % 3] * w[(i+2) % 3] - v[(i+2) % 3] * w[(i+1) % 3])
                      for i in range(3))
    if not determinant:
        raise ValueError("The four pins must be noncoplanar")
    if "focus" in trial:
        pins["focus"] = trial["focus"]
    top = max(p[1] for p in pins["positive"])
    if top >= hi[1] or any(p[1] > top for p in points):
        raise ValueError("Cannot clip at the upper positive pin and retain all four pins")
    clipped = [lo, [hi[0], top, hi[2]]]
    opened, view = open_world(source), window(source, center)
    report = {}
    for mode, box in (("full", bounds), ("reversed", bounds),
                      ("clipped", clipped), ("omit_shared", bounds)):
        request = dict(pins, clipped=mode == "clipped", omit_shared=mode == "omit_shared")
        if mode == "reversed":
            request["positive"] = pins["positive"][::-1]
        responses = dict(invoke(exe, opened, view, [box], guide=json.dumps(request)))
        if "guide" not in responses:
            raise RuntimeError(f"No guided result for {mode}; verify strict extraction and build")
        report[mode] = responses["guide"]
    print(json.dumps(report))
    for mode in ("full", "reversed"):
        if "expected" in trial and report[mode]["members"] != trial["expected"]:
            raise ValueError("Unexpected member count")
        if any(report[mode]["diff"][key] for key in ("added", "missing")):
            raise ValueError("Guided membership differs from the source comparison")



def district_request(source, view, part, generation):
    # Preserve the published Java prefix and include only missing chunks
    # from this tile. The native read-only browser checks the prefix again.
    n = struct.unpack_from("<I", view)[0]
    header = json.loads(view[4:4+n])
    center = header["center"]
    chunks = []
    payload = [view[4+n:]]
    a, b = part["bounds"]
    outside = any(abs(p[k]//16-center[j]) > 1 for p in (a, b)
                  for j, k in enumerate((0, 2)))
    if outside and source.is_dir():
        for z in range(a[2]//16, b[2]//16+1):
            for x in range(a[0]//16, b[0]//16+1):
                if abs(x-center[0]) <= 1 and abs(z-center[1]) <= 1:
                    continue
                raw = record(source, x, z)
                if raw is None:
                    raise ValueError("Missing Java chunk in district")
                chunks.append([[x, z], len(raw)])
                payload.append(raw)
    if sum(map(len, payload)) > 16 << 20:
        raise ValueError("District tile exceeds the native 16 MiB input limit")
    if outside:
        header["district"] = chunks
    header["extract"] = dict(part, generation=header["generation"], observe=True)
    header["generation"] = generation
    return frame(header, payload)


def district(source, exe, manifest, mode):
    opened = open_world(source)
    platform = "Java" if source.is_dir() else "Bedrock"
    rows = json.loads(manifest.read_text(encoding="utf-8-sig"))
    matched = 0
    for number, item in enumerate(rows, 1):
        if item["platform"] != platform:
            continue
        matched += 1
        scope = dict(bounds=item["bounds"], subtract=item.get("subtract", []))
        if mode:
            if mode != "lossless" and platform == "Java":
                raise ValueError("Java only supports lossless mode")
            scope.update(mode=mode, geometry=True)
        proc = subprocess.run(["node", str(Path(__file__).with_name("p0-district.mjs"))],
                              input=json.dumps(scope).encode(), capture_output=True, timeout=30)
        if proc.returncode:
            raise ValueError("Desktop district planner failed; check scope and Node.js 24")
        parts = json.loads(proc.stdout)
        if len(parts) < 2:
            raise ValueError("Choose a district larger than one observation tile")
        a, b = scope["bounds"]
        center = [(a[i]+b[i])//32 for i in (0, 2)]
        view = window(source, center)
        extra = [district_request(source, view, part, i+3) for i, part in enumerate(parts)]
        params = json.dumps(dict(bounds=scope["bounds"], tiles=len(parts)))
        result = dict(invoke(exe, opened, view, extra_frames=extra, district=params))
        if "district" not in result:
            raise RuntimeError("No district report; rebuild the ignored native QA executable")
        print(json.dumps(dict(number=number, platform=platform, **result["district"])), flush=True)
    if not matched:
        raise ValueError("No cases for the selected platform")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action",choices=["freeze","measure","compare","guide","migration","district"])
    parser.add_argument("source",type=Path)
    parser.add_argument("exe",type=Path)
    parser.add_argument("manifest",type=Path)
    parser.add_argument("--observe",action="store_true")
    parser.add_argument("--pins", action="store_true",
                        help="Compare 4/8/12/16 suggested pins against each original mask")
    parser.add_argument("--mode", choices=["lossless", "building", "training"],
                        help="District geometry mode; omit for ordinary observation")
    parser.add_argument("--holdout",type=Path,help="Optional JSON array of XYZ seeds to exclude from discovery")
    args=parser.parse_args()
    if args.pins and args.action != "measure":
        parser.error("--pins applies only to measure")
    if args.mode and args.action != "district":
        parser.error("--mode applies only to district")
    if args.action=="district":
        district(args.source, args.exe, args.manifest, args.mode)
    elif args.action=="freeze":
        rows=list(discover(args.exe,args.source,1536 if args.source.is_dir() else 256))
        if args.source.is_file():
            rows+=list(expand(args.exe,args.source,rows))
        holdout=json.loads(args.holdout.read_text(encoding="utf8")) if args.holdout else []
        freeze(args.source,rows,args.manifest,holdout)
    elif args.action=="guide":
        guide(args.source,args.exe,args.manifest)
    elif args.action=="migration":
        migration(args.source,args.exe,args.manifest)
    elif args.action=="compare":
        compare(args.source,args.exe,args.manifest)
    else:
        measure(args.source,args.exe,args.manifest,args.observe,args.pins)


if __name__=="__main__":
    main()
