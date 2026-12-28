# Phase 15 — Milling tool compensation of the crown intaglio

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A crown's intaglio is widened only where the chosen ball-end tool cannot reach, and a gate proves the result on both client and server.

**Architecture:** A new kernel module finds the unreachable residual on the draft-closed cavity and merges the relief into the field before marching cubes. A separate measurement, which does not share that code, feeds the new `toolAccess` gate. Tool and factor come from checksummed profiles, are stored on the restoration, and are checked again at export.

**Tech Stack:** TypeScript, Vitest with fast-check, Comlink workers, Fastify with AJV, React with i18next, Playwright.

**Spec:** [ADR-028](../adr/028-milling-tool-compensation-of-the-intaglio.md). Read it with this plan.

## Global constraints

- Float64 in the kernel. Transcendentals only through `detMath`. Ties go to the lowest index. Same input gives the same bytes.
- `r = (toolDiameterMm + allowanceMm) / 2 / enlargementFactor`. Tip shape is `'ball'` only.
- `toolAccess` threshold: **0.025 mm**, with the gate's own error bound added to the measured value. Never raised to make a test pass.
- No change within the profile's `marginExclusionMm` of the margin, or at the patch's boundary ring.
- No preselected tool. No fallback to a smaller tool.
- `notMilled` and older cases: geometry, reports and golden hashes stay byte-identical. A moved geometry hash is an alarm, not a reason to regenerate.
- Clinical and tool values live only in `clinical-profiles/`. Layer rule: `ui → engine → kernel-workers → kernel`.
- `.ts` import extensions in files reachable from the Node worker entry.
- UI strings in EN, HU, DE and ES.
- No exocad file, code or case in the repository. `scans/` is never committed.
- No commit trailers. Work on branch `phase-15-milling-compensation`. Push only when the user asks. `431999.txt` and `jogkodex_431999.html` are the user's and stay untouched.

## Review focus

1. **Fit surface sculpted by hand.** `applySculptStroke` with the lock off moves the crown's intaglio but leaves `session.inner` as it was, so QC measures a surface the crown no longer has. Expected: QC and export refuse. (Task 1)
2. **Tool changed after the intaglio was built.** Expected: the intaglio and every later stage become stale. (Task 6)
3. **Material changed after the factor was entered.** Expected: a factor outside the new material's range blocks the intaglio stage with a reason. (Task 6)
4. **Thin incisal edge, narrower than the tool.** Expected: a typed error naming the tool and the place, and no intaglio. (Task 3)
5. **An old case without `manufacturing` is reopened.** Expected: it loads and exports as before, and the panel says "tool access not checked". (Tasks 6 and 7)

## File map

| File | Responsibility |
|---|---|
| `packages/kernel/src/shell/intaglioBinding.ts` (new) | Is this intaglio the crown's own? |
| `packages/kernel/src/offset/toolRelief.ts` (new) | Radius, residual, relief field |
| `packages/kernel/src/offset/innerSurfaceSolid.ts` | Calls the relief when a tool is given |
| `packages/kernel/src/offset/toolAccess.ts` (new) | Independent measurement for the gate |
| `packages/cad-pipeline/src/gates/toolAccess.ts` (new) | The gate |
| `packages/clinical-profiles/src/millingProfile.ts`, `profiles/milling-*.json` (new) | Tool profiles |
| `apps/client/src/engine/manufacturing.ts` (new) | Stores the choice, invalidates stages |
| `apps/client/src/ui/ManufacturingSection.tsx` (new) | The form in the crown panel |

---

## Task 1 — Tie the intaglio to the crown

Verified on 2026-12-27: the export certifies the outer envelope and the die, but nothing ties `innerSurfaceMesh` to the delivered crown. `marginFit` and `minWallThickness` already depend on it.

**Files:** create `packages/kernel/src/shell/intaglioBinding.ts` and its test; modify `packages/kernel/src/index.ts`, `packages/cad-pipeline/src/gates/report.ts` (`runCrownQc`), `apps/server/src/export-route.ts` (after step 10.6); test `apps/server/src/export-endpoint.test.ts`, `apps/client/src/engine/crownDesign.test.ts`.

**Produces:**
```ts
export const INTAGLIO_BINDING_TOLERANCE_MM = 0.001;
export interface IntaglioBinding { innerToCrownMm: number; crownToSurfacesMm: number; bound: boolean }
export function measureIntaglioBinding(crown: IndexedMesh, inner: IndexedMesh, outer: IndexedMesh): IntaglioBinding;
export class IntaglioBindingError extends Error {} // fields: binding
```
`innerToCrownMm` is the largest distance from an `inner` vertex to the crown. `crownToSurfacesMm` is the largest distance from a crown vertex to `inner ∪ outer`; it catches an intaglio with a missing part. Both use `buildBvh` and `closestPoint`. The 1 µm tolerance covers the Float32 step (about 0.12 µm) and is not a clinical value.

- [ ] **Step 1: Measure first.** On the existing shell fixtures, plain, auto-thickened and sculpted with the lock on, print both numbers. If the forward number exceeds 1 µm on a legitimate crown, stop and report. The reverse number may be large after a sculpt, because `outer` is the surface before the sculpt. In that case drop the reverse check and its test, and record why in the module doc: the server's hash check against `stages.innerSurface` then covers a missing part.
- [ ] **Step 2: Write failing tests**
  - `a constructed shell is bound to its own intaglio`: `bound === true`.
  - `one intaglio vertex moved by 0.01 mm is not bound`: `innerToCrownMm` is 0.01 to within 1e-3.
  - `an intaglio with its occlusal cap removed is not bound`.
  - Client: `QC refuses after an unlocked fit-surface stroke` expects `IntaglioBindingError`.
  - Server: an export whose riding intaglio is moved by 0.01 mm gets 409 `export-intaglio-mismatch`. One whose hash differs from `stages.innerSurface` gets the same.
- [ ] **Step 3: Run them.** `npx vitest run intaglioBinding export-endpoint crownDesign`. Expected: FAIL.
- [ ] **Step 4: Implement.** `runCrownQc` throws `IntaglioBindingError` before the gates run. The server checks `hashMesh(inner) === restoration.stages.innerSurface` and then the binding, and persists a diagnostic bundle as `die-mismatch` does. New user-visible error text in four languages: the fit surface was changed by hand, rebuild the shell to check it.
- [ ] **Step 5: Run** the same command and `npm run test:golden`. Expected: PASS, no golden change.
- [ ] **Step 6: Commit** `fix: QC and export refuse an intaglio that is not the crown's own`

## Task 2 — Tool radius, residual and relief field

**Files:** create `packages/kernel/src/offset/toolRelief.ts` and `toolRelief.test.ts`; export from `packages/kernel/src/offset/index.ts`.

**Produces:**
```ts
export type ToolApproach = 'tilting' | 'axisParallel';
export interface MillingToolParams { toolDiameterMm: number; allowanceMm: number; enlargementFactor: number; approach: ToolApproach }
export function effectiveToolRadiusMm(tool: MillingToolParams): number; // RangeError on invalid input
export interface ToolReliefInput {
  field: ScalarGrid;            // draft-closed cavity, axis = +Z, negative inside
  fieldLipschitz: number;       // 1 + blendZoneLipschitz(gaps)
  zCutIndex: number;            // first slice at or above the crop plane
  marginLoop: readonly Vec3[];  // axis frame
  protectMm: number;            // the profile's marginExclusionMm
  radiusMm: number;
  approach: ToolApproach;
}
export interface ToolReliefResult {
  field: ScalarGrid;            // the input object itself when nothing is needed
  maxOvercutMm: number; addedVolumeMm3: number; residualCount: number;
  marginReliefClipped: boolean; errorBoundMm: number;
}
export function applyToolRelief(input: ToolReliefInput): ToolReliefResult;
export class ToolReliefTooLargeError extends Error {} // s > r; fields: pointMm, shiftMm, radiusMm
export class ToolCannotEnterError extends Error {}    // no reachable centre; fields: radiusMm
```

The algorithm. A grid-only distance is off by up to a pitch and would find false residuals on flat walls, so distances are taken to surfaces, not to samples:

1. `S` = marching cubes of the field at 0, welded, with its BVH. It is open at the crop plane, so the cavity counts as open downwards.
2. Depth at an inside sample = exact distance to `S`. A sample with `−field ≥ r · fieldLipschitz` is certainly deep enough and needs no query.
3. `P` = marching cubes of (r − depth) at 0, with its BVH. An empty `P` throws `ToolCannotEnterError`.
4. For each vertex q of `S`: p = nearest point on `P`, `s = |p − q| − r`. It is residual if `s > pitch / 2`. This dead band is part of `errorBoundMm`. `s > r` throws.
5. Relief of q = the capsule of radius r from `c = q + r·(p − q)/|p − q|` to p. It is the union of the spec's balls along that segment, so interior samples of R need no separate pass.
6. New field = `min(field, distance to segment − r)`, written out to `r + 2·pitch` from the segment. If a relief leaves the grid, the grid grows by whole pitches and is filled with `+Infinity`; existing samples keep their values.
7. Protected samples: within `protectMm` of the margin loop, or at `z ≤ zCutIndex + 1`. They are never lowered. If one would change sign, `marginReliefClipped = true`.
8. For `axisParallel`, repeat the running minimum from the top, under the same protection rule.

- [ ] **Step 1: Write failing tests** (pitch 0.05 unless stated; a box cavity made from an analytic field with corners rounded to g = 0.05)
  - `effectiveToolRadiusMm({ toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, … }) === 0.4`; a zero or non-finite diameter, a negative allowance and a factor below 1 throw `RangeError`.
  - 90° edge, tilting: `maxOvercutMm` equals 0.103 (r = 0.40) and 0.161 (r = 0.60) within `errorBoundMm`.
  - Three-face corner: 0.148 and 0.232 within `errorBoundMm`.
  - `errorBoundMm` halves, within 20 %, from pitch 0.05 to 0.025.
  - All edges rounded to r + 0.05: `result.field === input.field`.
  - Cavity 0.7 mm wide with r = 0.40: `ToolCannotEnterError`. A 3 mm cavity with a 0.5 mm wide, 1 mm deep slot at its top: `ToolReliefTooLargeError` with `pointMm` in the slot.
  - Corner 0.1 mm above the crop plane with `protectMm: 0.2`: clipped, and every protected sample is unchanged.
  - `axisParallel`, 6° taper: the relief ends 0.98 mm ± (errorBoundMm / tan 6° + pitch) below the edge.
  - Property (random box sizes, tapers, radii): new field ≤ old field at every sample, and two runs are byte-identical.
- [ ] **Step 2: Run** `npx vitest run --project kernel toolRelief`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement**, with the bound derived in the module's `@errorBound` doc.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(kernel): tool relief field for the intaglio`

If the bound at 20 µm pitch does not fit under the 0.025 mm gate, stop and bring the measured numbers to the user. Do not change the threshold.

## Task 3 — Relief inside `buildInnerSurface` *(kernel 0.46.0)*

**Files:** modify `packages/kernel/src/offset/innerSurfaceSolid.ts` (between the running minimum and `marchingCubes`), `packages/kernel/src/index.ts`, `docs/CHANGELOG-kernel.md`; test `innerSurfaceSolid.milling.test.ts` (new).

**Consumes:** Task 2. **Produces:**
```ts
// InnerSurfaceSolidParams
milling?: { tool: MillingToolParams; marginExclusionMm: number };
// InnerSurfaceSolidResult, present only when milling was given
toolRelief?: { radiusMm: number; maxOvercutMm: number; addedVolumeMm3: number; marginReliefClipped: boolean; errorBoundMm: number };
```

- [ ] **Step 1: Write failing tests** on a new `taperedBoxPrepMesh({ edgeRadiusMm, chamferWidthMm, taperDeg })` in `packages/kernel/src/margin/marginRidge.test-fixtures.ts`
  - Without `milling`, the hash equals the current build's, for every fixture in `innerSurfaceSolid.analytic.test.ts`.
  - Rounded die: the hash with `milling` equals the hash without it.
  - Sharp die: overcut as in Task 2; the boundary loop is identical to the uncompensated one; no vertex lies inside the die.
  - Shoulderless die: `marginReliefClipped === true`.
  - Incisal edge 0.3 mm wide: `ToolReliefTooLargeError`, with `pointMm` in the world frame at the edge.
- [ ] **Step 2: Run** `npx vitest run --project kernel innerSurfaceSolid`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The relief's bound is reported in `toolRelief.errorBoundMm` and does not alter the existing `errorBoundMm`.
- [ ] **Step 4: Prove goldens at 0.45.0** with `npm run test:golden`. Expected: PASS with no edit. Then bump to 0.46.0, add the changelog entry, and advance only the pins that contain the version string.
- [ ] **Step 5: Measure time** at 20 µm pitch on the real-scan lane, with and without a tool. Record both. The target is at most double.
- [ ] **Step 6: Commit** `feat(kernel): buildInnerSurface compensates for the milling tool`

## Task 4 — The `toolAccess` measurement and gate

**Files:** create `packages/kernel/src/offset/toolAccess.ts`, `packages/cad-pipeline/src/gates/toolAccess.ts` and their tests; modify `packages/cad-pipeline/src/gates/report.ts`, `packages/kernel-workers/src/jobs/runQc.ts`.

**Produces:**
```ts
export function measureToolAccess(inner: IndexedMesh, p: { radiusMm: number; approach: ToolApproach; insertionAxis: Vec3; marginLoop: readonly Vec3[]; marginExclusionMm: number }):
  { maxMissMm: number; worstPointMm: Vec3 | null; sampleCount: number; excludedCount: number; shankBlocked: boolean; errorBoundMm: number };
export const TOOL_ACCESS_GATE_NAME = 'toolAccess';
export const TOOL_ACCESS_GATE_THRESHOLD_MM = 0.025;
// RunCrownQcInput
toolAccess?: { radiusMm: number; approach: ToolApproach; marginReliefClipped: boolean };
```

The measurement must not import `toolRelief.ts`. For each vertex and triangle centroid x outside the excluded zone, start at `c = x + r·n`, with n pointing into the cavity. While the clearance of c to the mesh is below r, move c away from its nearest mesh point by the shortfall, for at most 64 steps. The miss is `max(0, |x − c| − r) + max(0, r − clearance)`. A centre that a ray from x cannot reach without crossing the mesh counts as not found, and the miss is then r. The result is an upper bound, so an unfinished search can only fail the gate. For `axisParallel`, a facing undercut in the measured region sets `shankBlocked`.

- [ ] **Step 1: Write failing tests**
  - Hemisphere cavity of radius 1.0 and r = 0.4: miss below `errorBoundMm`. Radius 0.3: the gate fails.
  - Sharp die, uncompensated: gate fails. The same die compensated by Task 3 at 0.02 pitch: gate passes, for both approaches.
  - A `tilting` relief measured as `axisParallel`: `shankBlocked`, gate fails.
  - `marginReliefClipped: true` fails the gate even when the miss is 0.
  - No measurable samples: gate fails.
  - Sharp die under a 0.55 mm wall: `minWallThickness` fails after compensation and passes before it.
  - `runCrownQc` without `toolAccess` gives a report deep-equal to today's.
- [ ] **Step 2: Run** `npx vitest run toolAccess`. Expected: FAIL.
- [ ] **Step 3: Implement.** The gate is soft and goes last, after `contact`. Its message states the excluded zone, and for `tilting` that shank clearance is left to the CAM.
- [ ] **Step 4: Run** `npx vitest run toolAccess gates` and `npm run test:golden`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: toolAccess gate`

## Task 5 — Milling profiles and material data

**Files:** create `packages/clinical-profiles/src/millingProfile.ts`, `profiles/milling-ball-1.0-tilting.json`, `profiles/milling-ball-1.0-axis-parallel.json`; modify `materialProfile.ts`, both material JSON files, `profiles.ts`, `index.ts`; test `millingProfile.test.ts`, `materialProfile.test.ts`.

**Produces:**
```ts
export interface MillingProfile { id: string; version: string; label: string; toolDiameterMm: number; tipShape: 'ball'; allowanceMm: number; approach: 'tilting' | 'axisParallel'; checksum: string }
export const KNOWN_MILLING_PROFILES: readonly MillingProfile[];
export function loadMillingProfile(raw: unknown): MillingProfile; // MillingProfileValidationError
// MaterialProfile
milledPresintered: boolean;
enlargementFactorRange: { min: number; max: number };
```
Values: both tool profiles are generic, 1.0 mm ball, allowance 0, version 1.0.0. The author's own machine gets its own file when its data is known. Zirconia 1.5.0: `milledPresintered: true`, range 1.10–1.40. e.max 1.4.0: `false`, range 1–1. The zirconia range is a plausibility limit, marked as a placeholder in TSDoc.

- [ ] **Step 1: Write failing tests:** both profiles load; a wrong checksum, `tipShape: 'flat'`, a diameter outside 0.3–3 mm and an inverted factor range are rejected; `milledPresintered: false` requires the range 1–1.
- [ ] **Step 2: Run** `npx vitest run clinical-profiles`. Expected: FAIL.
- [ ] **Step 3: Implement**, reusing `canonicalStringify` and `sha256HexOfString`.
- [ ] **Step 4: Check version pinning.** Add a test that a saved case with zirconia 1.4.0 still opens, and exports as it does after earlier profile bumps. If the current rule refuses the export (`export-material-profile-unknown`), keep the rule and name it in the demo document.
- [ ] **Step 5: Run** `npm test`. Expected: PASS; pins that contain a profile version move and are named in the commit.
- [ ] **Step 6: Commit** `feat(profiles): milling tools and enlargement factor range`

## Task 6 — Store the choice, run it, verify it on the server

**Files:** modify `packages/shared-types/src/index.ts`, `packages/kernel-workers/src/jobs/innerSurface.ts`, `packages/cad-pipeline/src/stages/innerSurface.ts`, `apps/client/src/engine/{crownDesign,crownWorkflow,exportContext}.ts`, `apps/server/src/{schemas,export-route,export-profile}.ts`; create `apps/client/src/engine/manufacturing.ts` with its test.

**Produces:**
```ts
// shared-types
export type Manufacturing =
  | { method: 'notMilled' }
  | { method: 'milled'; millingProfile: { id: string; version: string; checksum: string }; enlargementFactor: number };
// Restoration
manufacturing?: Manufacturing; // absent = a case from before Phase 15
// engine/manufacturing.ts
export function setManufacturing(restorationId: string, value: Manufacturing): void;
export function resolveMillingTool(restoration: Restoration, material: MaterialProfile): MillingToolParams | null; // ManufacturingInvalidError
```
The field is optional, so `schemaVersion` stays 2. The worker payload and its cache key carry `milling`. The crown's riding QC context carries `toolAccess`.

- [ ] **Step 1: Write failing engine tests**
  - A new crown without a choice: the `innerSurface` stage is blocked with reason `manufacturingNotChosen`. An old crown that already has `stages.innerSurface` is not blocked.
  - `setManufacturing` writes one `crown-manufacturing` op and clears `innerSurface`, every later stage and `qc`, as a rerun of the intaglio does.
  - Factor 1.25 on e.max: blocked with `enlargementFactorOutOfRange`.
  - The `crown-inner-surface` op records profile id and version, factor, `radiusMm`, `maxOvercutMm`, `addedVolumeMm3` and `marginReliefClipped`. For `notMilled` its params equal today's.
  - Two worker runs that differ only in the tool do not share a cache entry.
- [ ] **Step 2: Write failing server tests**
  - Riding `radiusMm`, `approach` or `marginReliefClipped` that differs from the saved restoration or its latest `crown-inner-surface` op: 409 `export-tool-mismatch`.
  - Unknown milling profile or wrong checksum: 409. Factor outside the material's range: 409.
  - `milled` without `toolAccess` in the context: 409.
  - A document without `manufacturing` is accepted and its export is unchanged.
- [ ] **Step 3: Run** `npx vitest run manufacturing crownDesign crownWorkflow innerSurface export`. Expected: FAIL.
- [ ] **Step 4: Implement.** The server derives r with `effectiveToolRadiusMm` from its own registry and never uses the riding number as the authority.
- [ ] **Step 5: Run** the same command and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: milling choice on the restoration, verified at export`

## Task 7 — The panel

**Files:** create `apps/client/src/ui/ManufacturingSection.tsx`; modify `CrownDesignPanel.tsx`, `state/crownStore.ts`, the four locale files; test `e2e/phase15-milling.spec.ts`.

The layout is section 6 of the ADR. The radio group, tool list and factor field start empty. The factor field is shown only when `milledPresintered` is true. "Mutasd" colours each intaglio vertex by its distance to the uncompensated intaglio, using the existing colormap; `buildInnerSurface` returns these values as `toolRelief.overcutMm: Float64Array`, one per vertex, zero where nothing changed. The clipped and shank-blocked cases get their own sentence with the three ways out: round the edge, use a smaller tool, or acknowledge. A crown, bridge, inlay or onlay whose report has no `toolAccess` gate shows "tool access not checked", also in the export's traceability document. The report itself is unchanged.

- [ ] **Step 1: Write the failing e2e:** a new crown asks for the choice; choose the 1.0 mm tilting tool and 1.25; the panel shows 0.80 mm; build the intaglio; the overcut and gate rows appear; toggle the heatmap; change the tool and see the stage become stale. A second test opens an old case and sees "not checked".
- [ ] **Step 2: Run** `DQCAD_E2E_PORT=5180 npx playwright test phase15-milling`. Expected: FAIL.
- [ ] **Step 3: Implement** the section, `overcutMm`, and the strings.
- [ ] **Step 4: Run** the e2e and `npx vitest run i18n`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(ui): milling choice, extra gap heatmap, tool access result`

## Tasks 9–11 — The intaglio follows a wavy margin (ADR-029)

Added on 2026-12-28 after the user approved [ADR-029](../adr/029-the-intaglio-follows-a-wavy-margin.md), which is the spec for these three tasks. **They run before Task 8.** For them, ADR-029 replaces two global constraints: `notMilled` geometry stays byte-identical, and a moved crown or bridge geometry hash is an alarm. Inlay, onlay and every other geometry hash still must not move.

Order: 9 builds the cut and skirt as pure functions, 10 puts them into the construction, 11 adds the gate.

**Review focus**
1. A margin with a local step or a concave stretch, where the nearest margin point jumps. Expected: a clean skirt, or the typed error with its place. (Task 9)
2. A voxel pitch coarser than the cut length. Expected: one clean loop, as at a fine pitch. (Tasks 9 and 10)
3. A tilted insertion axis. Expected: the same surface as with the die rotated instead, within the error bound. (Task 10)
4. A crown saved before this change. Expected: it opens unchanged; a new QC run may fail `cementGap`, and says to rebuild the inner surface. (Task 11)
5. Gap settings changed after the intaglio was built. Expected: the gate never judges it by the new settings and passes; the stage is stale or the export is refused. (Task 11)

## Task 9 — Margin-following cut and skirt

**Files:** create `packages/kernel/src/offset/marginCut.ts` and `marginCut.test.ts`; add wavy dies to `packages/kernel/src/margin/marginRidge.test-fixtures.ts`. Nothing calls the module yet, so no hash moves and the kernel version stays.

**Produces** (axis frame, +Z = insertion axis; ties to the lowest index):
```ts
export const MARGIN_CUT_LENGTH_MM = 0.07;
export function marginCutLengthMm(pitchMm: number): number; // max(MARGIN_CUT_LENGTH_MM, 1.4 * pitchMm)
export interface MarginFoot { insideMm: number; heightMm: number; arc: number; point: Vec3 } // insideMm > 0 inside the outline; arc in [0, 1)
export interface MarginOutline { readonly loop: readonly Vec3[]; foot(x: number, y: number): MarginFoot; pointAt(arc: number): Vec3 }
export function marginOutline(loop: readonly Vec3[]): MarginOutline; // deduplicated loop, counter-clockwise from above
export function marginCutValue(outline: MarginOutline, p: Vec3): number; // hypot(max(insideMm, 0), max(p.z - heightMm, 0))
export function clipAtMargin(surface: IndexedMesh, outline: MarginOutline, cutMm: number): IndexedMesh; // the part with value >= cutMm that holds the highest vertex
export function skirtAlongMargin(patch: IndexedMesh, outline: MarginOutline, o: { cutMm: number; signedDistance: (p: Vec3) => { distanceMm: number; foot: Vec3 }; marginalGapMm: number }): { mesh: IndexedMesh; skirtTriangleCount: number; intermediateRings: 0 | 2 };
export class MarginCutError extends Error {} // fields: reason: 'ringRunsBackwards' | 'notOneRing' | 'emptyPatch', pointMm
```

- The clip is exact on the mesh: a crossing edge is split where the linear interpolation of the cut value reaches `cutMm`, once per edge, from the lower vertex index to the higher, so both neighbours share the vertex. No sliver may degenerate or tear the surface.
- The skirt pairs each ring vertex with the arc position of its nearest margin point and zips by arc. The margin vertices are appended last, bit-equal to the loop.
- Backward steps of the arc: up to 0.05 mm along the margin they are flattened (the prototype saw harmless steps of that size on one real tooth); above that, `ringRunsBackwards` with the place.
- Two intermediate rings are added only if a sample of the plain skirt lies less than 0 from the die. They are pushed along the die's distance direction to at most the marginal gap. The rule and its threshold are derived and documented in the module.
- `docs/adr/029` lists what was measured with a throwaway prototype. Write the module fresh to the repo's standards; the prototype is not product code.

- [ ] **Step 1: Write failing tests**
  - `marginOutline`: circle and square loops give the exact signed distance, height and arc; a reversed input loop gives the same outline orientation; a point equally near to two segments takes the lower index.
  - `marginCutLengthMm`: 0.07 at 0.02 and 0.05, 0.14 at 0.1.
  - `clipAtMargin` on an analytic cone over a wavy loop: every new boundary vertex has a cut value within 1e-9 of linear interpolation; one loop, one component, manifold; two runs give the same bytes; a detached second component is dropped.
  - `skirtAlongMargin` on that cone, margin drops 0, 0.5 and 1.5 mm: one boundary loop equal to the margin points bit for bit, manifold, no self-intersection, no triangle spanning more than 1 mm of the margin's length.
  - A skirt that would cut a bulged die gets two rings, and no sample lies more than 1 µm inside the die; an unbulged die gets none.
  - A ring folded back by 0.3 mm throws `ringRunsBackwards` with `pointMm` at the fold; two rings throw `notOneRing`; an empty clip throws `emptyPatch`.
  - Property (random smooth loops, drops 0–2 mm): manifold, one loop, boundary equal to the margin.
- [ ] **Step 2: Run** `npx vitest run --project kernel marginCut`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement**, with the error bound in the module doc. The nearest-point query must not be a full scan per grid column in Task 10's use: give it a spatial index or a bounded search, bit-equal to the full scan (tested).
- [ ] **Step 4: Run** the same command and `npm run test:golden`. Expected: PASS, no golden change.
- [ ] **Step 5: Commit** `feat(kernel): cut and skirt that follow the margin`

## Task 10 — `buildInnerSurface` follows the margin *(kernel 0.47.0)*

**Files:** modify `packages/kernel/src/offset/innerSurfaceSolid.ts`, `toolRelief.ts`, their tests, `packages/kernel/src/index.ts`, `docs/CHANGELOG-kernel.md`, `docs/TECHNICAL.md`, and the pinned crown and bridge goldens. `skirtToMargin` stays as it is for the cavity.

**Consumes:** Task 9. **Produces:** the same `InnerSurfaceSolidParams` and `InnerSurfaceSolidResult`. In `ToolReliefInput`, `zCutIndex` is replaced by
```ts
follow: { wall: IndexedMesh; ownVertexCount: number; ownTriangleCount: number; cutMm: number; outline: MarginOutline };
```
`wall` is the finished uncompensated patch with its skirt; its own (patch) vertices and triangles come first.

- **Field.** Columns run from the top to below the lowest margin point. Outside the margin outline a column ends four pitches below its nearest margin height. A column may stop early once its running minimum is deeper than any cell that marching cubes or the relief can read; the bound is derived from the field's Lipschitz constant and written down, and it differs with and without a tool.
- **Relief.** "Inside" below the cut means inside the margin outline. Entry, protection and clipping use the height above the local margin instead of a slice. Protected are the zone within `protectMm` of the margin and cells with a cut value up to `cutMm + 2 * pitchMm`. Nothing under the rim counts as clipped.
- **Overcut per vertex** covers the final vertices, including skirt rings: 0 on ring and margin vertices.
- `errorBoundMm` keeps its meaning; what changes near the margin is documented.
- Cancellation and progress stay as fine-grained as today.

- [ ] **Step 1: Write failing tests** for planar, drop 0.5, drop 1.5 (chamfer, sharp, flat shoulder, undercut groove), each at 0.05 mm
  - One boundary loop, one component, manifold, no self-intersection, boundary equal to the deduplicated margin.
  - Skirt to die between 0 and 25 µm. The distance beyond the skirt to the draft-closed target is within ±25 µm, measured in the test, not with the construction's own field.
  - No facing undercut along the axis (the existing re-scan test).
  - Planar margin: beyond 0.2 mm above the margin the surface equals the old one within 1 µm, and nowhere differs by more than 20 µm.
  - Early column stop on and off gives the same bytes, with and without a tool.
  - Tilted axis (20°) against the rotated die: within `errorBoundMm`.
  - Pitch 0.1 and 0.15: one clean loop, boundary equal to the margin.
  - Sharp die, drop 1.5, r = 0.40, both approaches: `measureToolAccess` miss plus bound ≤ 0.025 at 0.02 mm pitch, `marginReliefClipped === false`, not shank-blocked. Gate it by an environment variable if it takes more than a minute, and run it.
  - The existing tool tests of `toolRelief.test.ts` keep their numbers; only the way the opening is described changes.
- [ ] **Step 2: Run** `npx vitest run --project kernel innerSurfaceSolid toolRelief`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** If `die/extractPrepDie.ts`'s certificate (`requiredClearanceMm`, crop band) no longer covers what the field reads below the margin, fix it here with a test.
- [ ] **Step 4: Version and goldens.** Bump to 0.47.0 with a changelog entry. For every moved geometry pin give old hash, new hash and the cause; for real-tooth and bridge pins also the skirt gap before and after. Prove that no cavity, inlay, onlay, anatomy-only, intake or margin geometry moved. A gate verdict that changes in a golden is reported, not accepted silently.
- [ ] **Step 5: Time and memory** at 0.02 mm on tooth 11, no tool and 1.0 mm tool, against 354 s and 371/375 s. Same machine load for both, or measure the old build again. No slower than before.
- [ ] **Step 6: Inlay and onlay:** measure (not change) the skirt-to-tooth gap of the existing cavity fixtures and report the numbers.
- [ ] **Step 7: Run** `npm test`, `npm run test:real-scan` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 8: Commit** `feat(kernel): the intaglio follows a wavy margin`

## Task 11 — The `cementGap` gate

**Files:** create `packages/kernel/src/offset/cementGapDeviation.ts`, `packages/cad-pipeline/src/gates/cementGap.ts` and tests; modify `gates/report.ts`, `gates/index.ts`, `kernel-workers/src/jobs/runQc.ts`, `apps/client/src/engine/{crownDesign,exportContext}.ts`, `apps/server/src/{schemas,export-route}.ts` with a new `export-cement-gap.ts`, the four locale files, traceability strings, e2e.

**Produces:**
```ts
export function measureCementGapDeviation(inner: IndexedMesh, die: IndexedMesh, p: InnerSurfaceGapParams & { insertionAxis: Vec3; marginLoop: readonly Vec3[]; marginExclusionMm: number }, hooks?: StepHooks): Promise<{ minMm: number; maxMm: number; tightestAtMm: Vec3 | null; widestAtMm: Vec3 | null; sampleCount: number; sampleSpacingMm: number; workLimitReached: boolean }>;
export const CEMENT_GAP_GATE_NAME = 'cementGap';
export const CEMENT_GAP_GATE_THRESHOLD_MM = 0.025;
export const CEMENT_GAP_MARGIN_EXCLUSION_MM = 0.2;
// RunCrownQcInput, required: no crown report without this gate
cementGap: InnerSurfaceGapParams & { overcutMm: number }; // overcutMm 0 when not milled
```
The value of a sample is the minimum over u ≥ 0 of (signed distance to the die − intended gap) at the sample moved by u along the axis: the draft-closed target, computed from die, gap, axis and margin only. The module must not import the construction (`innerSurfaceSolid.ts`, `marginCut.ts`, `toolRelief.ts`). Positive is too wide.

- Pass: `minMm ≥ −0.025` and `maxMm ≤ 0.025 + overcutMm`. The message gives both ends and the place of the worse one, the zone left out, the sample spacing, that it is sampled, and the overcut allowance if any. No sample, or the work limit: the gate fails.
- Soft gate, right after `marginFit`. Crown reports only; bridges get the corrected surface but not this gate.
- **Server.** The gap parameters come from the saved restoration, as at every other place, and must equal both the riding values and those journaled in the latest `crown-inner-surface` op that made the saved intaglio. The overcut comes from that op's `maxOvercutMm`, 0 if the crown is not milled. A difference is 409 `export-cement-gap-mismatch`. An old case whose op lacks a parameter is measured with the saved ones; say in the module doc what that proves.
- **UI.** The QC table shows the gate with a translated name if other gates have one, and a failed gate says in four languages: the inner surface does not follow the preparation with the intended gap; build it again, or acknowledge.

- [ ] **Step 1: Write failing tests**
  - Analytic: a die offset by exactly the gap reads 0 ± 2 µm; offset by gap + 0.05 reads +0.05; an undercut groove filled along the axis reads 0.
  - Task 10's surface passes on every synthetic die of Task 10. The old surface at drop 1.5 fails; so does an intaglio built 0.35 mm too wide. Keep the old surface as a small committed test fixture or rebuild it in the test from `skirtToMargin`; state which.
  - A compensated sharp die passes with its overcut and fails with `overcutMm: 0`.
  - `minMm` −0.03 fails; an empty measurement fails; the acknowledged gate behaves like other soft gates.
  - Server: changed gap, changed overcut and a missing `cementGap` are refused; client and server reports are deep-equal.
- [ ] **Step 2: Run** `npx vitest run cementGap report export`. Expected: FAIL.
- [ ] **Step 3: Implement.** Cooperative steps with progress and cancellation; the work limit counts steps, not time.
- [ ] **Step 4: Measure** the gate's time at 0.02 mm pitch on tooth 11's surface, and its verdict on teeth 11, 12 and 21.
- [ ] **Step 5: Run** `npm test`, `npm run test:real-scan`, typecheck, eslint, build, and the crown e2e specs with `DQCAD_E2E_PORT=5187`. Report hashes that contain a crown report move; geometry hashes must not.
- [ ] **Step 6: Commit** `feat: cementGap gate`

## Task 8 — Phase gate (last)

- [ ] Run in full: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:real-scan`, `DQCAD_E2E_PORT=5187 npm run test:e2e` (5180 is taken by another project on this machine).
- [ ] Time a sharp preparation with a 1.5 mm margin drop at 0.02 mm pitch, in Node and in the browser.
- [ ] Real tooth 11 with the 1.0 mm tool at 1.25, both approaches: record overcut, run-down, thinnest wall, gate verdicts and time. A failing gate is reported with its cause.
- [ ] Write `docs/demos/phase-15.md`, update `PLAN.md` and the README row, and set ADR-028 and ADR-029 to Accepted with the measured outcomes.
- [ ] State in the README and the demo: **not proven on a machine**. The author mills test crowns before labs use it.
- [ ] Commit `docs: phase 15 outcomes`

## Needed from the user

None of this blocks Tasks 1–8, which use the generic profiles.

- The machine and whether it is 5-axis; the diameter and tip shape of the smallest intaglio tool.
- Whether the CAM adds its own tool compensation. Only one of the two may be active.
- A check of the 1.10–1.40 factor range against the labels of the blanks in use.
