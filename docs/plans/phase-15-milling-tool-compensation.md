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

## Task 8 — Phase gate

- [ ] Run in full: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:real-scan`, `DQCAD_E2E_PORT=5180 npm run test:e2e`.
- [ ] Real tooth 11 with the 1.0 mm tool at 1.25, both approaches: record overcut, run-down, thinnest wall, gate verdicts and time. A failing gate is reported with its cause.
- [ ] Write `docs/demos/phase-15.md`, update `PLAN.md` and the README row, and set ADR-028 to Accepted with the measured outcomes.
- [ ] State in the README and the demo: **not proven on a machine**. The author mills test crowns before labs use it.
- [ ] Commit `docs: phase 15 outcomes`

## Needed from the user

None of this blocks Tasks 1–8, which use the generic profiles.

- The machine and whether it is 5-axis; the diameter and tip shape of the smallest intaglio tool.
- Whether the CAM adds its own tool compensation. Only one of the two may be active.
- A check of the 1.10–1.40 factor range against the labels of the blanks in use.
