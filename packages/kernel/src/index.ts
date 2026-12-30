// packages/kernel — Float64 geometry core (halfedge mesh, curvature, offsets, booleans).
// Pure TS. No DOM, no Three.js. Populated starting Phase 2.
//
// `.ts`-extension re-exports below: see boolean/manifold.ts's module doc —
// this file is reachable via native Node module resolution (through
// kernel-workers' manifoldSmoke job), which requires literal `.ts`
// specifiers rather than this repo's usual `.js` suffix.

/** Kernel package version, surfaced through the server health check. Bumped as the kernel evolves.
 * See docs/CHANGELOG-kernel.md for what changed at each bump — 0.2.0
 * (Phase 2 Task 11): fillSmallHoles' curvature-continuity upgrade. 0.2.1
 * (Fix batch, post-Task-12): metadata-only — golden file gained a recorded
 * manifoldVersion field; no kernel-ops hash changed. 0.2.2 (Phase 3 Task 1
 * housekeeping): metadata-only again — the standalone intake/curvature/
 * offset goldens (test-fixtures/{intake,curvature,offset}/*.golden.json)
 * gained kernelVersion (+manifoldVersion for offset) fields; every hash
 * unchanged. 0.3.0 (Phase 3 Task 3): NEW op — the register/ module
 * (coarseAlignFromPointTriples + icpRefine/icpRefineIteration) — minor
 * bump per the undercutScan (0.0.0 -> 0.1.0) precedent for a brand-new op;
 * the kernel-ops golden gained one new pinned entry ("icpRegister"), every
 * other entry unchanged. 0.4.0 (Phase 3 Task 4): NEW op — the margin/
 * module (proposeMarginLoop: curvature-ridge (k2) bidirectional crest walk
 * + curvature-adaptive anchor simplification) — same "brand-new op, minor
 * bump" precedent; the kernel-ops golden gained one new pinned entry
 * ("proposeMargin"), every other entry unchanged. 0.4.1 (Phase 3 Task 7):
 * dentist hand-traced reference margins committed (acceptance inputs) — no
 * kernel change. 0.5.0 (Phase 3 Task 8 tuning): `margin/marginRidge.ts` gains
 * `MARGIN_MIN_RIDGE_COMPONENT_SIZE` — `findRidgeStart` now ignores isolated
 * curvature-noise components below this size when picking the "nearest
 * ridge locus" to a seed (measured necessary for the Task 8 acceptance
 * harness's reference-derived seeds; see that constant's own doc). Verified
 * a NO-OP for every existing kernel-ops.json entry (byte-identical
 * regeneration diff) — bumped anyway per this repo's tuning-discipline
 * convention (a real algorithm change, even where currently a no-op for
 * pinned seeds, goes through the same bump+changelog workflow). 0.6.0
 * (Phase 3 Task 9): NEW op — the axis/ module (`suggestInsertionAxis`/
 * `suggestInsertionAxisForRegions`: ROI extraction via a multi-source
 * Dijkstra vertex ball around a margin loop, deterministic coarse->fine
 * Fibonacci-hemisphere direction search scored by `undercutScanBatch`
 * restricted to the ROI — see axis/suggestInsertionAxis.ts for the full
 * method, objective, and tie-break) — same "brand-new op, minor bump"
 * precedent as undercutScan/icpRegister/proposeMargin; the kernel-ops
 * golden gained one new pinned entry ("suggestAxis"), every other entry
 * unchanged. 0.7.0 (Phase 3 Task 10): NEW op — the blockout/ module
 * (`blockoutPreview`: display-only undercut blockout preview, "virtual
 * wax" — per-region triangle SELECTION via `undercutScanIndices`, then a
 * FRESH, independent per-vertex `sampleDepthAlongAxis` horizon sample for
 * every selected triangle's vertex, displacing it to
 * `original + axis * depth` — see blockoutPreview.ts for the full
 * derivation, scope boundary, and `@errorBound`) — same "brand-new op,
 * minor bump" precedent as undercutScan/icpRegister/proposeMargin/
 * suggestAxis; the kernel-ops golden gained one new pinned entry
 * ("blockoutPreview"), every other entry unchanged. Also adds
 * `undercut/undercutScan.ts`'s `sampleDepthAlongAxis` — the existing
 * `depthFromSample` internal made public, no behavior change to any
 * existing function. */
/** Fix batch (Important 13): drops the WALL-CLOCK `elapsedMs` field from the
 * kernel-ops golden's `suggestAxis` `meta` — the timing was never a
 * kernel-algorithm output (no hash depended on it), only a diagnostic
 * embedded in the committed golden file, which made every regeneration
 * byte-non-reproducible for no numerical reason. No kernel algorithm or
 * output hash changes — see docs/CHANGELOG-kernel.md's `[0.7.1]` entry.
 * 0.8.0 (Phase 4 Task 1): two NEW ops, `offset/offsetMesh.ts`'s
 * `offsetMeshRoi` (die-offset ROI-band perf fix) and `margin/band.ts` (the
 * margin-band primitive) — see docs/CHANGELOG-kernel.md's `[0.8.0]` entry
 * for the full writeup, including why neither gained a `kernel-ops.json`
 * pin yet. Every existing golden hash is byte-identical to 0.7.1.
 * 0.9.0 (Phase 4 Task 3): NEW op — `offset/innerSurfaceOffset.ts`'s
 * `innerSurfaceOffsetRoi` (the crown two-zone cement-gap inner surface: a
 * spatially-varying outward offset F(x) = signedDistance(x) - gap(h(x)) = 0
 * with a C1 smoothstep blend between the marginal-gap and cement-gap zones,
 * height field `h` = Euclidean distance to the margin loop, extracted by
 * SDF -> marching cubes restricted to the prep ROI — see that module's doc
 * for the height-field design decision and `@errorBound`). Same "brand-new
 * op, minor bump" precedent as `offsetMeshRoi`/`margin/band.ts` (0.8.0):
 * every existing golden hash is byte-identical to 0.8.0 (no `kernel-ops.json`
 * pin added — the op is regression-pinned by its own analytic determinism/
 * hash tests, matching the 0.8.0 precedent). See docs/CHANGELOG-kernel.md's
 * `[0.9.0]` entry.
 * 0.10.0 (Phase 4 Task 4): NEW op — `offset/innerSurfaceSolid.ts`'s
 * `buildInnerSurface` (the FULL crown inner surface: the two-zone offset +
 * SOLID undercut blockout — a per-axis-column running-minimum "draft-close" of
 * the cement-gap field, self-consistent BY CONSTRUCTION (re-scan finds zero
 * facing/draft undercut) — + SKIRT-TO-MARGIN, stitching the intaglio's open
 * boundary exactly onto the confirmed margin polyline so the ≤10 µm margin-fit
 * acceptance holds by construction). Same "brand-new op, minor bump" precedent
 * as `innerSurfaceOffsetRoi` (0.9.0): every existing golden hash is
 * byte-identical to 0.9.0 (no `kernel-ops.json` pin added — the op is
 * regression-pinned by its own analytic determinism/committed-hash tests). See
 * docs/CHANGELOG-kernel.md's `[0.10.0]` entry.
 * 0.11.0 (Phase 4 Task 5): NEW op — `anatomy/placement.ts`'s
 * `solveAnatomyPlacement`/`buildPlacementTransform`/`placeMesh` (+ the manual
 * override helpers): the deterministic, closed-form anatomy-placement transform
 * solve (build a case target frame from the margin/insertion-axis/neighbours/
 * antagonist, align the library tooth's canonical frame to it via the existing
 * `coarseAlignFromPointTriples` Kabsch, scale anisotropically to fill the
 * inter-neighbour + margin-to-antagonist space). Pure transform math reusing
 * `register/`; introduces NO new golden-pinned kernel-op output (regression-
 * pinned by its own analytic/determinism/committed-hash tests — same "brand-new
 * op, minor bump, existing goldens byte-identical" precedent as 0.9.0/0.10.0).
 * See docs/CHANGELOG-kernel.md's `[0.11.0]` entry.
 * 0.12.0 (Phase 4 Task 6): NEW ops — the `rbf/` module (`solveDense`: a
 * deterministic dense LU-with-partial-pivoting Float64 linear solver; `fitRbf`/
 * `evaluateRbf`/`applyRbfDisplacement`: a φ(r)=r biharmonic RBF displacement
 * interpolant with a degree-1 polynomial term) and `anatomy/morph.ts`'s
 * `planAnatomyMorph`/`solveAnatomyMorph`/`morphAnatomy`: the adaptation/morphing
 * stage — deform the placed library tooth to satisfy proximal + antagonist
 * contacts (targets from the profile) while pinning the cervical seal, via the
 * RBF driven by contact + anchor control points and solved by the DIRECT
 * deterministic solver (same constraints+params+version ⇒ byte-identical
 * morphed mesh). The morph carries a measured contact-residual `@errorBound`.
 * Same "brand-new op, minor bump, existing goldens byte-identical" precedent as
 * 0.11.0 (regression-pinned by its own analytic/determinism/committed-hash
 * tests + the synthetic morph golden; no `kernel-ops.json` pin added). See
 * docs/CHANGELOG-kernel.md's `[0.12.0]` entry.
 * 0.13.0 (Phase 4 Task 7): NEW ops — `shell/shell.ts`'s `constructShell` (join
 * outer anatomy + inner intaglio at the margin-band seam into a watertight
 * crown shell, validated through the manifold-3d wrapper; a CLOSED morphed
 * tooth is trimmed to the margin first, so the pipeline connects closed tooth →
 * watertight shell with the intaglio seal preserved), `measureWallThickness`
 * (grid-DENSE inner↔outer min wall thickness with a reported sampling gap the
 * gate folds into pass/fail), and `autoThickenOuter` (bounded outward
 * thickening of thin walls). `constructShell`'s output goes
 * through manifold-3d's Float32 boundary (cleanupMesh), so its hash is pinned
 * in the manifoldVersion-guarded `kernel-ops.json` golden (a DELIBERATE golden
 * change — the shell op is added to the snapshot this version); the two
 * pure-Float64 ops are regression-pinned by their own analytic/determinism
 * tests. See docs/CHANGELOG-kernel.md's `[0.13.0]` entry.
 * 0.14.0 (Phase 4 Task 8): NEW ops — the `sculpt/` module
 * (`applySculptStroke`/`applySculptGesture`: deterministic add/remove/smooth
 * freeform brushes — exact-Float64 radial-falloff `(1−t²)²` vertex displacement
 * along the pre-stroke area-weighted vertex normal (add/remove) or toward the
 * one-ring centroid (smooth), applied to the OUTER surface only; a fold guard
 * clamps by deterministic bisection any displacement that would flip/degenerate
 * an affected triangle, so a stroke never tears the watertight shell; and
 * `computeShellLock`: geometric+topological identification of the LOCKED fit
 * surface — inner intaglio (distance-to-inner) + seam outer cervical rim
 * (one-ring growth) — so the ≤10 µm margin fit survives sculpting). Pure Float64
 * (no manifold-3d boundary); same "brand-new op, minor bump, existing goldens
 * byte-identical" precedent as 0.9.0–0.13.0's pure-Float64 ops (regression-
 * pinned by its own analytic/determinism/committed-hash tests; no
 * `kernel-ops.json` pin added). See docs/CHANGELOG-kernel.md's `[0.14.0]` entry.
 * 0.15.0 (Phase 4 Task 12b): morph→shell coupling robustness. NEW op —
 * `shell/healOuterAnatomy.ts`'s `healOuterAnatomy` (SDF re-mesh at the zero level
 * set — self-intersections + degenerate slivers the RBF morph leaves are healed
 * BY CONSTRUCTION; reuses the offset pipeline, `@errorBound` = pitch/2 on the
 * OUTER only, intaglio untouched). CHANGED op — `shell/shell.ts`'s
 * `constructShell`: the CLOSED-outer trim is now a robust plane-CLIP a small
 * `marginTrimOffsetMm` occlusal to the finish line (the old centroid-discard
 * fragmented on a real morphed outer whose cervical surface wiggles across the
 * exact margin plane). The kernel-ops.json `constructShell` golden is
 * BYTE-IDENTICAL (its fixture passes an already-OPEN dome, which skips the trim
 * entirely — only the closed-outer path changed), so no `kernel-ops.json` diff;
 * both are regression-pinned by their own analytic/determinism tests. The
 * coupled crown-acceptance stage-hash golden (test/golden/crown-acceptance.test.ts's
 * byte-pinned hashes) DID change — deliberately: the standin now feeds the
 * MORPHED outer through the heal into the shell (the genuine coupled lineage),
 * replacing the synthetic dome. See docs/CHANGELOG-kernel.md's `[0.15.0]` entry.
 * 0.16.0 (Phase 5 Task 2): NEW op — the `cavity/` module
 * (`classifyCavityRegions`: classify the cavity surface enclosed by the
 * cavity outline into floor / axial-wall / proximal-box-wall regions
 * relative to the insertion axis — outline-edge-ring barrier flood fill for
 * the exact enclosed region, facing-threshold floor/wall split,
 * floor-step + proximal-direction box identification, all in the
 * `AxisRegion` currency; and `scanCavityUndercut`: the P3
 * `undercutScanIndices` primitive scoped to the cavity region — a cavity's
 * insertion-axis suitability). Pure Float64, no manifold-3d boundary; same
 * "brand-new op, minor bump, existing goldens byte-identical" precedent as
 * 0.9.0-0.15.0's pure-Float64 ops (regression-pinned by its own analytic
 * closed-form/determinism/committed-hash tests in cavity/regions.test.ts;
 * no `kernel-ops.json` pin added). See docs/CHANGELOG-kernel.md's
 * `[0.16.0]` entry.
 * 0.17.0 (Phase 5 Task 3): NEW op — `cavity/innerSurface.ts`'s
 * `buildCavityInnerSurface`: the inlay/onlay inner (fit) surface — the
 * two-zone cement-gap offset OFF THE CAVITY SURFACE + a solid undercut
 * blockout (draft-close along the insertion axis) + a skirt stitching the
 * fit-surface boundary onto the cavity-outline polyline (the ≤10 µm
 * margin-fit acceptance currency). Reuses the crown intaglio machinery
 * (`twoZoneGapField` / footpoint `distanceToClosedPolyline` / axis-frame
 * rotation / `skirtToMargin` / `flipOutwardIfNeeded`, exported from
 * offset/innerSurface{Offset,Solid}.ts for the reuse), restricted to the
 * cavity ROI; the ONE genuine difference is the crop (an outline-distance
 * band, not the crown's horizontal plane — a MOD outline is non-planar and
 * breaks through the proximal faces). Pure Float64, no manifold-3d boundary;
 * same "brand-new op, minor bump, existing goldens byte-identical" precedent
 * as 0.9.0-0.16.0's pure-Float64 ops (regression-pinned by its own analytic
 * closed-form / determinism / committed-sha256 tests in
 * cavity/innerSurface.analytic.test.ts; no `kernel-ops.json` pin added). See
 * docs/CHANGELOG-kernel.md's `[0.17.0]` entry.
 * 0.18.0 (Phase 5 Task 4): NEW ops — `cavity/occlusalPatch.ts`'s
 * `buildOcclusalPatch`: the inlay/onlay OUTER surface — an occlusal anatomy
 * patch over the cavity opening, boundary bit-exact on the cavity outline
 * (shared with the Task-3 fit surface for the Task-6 shell stitch),
 * G1-blended into the surrounding tooth along the OCCLUSAL SEAM segments via
 * a per-station cubic-Hermite buccolingual cross-sweep whose endpoint
 * tangents match the surrounding tooth normal (analytic G1); the proximal
 * BREAK-THROUGH segments are FREE boundaries (the proximal face zipped to the
 * outline U), never in the G1 measurement. And `cavity/seamDihedral.ts`'s
 * `measureSeamDihedral`: the blend-INDEPENDENT G1 measurable (max seam
 * dihedral, the < 5° phase acceptance), validated on closed-form cases
 * (flat→0 exact, wedge β→β exact, sphere→colatitude). Pure Float64, no
 * manifold-3d boundary; same "brand-new op, minor bump, existing goldens
 * byte-identical" precedent as 0.9.0-0.17.0's pure-Float64 ops
 * (regression-pinned by their own analytic closed-form / determinism /
 * committed-sha256 tests in cavity/occlusalPatch.test.ts +
 * cavity/seamDihedral.test.ts; no `kernel-ops.json` pin added). See
 * docs/CHANGELOG-kernel.md's `[0.18.0]` entry.
 *
 * 0.19.0 (Phase 5 Task 5): NEW op — `cavity/proximalContact.ts`'s
 * `adaptProximalContacts`: the Class II proximal box contact adaptation —
 * the occlusal patch's proximal faces adapt to the neighbouring teeth at the
 * profile's target penetration via a per-box 1-D bump displacement of the
 * proximal rim (deterministic fixed-iteration clamped Newton root-find
 * against the neighbour's signed distance; outline ring + seam anchor band
 * pinned BYTE-EXACTLY by construction — the pinned set is never written).
 * Achieved contact is MEASURED (closest-point vs the neighbour mesh), never
 * a prescription re-read; a clamped unreachable target reports an
 * honestly-large residual + warning. `buildOcclusalPatch` additionally
 * EXPOSES `proximalFaces` (a pure additive result field — the patch mesh
 * bytes and its committed sha256 pin are unchanged). Pure Float64, no
 * manifold-3d boundary; same "brand-new op, minor bump, existing goldens
 * byte-identical" precedent as 0.9.0-0.18.0 (regression-pinned by its own
 * closed-form / determinism / committed-sha256 tests in
 * cavity/proximalContact.test.ts; no `kernel-ops.json` pin added). See
 * docs/CHANGELOG-kernel.md's `[0.19.0]` entry.
 * 0.21.0 (Phase 5 Task 7): NEW op — `cavity/cuspCoverage.ts`'s
 * `identifyCuspRegions` (geometric cusp detection: local along-axis height
 * maxima on the occlusal surface, each grown into a cusp region) and
 * `extendOutlineOverCusp` (the ONLAY outline extension: the extended cavosurface
 * ring is the single BOUNDARY LOOP of `cavityRegion ∪ coveredCuspRegion` — the
 * coverage selection unions the covered cusp's occlusal surface into the
 * restoration; the shared cavity/cusp edges vanish, splicing the cavity outline
 * and the cusp crest into one ring). The extended outline feeds the WHOLE T3–T6
 * cavity pipeline UNCHANGED (an onlay = an inlay on the extended outline). Pure
 * Float64, no manifold-3d boundary; same "brand-new op, minor bump, existing
 * goldens byte-identical" precedent as 0.9.0-0.20.0's pure-Float64 ops
 * (regression-pinned by its own analytic closed-form / determinism /
 * committed-sha256 tests in cavity/cuspCoverage.test.ts; no `kernel-ops.json`
 * pin added). See docs/CHANGELOG-kernel.md's `[0.21.0]` entry.
 * 0.22.0 (Phase 6 Task 2): NEW op — `bridge/sharedAxis.ts`'s `assessSharedAxis`
 * (the FALSIFIABLE given-axis union+per-abutment undercut verdict for a bridge's
 * shared insertion axis) and `suggestSharedAxis` (the bridge axis suggestion =
 * `suggestInsertionAxisForRegions` + a uniform assessment readout). Pure
 * aggregation over the P3 `undercutScanIndices`/`unionRegions`/
 * `regionTriangleAreasMm2`/`suggestInsertionAxisForRegions` machinery (REUSED
 * verbatim — see sharedAxis.ts's reuse map); no manifold-3d boundary, no new
 * approximation. Same "brand-new op, minor bump, existing goldens byte-identical"
 * precedent as 0.9.0-0.21.0's pure-Float64 ops (regression-pinned by its own
 * analytic exact-zero / tilt-residual / determinism tests in
 * bridge/sharedAxis.test.ts; no `kernel-ops.json` pin added). The
 * crown-acceptance QC pin advances MECHANICALLY (the version string is embedded
 * in the QcReport JSON — metadata-only churn, all five geometry stage pins
 * byte-identical). See docs/CHANGELOG-kernel.md's `[0.22.0]` entry.
 * 0.23.0 (Phase 6 Task 3): NEW op — `bridge/ponticInterface.ts`'s
 * `shapePonticBase` (the deterministic per-style pontic-base CONSTRUCTION: the
 * base as an analytic offset of the ridge crest cylinder, `base = crest + t(φ)·n`,
 * with hygienic/ridgeLap/ovate target fields + honest patch partition) and
 * `measurePonticRelief` (the blend-independent MEASUREMENT: `signedClosestPoint`
 * per dense base sample, per-patch deviation-from-configured with the PRIMARY
 * acceptance patch strictly separate from the relieved/transition/outside
 * regions — validated closed-form against the analytic cylinder BEFORE it judges
 * any construction). Pure Float64; the base vertices are exact on the analytic
 * offset cylinder, the measurement inherits `signedClosestPoint`'s exact bound,
 * the mesh-vs-analytic gap is a one-sided inscribed-chord sagitta (surfaced as
 * `errorBoundMm`). No manifold-3d boundary; same "brand-new op, minor bump,
 * existing goldens byte-identical" precedent as 0.9.0-0.22.0's pure-Float64 ops
 * (regression-pinned by its own closed-form instrument-validation / per-style
 * ±20 µm / falsifiability / determinism tests in bridge/ponticInterface.test.ts;
 * no `kernel-ops.json` pin added). The crown/cavity-acceptance QC pins advance
 * MECHANICALLY (version string embedded in the QcReport JSON — metadata-only
 * churn, every geometry pin byte-identical). See docs/CHANGELOG-kernel.md's
 * `[0.23.0]` entry.
 * 0.24.0 (Phase 6 Task 4): NEW op — `bridge/connector.ts` (the bridge CONNECTOR:
 * editable/validated 2D cross-section profiles, a deterministic watertight ruled
 * LOFT via `orientNormalsConsistently`, and the fracture-strength gate value —
 * the EXACT closed-form minimum cross-section area of the ruled loft, since the
 * section area `A(t)=a·t²+b·t+c` is a quadratic in the axial parameter, so its
 * continuous minimum is closed-form with NO station-sampling error). A secondary
 * mesh-sectioning instrument (live readout) is validated to agree and carries an
 * honest station-spacing fail-safe (`guaranteedLowerBoundMm2`). Pure Float64; no
 * manifold-3d boundary (the unit+connector union is Task 6). Same "brand-new op,
 * minor bump, existing goldens byte-identical" precedent as 0.9.0-0.23.0's
 * pure-Float64 ops (regression-pinned by its own closed-form instrument-validation
 * / fail-safe-falsifiability / loft-watertight / determinism tests in
 * bridge/connector.test.ts; no `kernel-ops.json` pin added). The crown/cavity-
 * acceptance QC pins advance MECHANICALLY (version string embedded in the QcReport
 * JSON — metadata-only churn, every geometry pin byte-identical). See
 * docs/CHANGELOG-kernel.md's `[0.24.0]` entry.
 * 0.25.0 (Phase 6 Task 5): NEW op — `bridge/frameworkCutback.ts` (the FRAMEWORK
 * cutback: reduced anatomy for veneering — the outer surface offset inward by the
 * veneering space via a TOPOLOGY-PRESERVING tapered per-vertex normal displacement,
 * deliberately NOT an SDF/marching-cubes remesh so the fit surfaces + margin rim
 * survive BYTE-EXACT; the cutback tapers to 0 at the preserved-region boundary so
 * the marginal seal cannot open — `@errorBound` = the facet term `d·(1−cos φ)`,
 * always the safe direction). Pure Float64; no manifold-3d boundary (the unit union
 * is Task 6). Same "brand-new op, minor bump, existing goldens byte-identical"
 * precedent as 0.9.0-0.24.0's pure-Float64 ops (regression-pinned by its fit-byte-
 * identity / margin-preservation / cutback-accuracy / determinism tests in
 * bridge/frameworkCutback.test.ts; no `kernel-ops.json` pin added). The crown/cavity-
 * acceptance QC pins advance MECHANICALLY (version string embedded in the QcReport
 * JSON — metadata-only churn, every geometry pin byte-identical). See
 * docs/CHANGELOG-kernel.md's `[0.25.0]` entry.
 *
 * 0.26.0 (Phase 6 Task 6): NEW op — `bridge/bridgeAssembly.ts`'s `assembleBridge`
 * (the whole-bridge UNION: abutment units + pontic + connectors → ONE watertight
 * single-component solid, through the manifold-3d wrapper's `union`; repair-before-
 * boolean, output re-validated watertight + manifold + single-component, a disjoint
 * result surfaced as a typed `BridgeAssemblyError`). This op EXERCISES THE WASM
 * BOUNDARY, so — exactly like `union`/`subtract`/`intersect`/`constructShell` (0.13.0)
 * — it gets a `kernel-ops.json` pinned entry under the manifoldVersion guard (a
 * watertight + single-component self-check guards the pin). The crown/cavity-
 * acceptance QC pins advance MECHANICALLY (kernelVersion embedded in the QcReport
 * JSON — metadata-only churn, every geometry pin byte-identical). See
 * docs/CHANGELOG-kernel.md's `[0.26.0]` entry.
 *
 * 0.27.0 (Feature #4): NEW op — `intersect/` (`triangleTriangleIntersect`, a
 * Möller-1997 Float64 tri-tri predicate, + `findSelfIntersections`, a
 * BVH-accelerated whole-mesh self-intersection scan that excludes
 * topologically-adjacent face pairs). The `selfIntersection` QC gate is now a
 * TRUE geometric triangle–triangle determination (was a manifold-topology
 * PROXY): it passes iff manifold-3d accepts the solid AND the scan finds 0
 * interpenetrating face pairs — strictly stronger than the proxy. No kernel
 * GEOMETRY changed, so every geometry + journal-replay pin is byte-identical;
 * the crown/cavity/bridge acceptance QC pins advance because the QcReport
 * embeds both kernelVersion AND the selfIntersection gate's new message. See
 * docs/CHANGELOG-kernel.md's `[0.27.0]` entry.
 *
 * 0.28.0 (Phase 9 Task 3, ADR-022 Decision 3): NEW op — `neighbour/
 * extractNeighbourRegion.ts` (proximal neighbour / antagonist CAPTURE from the
 * case's own arch scan: a window oriented by the margin centroid + insertion
 * axis — never world axes — cut from the scan verbatim and closed into a
 * watertight solid for the exact pseudonormal sign of the contact
 * measurements; `@errorBound` = the window-border band on missed contact
 * surface). Pure Float64; no manifold-3d boundary, so no `kernel-ops.json` pin
 * (regression-pinned by its closed-form box / sphere tests). No existing op
 * changed: every geometry + journal-replay pin is byte-identical; the
 * acceptance QC pins advance MECHANICALLY (kernelVersion embedded in the
 * QcReport JSON). See docs/CHANGELOG-kernel.md's `[0.28.0]` entry.
 *
 * 0.29.0 (Phase 9 Task 5, ADR-022 Decision 4): NEW op — `bridge/ridgeCrest.ts`'s
 * `fitRidgeCrestCylinder` (the edentulous-ridge crest fitted from the gingiva
 * MESH: axis = smallest eigenvector of the up-facing window's area-weighted
 * normal covariance, cross-section = Kåsa + Gauss–Newton circle fit;
 * `@errorBound` = the measured max / RMS radial residual and the normals' axis
 * spread). Pure Float64; no manifold-3d boundary, no `kernel-ops.json` pin.
 * `register/kabsch.ts`'s Jacobi solver is now exported (unchanged). No existing
 * op changed: geometry + journal-replay pins byte-identical; the acceptance QC
 * pins advance mechanically. See docs/CHANGELOG-kernel.md's `[0.29.0]` entry.
 *
 * 0.30.0 (Phase 9 Task 6, ADR-022): NEW ops — `bridge/ponticUnit.ts`'s
 * `buildPonticUnit` (the closed pontic unit: the library body cut at the
 * per-style base surface and unioned with a base plate whose bottom IS the base
 * mesh; partitioned into underside / rim / outer; `@errorBound` = the measured
 * base-to-as-built-underside distance) and `bridge/connector.ts`'s
 * `placeConnectorBetweenUnits` (centroid axis, ends `overlap` inside the units'
 * actual surfaces). No existing op changed: geometry + journal-replay pins
 * byte-identical; the acceptance QC pins advance mechanically. See
 * docs/CHANGELOG-kernel.md's `[0.30.0]` entry.
 *
 * 0.31.0 (Phase 9 Task 7): FIX — `intersect/triangleTriangle.ts` judges a pair
 * coplanar to within `TRIANGLE_COPLANAR_TOLERANCE_MM` (1 nm) by the 2-D
 * coplanar test; the per-vertex on-plane snap alone sent such pairs down the
 * general path (false positives on flat offset walls, false negatives on
 * jittered overlaps). No geometry op changed: geometry + journal-replay pins
 * byte-identical; the acceptance QC pins advance mechanically. See
 * docs/CHANGELOG-kernel.md's `[0.31.0]` entry.
 *
 * 0.32.0 (Phase 10 Task 1, ADR-023 Decision 1): NEW op — `die/
 * extractPrepDie.ts` (a closed prep die from the case's open scan: the kept
 * scan surface verbatim, a synthetic wall + floor closure, rim fold repair,
 * and a clearance certificate bounding the closure's distance from the
 * region the intaglio reads). No existing op changed: geometry +
 * journal-replay pins byte-identical; the acceptance QC pins advance
 * mechanically. See docs/CHANGELOG-kernel.md's `[0.32.0]` entry.
 *
 * 0.33.0 (Phase 10 Task 2, ADR-023): `extractPrepDie` passes a scan already
 * closed within its skirts through unchanged (no synthetic part, certificate
 * `Infinity`); NEW `intake/persistedForm.ts` (`persistedMeshForm`, the scan
 * the server rebuilds from its stored STL) and the die-certificate coverage
 * check for an intaglio (`prepDieInnerSurfaceNeeds`,
 * `assertPrepDieCoversInnerSurface`). No existing output changed: geometry +
 * journal-replay pins byte-identical; the acceptance QC pins advance
 * mechanically. See docs/CHANGELOG-kernel.md's `[0.33.0]` entry.
 *
 * 0.34.0 (Phase 10 Task 4, ADR-023 Decision 2): NEW op — `anatomy/
 * cervicalFit.ts` (`fitCervicalRing`: a placed template's cervical ring
 * moved onto the margin's emergence loop by an RBF, the anatomy above the
 * blend untouched; `cervicalEmergenceOffsetMm`); `constructShell` gains an
 * optional trim ALONG a fitted template's cervical ring
 * (`outerCervicalRing`, `trimClosedOuterAlongRing`); NEW `mesh/edgeLoop.ts`.
 * No existing output changed: geometry + journal-replay pins byte-identical;
 * the acceptance QC pins advance mechanically. See docs/CHANGELOG-kernel.md's
 * `[0.34.0]` entry.
 *
 * 0.35.0 (cross-platform determinism): every transcendental the kernel
 * computes — sin, cos, atan, atan2, asin, acos, exp, pow — goes through
 * NEW `math/detMath.ts`, a pure-IEEE port of fdlibm, instead of `Math.*`,
 * whose results differ in the last bit between arm64 and x64 (V8's libm is
 * compiled per target). Outputs are now bit-identical on every platform;
 * the values move by at most 1 ulp in each transcendental, which changes
 * the hashed bytes of every op downstream of one. See
 * docs/CHANGELOG-kernel.md's `[0.35.0]` entry.
 *
 * 0.36.0 (Phase 10 Task 5): `planAnatomyMorph` gains optional
 * `fixedVertexIndices` — vertices the morph must not move (a fitted library
 * template's cervical ring), each an unsubsampled zero-displacement anchor
 * whose output position is copied bit for bit. Absent or empty, the plan is
 * exactly the previous one: geometry + journal-replay pins byte-identical;
 * the acceptance QC pins advance mechanically. See docs/CHANGELOG-kernel.md's
 * `[0.36.0]` entry.
 *
 * 0.37.0 (Phase 11 Task 1, ADR-024 Decision 1): the cervical fit's
 * emergence outline is the EXACT outer boundary of the margin's projection
 * dilated by the emergence offset (closed-form capsule exits), instead of
 * ADR-023's pointwise normal offset, which folded on dense or concave real
 * margins. The fit's ring targets are the outline at each ring vertex's
 * azimuth; heights are the nearest margin point's. Only the fitted library
 * lane moves (≤ d(1 − cos(π/192)) ≈ 0.09 µm horizontally
 * on the 192-gon); every other geometry + journal-replay pin byte-identical.
 * See docs/CHANGELOG-kernel.md's `[0.37.0]` entry.
 *
 * 0.38.0 (Phase 11 Task 2, ADR-024 Decision 2): `suggestInsertionAxis`
 * evaluates the hemisphere pole itself as candidate 0, and a tie resolves
 * toward the pole (equal score, larger dot with it); `ranked` sorts ties the
 * same way. The refine cap stays on the Fibonacci sweep's winner, so the
 * winner never scores worse. Only the kernel-ops `suggestAxis` pin moves (by
 * `rankedCount`, 32 → 33); every other pin byte-identical. See
 * docs/CHANGELOG-kernel.md's `[0.38.0]` entry.
 *
 * 0.39.0 (Phase 12 Task 1, ADR-025 Decision 1): the emergence outline's
 * height is the margin's height where the ray at its azimuth crosses the
 * margin (continuous; each margin point's own height at its azimuth),
 * instead of the nearest margin point's (ADR-024), which stepped in filled
 * concavities. The horizontal outline is unchanged. On a planar margin both
 * rules give the same bits: every golden geometry + journal-replay pin is
 * byte-identical. See docs/CHANGELOG-kernel.md's `[0.39.0]` entry.
 *
 * 0.40.0 (Phase 12 Task 2, ADR-025 Decision 2): `fitCervicalRing` takes the
 * caller's `maxResidualMm` and, when given, splits the template's cervical
 * ring edges whose chords cannot follow the outline within it (at the
 * template edge midpoint — the shape before the fit unchanged), up to
 * `maxRingRefineLevels` (default 3); it returns the refined ring. A fit that
 * met the bound unrefined is byte-identical: every golden geometry +
 * journal-replay pin byte-identical. See docs/CHANGELOG-kernel.md's
 * `[0.40.0]` entry.
 *
 * 0.41.0–0.43.0 (Phase 13, ADR-026): verified contact targets, the ring split
 * tolerance, and the azimuth-paired margin seam. See their changelog entries.
 *
 * 0.44.0 (Phase 14 Task 1, ADR-027 Decisions 1–2): `solveAnatomyPlacement`
 * takes an opt-in `neighbourOcclusalDatum`. With no antagonist, the O-G scale
 * puts the library tooth's top at the captured neighbours' interpolated
 * occlusal level, lifted to the intaglio floor (every intaglio point covered
 * by the occlusal minimum along the axis), and reports the lift. Without the
 * datum every path is unchanged. See docs/CHANGELOG-kernel.md's `[0.44.0]`
 * entry.
 *
 * 0.45.0 (Phase 14 Task 2, ADR-027 Decision 3): `MorphContactInput.heightBand`
 * (opt-in): the contact vertex is the nearest one whose fractional height
 * above the margin lies in the profile's proximal contact band; an empty band
 * is `MorphEmptyContactBandError`. Without the band every path is unchanged.
 * See docs/CHANGELOG-kernel.md's `[0.45.0]` entry.
 *
 * 0.46.0 (Phase 15 Task 3, ADR-028): `buildInnerSurface` takes an opt-in
 * `milling` tool and widens the intaglio where the tool's ball cannot reach.
 * Without it every path is unchanged. See docs/CHANGELOG-kernel.md's `[0.46.0]`
 * entry.
 *
 * 0.47.0 (Phase 15 Task 10, ADR-029): `buildInnerSurface` cuts the offset
 * surface at a constant distance from the margin instead of at one plane, so
 * the intaglio follows a wavy margin. Every crown and bridge intaglio changes;
 * inlays and onlays do not. See docs/CHANGELOG-kernel.md's `[0.47.0]` entry.
 *
 * 0.48.0 (Phase 15 final review): `extractCrownOuterSurface`. The crown's wall gate
 * measures the delivered crown with it, so reports of crowns change. No geometry
 * changes. See docs/CHANGELOG-kernel.md's `[0.48.0]` entry. */
export const KERNEL_VERSION = '0.48.0';

export type { IndexedMesh } from './mesh/types.ts';
export { detSin, detCos, detAtan, detAtan2, detAsin, detAcos, detExp, detPow, detHypot } from './math/detMath.ts';
export {
  initManifold,
  union,
  subtract,
  intersect,
  volume,
  surfaceArea,
  sectionCap,
  cleanupMesh,
  NonManifoldInputError,
} from './boolean/manifold.ts';

export {
  MESH_WELD_EPSILON_MM,
  weldVertices,
  indexedToSoup,
  DEGENERATE_CROSS_NORM_SQ_THRESHOLD_MM4,
  checkDegenerateTriangle,
  dropDegenerateTriangles,
  orientNormalsConsistently,
  analyzeMesh,
  countsOf,
  makeStepReport,
  intake,
  persistedMeshForm,
  type DegenerateCheck,
  type DropDegenerateResult,
  type OrientComponentReport,
  type OrientNormalsResult,
  type Bbox,
  type IntakeInput,
  type IntakeOptions,
  type IntakeReport,
  type IntakeResult,
  type IntakeStepCounts,
  type IntakeStepReport,
  type MeshStats,
  type TriangleSoup,
} from './intake/index.ts';

export {
  buildBvh,
  DEFAULT_MAX_LEAF_TRIANGLES,
  closestPoint,
  closestPointBatch,
  raycast,
  closestPointOnTriangle,
  rayTriangleIntersect,
  distanceSquared,
  RAY_PARALLEL_EPSILON,
  BARYCENTRIC_EPSILON,
  type BuildBvhOptions,
  type Bvh,
  type ClosestPointResult,
  type RaycastHit,
  type Vec3,
  type TriangleClosestPoint,
  type RayTriangleHit,
} from './bvh/index.ts';

export {
  buildHalfedge,
  prevHalfedge,
  findNonManifoldVertices,
  NonManifoldEdgeError,
  assertValidTopology,
  debugAssertValidTopology,
  halfedgeDebugAssertionsEnabled,
  destinationVertex,
  nextOutgoingHalfedge,
  forEachOutgoingHalfedge,
  oneRingOutgoingHalfedges,
  oneRingVertices,
  oneRingFaces,
  forEachFaceHalfedge,
  faceVertices,
  faceNeighbors,
  findBoundaryLoops,
  computeEulerCharacteristic,
  computeGenus,
  type NonManifoldEdgeInfo,
  type NonManifoldVertexReport,
  type EulerCharacteristic,
  type HalfedgeMesh,
} from './halfedge/index.ts';

export {
  triangleTriangleIntersect,
  readTriangle,
  findSelfIntersections,
  DegenerateTriangleError,
  TRIANGLE_INTERSECTION_EPSILON,
  TRIANGLE_COPLANAR_TOLERANCE_MM,
  type SelfIntersectionScanResult,
  type SelfIntersectionScanOptions,
  type SelfIntersectionLocus,
  type Vec3 as IntersectVec3,
  type MutableVec3 as IntersectMutableVec3,
} from './intersect/index.ts';

export {
  cotangentAtVertex,
  cotangentOpposite,
  computeCotanWeights,
  triangleVoronoiAreas,
  computeMixedVoronoiAreas,
  computeVertexNormals,
  computeCurvature,
  type CurvatureResult,
} from './curvature/index.ts';

export {
  computePseudonormals,
  NonWatertightMeshError,
  signedClosestPoint,
  classifyBarycentricFeature,
  SDF_BARYCENTRIC_EPSILON,
  sdfGridDims,
  markCandidateCells,
  computeSdfGridSlice,
  sampleSdfGrid,
  MAX_SDF_GRID_CELLS,
  SdfGridTooLargeError,
  type Pseudonormals,
  type SignedClosestPointResult,
  type BarycentricFeature,
  type SdfGridBbox,
  type SdfGridOptions,
  type SdfGridDims,
  type SampleSdfGridOptions,
  type SampleSdfGridResult,
} from './sdf/index.ts';

export {
  marchingCubes,
  marchingCubesSlab,
  muClampEpsilon,
  MIN_PITCH_MM,
  PitchTooSmallError,
  offsetMesh,
  offsetMeshRoi,
  offsetGridSpec,
  offsetErrorBoundMm,
  maxAbsCoordOf,
  OFFSET_BAND_MARGIN_PITCHES,
  EmptyOffsetResultError,
  innerSurfaceOffsetRoi,
  computeTwoZoneSdfGridSlice,
  twoZoneGapField,
  smoothstep,
  distanceToClosedPolyline,
  blendZoneLipschitz,
  INNER_SURFACE_DEFAULT_BLEND_WIDTH_MM,
  BlendWidthTooNarrowError,
  buildInnerSurface,
  INNER_SURFACE_ROI_RADIUS_FACTOR,
  NoBoundaryLoopError,
  type ScalarGrid,
  type MarchingCubesSoup,
  type OffsetMeshOptions,
  type OffsetMeshResult,
  type OffsetMeshRoiOptions,
  type OffsetMeshRoiResult,
  type InnerSurfaceGapParams,
  type InnerSurfaceOffsetParams,
  type InnerSurfaceOffsetResult,
  type InnerSurfaceSolidParams,
  type InnerSurfaceSolidResult,
  type InnerSurfaceSolidHooks,
  type InnerSurfaceToolRelief,
  applyToolRelief,
  MarginCutError,
  type MarginCutErrorReason,
  type MarginOutline,
  effectiveToolRadiusMm,
  toolReliefErrorBoundMm,
  InconsistentCavityFieldError,
  ToolCannotEnterError,
  ToolReliefTooLargeError,
  type MillingToolParams,
  type ToolApproach,
  type ToolReliefInput,
  type ToolReliefResult,
  measureToolAccess,
  measureToolAccessCooperatively,
  TOOL_ACCESS_WORK_LIMIT,
  ToolAccessInputError,
  type StepHooks,
  TOOL_ACCESS_RESOLUTION_MM,
  type ToolAccessMeasurement,
  type ToolAccessParams,
  measureCementGapDeviation,
  CEMENT_GAP_RESOLUTION_MM,
  CEMENT_GAP_WORK_LIMIT,
  CementGapInputError,
  type CementGapDeviation,
  type CementGapDeviationParams,
} from './offset/index.ts';

export {
  removeComponents,
  splitNonManifoldEdges,
  splitNonManifoldVertices,
  fillSmallHoles,
  DEFAULT_MAX_BOUNDARY_EDGES,
  type ComponentInfo,
  type FillSmallHolesOptions,
  type FillSmallHolesReport,
  type FillSmallHolesResult,
  type RemoveComponentsReport,
  type RemoveComponentsResult,
  type RemoveComponentsSelector,
  type RepairCounts,
  type SkippedHole,
  type SkippedHoleReason,
  type SplitNonManifoldEdgesReport,
  type SplitNonManifoldEdgesResult,
  type SplitNonManifoldVerticesReport,
  type SplitNonManifoldVerticesResult,
} from './repair/index.ts';

export {
  DegeneratePlaneError,
  normalizePlane,
  projectToPlaneXY,
  signedDistance,
  ON_PLANE_EPSILON_MM,
  sectionMesh,
  extractLocalSubmesh,
  projectPolylinesToPlaneXY,
  sectionToSvg,
  type Plane,
  type PlaneBasis,
  type SectionMeshResult,
  type SectionPolyline,
  type SectionSvgPolyline,
  type SectionToSvgOptions,
} from './section/index.ts';

export {
  evaluateSurfacePoint,
  surfacePointFromClosestPoint,
  snapToSurface,
  surfacePointDistanceSquared,
  triangleVertexIndices,
  vertexIndexIfExact,
  VERTEX_EXACT_BARYCENTRIC_EPSILON,
  NoCorridorError,
  dualGraphDijkstra,
  geodesicPath,
  GEODESIC_MAX_ITERATIONS,
  GEODESIC_REL_TOL,
  snapPolylineGeodesic,
  resnapPolylineAnchor,
  type SurfacePoint,
  type GeodesicPathResult,
  type GeodesicOptions,
  type SnappedPolyline,
} from './geodesic/index.ts';

export {
  ARC_LENGTH_SUBSTEPS,
  MIN_CONTROL_POINT_SEPARATION_MM,
  affectedSpanIndices,
  centripetalKnots,
  evaluateSpan,
  evenlySpacedPoints,
  fitCatmullRomSpline,
  integrateArcLength,
  lerpVec3,
  polylineLength,
  resampleCatmullRomSpan,
  spanCountOf,
  spanRole,
  validateControlPoints,
  SURFACE_SPLINE_MAX_ITERATIONS,
  SURFACE_SPLINE_REL_TOL,
  fitSurfaceSpline,
  fitSurfaceSplineSpan,
  refitSurfaceSplineControlPoint,
  resampleSurfaceSpline,
  fromMarginLine,
  toMarginLine,
  MarginAnchorMismatchError,
  MARGIN_ANCHOR_AGREEMENT_TOLERANCE_MM,
  type ArcLengthTable,
  type CatmullRomFitResult,
  type CatmullRomSpan,
  type SurfaceSpline,
  type SurfaceSplineOptions,
  type SurfaceSplineSpan,
  type MarginAnchorLike,
  type MarginLineLike,
  type MarginAnchorMismatchKind,
} from './spline/index.ts';

export {
  decimateMesh,
  beginDecimation,
  toRenderOnlyMesh,
  zeroQuadric,
  planeQuadric,
  triangleQuadric,
  addQuadric,
  addQuadricInPlace,
  quadricError,
  solveOptimalPosition,
  DEGENERATE_NORMAL_LENGTH_SQ_EPSILON,
  QUADRIC_SOLVE_SINGULARITY_EPSILON,
  edgeCollapseIsManifoldSafe,
  collapseWouldDuplicateTriangle,
  oneRingNeighbors,
  type DecimateMeshOptions,
  type DecimateMeshResult,
  type DecimationSession,
  type RenderOnlyMesh,
  type Quadric,
} from './decimate/index.ts';

export {
  undercutScan,
  undercutScanBatch,
  undercutScanRange,
  undercutScanIndices,
  undercutScanBatchIndices,
  sampleDepthAlongAxis,
  RAY_ORIGIN_BIAS_MM,
  UNDERCUT_BOUNDARY_EPSILON,
  type UndercutSamplingPolicy,
  type UndercutScanOptions,
  type UndercutScanBatchOptions,
  type UndercutScanResult,
  type UndercutTriangleRange,
  type UndercutScanRangeOutput,
  type UndercutScanRangeStats,
  type UndercutScanIndicesOutput,
  type UndercutScanIndicesResult,
} from './undercut/index.ts';

export {
  coarseAlignFromPointTriples,
  DegenerateTripleError,
  COINCIDENT_POINT_EPSILON_MM,
  COLLINEAR_SIN_SQ_EPSILON,
  icpRefine,
  icpRefineIteration,
  ICP_ABSOLUTE_RMS_CONVERGED_FLOOR_MM,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_CONVERGENCE_REL_TOL,
  DEFAULT_OUTLIER_REJECTION_FRACTION,
  samplePointsOnMesh,
  mulberry32,
  IDENTITY_MAT4,
  composeRigid,
  applyMat4ToPoint,
  multiplyMat4,
  invertRigidMat4,
  type CoarseAlignResult,
  type DegenerateTripleReason,
  type IcpRefineOptions,
  type IcpRefineResult,
  type IcpIterationResult,
  type SamplePointsResult,
  type Rng,
  type Mat4,
  type Mat3,
} from './register/index.ts';

export {
  solveAnatomyPlacement,
  buildPlacementTransform,
  placeMesh,
  translatePlacement,
  rotatePlacement,
  rescalePlacement,
  solveLandmarkHandleTranslation,
  assertFrameValid,
  DegeneratePlacementError,
  PLACEMENT_MIN_EXTENT_MM,
  FRAME_ORTHONORMAL_TOLERANCE,
  FRAME_MIN_RIGHT_HANDED_DET,
  planAnatomyMorph,
  solveAnatomyMorph,
  morphAnatomy,
  DEFAULT_MORPH_OPTIONS,
  MorphContactMeshError,
  MorphEmptyContactBandError,
  MorphNoAnchorsError,
  MorphDegenerateNeighborTriangleError,
  fitCervicalRing,
  emergenceLoop,
  cervicalEmergenceOffsetMm,
  CERVICAL_EMERGENCE_DESIGN_MARGIN_MM,
  closedEdgeLoopProblem,
  CervicalFitError,
  DEFAULT_CERVICAL_BLEND_MM,
  DEFAULT_CERVICAL_ANCHOR_BAND_MM,
  DEFAULT_CERVICAL_MAX_ANCHORS,
  DEFAULT_MAX_RING_REFINE_LEVELS,
  type CervicalFitErrorReason,
  type CervicalFitInput,
  type CervicalFitOptions,
  type CervicalFitResult,
  measureIntaglioCoverage,
  type IntaglioCoverage,
  type IntaglioCoverageInput,
  type CanonicalFrameAxes,
  type PlacementFrame,
  type AnatomyPlacementInput,
  type AnatomyPlacementMeasurements,
  type AnatomyPlacementSolution,
  type NeighbourWindow,
  type NeighbourOcclusalDatum,
  type OcclusoGingivalDatumReport,
  type MorphContactKind,
  type MorphContactInput,
  type MorphContactHeightBand,
  type MorphOptions,
  type AnatomyMorphInput,
  type AnatomyMorphPlan,
  type MorphStrengths,
  type MorphContactResult,
  type AnatomyMorphResult,
} from './anatomy/index.ts';

export {
  constructShell,
  measureWallThickness,
  autoThickenOuter,
  DEFAULT_WALL_THICKNESS_SAMPLE_SPACING_MM,
  DEFAULT_MARGIN_TRIM_OFFSET_MM,
  ShellBoundaryError,
  ShellClosedOuterNeedsMarginError,
  ShellCervicalRingError,
  ShellNotWatertightError,
  trimClosedOuterAlongRing,
  type ConstructShellParams,
  type ConstructShellHooks,
  type ConstructShellResult,
  type WallThicknessOptions,
  type WallThicknessResult,
  type AutoThickenParams,
  type AutoThickenResult,
} from './shell/shell.ts';

export {
  healOuterAnatomy,
  type HealOuterAnatomyOptions,
  type HealOuterAnatomyResult,
} from './shell/healOuterAnatomy.ts';

export {
  INTAGLIO_BINDING_TOLERANCE_MM,
  IntaglioBindingError,
  measureIntaglioBinding,
  type IntaglioBinding,
} from './shell/intaglioBinding.ts';

export { extractCrownOuterSurface } from './shell/crownOuterSurface.ts';

export {
  solveDense,
  solveDenseSingle,
  distanceVec3,
  SingularMatrixError,
  SOLVE_SINGULAR_PIVOT_EPSILON,
  fitRbf,
  evaluateRbf,
  applyRbfDisplacement,
  rbfPhi,
  RBF_POLY_TERMS,
  type RbfControlPoint,
  type RbfField,
} from './rbf/index.ts';

export {
  proposeMarginLoop,
  boundedVertexRegion,
  walkRidge,
  simplifyRidgeLoopIndices,
  segmentConfidence,
  surfacePointAtVertex,
  NoRidgeFoundError,
  NoClosureError,
  MARGIN_SEARCH_RADIUS_MM,
  MARGIN_WALK_RADIUS_MM,
  MARGIN_MIN_RIDGE_STRENGTH,
  MARGIN_MIN_RIDGE_COMPONENT_SIZE,
  MARGIN_CLOSURE_TOLERANCE_MM,
  MARGIN_MIN_DIRECTION_SCORE,
  MARGIN_TANGENT_EMA_WEIGHT,
  MARGIN_LOOKAHEAD_STEPS,
  MARGIN_MAX_WALK_STEPS,
  MARGIN_ANCHOR_ANGLE_BUDGET_RAD,
  MARGIN_ANCHOR_MAX_SPACING_MM,
  type ProposeMarginLoopOptions,
  type ProposeMarginLoopResult,
  type RidgeWalkResult,
  validateMarginLine,
  classifyMarginValidation,
  MARGIN_SELF_INTERSECTION_TOLERANCE_MM,
  MARGIN_SELF_INTERSECTION_LENGTH_SCALE_FACTOR,
  MARGIN_SMOOTHNESS_CURVATURE_THRESHOLD_MM_INV,
  MARGIN_VALIDATE_ZERO_LENGTH_EPSILON_MM,
  MARGIN_VALIDATE_MIN_ANCHOR_COUNT,
  type MarginValidationReport,
  type MarginValidationClassification,
  type MarginValidationHardFailureKind,
  type MarginSelfIntersectionLocation,
  type MarginOffSurfacePoint,
  type MarginSmoothnessWarning,
  type ValidateMarginLineOptions,
  marginLoopPolyline,
  computeMarginLoopFrame,
  marginLoopMesh,
  MARGIN_BAND_MIN_POINT_COUNT,
  MARGIN_BAND_DEFAULT_HALF_THICKNESS_MM,
  MarginBandChordCapError,
  DegenerateMarginBandError,
  DegenerateMarginLoopNormalError,
  type MarginBandInput,
  type MarginLoopFrame,
  type MarginLoopMeshOptions,
  type MarginLoopMeshResult,
} from './margin/index.ts';

export {
  extractMarginRegion,
  marginRegionVertexBall,
  unionRegions,
  regionTriangleAreasMm2,
  regionAreaWeightedNormalSum,
  AXIS_DEFAULT_ROI_RADIUS_MM,
  fibonacciHemisphereDirections,
  fibonacciCapDirections,
  orthonormalBasis,
  GOLDEN_ANGLE_RAD,
  suggestInsertionAxis,
  suggestInsertionAxisForRegions,
  deriveHemispherePole,
  defaultRefineCapAngleRad,
  AXIS_COARSE_SAMPLE_COUNT,
  AXIS_REFINE_SAMPLE_COUNT,
  AXIS_SEARCH_PRESETS,
  DEGENERATE_POLE_RELATIVE_EPSILON,
  EmptyRegionError,
  DegenerateRegionNormalError,
  type AxisRegion,
  type AxisCandidate,
  type SuggestInsertionAxisOptions,
  type SuggestInsertionAxisResult,
  type SuggestInsertionAxisForRegionsResult,
} from './axis/index.ts';

export {
  assessSharedAxis,
  suggestSharedAxis,
  shapePonticBase,
  synthPonticSeatRing,
  measurePonticRelief,
  analyticCylinderSignedDistanceMm,
  crestSagittaBoundMm,
  PonticInterfaceParamError,
  type SharedAxisRegionReport,
  type SharedAxisAssessment,
  type AssessSharedAxisOptions,
  type SharedAxisSuggestion,
  type PonticInterfaceStyle,
  type RidgeCrestCylinder,
  type PonticPatch,
  type PonticInterfaceParams,
  type PonticBaseFootprint,
  type PonticBaseResolution,
  type PonticBaseSample,
  type ShapePonticBaseResult,
  type PonticReliefPatchStats,
  type PonticReliefMeasurement,
  CONNECTOR_PROFILE_MIN_AREA_MM2,
  makeEllipseConnectorProfile,
  ellipseConnectorProfileAreaMm2,
  connectorProfileSignedArea,
  validateConnectorProfile,
  buildConnectorFrame,
  loftConnectorProfiles,
  connectorAreaQuadratic,
  analyticConnectorMinArea,
  sampleConnectorCrossSectionAreas,
  measureConnectorMinArea,
  connectorAxialLengthMm,
  NonClosedProfileError,
  DegenerateProfileError,
  SelfIntersectingProfileError,
  ProfileVertexCountMismatchError,
  ProfileWindingMismatchError,
  NonSimpleConnectorSectionError,
  type Vec2,
  type ConnectorProfile2D,
  type ConnectorFrame,
  type ConnectorProfileInfo,
  type LoftConnectorResult,
  type ConnectorAreaQuadratic,
  type ConnectorAnalyticMinArea,
  type SampledConnectorAreas,
  type SampleConnectorAreasOptions,
  type MeasureConnectorMinAreaResult,
  frameworkCutback,
  FrameworkCutbackParamError,
  type FrameworkCutbackOptions,
  type FrameworkCutbackResult,
  type FrameworkCutbackValidation,
  assembleBridge,
  extractFitPatch,
  BridgeAssemblyError,
  type BridgeAssemblyResult,
  type BridgeAssemblyFailureReason,
  type FitRegionDescriptor,
  fitRidgeCrestCylinder,
  RIDGE_CREST_DEFAULT_MIN_UP_COS,
  RIDGE_CREST_MIN_VERTICES,
  RidgeCrestRegionTooSmallError,
  RidgeCrestDegenerateError,
  RidgeCrestOrientationError,
  type RidgeCrestRegion,
  type RidgeCrestFitOptions,
  type RidgeCrestFit,
  ponticStyleTargetField,
  buildPonticUnit,
  PonticUnitError,
  type PonticUnitParams,
  type PonticUnitResult,
  placeConnectorBetweenUnits,
  ConnectorPlacementError,
  type PlacedConnectorFrame,
} from './bridge/index.ts';

export {
  classifyCavityRegions,
  scanCavityUndercut,
  proximalDirectionUnit,
  CAVITY_FLOOR_MAX_ANGLE_DEG,
  CAVITY_FLOOR_STEP_MIN_MM,
  CAVITY_ZONE_BOUNDARY_EPSILON_MM,
  CAVITY_SIDE_MIN_MEAN_PROJECTION,
  CavityOutlineNotOnMeshError,
  CavityOutlineNotEdgeConnectedError,
  CavityPartitionError,
  AmbiguousCavitySideError,
  type ClassifyCavityRegionsOptions,
  type CavityBoxRegion,
  type CavityRegionsResult,
  type CavityUndercutScanResult,
  buildCavityInnerSurface,
  type CavityInnerSurfaceParams,
  type CavityInnerSurfaceResult,
  type CavityInnerSurfaceHooks,
  buildOcclusalPatch,
  SEAM_SURROUNDING_MAX_ANGLE_DEG,
  DEFAULT_PATCH_CROSS_SEGMENTS,
  OcclusalSeamPartitionError,
  SeamChainLengthMismatchError,
  SurroundingTriangleError,
  type OcclusalPatchOptions,
  type OcclusalPatchResult,
  measureSeamDihedral,
  SeamEdgeNotOnMeshError,
  type SeamEdge,
  type SeamDihedralSample,
  type SeamDihedralMeasurement,
  type MeasureSeamDihedralOptions,
  type ProximalFaceBoundary,
  adaptProximalContacts,
  DEFAULT_PROXIMAL_MAX_TRAVEL_MM,
  DEFAULT_SEAM_ANCHOR_BAND_MM,
  PROXIMAL_CONTACT_REFINEMENT_ITERATIONS,
  ProximalColumnNotOnPatchError,
  ProximalColumnOverlapError,
  ProximalNeighborMeshError,
  ProximalDegenerateNeighborError,
  ProximalBandTooWideError,
  type ProximalAdaptationInput,
  type ProximalContactOptions,
  type ProximalBoxContactResult,
  type ProximalContactResult,
  constructInlayShell,
  InlayShellOpenBoundaryError,
  InlayShellRingMismatchError,
  InlayShellNotWatertightError,
  type ConstructInlayShellHooks,
  type ConstructInlayShellResult,
  identifyCuspRegions,
  extendOutlineOverCusp,
  CUSP_OCCLUSAL_MAX_ANGLE_DEG,
  CUSP_MIN_PROMINENCE_MM,
  NoCuspFoundError,
  CoverageBoundaryError,
  type CuspRegion,
  type CuspRegionsResult,
  type IdentifyCuspRegionsOptions,
  type ExtendOutlineOverCuspResult,
} from './cavity/index.ts';

export {
  blockoutPreview,
  toBlockoutPreviewMesh,
  type BlockoutRegion,
  type BlockoutPreviewMesh,
  type BlockoutPreviewOptions,
  type BlockoutPreviewResult,
} from './blockout/index.ts';

export {
  applySculptStroke,
  applySculptGesture,
  computeShellLock,
  SculptStrokeParamError,
  SculptNotWatertightError,
  SCULPT_LOCK_INNER_EPSILON_MM,
  SCULPT_LOCK_SEAM_RING_GROWTH,
  SCULPT_MIN_AREA_FRACTION,
  SCULPT_CLAMP_BISECTION_ITERS,
  type SculptBrushType,
  type SculptStroke,
  type SculptStrokeOptions,
  type SculptStrokeResult,
  type SculptGestureResult,
  type ShellLockOptions,
  type ShellLockResult,
} from './sculpt/index.ts';

export {
  extractNeighbourRegion,
  NEIGHBOUR_REGION_DEFAULT_RADIUS_MM,
  NEIGHBOUR_REGION_DEFAULT_MIN_FACING_COS,
  NEIGHBOUR_REGION_DEFAULT_CERVICAL_OFFSET_MM,
  NEIGHBOUR_REGION_DEFAULT_CLOSURE_DEPTH_MM,
  NeighbourSeedTooCloseError,
  NeighbourRegionEmptyError,
  NeighbourRegionInvalidError,
  type NeighbourApproach,
  type NeighbourRegionOptions,
  type NeighbourRegionResult,
} from './neighbour/index.ts';

export {
  extractPrepDie,
  PREP_DIE_DEFAULT_RADIAL_SKIRT_MM,
  PREP_DIE_DEFAULT_DEPTH_SKIRT_MM,
  PREP_DIE_DEFAULT_PROTECT_BAND_MM,
  PREP_DIE_DEFAULT_FLOOR_GAP_MM,
  PREP_DIE_DEFAULT_REQUIRED_CLEARANCE_MM,
  PREP_DIE_MARGIN_ON_SURFACE_TOLERANCE_MM,
  PREP_DIE_MAX_FOLD_REPAIR_ROUNDS,
  PrepDieRegionError,
  PrepDieInvalidError,
  PrepDieClearanceError,
  PrepDieCoverageError,
  prepDieInnerSurfaceNeeds,
  assertPrepDieCoversInnerSurface,
  type PrepDieOptions,
  type PrepDieResult,
} from './die/index.ts';
