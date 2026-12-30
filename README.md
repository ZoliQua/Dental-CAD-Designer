# 🦷 DenCAD - Dental CAD Designer

**A dental CAD application that runs in the browser. It opens intraoral scans (STL/PLY) and designs crowns, inlays, onlays and bridges.**

🇭🇺 *Magyar nyelvű leírás: [README.hu.md](README.hu.md)*

**Try it in the browser:** <https://dental-cad.vercel.app> (design only: saving cases and the manufacturing export need the [local installation](#getting-started))

**License:** [Apache 2.0](LICENSE) · **Author:** Zoltán Dul · **Technical documentation:** [docs/TECHNICAL.md](docs/TECHNICAL.md) · **Security:** [SECURITY.md](SECURITY.md) · **Cite:** [CITATION.cff](CITATION.cff)

> **Accuracy comes before speed.** Every geometric result must be clinically trustworthy. A long computation with a progress bar is acceptable. A silently wrong margin line is not.

## What it is for, and who should not use it yet

DenCAD is made for its author's own work and for dental laboratories. It takes a scan through the whole design: margin line, insertion axis, inner surface, anatomy, contacts, quality control (QC) and a file for manufacturing.

**It is not ready for patient work.**

- No crown designed with it has been milled and tried in yet. **No lab should use it for patients before that.** See [Before you mill one](#before-you-mill-one).
- It has not been certified on a real *prepared* tooth. Its results are proven on synthetic test models and measured on a few unprepared teeth.
- It is not a certified medical device. See the [Disclaimer](#disclaimer).

You can use it today to try the workflow, to view, measure and repair scans, and to test or develop the software.

## What works today

- **Scans.** Import STL and PLY files, view them in 3D, align them, measure them, compare two surfaces, cut cross-sections and repair small faults. A repair needs your confirmation.
- **Crowns.** All seven steps, from the prepared die to QC. For a milled crown you choose the milling tool, and the inner surface is widened where that tool cannot reach.
- **Inlays and onlays.** Inner surface, occlusal surface, contacts, cusp coverage and QC.
- **Bridges.** Built from the case's own scans: abutments on a shared insertion axis, pontics, connectors and QC.
- **Materials.** Zirconia and lithium disilicate (e.max). The minimum thicknesses and connector areas come from the chosen material.
- **Export.** Binary STL or PLY, with a QC document for your records. The local server checks the exact file again before it gives it to you.
- **Cases.** Saving, undo and redo, recovery after a crash, and an archive file for passing a case on.
- **Languages.** English, Hungarian, German and Spanish. Teeth use FDI numbers.

The history is in [`PLAN.md`](PLAN.md) (phases 0–15), the measured results and open items in [`docs/demos/`](docs/demos/), and the changes of the geometry kernel (now 0.48.0) in [`docs/CHANGELOG-kernel.md`](docs/CHANGELOG-kernel.md).

### Quality control

Each design has to pass a list of checks, called gates. A failed gate blocks the export.

| Gate | Checks | Used for |
|---|---|---|
| `watertight`, `manifold`, `selfIntersection` | the solid is closed, is one clean body and does not cut through itself | all |
| `minWallThickness` | the wall is thick enough for the material. For a crown it is measured on the finished, sculpted crown | all |
| `marginFit` | the inner surface ends on the margin line | all |
| `seating` | the restoration does not cut into the preparation | all |
| `cementGap` | the inner surface keeps the intended cement gap | crowns |
| `toolAccess` | the material the milling tool would leave inside | milled crowns |
| `contact` | the contacts with the neighbours and the antagonist | crowns, inlays, onlays |
| `connectorCrossSection`, `ponticRelief` | connector area; distance of the pontic from the gingiva | bridges |
| `seamDihedral` | a smooth transition to the tooth | inlays, onlays |
| `cuspCoverageThickness` | thickness over the covered cusps | onlays |

- The first three can never be waived. For the others you can acknowledge a failure. The acknowledgment is recorded and printed in the QC document. The file can then be exported, **although the gate failed**.
- A gate measured on a stand-in, for example on a neighbour that was not captured, always fails until you acknowledge it.
- The server cannot recalculate `contact`, `connectorCrossSection` and `ponticRelief` from the exported file. It uses the values measured in the browser, and the QC document says so.

What each gate measures, and its limit: [technical documentation](docs/TECHNICAL.md#8-qc-gates).

## Before you mill one

**Milled crowns are not proven on a machine.** Before you mill one:

- The author still has to mill test crowns and check their seating. No lab should use this before that.
- No real *prepared* tooth was available. The real measurements are on the unprepared teeth 11, 12 and 21 of one arch.
- Only one of your CAM software and this program may compensate for the tool. With both, the inner surface is widened twice.
- The zirconia enlargement range 1.10–1.40 is a placeholder. Check it against the labels of your blanks.
- **The `contact` gate does not see sculpting or the automatic thickening of thin walls.** It keeps the values from before them, and the server cannot recalculate them. Check the contacts by eye after every change near them.
- Some sharp margin corners, preparations that bulge out past their margin, and tilted bridge abutments are refused.
- At a coarse voxel pitch the `cementGap` gate can fail. Leave the pitch at 20 µm.
- The unprepared teeth miss the 25 µm `toolAccess` limit with the 1.0 mm tool.
- `cementGap` and `toolAccess` measure nothing within 0.2 mm of the margin.
- Onlays keep an old fault: near the margin, parts of the inner surface lie inside the tooth, up to 0.27 mm deep.
- For onlays, the plane that marks the covered cusps is still a stand-in, not taken from the patient's tooth. `cuspCoverageThickness` therefore always fails. You can only acknowledge it, so check the thickness over the cusps yourself.
- Bridges have no `cementGap` gate, no `toolAccess` gate and no compensation for the tool.

Details and numbers: [docs/demos/phase-15.md](docs/demos/phase-15.md#known-limits).

Still to be done: test crowns, real scans of prepared teeth (a crown, a cavity, a bridge with several abutments), a trial with 2–3 technicians, and a login for several users before any server can be hosted.

## A crown, step by step

Start the program first ([Getting started](#getting-started)) and open `http://localhost:5173`. The words in bold are the labels on the screen.

1. **Open a case.** Click **Open case…**, type a name and click **Create**.
2. **Import the scans.** Drop the files on the panel or click **Browse files…**. STL files carry no units. The program asks (**Confirm scan units**) only if the size looks wrong, so check **Bounding box (mm)** every time. Then choose the role under **Add to scene as**: **Upper jaw**, **Lower jaw**, **Prep / die**, **Antagonist** or **Gingiva**.
3. **Choose the Material.**
4. **Create the restoration.** Under **Restorations** choose **Crown**, the tooth and the **Target scan**, then click **Create restoration**.
5. **Draw the margin.** Under **Margin line** click **Edit margin**. Use **Auto-propose** or **Manual trace**, correct the points by hand, and click **Confirm margin**. The proposal is only a start: check it all the way round.
6. **Set the axis.** Under **Insertion axis** click **Start**, then **Auto-suggest axis**. Look at the undercuts with **Show undercut heatmap** and click **Confirm axis**.
7. **Prepare the die.** Under **Crown design** click **Start crown design**. In step **1 · Prepared die** click **Prepare die**.
8. **Build the inner surface.** In step **2 · Inner surface (cement gap)** choose **Milled** or **Not milled**. For a milled crown choose the **Milling tool**, type the **Enlargement factor** from the block's label if the material needs one, and click **Use this tool**. Then click **Build inner surface**. On a real scan this takes minutes.
9. **Capture the neighbours.** Under **Neighbours from the case's scans** click **Pick on the arch scan** for each side, then click the middle of the neighbour tooth. To use the opposite jaw, tick **Use the opposite arch scan as the antagonist**.
10. **Shape the crown.** **Auto-place** (step 3), **Run morph** (step 4), **Construct shell** (step 5). Step **6 · Freeform sculpting** is optional.
11. **Check it.** In step **7 · Quality control** click **Run QC gates** and read every failed gate. If you change the crown, run it again.
12. **Export.** Under **Export & manufacturing handoff** choose the **File format** and click **Export & validate on server**. Then use **Download released file** and **View traceability document (HTML)**.

**Tip:** build the inner surface (step 8) *before* you capture the neighbours (step 9). On a real tooth it was up to three times faster, with the same result. This was measured once per case, and the cause is not known.

Inlays, onlays and bridges start the same way and then have their own panels, **Inlay / onlay design** and **Bridge design**. For a bridge, confirm the margin of every abutment and one shared axis. **Demo mode** in the bridge panel shows a sample bridge, not your case, and it can never be exported.

## Getting started

You need:

- Node.js **23.6 or newer**
- [Git LFS](https://git-lfs.com/). The scans in `test-fixtures/` are stored with it. Run `git lfs install` once before you clone, or `git lfs pull` afterwards.

```bash
git clone https://github.com/ZoliQua/Dental-CAD-Designer.git
cd Dental-CAD-Designer
npm install
npm run dev
```

Then open `http://localhost:5173`. The first start creates the settings file `apps/server/.env` and the database by itself.

Your cases and scans stay on your computer, in the database `apps/server/prisma/dev.db` and in `apps/server/data/`. The browser also keeps a copy of a case with unsaved changes, with its name but without the scans. None of this is encrypted or backed up. Read [SECURITY.md](SECURITY.md) before you work with patient data.

## Client-only deployment

The browser part can be put on a static web host without the server. The repository contains [`apps/client/vercel.json`](apps/client/vercel.json) for Vercel; set the project's **Root Directory** to `apps/client`.

If no server answers `GET /api/health`, the program says so in a banner and works in client-only mode:

- **Works in the browser:** import, viewing, measuring, repair and restoration design. The scans are not uploaded.
- **Does not work:** opening and saving cases, case archives, and the export for manufacturing. A file is released only after the server has checked it. The tooth library is on the server too, so a simple built-in tooth shape is used instead.
- **Nothing is saved.** Closing the page loses the work.

**Never put the server itself on the internet.** It is made for one user on one computer, it gives its access token to any program that can reach it, and it stores patient scans ([ADR-020](docs/adr/020-local-single-user-auth.md), [SECURITY.md](SECURITY.md)).

## For developers

### Commands

```bash
npm run dev               # client and server (Vite on 5173, API on 4100)
npm run build             # production build of the client
npm test                  # all Vitest projects
npm run test:kernel       # kernel only, the fastest loop for geometry work
npm run test:golden       # golden files and journal replay (needs Git LFS)
npm run test:real-scan    # crown pipeline on the real scans (minutes)
npm run test:fuzz         # STL/PLY parser fuzzing
npm run test:e2e          # Playwright, through the real UI (Chromium)
npm run lint && npm run typecheck
```

If a golden test reports a "Git LFS pointer file", run `git lfs pull`. The e2e tests start `npm run dev` themselves, unless a server already answers on port 5173. `DQCAD_E2E_PORT` chooses another client port.

### Architecture

```
React UI (panels, i18n, theme)                     apps/client/src/ui
        │  zustand snapshots
Engine (imperative TypeScript, Three.js)           apps/client/src/engine
        │  Comlink, transferable buffers
Web Workers                                        packages/kernel-workers
   ├─ kernel        Float64 geometry, pure TypeScript
   ├─ manifold-3d   booleans (WASM), called through the kernel
   └─ io            STL/PLY reading and writing
        │  REST
Local server (Fastify, Prisma, SQLite)             apps/server
   cases, files, tooth library, re-validation of exports with the same kernel
```

| Path | Contents |
|---|---|
| `apps/client/` | React UI and engine. Three.js is used only here |
| `apps/server/` | Local API, storage and export re-validation |
| `packages/kernel/` | Geometry core: no DOM, no Three.js |
| `packages/kernel-workers/` | Worker entry points for the browser and Node |
| `packages/io/` | STL/PLY parsers and writers |
| `packages/cad-pipeline/` | Restoration stages and QC gates |
| `packages/clinical-profiles/` | Materials and milling tools (JSON, versioned, checksummed) |
| `packages/tooth-library/` | Tooth anatomy, generated by the project's own code |
| `packages/traceability/` | The QC document (JSON schema and HTML) |
| `packages/shared-types/` | Case document, operations, QC report |
| `test/`, `e2e/`, `test-fixtures/` | Golden tests, browser tests, test data |

### Principles

- **Float64 in the kernel.** Float32 exists in render copies and in the exported STL, whose rounding error is measured.
- **Deterministic.** The same inputs, parameters and kernel version give the same bits.
- **Journaled.** Every operation that changes geometry is recorded with its parameters and hashes. CI replays recorded journals and compares the hashes.
- **QC gates block the export,** and the server checks the exact exported bytes again. A difference between client and server is an error, not a warning.
- **Error bounds are documented.** A gate without a valid measurement fails.
- **No silent changes.** Changing the units or repairing a mesh needs your confirmation and is journaled.

More: [technical documentation](docs/TECHNICAL.md), [architecture decisions](docs/adr/), [`CLAUDE.md`](CLAUDE.md) (engineering rules).

## Security

Please report a weakness in private, and never attach a patient's scan. How to do that, and what the local server does and does not protect: [SECURITY.md](SECURITY.md).

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Contributions are accepted under the Apache License 2.0.

## License and attribution

DenCAD is open source under the [Apache License 2.0](LICENSE). Copyright 2026 Zoltán Dul.

You may use, modify and redistribute it, including in closed-source and commercial products, and you may sell restorations designed with it. In return:

- keep the [LICENSE](LICENSE) and [NOTICE](NOTICE) files with any copy or derived work;
- mark the files you changed;
- credit the project as **"DenCAD by Zoltán Dul"** with a link to this repository. Do not use the author's name to endorse your product without permission.

To cite the software in a publication, use [CITATION.cff](CITATION.cff) (GitHub shows it under "Cite this repository").

Third-party dependencies and their licenses are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The anonymized clinical scans in `test-fixtures/real-scans/` are test data for this repository only and are not covered by the Apache license (see [NOTICE](NOTICE)).

DenCAD is part of the DQ ecosystem, next to React-Odontogram-Modul and React-Dental-CBCT-Viewer. It runs on its own.

## Disclaimer

This software is under active development and is **not a certified medical device** (EU MDR 2017/745, FDA or any other authority). Its results are proven on synthetic fixtures and measured on a small set of real scans (see [Validation status](docs/TECHNICAL.md#9-validation-status-what-is-and-is-not-proven)).

It is provided "as is", without warranty of any kind (Apache License 2.0, sections 7–8). Anyone who uses it clinically or for manufacturing is responsible for:

- validating it for that use;
- any regulatory obligations that follow;
- having every output reviewed by a qualified dental professional.
