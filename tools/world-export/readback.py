"""Generate and reopen local-only W08/W09 export fixtures. No existing world input."""

import argparse
import gzip
import hashlib
import io
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import tempfile
import zipfile
import zlib

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
VERSIONS = (1139, 1241, 1343, 1519, 1631, 1976, 2230, 2566, 2586, 2724,
            2730, 2860, 3120, 3465, 3955, 4189)


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def unpack(source, destination):
    destination.mkdir()
    with zipfile.ZipFile(source) as archive:
        require(sum(row.file_size for row in archive.infolist()) < 4_000_000, "unexpected fixture size")
        for row in archive.infolist():
            name = row.filename
            path = PurePosixPath(name)
            require("\\" not in name and ":" not in name and not path.is_absolute()
                    and ".." not in path.parts, "invalid generated archive path")
            if row.is_dir():
                continue
            target = destination.joinpath(*path.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as output:
                output.write(archive.read(row))


def files_under(root):
    return {p.relative_to(root): hashlib.sha256(p.read_bytes()).digest()
            for p in root.rglob("*") if p.is_file()}


def nbt_cross_check(cases):
    # Optional second path, independent of the JAR. Never install anything.
    import nbtlib
    for version in VERSIONS:
        root = cases / f"java-{version}" / "output"
        level = nbtlib.load(root / "level.dat")
        require(int(level["Data"]["DataVersion"]) == version, "level metadata")
        raw = (root / "region/r.-1.0.mca").read_bytes()
        pos = int.from_bytes(raw[124:127], "big") * 4096
        size = int.from_bytes(raw[pos:pos + 4], "big")
        payload = raw[pos + 5:pos + 4 + size]
        plain = {1: gzip.decompress, 2: zlib.decompress, 3: bytes}[raw[pos + 4]](payload)
        document = nbtlib.File.parse(io.BytesIO(plain))
        require(int(document["DataVersion"]) == version, "chunk version")
        body = document.get("Level", document)
        require(int(body["xPos"]) == -1 and int(body["zPos"]) == 0, "chunk coordinates")
        old = version < 2860
        section = body["Sections" if old else "sections"][0]
        require(int(section["Y"]) == 4, "section height")
        chest = body["TileEntities" if old else "block_entities"][0]
        require(str(chest["CustomName"]) == "stock fixture", "chest data")
        if version <= 1343:
            require(int(section["Blocks"][12]) == 41 and int(section["Data"][6]) & 255 == 240,
                    "gold ID or adjacent data nibble")
        else:
            storage = section if old else section["block_states"]
            palette = storage["Palette" if old else "palette"]
            words = storage["BlockStates" if old else "data"]
            # The fixture deliberately grows from four bits to five bits.
            require(len(palette) == 17, "palette growth")
            if version <= 2230:
                code = (int(words[0]) >> 60 & 15) | ((int(words[1]) & 1) << 4)
            else:
                code = int(words[1]) & 31
            require(str(palette[code]["Name"]) == "minecraft:gold_block", "word-boundary state")
    print(f"nbtlib {nbtlib.__version__}: verified {len(VERSIONS)} level/chunk pairs", flush=True)


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chunker", default=os.environ.get("OWF_CHUNKER_JAR"),
                        help="Path to your existing trusted Chunker CLI jar")
    parser.add_argument("--java", default="java")
    parser.add_argument("--javac", default="javac")
    parser.add_argument("--nbtlib", action="store_true", help="Also use an already installed nbtlib")
    args = parser.parse_args()
    if not args.chunker:
        parser.error("provide --chunker or OWF_CHUNKER_JAR")
    jar = Path(args.chunker).resolve(strict=True)
    with zipfile.ZipFile(jar) as package:
        manifest = package.read("META-INF/MANIFEST.MF").decode()
        require("com.hivemc.chunker.cli.CLI" in manifest, "expected the Chunker CLI distribution")
        print(", ".join(line for line in manifest.splitlines()
                        if line.startswith(("Chunker-Version:", "Git-Version:"))), flush=True)
    print("Local tool SHA-256", hashlib.sha256(jar.read_bytes()).hexdigest(), flush=True)
    with tempfile.TemporaryDirectory(prefix="owf-world-readback-") as folder:
        root = Path(folder).resolve()
        source = HERE / "ChunkerReadback.java"
        subprocess.run([args.javac, "-encoding", "UTF-8", "-proc:none", "-cp", str(jar),
                        "-d", str(root), str(source)], cwd=root, check=True, timeout=60)
        subprocess.run(["cargo", "test", "--offline", "--locked", "-p", "owf-session",
                        "--test", "world_export", "external::external_world_copies",
                        "--", "--ignored", "--exact"], cwd=REPO, check=True,
                       env=dict(os.environ, OWF_EXPORT_QA_ROOT=str(root)))
        cases = root / "synthetic"
        original = files_under(cases)
        (root / ".generated-owf-fixtures").touch(exist_ok=False)
        (root / "versions.txt").write_text("\n".join(map(str, VERSIONS)), encoding="ascii")
        # The third-party database engine can rotate logs on OPEN. Neither
        # the sources nor the original exports are ever opened as a database.
        shutil.copytree(cases / "bedrock/input", root / "before")
        unpack(cases / "bedrock/output.mcworld", root / "after")
        before = files_under(root / "before")
        after = files_under(root / "after")
        require(before.keys() == after.keys(), "archive file list changed")
        changes = [key.as_posix() for key in before if before[key] != after[key]]
        require(changes == ["db/000005.log"], f"unexpected changed archive entries: {changes}")
        for name in changes:
            require((root / "after" / name).read_bytes().startswith((root / "before" / name).read_bytes()),
                    "original log bytes changed")
        subprocess.run([args.java, "-XX:ActiveProcessorCount=2", "-Xmx256m",
                        "-cp", os.pathsep.join([str(root), str(jar)]), "ChunkerReadback"],
                       cwd=root, check=True, timeout=90)
        if args.nbtlib:
            nbt_cross_check(cases)
        require(files_under(cases) == original, "verification changed an original fixture or export")
        print("Fixture and output hashes unchanged. Offline reader checks passed. Game re-entry was not tested.")


if __name__ == "__main__":
    run()
