# 🦷 DQ-Dental-CAD — Implementation Plan

**Standalone dental CAD application: STL/PLY viewing and design of crowns, inlays/onlays, and bridges.**

Stack: React 18 + TypeScript (frontend), Node.js/Fastify (backend), Three.js (rendering), WASM geometry kernel (computation). Runs standalone; later integratable as a module into the DentalQuoteCreator ecosystem (same pattern as React-Dental-CBCT-Viewer and React-Odontogram-Modul).

**Guiding principle: accuracy over speed.** Every geometric result must be clinically trustworthy. Long computation with a progress bar is acceptable; a silently wrong margin line is not.

---

## 1. Product Scope

### 1.1 In scope (this plan)

- Import/export STL (binary + ASCII) and PLY (binary LE/BE + ASCII) meshes
- Full 3D viewer: orbit/pan/zoom, standard views, cross-sections, measurements, scene tree
- Case setup: jaw scans, prep die, antagonist, situ/wax-up scans, FDI tooth assignment
- Margin line: curvature-assisted auto-proposal + manual spline editing on the mesh surface
- Insertion axis + undercut analysis
- Crown design: cement-gap offset inner surface, anatomical library outer surface, morphing, contact/occlusion adaptation, freeform sculpting
- Inlay/onlay design: cavity-driven geometry
- Bridge design: multi-unit frameworks, pontics, connectors with cross-section validation
- Manufacturing export: watertight binary STL + machine-readable QC report
- Case persistence with full design-step history (undo/redo, reopen at any step)

### 1.2 Out of scope (future phases, listed in §10)

Implant abutments, dentures, aligners, virtual articulator with dynamic occlusion, AI margin detection, intraoral scanner integrations, multi-user collaboration.

### 1.3 Users

Dental technicians and dentists doing chairside/lab CAD. UI languages: EN, HU, DE, ES (reuse i18n pattern from existing modules).

---

## 2. Architecture

```
┌────────────────────────────────────────────────────────────┐
│ Browser                                                     │
│                                                             │
│  React UI shell (panels, wizard, i18n, theme)               │
│      │  commands / state subscription (zustand)             │
│  ┌───▼──────────────────────────────────────────────┐       │
│  │ Engine (imperative TS, NON-React)                │       │
│  │  • SceneManager (Three.js, Float32 render copies)│       │
│  │  • ToolManager (active tool state machine)       │       │
│  │  • CaseStore (canonical doc, undo/redo journal)  │       │
│  └───┬──────────────────────────────────────────────┘       │
│      │ Comlink RPC (transferable buffers)                   │
│  ┌───▼──────────────────────────────────────────────┐       │
│  │ Geometry Workers (Web Worker pool)               │       │
│  │  • kernel-core (TS, Float64): halfedge, curvature│       │
│  │    geodesics, splines, offsets, ray/distance     │       │
│  │  • manifold-3d (WASM): booleans, mesh repair,    │       │
│  │    guaranteed-manifold outputs                   │       │
│  │  • io: STL/PLY parse & serialize                 │       │
│  └──────────────────────────────────────────────────┘       │
└───────────────┬────────────────────────────────────────────┘
                │ REST + WebSocket (job progress)
┌───────────────▼────────────────────────────────────────────┐
│ Node.js backend (Fastify + Prisma + SQLite)                 │
│  • Case/project CRUD, file storage (content-addressed)      │
│  • Tooth library management (anatomy templates, versioned)  │
│  • Export jobs: runs the SAME kernel (Node+WASM) as an      │
│    independent re-validation before any file leaves the app │
│  • Settings, material profiles, audit log                   │
└────────────────────────────────────────────────────────────┘
```

### 2.1 Key decisions and rationale

| Decision | Choice | Rationale |
|---|---|---|
| Rendering | Plain Three.js in an imperative engine layer; React only for UI shell | Same proven pattern as the Odontogram engine and CBCT viewer; avoids React reconciliation in hot paths; full control over buffers |
| UI state | zustand (engine publishes snapshots) | Frequent small updates from engine → UI without context re-render storms |
| Geometry kernel | Custom TS core (Float64) + `manifold-3d` WASM for booleans/repair | Manifold guarantees manifold, self-intersection-free boolean output — the single most failure-prone CAD operation. Custom core keeps margin/spline/curvature math auditable and testable |
| Precision | **Float64 everywhere in the kernel.** Float32 exists only in render-copy buffers | Accuracy-over-speed requirement. Prep dies are small (~10 mm) with 50 µm features; float32 accumulates visible error through chained operations |
| Heavy compute | Web Worker pool, transferable ArrayBuffers, cancellable jobs | UI never blocks; determinism preserved (see §6) |
| Backend DB | SQLite via Prisma | Standalone/local-first; same ORM as DentalQuoteCreator → easy later migration to PostgreSQL |
| Export validation | Backend re-runs all QC gates independently before writing the file | Two independent code paths must agree before a mesh goes to a mill/printer |
| Mesh data structure | Indexed triangle mesh + lazily-built halfedge overlay | Halfedge needed for geodesics, margin snapping, curvature; indexed form for I/O and rendering |

### 2.2 Canonical data model (CaseDocument)

```ts
CaseDocument {
  id, schemaVersion, createdAt, patientRef?        // optional link to DentalQuoter later
  meshes: MeshAsset[]        // immutable, content-hashed source scans
  scene: SceneNode[]         // transforms, visibility, roles (upperJaw|lowerJaw|prepDie|antagonist|situ|gingiva)
  restorations: Restoration[]
  history: Operation[]       // append-only journal → undo/redo & full reproducibility
  settings: CaseSettings     // material profile, gaps, thickness minimums
}

Restoration {
  id, type: 'crown'|'inlay'|'onlay'|'bridge'
  teeth: FdiTooth[]                        // bridge: abutments + pontics
  marginLines: Record<FdiTooth, MarginLine> // spline on mesh: {vertexAnchors, controlPoints[Float64], closed}
  insertionAxis: Vec3
  params: RestorationParams                 // cement gap, spacer, thicknesses, contact strengths
  stages: { innerSurface?, anatomyPlacement?, morphState?, finalMesh? }  // hashes into mesh store
  qc: QcReport | null
}
```

Every destructive operation appends an `Operation` (op name, params, input hashes, output hashes, kernel version). Replaying the journal on the source scans MUST reproduce identical output hashes — this is the reproducibility invariant (§6).

---

## 3. Clinical parameters (defaults — all configurable per material profile)

These numbers are the "dental reliability" contract. They ship as versioned material profiles, are shown in the UI with units, and are enforced by QC gates.

| Parameter | Default | Range | Notes |
|---|---|---|---|
| Cement gap (spacer) | 50 µm | 20–120 µm | Starts 0.5–1.0 mm above margin |
| Marginal gap (at margin line) | 20 µm | 0–50 µm | Tighter zone near margin |
| Min wall thickness — zirconia | 0.5 mm | ≥ 0.4 | Monolithic; framework 0.5 |
| Min wall thickness — lithium disilicate (e.max) | 1.0 mm occlusal / 0.8 axial | — | Per IFU |
| Min wall thickness — metal | 0.3 mm | — | |
| Min wall thickness — PMMA (temp) | 1.0 mm | — | |
| Bridge connector cross-section — posterior | 9 mm² | 7–16 mm² | Zirconia default; metal lower |
| Bridge connector cross-section — anterior | 7 mm² | — | |
| Proximal contact penetration | +20 µm | −50…+100 µm | Positive = intentional interference |
| Occlusal contact | 0 µm | −200…+100 µm | Negative = relief |
| Undercut blockout threshold | 0 µm | — | Relative to insertion axis |
| Mesh weld tolerance | 1e-6 mm | fixed | Vertex dedup epsilon |
| Export max chord deviation | 5 µm | 1–20 µm | If retessellation is applied |

Material profiles are JSON files with a schema + checksum; changing a profile is an audited operation.

---

## 4. Phases

Each phase ends with: all acceptance criteria met, tests green, demo scenario recorded in `docs/demos/`. Do not start a phase before the previous one's acceptance criteria pass.

### Phase 0 — Foundation (scaffolding)

- Monorepo layout (see §5), Vite + React + TS strict, Fastify + Prisma + SQLite, ESLint/Prettier, Vitest + Playwright, CI (typecheck, lint, unit, e2e-smoke)
- Worker pool infrastructure with Comlink, transferable-buffer helpers, job cancellation, progress events
- `manifold-3d` WASM integrated in both browser worker and Node
- Test-data pipeline: synthetic analytic meshes (sphere, torus, cylinder, boolean pairs with known volumes) + at least 3 real scan fixtures (prep die, full arch, antagonist) checked into `test-fixtures/` via Git LFS

**Acceptance:** `npm run dev` boots UI+server; a worker round-trips a mesh buffer; CI green.

### Phase 1 — Import & Viewer

- **Parsers (in workers):** STL binary/ASCII, PLY binary LE/BE/ASCII with arbitrary property layouts (position, normal, color). Written from spec, not ported. Fuzz-tested. Streaming for >100 MB files
- **Unit & sanity heuristics:** detect µm/mm/cm-scaled files (bounding-box heuristic), always confirm with user dialog — never silently rescale
- **Mesh intake pipeline:** dedup vertices (weld ε), drop degenerate triangles, orient normals consistently, report: watertight? manifold? self-intersections? component count, bbox, area, volume
- **Repair (optional, user-approved):** hole filling (small holes only, curvature-continuous), non-manifold splitting, component removal — every repair is a journal operation with before/after stats
- **Viewer:** orbit/pan/zoom (configurable mouse bindings), perspective+ortho, standard views (occlusal, buccal, lingual, mesial, distal — jaw-aware), scene tree with roles/visibility/opacity, matcap + clinical shading presets, dark/light theme
- **Cross-sections:** arbitrary plane + axis-aligned, draggable, showing filled caps (via manifold slice), 2D section outline export (SVG)
- **Measurements:** point-to-point distance, point-to-surface, angle, surface-to-surface distance heatmap (two selected meshes, color-mapped, µm legend) — all computed in Float64 in workers, displayed with 1 µm resolution
- **Scene persistence:** save/load case (backend), autosave

**Acceptance:** load 5 reference scans incl. a 150 MB arch scan without UI freeze; distance-heatmap between two known-offset synthetic meshes reports the analytic offset within ±1 µm; section through a sphere shows a circle with radius error < 1 µm; parsers pass fuzz suite.

### Phase 2 — Geometry Kernel Core

All Float64, all in workers, all property-tested.

- Halfedge structure with validation (`assertValidTopology` used in tests and debug builds)
- Discrete curvature (mean/Gaussian, per-vertex, cotangent weights)
- Geodesic paths & geodesic snapping of polylines to the surface (for margin editing)
- Cubic spline on mesh surface: control points constrained to surface, resampling, closed curves
- Signed distance queries mesh↔mesh (BVH, exact triangle distance)
- Offset surfaces: distance-field based (sample → SDF → marching cubes at configurable voxel pitch, default 20 µm for die-sized inputs) followed by manifold cleanup; document error bound = voxel pitch/2
- Booleans, union/subtract/intersect via manifold-3d; wrapper enforces: inputs watertight, outputs re-validated
- Decimation ONLY for render LODs (kernel data never decimated implicitly)
- Ray casting, insertion-axis undercut scan (directional visibility per triangle)

**Acceptance:** golden-file regression suite; boolean of two analytic spheres matches analytic volume within 0.1%; offset of a sphere by 50 µm has max radial error ≤ 10 µm at default pitch; geodesic on icosphere vs analytic great-circle length error < 0.1%.

### Phase 3 — Case Setup, Margin Line, Insertion Axis

- Case wizard: assign roles to imported meshes, pick restoration type + FDI teeth (reuse FDI/Universal/Palmer utilities from React-Odontogram-Modul)
- Optional alignment step: ICP fine-registration (e.g. situ scan → prep scan), point-triple coarse alignment first; report RMS error, require user confirmation
- **Margin line tool:**
  - Auto-proposal: user clicks once inside the prep; curvature ridge detection walks the finish line; result shown as editable spline
  - Manual editing: add/move/delete control points, points geodesically snapped to surface; local re-fit; magnifier widget around cursor
  - Validation: closed, non-self-intersecting, lies on prep mesh (max deviation < weld ε), curvature-smoothness warning flags
- **Insertion axis tool:** suggest axis minimizing undercut area (sampled optimization over direction hemisphere); manual adjust with live undercut heatmap (µm depth color map); per-restoration axis; bridges get one common axis with per-abutment undercut report
- Undercut blockout preview (virtual wax) for the inner-surface stage

**Acceptance** *(amended 2026-07-15 — see docs/demos/phase-3-task-8-evidence.md: on the first real reference case the margin line is majority-obscured by collapsed gingiva, which no scan-geometry algorithm can see; the original criterion implicitly assumed scan-visible margins)*: on real prep fixtures, auto margin proposal is within 100 µm (mean) of the hand-traced reference along the **ridge-visible** portion of the margin, for ≥ 3 preps, with the visible-coverage fraction honestly measured and reported per tooth (auto-proposal is a proposal, never final — the clinician completes obscured stretches manually); on a scan-visible prep case (e.g. retraction-cord impression scan, to be supplied), the original full-length criterion — ≤ 100 µm mean over ≥ 90% of length — is additionally demonstrated; margin validation rejects seeded self-intersections; undercut map on a tilted cylinder matches analytic expectation.

### Phase 4 — Crown Design

The core pipeline. Order of stages is fixed; each stage's output is journaled.

1. **Inner surface:** prep region inside margin → offset by marginal gap near margin, cement gap above spacer start line (smooth blend between zones) → undercut blockout relative to insertion axis → skirt to margin line (exact margin adaptation: inner surface boundary == margin spline)
2. **Anatomy placement:** tooth library (see below) → auto-place by tooth number using neighbors' bounding boxes and occlusal plane → manual transform (position/rotation/scale, anatomical handles)
3. **Adaptation/morphing:** RBF/cage deformation of the library tooth to: reach proximal contacts at target penetration, respect antagonist at target occlusal contact, blend to margin. Contacts visualized as µm heatmaps; interactive sliders re-run adaptation
4. **Shell construction:** outer anatomy + inner surface + margin band → single watertight solid (manifold boolean/stitch); minimal-thickness check against material profile with heatmap; auto-thicken option (bounded, re-checked)
5. **Freeform tools:** add/remove/smooth brushes (volume-aware, symmetric falloff), applied to outer surface only unless explicitly unlocked; every stroke journaled (coalesced)
6. **QC stage:** full gate run (§6) → QcReport stored on the restoration

**Tooth library:** start with an open anatomical tooth set (32 permanent teeth) stored as versioned assets in the backend; morph targets for cusp height/width. Library format documented so technicians can import their own libraries later.

**Acceptance:** end-to-end crown on fixture prep passes all QC gates; margin fit: max gap between crown margin and margin spline ≤ 10 µm; simulated seating (boolean crown ∩ prep die) shows zero penetration beyond configured interference; thickness gate blocks a deliberately thin design; full redesign reproducible from journal (identical hashes).

### Phase 5 — Inlay / Onlay

- Cavity-driven variant of the crown pipeline: margin line traces the cavity outline; inner surface = cavity offset with insertion-axis blockout; outer surface = occlusal anatomy patch blended into surrounding tooth surface (curvature-continuous boundary blend)
- Proximal box handling (Class II): separate contact adaptation for the box walls
- Onlay = inlay + cusp-coverage regions selected on the tooth; thickness rules switch to onlay minimums

**Acceptance:** inlay on a fixture MOD cavity passes QC; boundary blend is G1-continuous (dihedral angle < 5° along seam); seating simulation clean.

### Phase 6 — Bridge

- Multi-unit case setup: abutments (crown pipeline per abutment, shared insertion axis) + pontics (library teeth, gingival interface: hygienic/ovate/modified-ridge-lap against gingiva mesh with configurable relief/pressure)
- Connectors: auto-placed between units, editable cross-section curves (2 closed 2D profiles), live cross-section area readout, gate enforces material minimum area per connector position (anterior/posterior)
- Framework mode (reduced anatomy for veneering) vs full-contour mode
- Whole-bridge QC: single watertight solid, per-unit thickness, per-connector area, per-abutment margin fit

**Acceptance:** 3-unit posterior bridge on fixtures passes all gates; connector area gate blocks a 5 mm² posterior connector; pontic-gingiva relation matches configured relief within ±20 µm.

### Phase 7 — Export & Manufacturing Handoff

- Binary STL export (watertight, outward normals, mm units); optional PLY with color
- **Independent backend re-validation:** server loads exported bytes, re-runs every QC gate with the Node kernel; only then is the file released. Any mismatch between client and server QC = hard failure + bug report payload
- QC report: human-readable PDF-ready HTML + machine-readable JSON (all gate results, parameters used, material profile version, kernel version, journal hash) — the traceability document for the lab
- Case archive export/import (single file: scans + journal + settings) for support and inter-lab transfer

**Acceptance:** exported crown STL re-imports as watertight/manifold; QC JSON schema validated; tampered export bytes are rejected by re-validation; archive round-trip reproduces identical case state.

### Phase 8 — Polish & Hardening

- Full i18n pass (EN/HU/DE/ES), keyboard shortcuts + command palette, onboarding tour (pattern from Odontogram module)
- Performance pass *without* accuracy regression: worker-pool tuning, BVH caching, render LODs — golden files must remain byte-identical
- Crash-safe autosave/recovery, telemetry-free error reports (local log bundle)
- Security: local auth (single-user default), backend input validation on every route (Fastify schemas)
- Beta with 2–3 dental technicians; structured feedback loop

### Phase 9 — Design on the real case geometry (post-MVP, [ADR-022](docs/adr/022-design-inputs-from-the-case-geometry-provenance.md))

- Typed geometry provenance (`case` / `placeholder` / `demo-fixture`) on every QC-relevant input; a gate measured on a non-case input fails closed (acknowledgeable, journaled) — never a silent pass
- Neighbour and antagonist capture from the case's own arch scans (pick + bounded region, oriented by margin and insertion axis); contact gates measured on them
- Tooth library anatomy fetched by the client (placeholder fallback, labelled); premolar/molar library assets
- Bridge built from the case: per-abutment units on the shared axis, pontic against the gingiva scan with a fitted ridge crest, auto-placed connectors; the 14-15-16 fixture kept as an explicit demo mode
- Bridge/crown/cavity stage ops journal their input hashes

**Status:** Task 1 landed (2026-10-19). Provenance is typed and journaled, the crown/inlay contact and onlay covered-cusp gates fail closed on stand-ins, every stand-in is disclosed in its panel, the export banner and traceability document follow provenance, and the server refuses untraceable `case` claims. Task 2 (the cavity neighbour-side fix, with a pinned off-origin regression) landed the same day. Task 3 (2026-10-20, kernel 0.28.0): crown and inlay neighbours are captured from the case's arch scan (one pick per side, a window oriented by the margin and insertion axis, closed into a solid), the opposite-arch scan is used as the crown antagonist after explicit confirmation, every capture is journaled and replayed, and the server traces `case` contact claims to the journal; on real `arch-case-01` the crown contact gate is measured against captured 12 / 21. Task 4 (2026-10-24): the crown panel fetches and verifies the tooth-library asset for its FDI and shows it; the built-in template stays the default and the library template is an opt-in, journaled choice, because the library anatomy is not yet fitted to the margin (tracked-pending: cervical fit). The library now covers every premolar and the first + second molars, and each asset declares how it was produced. Task 5 (2026-10-24, kernel 0.29.0): the ridge crest is fitted from the gingiva scan (normal-PCA axis + circle fit, residual bound disclosed in the pontic-relief gate). Task 6 (2026-10-25, kernel 0.30.0): a bridge can be built from the case. Its target scan, confirmed margins, shared axis and gingiva scan go through the worker jobs, with a new closed pontic unit and connectors placed against the built units. On a new closed-form 14-15-16 arch case, every pontic style passes all 11 gates, and every stage op journals the case inputs it consumed. The fixed demonstration bridge is now an explicit demo mode whose every gate fails closed, so it cannot be exported. The server traces a bridge's `case` claim to the journal. Task 7 (2026-10-25, kernel 0.31.0) closes the phase. Through the real UI, a bridge built from the arch case passes all 11 gates and the server releases its export; the demo bridge is refused; on real `arch-case-01` the crown's neighbours are captured by canvas pick. The self-intersection predicate's false positives on near-coplanar faces are fixed. **Phase 9 is complete**, apart from the open items in [docs/demos/phase-9.md](docs/demos/phase-9.md): the crown intaglio on an open full-arch scan, a real bridge scan, a real inlay scan, tooth segmentation, and the cusp watershed.

**Acceptance:** no gate can pass on a stand-in; crown contacts measured against captured neighbours on real `arch-case-01`; a real-path 3-unit bridge on a closed-form arch fixture passes all gates; all existing kernel / pipeline golden files byte-identical (a traceability golden whose release now declares a stand-in moves only with a documented note). Detailed plan: [`docs/plans/phase-9-real-case-geometry.md`](docs/plans/phase-9-real-case-geometry.md).

### Phase 10 — The crown on the real scan (post-MVP, [ADR-023](docs/adr/023-closed-prep-die-from-an-open-scan-and-cervical-fit.md))

- A closed prep die extracted from an open intraoral scan. The kept scan surface is verbatim, and the synthetic closure carries a measured clearance certificate. The intaglio, the seating gate and the server re-validation all use this die.
- Library anatomy fitted to the confirmed margin (cervical fit, margin-following shell trim); the library template becomes the crown default when it fits

**Status:** Task 1 landed (2026-10-27, kernel 0.32.0): `extractPrepDie` builds a closed, certified prep die from an open scan. The kept scan surface is verbatim, rim folds are repaired, and the clearance certificate is exact on the closed-form fixture. On real `arch-case-01` it works for teeth 11, 12 and 21. Task 2 landed (2026-10-27, kernel 0.33.0): the crown's first stage is now **Prepared die**. The intaglio, the anatomy height, seating QC and the export's die all use that die. Both sides cut it from the scan's persisted (float32) form, and the export re-extracts it server-side, refusing a die that differs. On real `arch-case-01` tooth 11 the intaglio is built on the extracted die through the UI. Task 3 landed (2026-10-28): the open-arch crown runs through the real controller and its stage hashes are pinned. The die is certified (clearance 1.17 mm), and the engine, pipeline and server cut the same die. With the built-in template, seven of eight gates pass. The cervical wall fails honestly at 0.20 mm, which is the plane-trim wedge that the cervical fit (Task 4) addresses. Task 4 landed (2026-10-28, kernel 0.34.0, asset 1.2.0). Templates declare a cervical ring. The kernel fits it to the margin's emergence loop, and the shell trims along it. On the Phase 4 shoulder die the fitted library premolar passes self-intersection, minimum wall (601 µm) and seating; unfitted, it fails them. The placeholder incisor is too thin bucco-lingually for a round die, so that is an open item, and the acceptance uses a premolar site. Task 5 landed (2026-10-30, kernel 0.36.0): the fitted library template is the crown default. It falls back to the built-in template, with the reason shown, when the fit is refused or its residual exceeds 50 µm. On the open-arch case (premolar 15, captured neighbours) **every crown gate passes**: the wall is 643 µm, seating interference is 6·10⁻²⁰ mm³, and the fit residual is 8 µm. Kernel 0.35.0 (in between) made every transcendental platform-independent, and the Linux CI unit suite passes for the first time. Task 6 landed (2026-10-31): through the real UI, the open-arch crown passes all eight gates with no acknowledgement, and the server re-extracts the die and releases the export. On real `arch-case-01` tooth 11 the crown runs to QC, where only the wall and seating gates fail (the tooth is unprepared). **Phase 10 is complete**, apart from the open items in [docs/demos/phase-10.md](docs/demos/phase-10.md): a fold-free emergence offset for dense real margins, the placeholder incisor's proportions, the axis suggestion's tie-break, and a real prepared-tooth scan.

**Acceptance:** a crown on a closed-form open-arch prep case passes every crown gate through the real path. On real `arch-case-01` the die extraction and the intaglio succeed; the unprepared tooth's later gates report honestly. The server re-extracts the die. Existing goldens stay byte-identical. Detailed plan: [`docs/plans/phase-10-crown-on-the-real-scan.md`](docs/plans/phase-10-crown-on-the-real-scan.md).

### Phase 11 — The library template on real margins (post-MVP, [ADR-024](docs/adr/024-fold-free-emergence-outline-and-axis-tie-break.md))

- A fold-free emergence outline: the exact outer boundary of the margin's projection dilated by the emergence offset, so the cervical fit takes dense real margins
- The axis suggestion's tie-break resolves toward the ROI normal, so a symmetric prep needs no correction
- Placeholder incisors with textbook cervical proportions (library asset 1.3.0); every served asset version stays verifiable
- CI: the golden suite runs once; the `phase3` drag flake is root-caused before any fix

**Status:** complete (2026-11-08). Task 1 (kernel 0.37.0): the emergence outline is the exact dilation of the margin's projection, and on real `arch-case-01` tooth 11 the fit no longer refuses the margin. Task 2 (kernel 0.38.0): the pole is an axis candidate and ties resolve toward it, so the open-arch axis is +Z with no slider. The refine cap stays on the sweep's winner, so no suggestion gets worse (a golden asserts it on the real scan). Task 3 (asset 1.3.0): the incisors have textbook cervical proportions, and 1.1.0, 1.2.0 and 1.3.0 are all served and verified. Task 4: measured verdicts. The fitted library incisor on the open-arch case passes seven of eight gates, and the minimum wall fails because the die is a round premolar preparation. On real tooth 11 the fit runs and refuses the margin over the bound (`fitOverBound`, 135–178 µm), mostly because the outline carries the margin's interproximal height scallop. Task 5: CI runs the golden suite once. The `phase3` flake's candidate cause was refuted by measurement and the flake is made diagnosable. Open items: [docs/demos/phase-11.md](docs/demos/phase-11.md).

**Acceptance:** on real `arch-case-01` tooth 11 the cervical fit no longer refuses the margin (fitted within 50 µm, or refused `fitOverBound` with the measured residual); the open-arch axis is suggested within 0.5° with no correction; a crown on 11 with the fitted library incisor passes every gate on the open-arch case, or its measured verdict is documented; cases referencing 1.1.0 / 1.2.0 keep verifying; pins move only under the three named changes. Detailed plan: [`docs/plans/phase-11-library-template-on-real-margins.md`](docs/plans/phase-11-library-template-on-real-margins.md).

### Phase 12 — The library template fitted on a real margin (post-MVP, [ADR-025](docs/adr/025-continuous-outline-height-and-adaptive-cervical-ring.md))

- A continuous emergence-outline height: the margin's height at the same azimuth, so the outline has no steps in filled concavities
- The cervical fit refines the template's cervical ring adaptively, splitting edges whose chords cannot follow the outline within the bound, with the template's shape unchanged before the fit

**Status:** complete (2026-11-11). Task 1 (kernel 0.39.0): the outline height is the margin's at the same azimuth, continuous, each point's own height at its azimuth; no golden pin moved. Task 2 (kernel 0.40.0): the fit splits template ring edges whose chords cannot follow the outline within the bound, the shape unchanged, and fits that met the bound are byte-identical. Task 3: on real `arch-case-01` tooth 11 the **fitted library incisor 1.3.0 is placed** (49.1 µm golden, 49.5 µm e2e, against 50 µm). QC on the unprepared tooth fails wall, seating and the mesial contact (the morph's root-find on the rough captured patch), plus, in the e2e placement, self-intersection, all asserted. Also: the `phase3` drag flake root-caused from a CI trace (a 30 s budget on software WebGL), a heuristic property-test bound replaced by a provable one, and CI memory diagnostics after a runner-image change. Open items: [docs/demos/phase-12.md](docs/demos/phase-12.md).

**Acceptance:** on real `arch-case-01` tooth 11 the fitted library incisor is placed within 50 µm (or the measured verdict is documented); the outline height is continuous and equals each margin point's own height at its azimuth; fits that already met the bound are byte-identical; the real crown's later gates report honestly; pins move only under kernel 0.39.0 and 0.40.0. Detailed plan: [`docs/plans/phase-12-continuous-outline-and-adaptive-ring.md`](docs/plans/phase-12-continuous-outline-and-adaptive-ring.md).

### Phase 13 — Verified contacts and fit headroom on the real crown (post-MVP, [ADR-026](docs/adr/026-verified-contact-targets-and-ring-split-tolerance.md))

- The morph's contact targets are verified on the target level set, or flagged; a contact provided only by a capture's synthetic closure fails the contact gate
- The cervical fit splits its ring to half the bound, for headroom under the unchanged bound
- The real crown's self-intersection, located and fixed

**Status:** complete (2026-11-13). Task 1 (kernel 0.41.0): the contact root-find finishes by level-set projection and verifies its target to 1e-6 mm, so a miss is always flagged. A target only a capture's closure supports is flagged and fails the gate. On real tooth 11 the mesial contact's 65 µm unflagged drift becomes a stated failure, and the P4 standin's contacts reach target (6.6 µm → 0). Task 2 (kernel 0.42.0): the fit splits to 25 µm, so real tooth 11 fits at 23.8 µm (golden) and 24.9 µm (e2e) against 50 µm. Task 3 (kernel 0.43.0): the shell's margin seam paired its rims by index and folded through the intaglio when a rim was sampled non-uniformly. It now pairs them by azimuth, and real tooth 11 has no self-intersection in the golden or the e2e. QC on the unprepared tooth fails wall, seating and contact, each for a stated, asserted reason. Open items: [docs/demos/phase-13.md](docs/demos/phase-13.md).

**Acceptance:** no contact misses silently; converged contacts are byte-identical (the exceptions measured and named); real tooth 11 fits with ≤ 25 µm; the self-intersection is located and resolved; the real crown's gates report honestly; pins move only under 0.41.0–0.43.0, each proven. Detailed plan: [`docs/plans/phase-13-verified-contacts-and-fit-headroom.md`](docs/plans/phase-13-verified-contacts-and-fit-headroom.md).

### Phase 14 — Crown height from the neighbours; the contact in its clinical band (post-MVP, [ADR-027](docs/adr/027-crown-height-from-the-neighbours-occlusal-level.md))

- With no antagonist, the crown's height comes from the captured neighbours' occlusal level, lifted to cover the intaglio; the lift is reported
- The proximal contact vertex lies in the profile's height band (incisal third anteriorly, occlusal/middle thirds' junction posteriorly)

**Status:** complete (2026-11-16).
- **Task 1 (kernel 0.44.0).** Without an antagonist the placed crown had no height datum. On real tooth 11 it stood 11.68 mm above the margin, where the scan's own teeth stand 5.6 mm.
  - The crown's top is now placed at the neighbours' level, interpolated at the site. It is lifted until every intaglio point lies under the occlusal minimum wall along the axis, and the lift is shown as insufficient occlusal reduction.
  - A neighbour peak that the capture window may have cut falls back to the old scale, with the reason shown.
  - A new consistent open-arch lane puts the crown exactly at the neighbours' level.
- **Task 2 (kernel 0.45.0).** The proximal contact vertex is chosen in the tooth's height band, when a datum set the height.
  - On real tooth 11 both contacts now reach 21's and 12's real surface, and the contact gate passes. Only the unprepared tooth's wall and seating gates fail.
  - On the consistent lane every gate passes.

Open items: [docs/demos/phase-14.md](docs/demos/phase-14.md).

**Acceptance:** the crown stands in the arch (at the neighbours' level, or at the intaglio floor with the shortfall reported); a too-tall preparation is named; a truncated datum falls back with its reason; the proximal contact lies in its band; the real crown's gates report honestly; pins move only under 0.44.0 and 0.45.0, each proven. Detailed plan: [`docs/plans/phase-14-crown-height-from-the-neighbours.md`](docs/plans/phase-14-crown-height-from-the-neighbours.md).

### Phase 15 — Milling tool compensation; the intaglio on a wavy margin (post-MVP, [ADR-028](docs/adr/028-milling-tool-compensation-of-the-intaglio.md), [ADR-029](docs/adr/029-the-intaglio-follows-a-wavy-margin.md))

- The intaglio of a milled crown is widened only where the chosen ball-end tool cannot reach; tool and enlargement factor are chosen per crown, journaled, and checked again on the server
- The intaglio of every new crown and bridge follows a wavy margin instead of being cut at one height
- Two new soft crown gates: `toolAccess` (the material the tool would leave) and `cementGap` (the distance from the intended gap); QC refuses an intaglio that is not the crown's own

**Status:** complete in software (2026-12-30). **Not proven on a machine**: the author mills test crowns before labs use it.
- **Tasks 1–7 (kernel 0.46.0).** On a sharp synthetic die with a 1.5 mm margin drop, the 1.0 mm tool at factor 1.25 needs 0.137 mm of extra gap at most, and `toolAccess` passes with 11 µm for both approaches.
- **Tasks 9–11 (kernel 0.47.0).** The old skirt lay up to 0.45 mm from the tooth, or up to 0.25 mm inside it. On teeth 11, 12 and 21 it now lies 0 to 65 µm from it. The geometry goldens of crowns and bridges moved, by the user's decision.
- **Real tooth 11 (unprepared).** `toolAccess` fails with 53 µm and a clipped relief; wall and seating fail as before, because there is no room for a crown. No real prepared tooth was available.
- **Time at 20 µm.** The sharp die takes about 85 s in Node and in the browser. Tooth 11 takes 249 s in Node and 257 s in the browser, but 771 s there if the neighbours were captured first; the cause is open.

Open items: [docs/demos/phase-15.md](docs/demos/phase-15.md).

**Acceptance:** ADR-028 and ADR-029, sections "Acceptance". Open: ADR-028 number 10, test crowns on a real machine. Detailed plan: [`docs/plans/phase-15-milling-tool-compensation.md`](docs/plans/phase-15-milling-tool-compensation.md).

---

## 5. Repository Layout

```
dq-dental-cad/
├── apps/
│   ├── client/                 # React app
│   │   └── src/
│   │       ├── ui/             # React components (panels, wizard, dialogs) — NO geometry math here
│   │       ├── engine/         # SceneManager, ToolManager, CaseStore (imperative TS)
│   │       ├── state/          # zustand stores (UI-facing snapshots)
│   │       └── i18n/
│   └── server/                 # Fastify + Prisma + SQLite
├── packages/
│   ├── kernel/                 # ★ Float64 geometry core — pure TS, zero DOM/Three imports
│   │   └── src/{halfedge, curvature, geodesic, spline, sdf, offset, boolean, bvh, measure, undercut}/
│   ├── kernel-workers/         # Worker entrypoints + Comlink wiring (browser & Node)
│   ├── io/                     # STL/PLY parsers & writers (pure TS)
│   ├── cad-pipeline/           # Restoration stages (inner surface, anatomy, morphing, shell, QC gates)
│   ├── clinical-profiles/      # Material profile schemas + shipped defaults (JSON)
│   ├── tooth-library/          # Anatomy assets + loader
│   └── shared-types/           # CaseDocument, Operation, QcReport types (client+server)
├── test-fixtures/              # Git LFS: synthetic + real scan fixtures + golden outputs
├── docs/                       # ADRs, demo recordings, QC gate definitions
├── CLAUDE.md
└── PLAN.md
```

Dependency rule (enforced with eslint-plugin-boundaries): `ui → engine → kernel-workers → kernel`; `kernel` and `io` import nothing from upper layers, nothing from Three.js.

---

## 6. Accuracy & Reliability Strategy (cross-cutting)

These are non-negotiable invariants. CLAUDE.md repeats them as hard rules.

1. **Float64 kernel.** All coordinates, transforms, and intermediate math in the kernel and pipeline are Float64. Float32 appears only in render-copy buffers created at the engine boundary.
2. **Deterministic, versioned operations.** Same inputs + same params + same kernel version ⇒ bit-identical outputs. No `Math.random` without seeded RNG; no time-dependent logic; worker scheduling must not affect results (operations are pure functions of their inputs).
3. **Journal reproducibility.** Replaying a case journal reproduces every stage hash. CI replays fixture journals on every commit.
4. **QC gates block export.** Watertight, manifold, no self-intersections, min thickness, connector area, margin-fit deviation, seating penetration. Gates can be *acknowledged* (journaled, shown in report) but never silently skipped.
5. **Dual validation.** Client computes, server independently re-validates with the same versioned kernel before releasing files.
6. **Error bounds are documented.** Every approximating algorithm (SDF offset, marching cubes, decimated LODs) states its bound in code docs and surfaces it in the QC report where relevant.
7. **No silent data mutation.** Unit rescaling, repair, normal flips — all require user confirmation and are journaled.
8. **Testing pyramid:**
   - Property-based tests (fast-check) for kernel math (e.g. offset(offset(m, d), −d) ≈ m within bound)
   - Analytic golden tests (spheres, cylinders, tori with closed-form answers)
   - Golden-file regression on real fixtures (hash-compared)
   - Fuzzing for parsers (structured + random corpus)
   - E2E (Playwright): full crown/inlay/bridge design flows on fixtures, asserting QC JSON
   - Target: kernel/io/cad-pipeline ≥ 90% line coverage; every bug fix adds a regression fixture
9. **Regulatory posture (documented, not blocking):** design outputs are operator-verified proposals; the QC report + journal provide traceability. Keep an ADR on MDR/FDA classification implications before any commercial release; the architecture (journaling, dual validation, versioned profiles) is built to support a future QMS.

---

## 7. Non-Functional Requirements

- Handle meshes up to ~5 M triangles (full-arch scans) — streaming parse, worker-side storage, render LODs
- UI thread never blocked > 50 ms; all kernel jobs cancellable with progress
- Startup < 5 s; case open < 10 s for typical case (3 scans)
- Works fully offline; no external network calls at runtime
- Browser target: Chromium + Firefox latest; WebGL2 required; SharedArrayBuffer optional (fallback to transfer)

---

## 8. Milestone Summary

| Milestone | Phases | Outcome |
|---|---|---|
| M1 "Trustworthy viewer" | 0–1 | Load, inspect, measure, section any STL/PLY reliably |
| M2 "Kernel proven" | 2 | Geometry core with analytic-verified accuracy |
| M3 "Margin master" | 3 | Case setup, margin line, insertion axis on real preps |
| M4 "First crown" | 4 | End-to-end crown passing QC, exportable |
| M5 "Full restorative set" | 5–6 | Inlay/onlay + bridge |
| M6 "Lab-ready" | 7–8 | Manufacturing handoff, QC reports, beta feedback |
| M9 "Case-true" | 9 | Every QC verdict measured on the patient's own geometry, or explicitly not |

Suggested order of implementation inside every phase: kernel/pipeline code + tests first, UI tool second, e2e last.

---

## 9. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Boolean/offset robustness on dirty real-world scans | Mandatory intake repair + manifold-3d (guaranteed-manifold outputs) + gate re-validation; keep a corpus of "nasty" scans as fixtures |
| Margin auto-detection quality varies by scanner | Always editable spline; auto is a proposal, never final; collect failure cases into fixtures |
| WASM/worker memory ceilings on huge arches | Streaming, region-of-interest cropping for prep work, LFS-tested 5 M-triangle fixture in CI |
| Scope creep toward full exocad clone | Phase gates + this plan; new features require an ADR |
| Float64 → Three.js Float32 visual artifacts on far-from-origin coords | Re-center scene at case bbox centroid; render copies are local-frame |
| Tooth library licensing | Start with openly licensed/self-made anatomy set; document provenance per asset |

---

## 10. Future Roadmap (post-M6)

- Virtual articulator (static → semi-adjustable), dynamic occlusion (FGP)
- AI margin proposal (train on collected editable-margin corrections)
- Implant abutment & screw-retained workflows
- Telescope/bar constructions (ties into Odontogram state vocabulary)
- Integration: case handoff from DentalQuoteCreator (patient/quote link) and DQ-Dental-Techniq (lab worksheet ↔ CAD case)
- Intraoral scanner direct import (3Shape/Medit open formats)
- Printing/milling connectors (CAM handoff presets)
