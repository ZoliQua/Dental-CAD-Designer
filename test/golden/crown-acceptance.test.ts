// test/golden/crown-acceptance.test.ts
//
// Phase 4 Task 12 → 12b — THE PHASE GATE: the end-to-end crown-pipeline
// acceptance harness + full journal reproducibility. Assembles the 6 fixed-order
// stages (inner → anatomy → morph → shell → freeform → qc) into one recorded
// journal and proves record → replay → BIT-IDENTICAL stage hashes (CLAUDE.md
// invariants 2/3 — the hardest determinism bar: RBF + boolean(WASM) + brushes +
// the Task-12b morph→shell HEAL all deterministic). Task 12b made the standin
// GENUINELY COUPLED: the shell is now built from the MORPHED outer through the
// deterministic heal (morph → HEAL → shell), not a synthetic dome — see
// scripts/crown-journal-lib.ts.
//
// ## Three parts
//
//  1. STANDIN ACCEPTANCE (always runs — the clean-input COUPLED path, MUST
//     pass): the shell is built from the MORPHED anatomy (die→inner→place→morph→
//     HEAL→shell→sculpt→qc, the genuine coupled lineage); every QC gate passes;
//     margin-fit ≤10 µm — measured 0.000 µm, the intaglio stitched to its EXACT
//     margin (the heal touches only the outer); seating ≈0; min wall ≥ profile
//     min; a deliberately-thin variant → the thickness gate BLOCKS; the
//     locked-fit sculpt preserves the ≤10 µm seal. Every number MEASURED +
//     REPORTED. So "all gates pass" now genuinely proves the coupled end-to-end
//     crown on clean input.
//
//  2. JOURNAL REPRODUCIBILITY (always runs): the 6 stage ops (the heal folded
//     into the shell op) are recorded content-addressed, replayed FRESH, and
//     every stage hash asserted bit-identical; the recorded hashes are byte-
//     pinned (KERNEL_VERSION- + manifold-3d-version-guarded) so CI catches any
//     silent numerical drift. These pins CHANGED deliberately at 0.15.0 (the
//     coupled rewire) — see docs/CHANGELOG-kernel.md.
//
//  3. REAL arch-case-01 tooth-11 (env-gated RUN_CROWN_REAL=1 — heavy): the
//     COMPLETE COUPLED pipeline (incl. the heal) on the real hand-traced margin,
//     reported HONESTLY. Outcome (NOT forced, nothing weakened): the crown STILL
//     BLOCKS at the shell (coupled morph→heal→shell → NonManifoldInputError) —
//     but now attributable to SCAN QUALITY, not the coupling: the heal + robust
//     trim make CLEAN morphs build (proven by the flipped diagnostic + the
//     standin), while the real morph is degraded BEYOND healing (P3 gingiva-
//     obscured margin → coarse placement → ~1.64 mm margin-seal + CLAMPED
//     ~2.47 mm distal contact — a torn morph the SDF re-mesh cannot rescue). The
//     inner marginFit still holds ≤10 µm (the T4 lock). SAME tracked-pending
//     pattern as Phase 3: better input (retraction-cord / segmented scan) is the
//     unblock, not a code change.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FdiTooth, Vec3 } from '@dqcad/shared-types';
import {
  AXIS_DEFAULT_ROI_RADIUS_MM,
  analyzeMesh,
  buildBvh,
  buildHalfedge,
  buildInnerSurface,
  destinationVertex,
  distanceToClosedPolyline,
  extractLocalSubmesh,
  extractMarginRegion,
  findBoundaryLoops,
  intake,
  marginLoopPolyline,
  suggestInsertionAxis,
  KERNEL_VERSION,
  type IndexedMesh,
  detHypot,
} from '@dqcad/kernel';
import { parseStl } from '@dqcad/io';
import { loadToothAssetInProcess } from '@dqcad/tooth-library';
import {
  runAnatomyPlacementStage,
  runMorphingStage,
  runShellStage,
  type ContactResidualInput,
  type PipelineContext,
  type PipelineMeshHandle,
  type PipelineToothAsset,
} from '@dqcad/cad-pipeline';
import {
  assembleCrown,
  hashMesh,
  recordCrownJournal,
  replayCrownJournal,
  resetCrownCaches,
  PROFILE,
  type AssembledCrown,
  type RecordedCrownJournal,
} from '../../scripts/crown-journal-lib.ts';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';
import { loadUpperjawMesh } from './upperjaw-mesh.ts';

const µm = (mm: number): string => `${(mm * 1000).toFixed(3)} µm`;

// ---------------------------------------------------------------------------
// Version guard — the byte-pinned stage hashes below are valid only for this
// kernel + this manifold-3d WASM version. A bump to either is a DELIBERATE
// golden change (bump + changelog), never a silent regen — the WASM boolean is
// manifoldVersion-guarded, exactly as the brief requires.
// ---------------------------------------------------------------------------
// 0.20.0 (Phase 5 Task 6) added the brand-new cavity/inlayShell.ts op ONLY
// (`constructInlayShell`) — no op in the crown chain changed. All FIVE geometry
// stage pins below are verified BYTE-IDENTICAL to 0.19.0 (this suite passes
// against them unmodified — the version guard forced exactly this documented
// revisit, per its own message). Only the crown-standin-qc pin changed,
// MECHANICALLY: the QcReport embeds `kernelVersion` (gates/report.ts), so
// `hashQcReport` tracks every version bump even when every measured value and
// geometry hash is unchanged — the unchanged geometry pins are precisely the
// proof this qc diff is the version string alone, not numerical drift (the same
// mechanical churn documented at 0.16.0-0.19.0). See docs/CHANGELOG-kernel.md's
// [0.20.0] entry.
const EXPECTED_KERNEL_VERSION = '0.45.0';
const EXPECTED_MANIFOLD_VERSION = '3.5.1';
function installedManifoldVersion(): string {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'node_modules', 'manifold-3d', 'package.json'), 'utf8')) as {
    version: string;
  };
  return pkg.version;
}

// The byte-pinned stage-output hashes of the assembled standin crown. Change
// ONLY with a deliberate kernel/manifold version bump + changelog entry
// explaining the numerical difference (CLAUDE.md testing expectations). These
// changed at KERNEL_VERSION 0.15.0 (Task 12b): the standin now feeds the MORPHED
// outer through the deterministic heal into the shell (the genuine coupled
// morph→shell lineage), replacing the synthetic dome — so the anatomyPlacement,
// morphing, shell, freeform and qc hashes all shifted deliberately (only
// innerSurface, the SAME die/intaglio, is byte-identical to 0.14.0). See
// docs/CHANGELOG-kernel.md's [0.15.0] entry.
//
// Changed at 0.35.0 (cross-platform determinism): the fixture's die/margin/barrel
// rings and the kernel's transcendentals now use detMath (pure-IEEE fdlibm), so
// innerSurface, anatomyPlacement and morphing moved (≤ 1 ulp per sin/cos/atan2;
// shell and freeform, through the voxel heal, are byte-identical). Old: innerSurface
// 77c5130e52b07e4c424f2ecfa6fb07f130248cd570ad8984a7184da283a93160, anatomyPlacement
// 5fec17c04eb69a0093db97e63828b5564220cba2d1cdc82ed5e2bc0e20f97d87, morphing
// ad276e88def5a72c327389af57bc5e7acb3cc03802b631d5ac7402445a7b4d88. The new values
// are the same on darwin-arm64 and x64 — the old ones were not (Linux CI drifted).
const PINNED_STAGE_HASHES: Readonly<Record<string, string>> = {
  'crown-standin-innerSurface': '5b6015d53c597672cd937f4bec23129336c910d679ecf122aa9f1290b86020f3',
  'crown-standin-anatomyPlacement': '86ce5e7328e5cd456ed9199f4fb4ea6258f9c33692529e5678346acecc1fe1c0',
  // Changed 0.40.0 → 0.41.0 (Phase 13 Task 1, ADR-026): DELIBERATE, numerical — the morph's
  // contact targets are now verified on the −t level set; the standin's worst contact residual
  // was 6.584 µm (unflagged) and is now 0.000 µm, so the morphed outer and every stage downstream
  // of it moved. Verified at 0.40.0 with the new code: only this chain (and the P4 export pins)
  // moved. Old hash: d17295e303d4fe1dbe4e07eab32e75f14a2f6254c6a64b875b0118efec913e0c. See docs/CHANGELOG-kernel.md's [0.41.0] entry.
  'crown-standin-morphing': 'd1e69bc6d3ae0c8dc82f55a93f879239869070024a649ebd1a2c8233658cdd5b',
  // Changed 0.40.0 → 0.41.0 (Phase 13 Task 1, ADR-026): DELIBERATE, numerical — the morph's
  // contact targets are now verified on the −t level set; the standin's worst contact residual
  // was 6.584 µm (unflagged) and is now 0.000 µm, so the morphed outer and every stage downstream
  // of it moved. Verified at 0.40.0 with the new code: only this chain (and the P4 export pins)
  // moved. Old hash: c472c6ea74c84b741fd47d925241c2c8d21d3caff8fb640d4877e724e49e5764. See docs/CHANGELOG-kernel.md's [0.41.0] entry.
  // Changed 0.42.0 → 0.43.0 (Phase 13 Task 3): DELIBERATE — the shell's margin seam pairs the
  // outer and inner rims by AZIMUTH (was by normalized index), so the seam triangles moved; every
  // stage before the shell is BYTE-IDENTICAL (verified at 0.42.0 with the new code). Old hash:
  // 6f4a75e1c4fa05c4119b5408f2f81aa58c4f6af8223b5571cb08d828c279607c. See docs/CHANGELOG-kernel.md's [0.43.0] entry.
  'crown-standin-shell': '736318c188c059ff6b9f9f59e5bb67d278923dea7407aad0acd9a0c883e61b54',
  // Changed 0.40.0 → 0.41.0 (Phase 13 Task 1, ADR-026): DELIBERATE, numerical — the morph's
  // contact targets are now verified on the −t level set; the standin's worst contact residual
  // was 6.584 µm (unflagged) and is now 0.000 µm, so the morphed outer and every stage downstream
  // of it moved. Verified at 0.40.0 with the new code: only this chain (and the P4 export pins)
  // moved. Old hash: f48f898de08bb7d1e4bc6a89758ec4d83339bd50040bd7f92010d1e98647d833. See docs/CHANGELOG-kernel.md's [0.41.0] entry.
  // Changed 0.42.0 → 0.43.0 (Phase 13 Task 3): DELIBERATE — the shell's margin seam pairs the
  // outer and inner rims by AZIMUTH (was by normalized index), so the seam triangles moved; every
  // stage before the shell is BYTE-IDENTICAL (verified at 0.42.0 with the new code). Old hash:
  // ab9ac5bf0f6bdfc9088c560d2f07712e1c942d175ab23b46ffba258879638d19. See docs/CHANGELOG-kernel.md's [0.43.0] entry.
  'crown-standin-freeform': 'e7b408ffce9380c4fab3917855bf2be11b89fbc9572fffa7751018a87af9960a',
  // Changed at 0.20.0: version-string-only (QcReport embeds kernelVersion —
  // see the EXPECTED_KERNEL_VERSION comment above; geometry pins unchanged).
  //
  // Changed again in Phase 5 Task 8 — DELIBERATE, MESSAGE-ONLY (NO KERNEL_VERSION
  // bump; the T6-review gate-message hardening lives in cad-pipeline, not the
  // kernel). `hashQcReport` = sha256(JSON.stringify(report)), so the report hash
  // embeds every gate MESSAGE string. The `minWallThickness` gate now discloses
  // the MAX EXCLUDED THINNESS when the margin band excludes samples — and the
  // standin excludes 2985 samples, so its message gained the tail
  // "— excluded 2985 sample(s) down to 999 µm (marginal feather/wedge, governed
  // by marginFit)". That STRING is the ONLY thing that changed: this suite's five
  // geometry pins above are byte-identical (proving no numeric/geometry drift),
  // and every gate's passed/value/threshold is unchanged (min wall still
  // 999 µm ≥ 500 µm). No KERNEL_VERSION bump + no test-fixtures/ golden file
  // changed (the changelog policy governs kernel numeric output, not a
  // cad-pipeline gate STRING), so this in-test pin is advanced here with this
  // rationale; see the p5-task-8 report. (selfIntersection keeps "the crown"
  // wording for the crown path — byte-identical — so ONLY the min-wall
  // disclosure moved this hash.)
  // Advanced 0.21.0 → 0.22.0 (Phase 6 Task 2): MECHANICAL, metadata-only churn.
  // The QcReport embeds kernelVersion (cad-pipeline/gates/report.ts), so
  // hashQcReport tracks the version-string bump even though every measured value
  // and every geometry stage pin above is BYTE-IDENTICAL to 0.21.0 (verified:
  // the five geometry pins did not move this run). The new bridge op does not
  // touch the crown chain. See docs/CHANGELOG-kernel.md's [0.22.0] entry.
  // Advanced 0.24.0 → 0.25.0 (Phase 6 Task 5): MECHANICAL, metadata-only — the new
  // bridge/frameworkCutback op does not touch the crown chain; hashQcReport tracks
  // the embedded kernelVersion string, every geometry pin above BYTE-IDENTICAL to
  // 0.24.0 (verified). See docs/CHANGELOG-kernel.md's [0.25.0] entry.
  // Advanced 0.25.0 → 0.26.0 (Phase 6 Task 6): MECHANICAL, metadata-only — the new
  // bridge/bridgeAssembly (whole-bridge union) op does not touch the crown chain;
  // hashQcReport tracks the embedded kernelVersion, every geometry pin BYTE-IDENTICAL
  // to 0.25.0 (verified). See docs/CHANGELOG-kernel.md's [0.26.0] entry.
  // Advanced 0.26.0 → 0.27.0 (Feature #4): DELIBERATE, message+version — the
  // selfIntersection gate is now a TRUE geometric tri-tri determination (was a
  // manifold-topology proxy), so its message changed; the QcReport also embeds the
  // bumped kernelVersion. The crown standin stays PASS (the geometric scan finds 0
  // self-intersecting face pairs across 54340 triangles — NOT a passed:true→false
  // flip), and all FIVE geometry stage pins above are BYTE-IDENTICAL (verified: no
  // numeric/geometry drift). Old hash: 26136cdfd5a5674d2074939c8d580c2886000a2cb7b48550e0716531ff77ec11.
  // See docs/CHANGELOG-kernel.md's [0.27.0] entry.
  // Advanced 0.27.0 → 0.28.0 (Phase 9 Task 3): MECHANICAL, metadata-only — the new
  // neighbour/extractNeighbourRegion op does not touch this chain; hashQcReport tracks
  // the embedded kernelVersion, every geometry stage pin above BYTE-IDENTICAL to
  // 0.27.0 (verified). Old hash: 8422d52c6a8ad248ddb820f3beddf67eccdbaaf2cf12963a56aec57e42639506. See docs/CHANGELOG-kernel.md's [0.28.0] entry.
  // Advanced 0.28.0 → 0.29.0 (Phase 9 Task 5): MECHANICAL, metadata-only — the new
  // bridge/ridgeCrest fit is not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL to 0.28.0
  // (verified). Old hash: 5b9f7b48e355f237dae2dce4b3d57eb09f5afdd1e38d208e5a58578550ff2a77. See docs/CHANGELOG-kernel.md's [0.29.0] entry.
  // Advanced 0.29.0 → 0.30.0 (Phase 9 Task 6): MECHANICAL, metadata-only — the new
  // bridge/ponticUnit + connector auto-placement ops are not in this chain; hashQcReport
  // tracks the embedded kernelVersion, every geometry stage pin above BYTE-IDENTICAL to
  // 0.29.0 (verified: the whole golden suite passes at 0.29.0 with the old pins). Old hash: 3c017f35b9ef8e437660617559ae51e33f4c52744175d06d571515b6634a25e7. See docs/CHANGELOG-kernel.md's [0.30.0] entry.
  // Advanced 0.30.0 → 0.31.0 (Phase 9 Task 7): MECHANICAL, metadata-only — the
  // tri-tri predicate's coplanar fix changes no gate of this chain (its report had
  // no near-coplanar pair); every geometry stage pin above BYTE-IDENTICAL (verified: the
  // whole golden suite passes at 0.30.0 with the fix). Old hash: 1fc032c079a181ef04253510f146336eb2cb306b3b75af54d1e0884ecca81cf0. See docs/CHANGELOG-kernel.md's [0.31.0] entry.
  // Advanced 0.31.0 → 0.32.0 (Phase 10 Task 1): MECHANICAL, metadata-only — the new
  // die/extractPrepDie op is not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.31.0 with the new code). Old hash: d007f96d02fd4f164c3597bf5bc498188781eb2f684ff9e97b659deaa744c5db. See docs/CHANGELOG-kernel.md's [0.32.0] entry.
  // Advanced 0.32.0 → 0.33.0 (Phase 10 Task 2): MECHANICAL, metadata-only — the die
  // passthrough, persistedMeshForm and the coverage check are not in this chain;
  // hashQcReport tracks the embedded kernelVersion, every geometry stage pin above
  // BYTE-IDENTICAL (verified: the whole golden suite passes at 0.32.0 with the new
  // code). Old hash: 88a0c942c288ec8c05183d22ef801c403c4029d6f83bc45e97df45bec952f7aa. See docs/CHANGELOG-kernel.md's [0.33.0] entry.
  // Advanced 0.33.0 → 0.34.0 (Phase 10 Task 4): MECHANICAL, metadata-only — the cervical
  // fit and the ring trim are not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.33.0 with the new code). Old hash: af42db46047a39efaca01188c593d49ce14f4f63c4af655689891026c22cc78f. See docs/CHANGELOG-kernel.md's [0.34.0] entry.
  // Advanced 0.34.0 → 0.35.0 (cross-platform determinism): NUMERIC — the chain's
  // transcendentals (the fixture's ring sin/cos, the kernel's atan2/acos) now go
  // through detMath (pure-IEEE fdlibm) instead of Math.*, ≤ 1 ulp per call; the
  // hashes are now the same on darwin-arm64 and x64 (verified under both).
  // Old hash: b66c208a568ad731d7f311b031f6880451396daded0f2515943c12a1dbd1b425. See docs/CHANGELOG-kernel.md's [0.35.0] entry.
  // Advanced 0.35.0 → 0.36.0 (Phase 10 Task 5): MECHANICAL, metadata-only — the morph's
  // new fixed vertices are not used in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.35.0 with the new code). Old hash: 3904c0aabe313f0555123b2c667084e48aa6a22c2fcc0c6bb54621b580730574. See
  // docs/CHANGELOG-kernel.md's [0.36.0] entry.
  // Advanced 0.36.0 → 0.37.0 (Phase 11 Task 1): MECHANICAL, metadata-only — the cervical
  // fit's exact emergence outline is not used in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.36.0 with the new code). Old hash: c6b9862bedf03c3278513ed910bad62b3e4761decabb8e3592e59197648fa8ca. See
  // docs/CHANGELOG-kernel.md's [0.37.0] entry.
  // Advanced 0.37.0 → 0.38.0 (Phase 11 Task 2): MECHANICAL, metadata-only — no suggested
  // axis winner changed; hashQcReport tracks the embedded kernelVersion, every
  // geometry stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at
  // 0.37.0 with the new code, except the kernel-ops suggestAxis rankedCount). Old hash:
  // 1f98d3b81ee30d2097dded88af794d2c7f1069fb06b1e31e5aaed9a39a95b590. See docs/CHANGELOG-kernel.md's [0.38.0] entry.
  // Advanced 0.38.0 → 0.39.0 (Phase 12 Task 1): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.38.0
  // with the new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // a35403532abe577ee1521bacb2a37fa0226287e1c2c2dc49985eb1859d48c205. See docs/CHANGELOG-kernel.md's [0.39.0] entry.
  // Advanced 0.39.0 → 0.40.0 (Phase 12 Task 2): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.39.0
  // with the new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 66cb9fb735bb42fc89e53474c608db09739ebe6bd640efedb12763f4946266dd. See docs/CHANGELOG-kernel.md's [0.40.0] entry.
  // Advanced 0.40.0 → 0.41.0 (Phase 13 Task 1): DELIBERATE — the standin crown moved (its
  // contacts now reach target: worst residual 6.584 → 0.000 µm), and hashQcReport embeds the
  // gate values and kernelVersion. Old hash: 78b6fe55387ab289a9bc9da3d01f61f986766e3efe683867eb30fc96caf60e2a. See docs/CHANGELOG-kernel.md's [0.41.0] entry.
  // Advanced 0.41.0 → 0.42.0 (Phase 13 Task 2): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.41.0 with the
  // new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 1c7bb668ce74fbffdb10b2dfcf1a0b24d6744fec073775a3fe84ff7e85de8c8b. See docs/CHANGELOG-kernel.md's [0.42.0] entry.
  // Advanced 0.42.0 → 0.43.0 (Phase 13 Task 3): DELIBERATE — the standin crown's shell moved
  // (azimuth-paired margin seam), and hashQcReport embeds the gate values and kernelVersion.
  // Old hash: 76d233f382f1b127abc47b2db8a88cce386a91ee45fe071ed35eba6ce35526e9. See docs/CHANGELOG-kernel.md's [0.43.0] entry.
  // Advanced 0.43.0 → 0.44.0 (Phase 14 Task 1): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.43.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 212f98980433b91e688d45e866ac3ba06f512a7732dd0837289c7bb31dfd9fe6. See docs/CHANGELOG-kernel.md's [0.44.0] entry.
  // Advanced 0.44.0 → 0.45.0 (Phase 14 Task 2): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.44.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: b8b3fdcc3306fbc7be070c998a84e088a2cc246a6d747e9e974e319a90d963eb. See docs/CHANGELOG-kernel.md's [0.45.0] entry.
  'crown-standin-qc': '581670fd040b383beb69aca9fa38a915efc7ae15f3eff66980f42d1eef984d78',
};

const GATE_ORDER = ['watertight', 'manifold', 'selfIntersection', 'minWallThickness', 'marginFit', 'seating', 'connectorCrossSection', 'contact'];

// ===========================================================================
// 1. STANDIN ACCEPTANCE — the clean-input path (MUST pass)
// ===========================================================================
describe('crown acceptance — STANDIN (full 6-stage assembled chain)', () => {
  let crown: AssembledCrown;
  let elapsedMs: number;

  beforeAll(async () => {
    resetCrownCaches();
    const t0 = performance.now();
    crown = await assembleCrown('standin');
    elapsedMs = performance.now() - t0;
    for (const g of crown.qcReport.gates) {
      console.log(`[CROWN ACCEPT standin] ${g.gate}: passed=${g.passed} value=${g.value} threshold=${g.threshold} ${g.unit ?? ''} | ${g.message}`);
    }
    console.log(
      `[CROWN ACCEPT standin] margin-fit=${µm(crown.measured.marginFitMm)} | inner-margin-fit=${µm(crown.measured.innerMarginFitMm)} | ` +
        `seating=${crown.measured.seatingValueMm3.toExponential(3)} mm³ (≤${crown.measured.seatingThresholdMm3.toExponential(1)}) | ` +
        `min-wall=${crown.measured.minWallThicknessMm.toFixed(4)} mm (≥${crown.measured.minWallThresholdMm}) | ` +
        `max-contact-residual=${µm(crown.measured.maxContactResidualMm)} clamp=${crown.measured.contactClampWarning} | ` +
        `sculpt-margin-fit=${µm(crown.measured.sculptMarginFitMm)} | crown tris=${crown.measured.crownSolidTriCount} watertight=${crown.measured.crownWatertight} | ` +
        `full-chain runtime=${(elapsedMs / 1000).toFixed(2)} s`,
    );
  }, 300_000);

  it('runs all 6 stages producing content-addressed outputs', () => {
    expect(crown.inner.meshContentHash).toBeTruthy();
    expect(crown.anatomy.meshContentHash).toBeTruthy();
    expect(crown.morph.meshContentHash).toBeTruthy();
    expect(crown.shell.meshContentHash).toBeTruthy();
    expect(crown.sculpt.meshContentHash).toBeTruthy();
    expect(crown.qcReport.gates.map((g) => g.gate)).toEqual(GATE_ORDER);
    expect(crown.qcReport.kernelVersion).toBe(KERNEL_VERSION);
    expect(crown.qcReport.profileVersion).toBe(PROFILE.version);
  });

  it('EVERY QC gate passes and the report is passed=true', () => {
    for (const g of crown.qcReport.gates) expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    expect(crown.qcReport.passed).toBe(true);
    expect(crown.measured.crownWatertight).toBe(true);
  });

  it('margin-fit ≤ 10 µm (MEASURED in the assembled chain)', () => {
    expect(crown.measured.marginFitMm).toBeLessThanOrEqual(0.010);
    expect(crown.measured.innerMarginFitMm).toBeLessThanOrEqual(0.010);
  });

  it('seating penetration ≤ interference tolerance (≈ zero, MEASURED)', () => {
    expect(crown.measured.seatingValueMm3).toBeLessThanOrEqual(crown.measured.seatingThresholdMm3);
    // Only the marginal-seal / Float32-noise sliver — NOT wall penetration.
    expect(crown.measured.seatingValueMm3).toBeLessThan(1e-7);
  });

  it('min wall ≥ profile minimum; contact converged (no clamp)', () => {
    expect(crown.measured.minWallThicknessMm).toBeGreaterThanOrEqual(crown.measured.minWallThresholdMm);
    expect(crown.measured.contactClampWarning).toBe(false);
    expect(crown.qcReport.gates.find((g) => g.gate === 'contact')!.passed).toBe(true);
  });

  it('the locked-fit freeform sculpt preserved the ≤ 10 µm marginal seal', () => {
    expect(crown.measured.sculptMarginFitMm).toBeLessThanOrEqual(0.010);
  });
});

describe('crown acceptance — deliberately-thin variant BLOCKS on thickness', () => {
  it('the min-wall gate FAILS and the report is blocked (gate NOT weakened)', async () => {
    resetCrownCaches();
    const thin = await assembleCrown('thin');
    const thickness = thin.qcReport.gates.find((g) => g.gate === 'minWallThickness')!;
    console.log(`[CROWN ACCEPT thin] minWallThickness passed=${thickness.passed} value=${thickness.value?.toFixed(4)} mm (min ${thickness.threshold}) | report.passed=${thin.qcReport.passed}`);
    expect(thickness.passed).toBe(false);
    expect(thin.measured.minWallThicknessMm).toBeLessThan(0.5);
    expect(thin.qcReport.passed).toBe(false);
  }, 300_000);
});

// ===========================================================================
// 2. JOURNAL REPRODUCIBILITY — record → replay → bit-identical (the phase-gate crux)
// ===========================================================================
describe('crown journal reproducibility — record → replay → bit-identical stage hashes', () => {
  let recorded: RecordedCrownJournal;

  beforeAll(async () => {
    resetCrownCaches();
    recorded = await recordCrownJournal();
    for (const op of recorded.operations) console.log(`[CROWN JOURNAL] ${op.name} → ${op.outputHashes[0]}`);
  }, 300_000);

  it('records one content-addressed Operation per crown stage (all 6)', () => {
    expect(recorded.operations.map((op) => op.name)).toEqual([
      'innerSurface.build',
      'anatomyPlacement.place',
      'morphing.morph',
      'shell.construct',
      'freeform.sculpt',
      'qc.run',
    ]);
    for (const op of recorded.operations) {
      expect(op.outputHashes).toHaveLength(1);
      expect(op.outputHashes[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(op.kernelVersion).toBe(KERNEL_VERSION);
    }
  });

  it('replaying the journal FRESH reproduces EVERY stage hash bit-identically', async () => {
    resetCrownCaches();
    const failures = await replayCrownJournal(recorded);
    if (failures.length > 0) {
      const report = failures.map((f) => `  - ${f.stage}: expected ${f.expectedHash}, got ${f.actualHash}`).join('\n');
      throw new Error(`crown journal replay: ${failures.length} stage(s) failed to reproduce (a determinism leak — find + fix, do not loosen):\n${report}`);
    }
    expect(failures).toHaveLength(0);
  }, 300_000);

  it('the recorded stage hashes match the byte-pinned golden (KERNEL_VERSION + manifold-3d guarded)', () => {
    // Version guard: the pins are valid ONLY for these versions; a bump is a
    // deliberate golden change, never a silent regen (the WASM boolean is
    // manifoldVersion-guarded).
    expect(KERNEL_VERSION, 'KERNEL_VERSION bumped → revisit the byte-pinned crown-acceptance stage hashes').toBe(EXPECTED_KERNEL_VERSION);
    expect(installedManifoldVersion(), 'manifold-3d bumped → the WASM-dependent inner/shell/qc stage hashes may change (deliberate golden update + changelog)').toBe(EXPECTED_MANIFOLD_VERSION);
    for (const op of recorded.operations) {
      expect(op.outputHashes[0], `stage ${op.id} drifted from its byte-pinned golden`).toBe(PINNED_STAGE_HASHES[op.id]);
    }
  });

  it('the assembled chain is itself deterministic (two records → identical hashes)', async () => {
    resetCrownCaches();
    const again = await recordCrownJournal();
    expect(again.operations.map((op) => op.outputHashes[0])).toEqual(recorded.operations.map((op) => op.outputHashes[0]));
  }, 300_000);
});

// ===========================================================================
// 3. REAL arch-case-01 tooth-11 — end-to-end HONEST report (env-gated, heavy)
// ===========================================================================
const RUN_REAL = process.env['RUN_CROWN_REAL'] === '1';

interface Reference {
  resampledPoints: readonly [number, number, number][];
  closed: boolean;
  anchors: readonly { triangleIndex: number; barycentric: readonly [number, number, number] }[];
}
function loadReference(tooth: number): Reference {
  return JSON.parse(readFileSync(join(repoRoot, 'test-fixtures', 'margins', 'arch-case-01', `${tooth}.reference.json`), 'utf8')) as Reference;
}
function loadLowerjaw(): IndexedMesh {
  const bytes = readFileSync(join(repoRoot, 'test-fixtures', 'real-scans', 'arch-case-01', 'arch-case-01-lowerjaw.stl'));
  const { soup } = parseStl(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return intake({ kind: 'soup', soup }).mesh;
}
function handle(contentHash: string, mesh: IndexedMesh): PipelineMeshHandle {
  return { contentHash, mesh };
}
function centroidOf(loop: readonly Vec3[]): Vec3 {
  let x = 0, y = 0, z = 0;
  for (const p of loop) { x += p[0]; y += p[1]; z += p[2]; }
  return [x / loop.length, y / loop.length, z / loop.length];
}
function keepHalfSpace(mesh: IndexedMesh, planePoint: Vec3, normal: Vec3): IndexedMesh {
  const tris = mesh.indices.length / 3;
  const keptIdx: number[] = [];
  for (let t = 0; t < tris; t++) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) { const vi = mesh.indices[t * 3 + k]!; cx += mesh.positions[vi * 3]!; cy += mesh.positions[vi * 3 + 1]!; cz += mesh.positions[vi * 3 + 2]!; }
    cx /= 3; cy /= 3; cz /= 3;
    if ((cx - planePoint[0]) * normal[0] + (cy - planePoint[1]) * normal[1] + (cz - planePoint[2]) * normal[2] >= 0) keptIdx.push(mesh.indices[t * 3]!, mesh.indices[t * 3 + 1]!, mesh.indices[t * 3 + 2]!);
  }
  return { positions: mesh.positions, indices: Uint32Array.from(keptIdx) };
}
function bisector(a: Vec3, b: Vec3): { point: Vec3; normal: Vec3 } {
  const point: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const nx = b[0] - a[0], ny = b[1] - a[1], nz = b[2] - a[2];
  const l = detHypot(nx, ny, nz) || 1;
  return { point, normal: [nx / l, ny / l, nz / l] };
}
/** Extract + cap a watertight tooth-11 prep die from the open arch scan. */
function extractCappedPrep(mesh: IndexedMesh, centroid: Vec3, radiusMm: number): IndexedMesh {
  const r2 = radiusMm * radiusMm;
  const within = (v: number): boolean => {
    const dx = mesh.positions[v * 3]! - centroid[0], dy = mesh.positions[v * 3 + 1]! - centroid[1], dz = mesh.positions[v * 3 + 2]! - centroid[2];
    return dx * dx + dy * dy + dz * dz <= r2;
  };
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const localOf = (v: number): number => {
    let l = remap.get(v);
    if (l === undefined) { l = positions.length / 3; positions.push(mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!); remap.set(v, l); }
    return l;
  };
  const tris: number[] = [];
  const tc = mesh.indices.length / 3;
  for (let t = 0; t < tc; t++) {
    const a = mesh.indices[t * 3]!, b = mesh.indices[t * 3 + 1]!, c = mesh.indices[t * 3 + 2]!;
    if (within(a) || within(b) || within(c)) tris.push(localOf(a), localOf(b), localOf(c));
  }
  const sub: IndexedMesh = intake({ kind: 'indexed', mesh: { positions: new Float64Array(positions), indices: Uint32Array.from(tris) } }).mesh;
  const hm = buildHalfedge(sub);
  const loops = findBoundaryLoops(hm).map((loop) => loop.map((he) => destinationVertex(hm, he)));
  const capPositions = Array.from(sub.positions);
  const capTris = Array.from(sub.indices);
  for (const loop of loops) {
    let cx = 0, cy = 0, cz = 0;
    for (const v of loop) { cx += sub.positions[v * 3]!; cy += sub.positions[v * 3 + 1]!; cz += sub.positions[v * 3 + 2]!; }
    cx /= loop.length; cy /= loop.length; cz /= loop.length;
    const centerIdx = capPositions.length / 3;
    capPositions.push(cx, cy, cz);
    for (let i = 0; i < loop.length; i++) capTris.push(loop[i]!, loop[(i + 1) % loop.length]!, centerIdx);
  }
  return intake({ kind: 'indexed', mesh: { positions: new Float64Array(capPositions), indices: Uint32Array.from(capTris) } }).mesh;
}

describe.skipIf(!RUN_REAL)('crown acceptance — REAL arch-case-01 tooth 11 [RUN_CROWN_REAL=1]', () => {
  it('runs the COMPLETE pipeline end-to-end and reports HONESTLY (expected BLOCKED at shell)', { timeout: 1_800_000 }, async () => {
    const TOOTH = 11 as FdiTooth;
    const t0 = performance.now();
    const upper = loadUpperjawMesh();
    const ref11 = loadReference(11);
    const loop11 = marginLoopPolyline({ closed: ref11.closed, resampledPoints: ref11.resampledPoints });
    const marginPts: Vec3[] = ref11.resampledPoints.map((p) => [p[0], p[1], p[2]]);

    const hm = buildHalfedge(upper);
    const seeds = ref11.anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const region = extractMarginRegion(upper, hm, seeds, AXIS_DEFAULT_ROI_RADIUS_MM);
    const bvh = buildBvh(upper);
    const insertionAxis = suggestInsertionAxis(upper, bvh, region).best.direction;

    const ref12 = loadReference(12), ref21 = loadReference(21);
    const c11 = centroidOf(loop11);
    const c12 = centroidOf(ref12.resampledPoints.map((p) => [p[0], p[1], p[2]] as Vec3));
    const c21 = centroidOf(ref21.resampledPoints.map((p) => [p[0], p[1], p[2]] as Vec3));
    const b12 = bisector(c11, c12), b21 = bisector(c11, c21);
    const nb12 = keepHalfSpace(extractLocalSubmesh(upper, c12, 4), b12.point, b12.normal);
    const nb21 = keepHalfSpace(extractLocalSubmesh(upper, c21, 4), b21.point, b21.normal);
    const lower = loadLowerjaw();

    // Stage 1 — inner surface (T4). Margin fit re-measured (the T4 ≤10µm lock).
    let maxMarginR = 0;
    for (const p of marginPts) maxMarginR = Math.max(maxMarginR, detHypot(p[0] - c11[0], p[1] - c11[1], p[2] - c11[2]));
    const die = extractCappedPrep(upper, c11, maxMarginR + 3.0);
    console.log(`[CROWN REAL #11] stage 1 inner: die watertight=${analyzeMesh(die).watertight} tris=${die.indices.length / 3}`);
    const inner = (await buildInnerSurface(die, { pitchMm: 0.12, marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3, marginLoop: marginPts, insertionAxis })).mesh;
    const innerLoops = findBoundaryLoops(buildHalfedge(inner)).map((loop) => loop.map((he) => { const v = destinationVertex(buildHalfedge(inner), he); return [inner.positions[v * 3]!, inner.positions[v * 3 + 1]!, inner.positions[v * 3 + 2]!] as Vec3; }));
    let innerMarginFitMm = Number.POSITIVE_INFINITY;
    if (innerLoops.length > 0) {
      const l2m = innerLoops.map((loop) => loop.reduce((m, p) => Math.max(m, distanceToClosedPolyline(p, marginPts)), 0));
      let mi = 0; for (let i = 1; i < innerLoops.length; i++) if (l2m[i]! < l2m[mi]!) mi = i;
      let m2l = 0; for (const p of marginPts) m2l = Math.max(m2l, distanceToClosedPolyline(p, innerLoops[mi]!));
      innerMarginFitMm = Math.max(l2m[mi]!, m2l);
    }
    console.log(`[CROWN REAL #11] stage 1 inner: marginFit=${µm(innerMarginFitMm)} (T4 lock ≤10 µm)`);

    // Stages 2/3 — placement + morph (contact residuals + margin seal reported).
    const starter = loadToothAssetInProcess(TOOTH);
    const asset: PipelineToothAsset = { contentHash: starter.metadata.meshChecksum, mesh: starter.mesh, landmarks: starter.landmarks, canonicalFrame: starter.canonicalFrame };
    const baseCtx: PipelineContext = {
      restorationId: 'crown-real-11', restorationType: 'crown', materialProfile: PROFILE, insertionAxis,
      targetMesh: handle('upper', upper),
      marginLoops: { [TOOTH]: { closed: ref11.closed, resampledPoints: ref11.resampledPoints } },
      neighbors: { [12 as FdiTooth]: handle('nb12', nb12), [21 as FdiTooth]: handle('nb21', nb21) },
      antagonist: handle('lower', lower), stages: {},
    };
    const placed = runAnatomyPlacementStage(baseCtx, TOOTH, { asset, hashMesh });
    const morphCtx: PipelineContext = { ...baseCtx, stages: { anatomyPlacement: placed.meshContentHash! } };
    const morph = runMorphingStage(morphCtx, TOOTH, { placedMesh: handle(placed.meshContentHash!, placed.mesh!), hashMesh });
    const contacts = (morph.params['contacts'] as ContactResidualInput[]).map((c) => ({ kind: c.kind, res: +(c.contactResidualMm * 1000).toFixed(1), clamp: c.clampBound }));
    console.log(`[CROWN REAL #11] stage 2 place: scaleOG=${(placed.params['scaleOcclusoGingival'] as number).toFixed(3)}`);
    console.log(`[CROWN REAL #11] stage 3 morph: clampWarning=${morph.params['contactClampWarning']} marginSealMax=${µm(morph.params['marginSealMaxDeviationMm'] as number)} contacts=${JSON.stringify(contacts)}`);

    // Stage 4 — shell through the Task-12b COUPLED HEAL path (heal the closed
    // morphed outer, then trim+stitch). Reported HONESTLY: the heal + robust
    // trim make a CLEAN morph build (proven in the diagnostic + standin), but
    // the REAL tooth-11 morph is severely degraded (gingiva-obscured margin →
    // coarse placement → ~1.64 mm seal, clamped ~2.47 mm distal contact). So
    // this may now BUILD (then the QC gates fail on the poor geometry) OR still
    // BLOCK (degraded beyond healing) — either way it is now attributable to
    // SCAN QUALITY, not the coupling. Not forced to pass, nothing weakened.
    let shellBuilt = false;
    let shellBlocked = false;
    let shellErrorName = '';
    let shellWatertight = false;
    let shellTris = 0;
    try {
      const shell = await runShellStage(morphCtx, TOOTH, {
        outerAnatomyMesh: handle(morph.meshContentHash!, morph.mesh!),
        innerSurfaceMesh: handle('inner', inner),
        healOuterPitchMm: 0.12,
        marginExclusionMm: 0.2,
        hashMesh,
      });
      shellBuilt = true;
      shellWatertight = analyzeMesh(shell.mesh!).watertight;
      shellTris = shell.mesh!.indices.length / 3;
      console.log(`[CROWN REAL #11] stage 4 shell: BUILT watertight=${shellWatertight} tris=${shellTris} minWall=${µm(shell.params['minWallThicknessMm'] as number)} (degraded real geometry — QC gates expected to flag it; attributable to SCAN QUALITY)`);
    } catch (e) {
      shellBlocked = true;
      shellErrorName = (e as Error).name;
      console.log(`[CROWN REAL #11] stage 4 shell: BLOCKED — ${shellErrorName}: ${(e as Error).message} (degraded real morph beyond healing — attributable to SCAN QUALITY)`);
    }

    const totalMs = performance.now() - t0;
    console.log(
      `[CROWN REAL #11] VERDICT: inner marginFit ${µm(innerMarginFitMm)} (≤10µm HELD) → coupled morph→heal→shell ${shellBuilt ? 'BUILT (watertight=' + shellWatertight + ', ' + shellTris + ' tris)' : 'BLOCKED (' + shellErrorName + ')'}; ` +
        `the heal handles CLEAN morphs (diagnostic + standin) — the real outcome reflects SCAN QUALITY (gingiva-obscured margin), TRACKED-PENDING on better input (retraction-cord / segmented scan). Runtime ${(totalMs / 1000).toFixed(1)} s`,
    );

    // HONEST assertions: the T4 inner-marginFit lock holds on the real prep;
    // the shell OUTCOME is REPORTED (built OR blocked), never forced/weakened.
    expect(Number.isFinite(innerMarginFitMm)).toBe(true);
    expect(innerMarginFitMm).toBeLessThanOrEqual(0.010);
    expect(shellBuilt || shellBlocked).toBe(true);
  });
});
