# 🦷 DenCAD - Dental CAD Designer

**Standalone dental CAD web application for viewing intraoral scans (STL/PLY) and designing crowns, inlays/onlays and bridges.**

🇭🇺 *Magyar nyelvű leírás: [README.hu.md](README.hu.md)*

**License:** [Apache 2.0](LICENSE) · **Author:** Zoltán Dul · **Technical documentation:** [docs/TECHNICAL.md](docs/TECHNICAL.md) · **Cite:** [CITATION.cff](CITATION.cff)

Part of the DQ ecosystem; runs standalone and is designed to be later integrated as a module alongside React-Odontogram-Modul and React-Dental-CBCT-Viewer.

> **Guiding principle: accuracy over speed.** Every geometric result must be clinically trustworthy. A long computation with a progress bar is acceptable; a silently wrong margin line is not.

> **Status: MVP feature-complete and beta-ready.** All planned phases (0–8) of [`PLAN.md`](./PLAN.md) are implemented — the full path from importing a scan through designing a restoration, running QC, and handing off to manufacturing, plus a hardening pass. Every result in this repository is **fixture-proven**: acceptance is demonstrated on synthetic, closed-form fixtures. Certification on real intraoral scans and a technician beta are the standing follow-ups. This is not a certified medical device (see [Disclaimer](#disclaimer)).

## Features

- **Import** — STL (binary + ASCII) and PLY (binary LE/BE + ASCII), with a mesh intake pipeline (vertex welding, degenerate-triangle removal, orientation fixing, statistics), mandatory unit confirmation (STL carries no units), and a hardened parser that rejects hostile/malformed files rather than hanging or crashing
- **Full 3D viewer** — orbit/pan/zoom, standard views, shading modes, wireframe, selection, scene tree; render-only decimated LOD copies keep the UI responsive without ever touching the Float64 data of record
- **Analysis tools** — point-to-point measurements (BVH-accelerated), surface-to-surface distance heatmaps, cross-sections with filled caps and SVG export
- **Mesh repair** — remove components, split non-manifold edges, fill small holes — always with explicit user confirmation, never silently
- **Geometry kernel** — halfedge topology, discrete curvature (mean, Gaussian, principal), geodesic paths, cubic splines constrained to the mesh surface, SDF offsets, marching cubes, and manifold-guaranteed booleans
- **Restoration design** — case setup with FDI charting; margin line (κ2 ridge auto-detection + a full manual editor); insertion axis with a live undercut heatmap; and the full design pipeline for **crowns, inlays/onlays, and bridges** (intaglio/cement-gap surface, anatomy placement, RBF morphing, shell boolean, freeform sculpting; per-abutment fit, pontic gingival interface, and area-gated connectors for bridges) — all driven by versioned, checksum-verified clinical material profiles, selectable per case with a live **material picker** (standard zirconia, lithium disilicate / e.max) whose thickness and connector minimums flow straight into the QC gates
- **QC gates** — watertightness, manifoldness, self-intersections (a true geometric check: BVH-accelerated triangle–triangle intersection over the whole mesh, not a topology proxy), minimum wall thickness, margin-fit deviation, seating penetration, connector cross-section, pontic relief, cusp coverage, seam dihedral. Gates block export; structural gates (watertight/manifold/self-intersection) can never be acknowledged away, and any soft-gate acknowledgment is journaled — never a silent bypass
- **Manufacturing export & handoff** — deterministic watertight binary STL (topology-verified outward normals, documented Float32 narrowing bound) and optional PLY; a **QC traceability document** (schema-validated JSON + PDF-ready HTML in four languages) recording every gate result, parameter, profile version, kernel version and journal hash; and a single-file **case archive** (scans + journal + settings) with an integrity manifest for support and inter-lab transfer
- **Independent server re-validation** — the backend re-parses the **exact exported bytes**, re-runs every QC gate with the Node kernel against server-resolved (registry-pinned) thresholds, and releases the file only on a clean pass; any client/server mismatch is a hard failure with a diagnostic bundle. Gates the server cannot recompute from the delivered bytes are disclosed as *client-attested*, never presented as a full-authority pass
- **Case persistence & recovery** — full design-step journal (undo/redo, reopen at any step), content-addressed immutable scan storage, and crash-safe local autosave with state-identical recovery after an unclean shutdown
- **Productivity & robustness** — keyboard shortcuts + a command palette on a single action registry, a first-run onboarding tour, a telemetry-free / PHI-free local error-report bundle, and local single-user authentication gating every mutating route

## Architecture

```
React UI shell (panels, i18n, theme)
        │  zustand snapshots
Engine (imperative TS — SceneManager / ToolManager / CaseStore, Three.js, Float32 render copies)
        │  Comlink RPC, transferable buffers
Geometry workers (Web Worker pool)
   ├─ kernel  — pure TypeScript, Float64: halfedge, curvature, geodesics, splines, BVH
   ├─ manifold-3d (WASM) — booleans, repair, guaranteed-manifold outputs
   └─ io      — STL/PLY parsing & serialization
        │  REST + WebSocket
Node.js backend (Fastify + Prisma + SQLite) — cases, files, tooth library,
independent export re-validation with the same kernel
```

### Repository layout

| Path | Contents |
|---|---|
| `apps/client/` | React UI + imperative engine (Three.js lives only here) |
| `apps/server/` | Fastify + Prisma + SQLite; export re-validation |
| `packages/kernel/` | Float64 geometry core — pure TS, no DOM, no Three.js |
| `packages/kernel-workers/` | Worker entrypoints (Comlink), browser & Node |
| `packages/io/` | STL/PLY parsers/writers — pure TS |
| `packages/cad-pipeline/` | Restoration stages + QC gates |
| `packages/clinical-profiles/` | Versioned material profiles (JSON, schema-checked) |
| `packages/tooth-library/` | Procedurally generated tooth anatomy (versioned assets) |
| `packages/traceability/` | QC traceability document (JSON schema + HTML) |
| `packages/shared-types/` | CaseDocument, Operation, QcReport |

## Documentation

- [**Technical documentation**](docs/TECHNICAL.md): the kernel, the crown, inlay/onlay and bridge pipelines, the offsets and their error bounds, how pontics and connectors are validated, every QC gate, the server re-validation, and what is and is not proven.
- [`PLAN.md`](./PLAN.md): phases, acceptance criteria and the clinical data model.
- [`docs/adr/`](docs/adr/): architecture decision records.
- [`docs/demos/`](docs/demos/): measured acceptance evidence and open items for each phase.
- [`docs/CHANGELOG-kernel.md`](docs/CHANGELOG-kernel.md): every kernel version and the numerical change it made.

## Getting started

### Prerequisites

- Node.js **>= 23.6** (see `engines.node` in `package.json`)
- [Git LFS](https://git-lfs.com/) — `test-fixtures/**/*.stl` and `*.ply` are stored via LFS; run `git lfs install` once, then clone normally (or `git lfs pull` if you cloned before installing LFS)

### Setup

```bash
git clone https://github.com/ZoliQua/Dental-CAD-Designer.git
cd Dental-CAD-Designer
npm install
npm run dev
```

`npm install` triggers `apps/server`'s `postinstall` (`prisma generate`). The server's SQLite dev database is bootstrapped automatically on first start: `npm run dev` creates `apps/server/.env` from `.env.example` if missing and runs `prisma migrate deploy` before the API starts listening — no manual migration step is needed on a fresh clone.

### Commands

```bash
npm run dev               # client + server + workers (Vite on 5173, API on 4100)
npm run build             # production build (all workspaces)
npm test                  # full Vitest suite (kernel, io, pipeline, server)
npm run test:kernel       # kernel-only, fastest loop for geometry work
npm run test:golden       # golden-file regression (requires test-fixtures via Git LFS)
npm run test:e2e          # Playwright design-flow tests (chromium)
npm run lint && npm run typecheck
```

Fixtures live in `test-fixtures/` (Git LFS). If golden tests fail with a "Git LFS pointer file" error, run `git lfs pull`. `npm run test:e2e` starts its own `npm run dev` instance unless one is already running on `http://localhost:5173`.

## Deployment (client-only mode)

The client can be deployed on its own as a static site — the repository ships `apps/client/vercel.json` for Vercel (set the project's **Root Directory** to `apps/client`; the install step runs `npm ci` at the repo root so the workspace packages resolve).

A static deployment has **no backend**. At startup the client probes `GET /api/health`; when no server answers it switches to a clearly labelled **client-only mode**:

- **Works fully in the browser:** STL/PLY import and intake, the 3D viewer, measurements, heatmaps, sections, curvature, repair, and restoration design — the Float64 kernel and manifold-3d WASM run in Web Workers.
- **Disabled, with a visible reason:** cases (open/create/save), case archives, and the manufacturing export — a manufacturing file is only ever released after the server re-validates the exact bytes, so it cannot be released without one.

The server is deliberately **not** deployable to the public internet as-is: it is a loopback-bound, local single-user service whose auth bootstrap hands its token to any caller that can reach it ([ADR-020](docs/adr/020-local-single-user-auth.md)), and it stores patient scans. Hosting it for remote users requires real multi-user authentication first. For the full application, run it locally with `npm run dev`.

## Engineering principles

- **Float64 everywhere in the kernel.** Float32 exists only in render copies. Prep dies are ~10 mm objects with 50 µm features; chained Float32 operations accumulate visible error.
- **Determinism.** Same inputs + parameters + kernel version ⇒ bit-identical outputs. No unseeded randomness, no wall-clock time in computations.
- **Journaled operations.** Every destructive operation is recorded (name, parameters, input/output hashes); replaying the journal reproduces identical hashes, verified in CI.
- **QC gates block export.** Watertightness, manifoldness, self-intersections, minimum wall thickness, connector cross-section, margin-fit deviation, seating penetration, pontic relief, cusp coverage, seam dihedral. Soft gates can be acknowledged with a journaled warning; structural gates can never be acknowledged away — and nothing is ever silently bypassed.
- **Dual validation on the exact bytes.** The server re-parses the exported file, re-runs all QC gates with the Node kernel against registry-resolved thresholds, and releases only on a clean pass; a mismatch is a hard failure. Any gate not recomputable from the delivered bytes is disclosed as *client-attested*, never a full-authority pass.
- **Documented error bounds.** Every approximating algorithm (SDF offsets, marching cubes) documents its error bound and surfaces it in the QC report; measurement failures fail closed (a gate with no valid samples fails, it never passes on a sentinel).
- **No silent data mutation or data loss.** Unit rescale, mesh repair and normal flips require explicit confirmation and a journal entry; autosave/recovery and case saves are guarded against cross-case overwrite and unclean-shutdown loss.

See [`PLAN.md`](./PLAN.md) for phases, acceptance criteria and the clinical data model, and [`CLAUDE.md`](./CLAUDE.md) for the full engineering invariants.

## Roadmap

All planned phases are complete; the application is MVP feature-complete and beta-ready.

| Phase | Scope | Status |
|---|---|---|
| 0 | Foundation: monorepo, viewer shell, server, worker pool, manifold WASM, CI | ✅ done |
| 1 | Import & viewer (M1 "Trustworthy viewer") | ✅ done |
| 2 | Geometry kernel core: hashing, halfedge, curvature, geodesics, splines, offsets | ✅ done |
| 3 | Case setup, margin line, insertion axis (M3 "Margin master") | ✅ done |
| 4 | Crown design (M4 "First crown") | ✅ done |
| 5 | Inlay / onlay | ✅ done |
| 6 | Bridge (M6 "Multi-unit") | ✅ done |
| 7 | Export & manufacturing handoff (M7 "Handoff") | ✅ done |
| 8 | Polish & hardening | ✅ done |
| 9 | Design on the real case geometry (M9 "Case-true", [ADR-022](docs/adr/022-design-inputs-from-the-case-geometry-provenance.md)) | ✅ done — see [docs/demos/phase-9.md](docs/demos/phase-9.md) for open items |
| 10 | The crown on the real scan (M10 "Scan-true crown", [ADR-023](docs/adr/023-closed-prep-die-from-an-open-scan-and-cervical-fit.md)) | ✅ done — see [docs/demos/phase-10.md](docs/demos/phase-10.md) for open items |
| 11 | The library template on real margins (M11 "Fitted on the scan", [ADR-024](docs/adr/024-fold-free-emergence-outline-and-axis-tie-break.md)) | ✅ done — see [docs/demos/phase-11.md](docs/demos/phase-11.md) for open items |
| 12 | The library template fitted on a real margin (M12 "Fitted for real", [ADR-025](docs/adr/025-continuous-outline-height-and-adaptive-cervical-ring.md)) | ✅ done — see [docs/demos/phase-12.md](docs/demos/phase-12.md) for open items |
| 13 | Verified contacts and fit headroom on the real crown (M13 "Honest contacts", [ADR-026](docs/adr/026-verified-contact-targets-and-ring-split-tolerance.md)) | ✅ done — see [docs/demos/phase-13.md](docs/demos/phase-13.md) for open items |
| 14 | Crown height from the neighbours; the contact in its clinical band (M14 "In the arch", [ADR-027](docs/adr/027-crown-height-from-the-neighbours-occlusal-level.md)) | ✅ done — see [docs/demos/phase-14.md](docs/demos/phase-14.md) for open items |
| 15 | Milling tool compensation; the intaglio on a wavy margin (M15 "Millable", [ADR-028](docs/adr/028-milling-tool-compensation-of-the-intaglio.md), [ADR-029](docs/adr/029-the-intaglio-follows-a-wavy-margin.md)) | ✅ done in software, **not proven on a machine** — see [docs/demos/phase-15.md](docs/demos/phase-15.md) for open items |

**Since the MVP:** a live multi-material picker (zirconia / e.max), a true geometric self-intersection QC gate (replacing the former manifold-topology proxy — kernel 0.27.0), and a client-only static deployment mode. Phase 9 Task 1 ([ADR-022](docs/adr/022-design-inputs-from-the-case-geometry-provenance.md)) makes QC inputs carry their provenance. Stand-ins are disclosed, and a gate measured on one fails closed until you acknowledge it. Task 3 (kernel 0.28.0) captures the crown and inlay neighbours from the case's own arch scan with one click per side, and can use the opposite-arch scan as the crown antagonist once you confirm it. The proximal-contact gate is then measured on the patient's geometry. The onlay coverage divider is still a disclosed stand-in. Task 4 shows the tooth-library anatomy for the restoration's tooth, verified and labelled with how it was produced; it can be selected instead of the built-in template (experimental until it is fitted to the margin). Task 5 (kernel 0.29.0) fits the edentulous ridge crest from the gingiva scan. Task 6 (kernel 0.30.0) builds a bridge from the case: its prep scan, confirmed margins, shared axis and gingiva scan. The fixed demonstration bridge is now an explicit demo mode whose QC always fails closed, so it can never be exported. Task 7 (kernel 0.31.0) closes the phase with end-to-end runs through the real UI, and fixes false self-intersection reports on near-coplanar faces. Phase 10 ([ADR-023](docs/adr/023-closed-prep-die-from-an-open-scan-and-cervical-fit.md), kernel 0.32–0.36) cuts a closed, certified prep die from an open intraoral scan, so the crown now designs on a full-arch scan. The server re-extracts that die before it releases an export. The library anatomy is fitted to the margin and is the crown default. If the fit is refused, the built-in template is used and the reason is shown. Every transcendental function is bit-identical on arm64 and x64. Phase 11 ([ADR-024](docs/adr/024-fold-free-emergence-outline-and-axis-tie-break.md), kernel 0.37–0.38, tooth library 1.3.0) makes the emergence outline fold-free, so the fit runs on dense real margins. The axis suggestion now finds a symmetric prep's axis without correction, and the placeholder incisors have textbook proportions. Phase 12 ([ADR-025](docs/adr/025-continuous-outline-height-and-adaptive-cervical-ring.md), kernel 0.39–0.40) makes the outline height continuous. It also lets the fit refine the template's cervical ring where needed, so the library incisor is now fitted within 50 µm on the real scan. Phase 13 ([ADR-026](docs/adr/026-verified-contact-targets-and-ring-split-tolerance.md), kernel 0.41–0.43) verifies every contact target, or flags it, and never counts a contact against a capture's synthetic closure. It splits the fit's ring to half the bound for headroom. It also fixes the shell's margin seam, which folded through the intaglio on the real crown. Phase 14 ([ADR-027](docs/adr/027-crown-height-from-the-neighbours-occlusal-level.md), kernel 0.44–0.45) takes the crown's height from the captured neighbours when there is no antagonist. It lifts the crown only as far as needed to cover the preparation, and shows that lift as insufficient occlusal reduction. Proximal contacts are placed in their clinical height band, so on the real crown both contacts land on the neighbours' real surface. Phase 15 ([ADR-028](docs/adr/028-milling-tool-compensation-of-the-intaglio.md) and [ADR-029](docs/adr/029-the-intaglio-follows-a-wavy-margin.md), kernel 0.46–0.47) widens the inner surface of a milled crown only where the chosen ball-end tool cannot reach, and makes the inner surface of every new crown and bridge follow a wavy margin. Two new crown gates measure the material the tool would leave (`toolAccess`) and the distance from the intended cement gap (`cementGap`).

**Milled crowns are not proven on a machine.** Before you mill one:

- The author still has to mill test crowns and check their seating. No lab should use this before that.
- No real *prepared* tooth was available. The real measurements are on the unprepared teeth 11, 12 and 21 of one arch.
- Only one of your CAM software and this program may compensate for the tool.
- The zirconia enlargement range 1.10–1.40 is a placeholder. Check it against the labels of your blanks.
- Known limits: some sharp margin corners and tilted bridge abutments are refused; a coarse pitch fails the `cementGap` gate; the unprepared teeth miss the 25 µm `toolAccess` limit with the 1.0 mm tool; onlays keep the old fault at the skirt; bridges have no `cementGap` gate. Details: [docs/demos/phase-15.md](docs/demos/phase-15.md#known-limits).

**Standing follow-ups (not yet done):** certification on real intraoral scans (retraction-cord crown, cavity, multi-abutment bridge), a 2–3 technician beta, and multi-user authentication (a prerequisite for any hosted backend).

## Internationalization

UI languages: English, Hungarian, German, Spanish. Dark/light theme via CSS custom properties. Tooth numbering uses the FDI scheme (11–48).

## License and attribution

DenCAD is open source under the [Apache License 2.0](LICENSE). Copyright 2026 Zoltán Dul.

You may use, modify and redistribute it, including in closed-source and commercial products, and you may sell restorations designed with it. In return:

- keep the [LICENSE](LICENSE) and [NOTICE](NOTICE) files with any copy or derived work;
- mark the files you changed;
- credit the project as **"DenCAD by Zoltán Dul"** with a link to this repository. Do not use the author's name to endorse your product without permission.

To cite the software in a publication, use [CITATION.cff](CITATION.cff) (GitHub shows it under "Cite this repository").

Third-party dependencies and their licenses are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The anonymized clinical scans in `test-fixtures/real-scans/` are test data for this repository only and are not covered by the Apache license (see [NOTICE](NOTICE)).

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Contributions are accepted under the Apache License 2.0.

## Disclaimer

This software is under active development and is **not a certified medical device** (EU MDR 2017/745, FDA or any other authority). Its results are proven on synthetic fixtures and measured on a small set of real scans (see [Validation status](docs/TECHNICAL.md#9-validation-status-what-is-and-is-not-proven)).

It is provided "as is", without warranty of any kind (Apache License 2.0, sections 7–8). Anyone who uses it clinically or for manufacturing is responsible for:

- validating it for that use;
- any regulatory obligations that follow;
- having every output reviewed by a qualified dental professional.
