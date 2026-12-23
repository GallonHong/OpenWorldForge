# Third-Party Notices for `tools/arnis/`

`tools/arnis/` is an independent Node 24 wrapper and verifier written for OpenWorldForge (MIT).
It does **not** vendor Arnis source code, 3D models, game textures, or generated worlds.

## Referenced Upstream Projects (External CLI / Reference Only)

- **louis-e/arnis**
  - Pinned commit: `00ca325cf42482c992eb1d1af2af701b695987d3` (v3.6.0)
  - License: Apache License 2.0 (see upstream `LICENSE` and `NOTICE`)
  - Official repository: https://github.com/louis-e/arnis
  - Usage: Invoked as an external CLI binary (built outside this repository). Keep upstream `NOTICE` intact if redistributing any Arnis binary or derived output.
- **ysimonx/3dmr-landmarks**
  - Pinned commit: `3ac553079f0c3dfa5572566e074b687f7ef81c4e` (`world/tbr_modele.py`)
  - Usage: Read-only reference for Tower Bridge orientation (`22.65°`), elevation ranges, and material categories. No scripts or models are copied into OpenWorldForge.

## Map & Landmark Data Attributions

- **OpenStreetMap**: Real-world map data is © OpenStreetMap contributors under the Open Database License (ODbL). Offline fixtures under `tools/arnis/sample.mjs` are synthetic minimal geometry created for automated testing.
- **3D Model Repository (3DMR)**: External model `122` (Tower Bridge, Wikidata `Q83125`, OSM `way 378541210`) is **not** bundled here. Verify each model's license terms before downloading or redistributing externally.

## Reused Local Workspace Packages (Read-only Dynamic Import)

- `nbtify` (MIT, already installed under `packages/client/node_modules/nbtify`) — NBT decoding for Java `level.dat` / `.mca` chunks and Bedrock `level.dat`.
- `@zip.js/zip.js` (BSD-3-Clause, already installed under `packages/client/node_modules/@zip.js/zip.js`) — ZIP reading for Bedrock `.mcworld` archives.
