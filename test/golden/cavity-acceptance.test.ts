// test/golden/cavity-acceptance.test.ts
//
// Phase 5 Task 10 — THE PHASE GATE: the complete-pipeline inlay AND onlay
// acceptance harness + full journal reproducibility. Assembles the fixed-order
// cavity stages (onlay: cuspCoverage → inner → patch → contact → shell → qc;
// inlay: the same without cuspCoverage) into one recorded journal and proves
// record → replay → BIT-IDENTICAL stage hashes (CLAUDE.md invariants 2/3 — the
// hardest determinism bar: SDF/MC offset + Hermite patch + per-box Newton + weld
// + WASM gates all deterministic through the whole chain). GENUINELY COUPLED
// (the P4-T12b lesson): the patch that is contact-adapted is the patch that is
// shelled; the extended outline the cuspCoverage stage selects IS the outline the
// fit/patch/shell are all built on. See scripts/cavity-journal-lib.ts.
//
// ## The honest acceptance framing (the T7/T9 carry-flag — LOUD)
//
//   - The INLAY meets PLAN §3 "seating clean": 0 mm³, empty intersection.
//   - The ONLAY's report.passed=true RESTS ON THE ACKNOWLEDGED seating (~0.06 mm³
//     bounded + localized T7 junction artifact — the seating gate is passed=false
//     + acknowledged=true, threshold NEVER weakened). This suite asserts EXACTLY
//     that state and the bounded+localized guards ride along (the T7 fix reused).
//
// ## Parts
//
//   1. INLAY ACCEPTANCE (always runs) — the full assembled chain; every gate
//      passes; margin fit ≤10 µm; seam < 5°; seating clean 0 mm³; shallow-cavity
//      variant → thickness BLOCKS. Every number MEASURED + REPORTED.
//   2. ONLAY ACCEPTANCE (always runs) — the full assembled chain; every gate
//      passes OR is acknowledged; the acknowledged seating asserted EXACTLY
//      (passed=false + acknowledged=true + report.passed=true + bounded+localized);
//      region-scoped cuspCoverage with onlay minimums; thin-coverage → BLOCKS.
//   3. JOURNAL REPRODUCIBILITY (always runs) — record → replay → bit-identical
//      stage hashes for BOTH chains; byte-pinned (KERNEL_VERSION + manifold-3d
//      guarded); two-record determinism.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { KERNEL_VERSION } from '@dqcad/kernel';
import {
  assembleCavity,
  analyzeSeatingInterference,
  recordCavityJournal,
  replayCavityJournal,
  resetCavityCaches,
  stageId,
  ACK_MAX_INTERFERENCE_MM3,
  JUNCTION_BAND,
  JUNCTION_BAND_MIN_FRACTION,
  type AssembledCavity,
  type RecordedCavityJournal,
} from '../../scripts/cavity-journal-lib.ts';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';

const µm = (mm: number): string => `${(mm * 1000).toFixed(3)} µm`;

// ---------------------------------------------------------------------------
// Version guard — the byte-pinned stage hashes below are valid ONLY for this
// kernel + this manifold-3d WASM version. A bump to either is a DELIBERATE
// golden change (bump + changelog), never a silent regen (the WASM boolean is
// manifoldVersion-guarded, the crown-acceptance precedent).
// ---------------------------------------------------------------------------
const EXPECTED_KERNEL_VERSION = '0.48.0';
const EXPECTED_MANIFOLD_VERSION = '3.5.1';
function installedManifoldVersion(): string {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'node_modules', 'manifold-3d', 'package.json'), 'utf8')) as { version: string };
  return pkg.version;
}

// The byte-pinned stage-output hashes of the assembled inlay + onlay chains.
// Change ONLY with a deliberate kernel/manifold version bump + changelog entry
// (CLAUDE.md testing expectations). NEW at Phase 5 Task 10 (the assembled cavity
// chain has no prior pin). The qc pins embed the QcReport JSON (kernelVersion +
// every gate message/value) — they move mechanically on a version-string bump,
// same as the crown-standin-qc pin.
const PINNED_STAGE_HASHES: Readonly<Record<string, string>> = {
  // --- inlay chain ---
  'cavity-inlay-innerSurface': '711d676286fc4036e9033c826967b9fa692d2b3a59191757f3b97257eb1f0988',
  'cavity-inlay-occlusalPatch': '33b0f565b104599879d3092f7de416f0d991375d9d74d318a6f60efaf9f3bd52',
  'cavity-inlay-proximalContact': '09ee8088b75c0ecc918c412d9a197aa156ddebec6d842fe3ac567b05328db401',
  'cavity-inlay-shell': '1d81e21d9892acd607015724e5ed0476a614408a1fb032cd0473a9901af91861',
  // Advanced 0.21.0 → 0.22.0 (Phase 6 Task 2): MECHANICAL, metadata-only churn —
  // the QcReport embeds kernelVersion, so hashQcReport tracks the version bump
  // while every geometry pin above is BYTE-IDENTICAL to 0.21.0 (verified). The
  // bridge op does not touch the cavity chain. See CHANGELOG-kernel.md [0.22.0].
  // Advanced 0.24.0 → 0.25.0 (Phase 6 Task 5): MECHANICAL, metadata-only (the new
  // bridge/frameworkCutback op does not touch the cavity chain; kernelVersion in the
  // QcReport, geometry byte-identical to 0.24.0). See CHANGELOG-kernel.md [0.25.0].
  // Advanced 0.25.0 → 0.26.0 (Phase 6 Task 6): MECHANICAL, metadata-only (the new
  // bridge/bridgeAssembly union op does not touch the cavity chain; kernelVersion in
  // the QcReport, geometry byte-identical to 0.25.0). See CHANGELOG-kernel.md [0.26.0].
  //
  // Advanced (code-review-fixes): DELIBERATE, MESSAGE-ONLY — NO KERNEL_VERSION bump
  // (the change is a cad-pipeline gate-message hardening, not kernel numeric output;
  // test-fixtures/golden/kernel-ops.json is untouched, KERNEL_VERSION stays 0.26.0).
  // `hashQcReport` = sha256(JSON.stringify(report)) embeds every gate MESSAGE. The
  // cavity `minWallThickness` gate now appends the UNGATED-THIN-FLOOR disclosure
  // (cad-pipeline review MEDIUM): a wide cavosurface exclusion band (1.3 mm inlay /
  // 1.8 mm onlay) excludes a sub-minimum feather, which is now surfaced un-missably
  // ("WARNING: the excluded band contains a wall as thin as … NOT gated here …"). The
  // five geometry pins above are BYTE-IDENTICAL (verified this run — proof it is a
  // message-only diff, no numeric drift); every gate's passed/value/threshold is
  // unchanged. Same in-test pin-advance discipline as the crown-standin-qc Task-8
  // message hardening. See the fix-cadpipeline report.
  // Advanced 0.26.0 → 0.27.0 (Feature #4): DELIBERATE, message+version — the
  // selfIntersection gate is now a TRUE geometric tri-tri determination (was a
  // manifold-topology proxy), changing its message; the QcReport also embeds the
  // bumped kernelVersion. The inlay stays PASS (the scan finds 0 self-intersecting
  // face pairs across 43666 triangles — NOT a passed:true→false flip); every
  // geometry pin above BYTE-IDENTICAL (verified). Old hash:
  // b800cfd29b54859f04b09c3c2aa0623eceb9bcc818e119659da8443d589afa51. See
  // CHANGELOG-kernel.md [0.27.0].
  // Advanced 0.27.0 → 0.28.0 (Phase 9 Task 3): MECHANICAL, metadata-only — the new
  // neighbour/extractNeighbourRegion op does not touch this chain; hashQcReport tracks
  // the embedded kernelVersion, every geometry stage pin above BYTE-IDENTICAL to
  // 0.27.0 (verified). Old hash: 657cbed85e2d9b5ba747cba82e1722f1b7f0abdc71acea16f9663be4712ffcd3. See docs/CHANGELOG-kernel.md's [0.28.0] entry.
  // Advanced 0.28.0 → 0.29.0 (Phase 9 Task 5): MECHANICAL, metadata-only — the new
  // bridge/ridgeCrest fit is not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL to 0.28.0
  // (verified). Old hash: abc04f02921c63a5084d35fc375352adde188b3aa326d90983b078a28bfe2136. See docs/CHANGELOG-kernel.md's [0.29.0] entry.
  // Advanced 0.29.0 → 0.30.0 (Phase 9 Task 6): MECHANICAL, metadata-only — the new
  // bridge/ponticUnit + connector auto-placement ops are not in this chain; hashQcReport
  // tracks the embedded kernelVersion, every geometry stage pin above BYTE-IDENTICAL to
  // 0.29.0 (verified: the whole golden suite passes at 0.29.0 with the old pins). Old hash: a5dd84d1d6e91e0aefba354634d304d6b0db747505f7b3d46ecdf0d063b277f6. See docs/CHANGELOG-kernel.md's [0.30.0] entry.
  // Advanced 0.30.0 → 0.31.0 (Phase 9 Task 7): MECHANICAL, metadata-only — the
  // tri-tri predicate's coplanar fix changes no gate of this chain (its report had
  // no near-coplanar pair); every geometry stage pin above BYTE-IDENTICAL (verified: the
  // whole golden suite passes at 0.30.0 with the fix). Old hash: 8f530c2ba3fc261a73c075dc07f1b20fed05622d304dbe11532612d7ff587f63. See docs/CHANGELOG-kernel.md's [0.31.0] entry.
  // Advanced 0.31.0 → 0.32.0 (Phase 10 Task 1): MECHANICAL, metadata-only — the new
  // die/extractPrepDie op is not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.31.0 with the new code). Old hash: abe67856ad3d823ba75db92a52124cb804cc0008e0cef3da69461364de8e765d. See docs/CHANGELOG-kernel.md's [0.32.0] entry.
  // Advanced 0.32.0 → 0.33.0 (Phase 10 Task 2): MECHANICAL, metadata-only — the die
  // passthrough, persistedMeshForm and the coverage check are not in this chain;
  // hashQcReport tracks the embedded kernelVersion, every geometry stage pin above
  // BYTE-IDENTICAL (verified: the whole golden suite passes at 0.32.0 with the new
  // code). Old hash: c5c6d0bf6aceb68a676a1b7bfbe22f9166b4430ae22a738c81a2a9b1b43d9ff7. See docs/CHANGELOG-kernel.md's [0.33.0] entry.
  // Advanced 0.33.0 → 0.34.0 (Phase 10 Task 4): MECHANICAL, metadata-only — the cervical
  // fit and the ring trim are not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.33.0 with the new code). Old hash: 7fa0a288be393d80419af11f0234c0d841badbe8614a1d2ec5eab4ed1ce0157c. See docs/CHANGELOG-kernel.md's [0.34.0] entry.
  // Advanced 0.34.0 → 0.35.0 (cross-platform determinism): MECHANICAL, metadata-only —
  // this chain computes no transcendental; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.34.0 with the new code). Old hash: 27594da7f0180d795ed5657b9bf512f4d1b8ca07ec944bb1bff4d1652b6197ea. See
  // docs/CHANGELOG-kernel.md's [0.35.0] entry.
  // Advanced 0.35.0 → 0.36.0 (Phase 10 Task 5): MECHANICAL, metadata-only — the morph's
  // new fixed vertices are not used in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.35.0 with the new code). Old hash: af002160167e7a76e318e17f9670eb8bba7cf6d9ebe8efd33f691fb804233c48. See
  // docs/CHANGELOG-kernel.md's [0.36.0] entry.
  // Advanced 0.36.0 → 0.37.0 (Phase 11 Task 1): MECHANICAL, metadata-only — the cervical
  // fit's exact emergence outline is not used in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.36.0 with the new code). Old hash: 503c245d84970f490359ea253a181816f10d759d9a0c86555a1d6bdf9dfc88f3. See
  // docs/CHANGELOG-kernel.md's [0.37.0] entry.
  // Advanced 0.37.0 → 0.38.0 (Phase 11 Task 2): MECHANICAL, metadata-only — no suggested
  // axis winner changed; hashQcReport tracks the embedded kernelVersion, every
  // geometry stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at
  // 0.37.0 with the new code, except the kernel-ops suggestAxis rankedCount). Old hash:
  // 02f589b0caebe435f1978ecaf3aaf236caef50467a6bb12fd67042b91258e256. See docs/CHANGELOG-kernel.md's [0.38.0] entry.
  // Advanced 0.38.0 → 0.39.0 (Phase 12 Task 1): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.38.0
  // with the new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 9c4a5585dd391bd456bb04df17c96cf37aff374e45de953c4c755305784ba5ff. See docs/CHANGELOG-kernel.md's [0.39.0] entry.
  // Advanced 0.39.0 → 0.40.0 (Phase 12 Task 2): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.39.0
  // with the new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 7910a2be9de4c1633ef7ff696ef0c16df56782411970ed3195d1680f52e4d80e. See docs/CHANGELOG-kernel.md's [0.40.0] entry.
  // Advanced 0.40.0 → 0.41.0 (Phase 13 Task 1): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.40.0 with the
  // new code, except the P4 standin crown chain); hashQcReport tracks the embedded kernelVersion.
  // Old hash: 3177859f107ff657448d645662b1a5ba4399947b10f288563b877e7f9f70f957. See docs/CHANGELOG-kernel.md's [0.41.0] entry.
  // Advanced 0.41.0 → 0.42.0 (Phase 13 Task 2): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.41.0 with the
  // new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 645b05129c9429564ef7e41b63f0fb47b0cf29f18baf9dd71499a56de66975af. See docs/CHANGELOG-kernel.md's [0.42.0] entry.
  // Advanced 0.42.0 → 0.43.0 (Phase 13 Task 3): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.42.0 with the
  // new code, except the crown and real-bridge shells); hashQcReport tracks the embedded
  // kernelVersion. Old hash: f24c32044ea95fdbe9dc5a408b8c874fcb0ffd46c03bfa4bbb7aac74dc21930c. See docs/CHANGELOG-kernel.md's [0.43.0] entry.
  // Advanced 0.43.0 → 0.44.0 (Phase 14 Task 1): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.43.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 2bd50b4af292404849314219831f8f7fcd13b299f57e5b67e10a6beb9d3fdfc0. See docs/CHANGELOG-kernel.md's [0.44.0] entry.
  // Advanced 0.44.0 → 0.45.0 (Phase 14 Task 2): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.44.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 8ea1beb9848820c0206ee4a63ad5c25c535a768762558a508b6361be85719258. See docs/CHANGELOG-kernel.md's [0.45.0] entry.
  // Advanced 0.45.0 → 0.46.0 (Phase 15 Task 3): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.45.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: a58565d486e3443f5d2470ab9dafa6fb82652e0d9b3feb3dcb1d6d0e0e2c2e1b. See docs/CHANGELOG-kernel.md's [0.46.0] entry.
  // Advanced 0.46.0 → 0.47.0 (Phase 15 Task 10): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.46.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 528a464ef777a1ca260700679468cf7113451689ff996e1b1df138c87a137db3. See docs/CHANGELOG-kernel.md's [0.47.0] entry.
  // Advanced 0.47.0 → 0.48.0 (Phase 15 final review, C1): MECHANICAL, metadata-only — verified:
  // the new code gives the old hash at version 0.47.0. Old hash:
  // 4427dfdfff0bc51416885c3becce44b0788e1935fbf1c1054264c70e9b705be5. See docs/CHANGELOG-kernel.md's [0.48.0] entry.
  'cavity-inlay-qc': 'c7ec87f2a55ee9428ad12f9f283b19eecb2954ab40cccae00cf823b99874489a',
  // --- onlay chain (incl. cuspCoverage.select) ---
  // NOTE: the cuspCoverage pin is BIT-IDENTICAL to the kernel op's committed
  // extended-outline golden (cuspCoverage.test.ts's sha at 0.21.0) — a strong
  // cross-check that the harness selects exactly the same extended outline.
  'cavity-onlay-cuspCoverage': 'c0f4ad5e37be55ac948c80fc9b30fe9f4ce81da7e81ec73653565f294de81734',
  'cavity-onlay-innerSurface': '2f538423f5c5cd428861965a68038b2847d5de5db22645b8563ccb9dd138c8c3',
  'cavity-onlay-occlusalPatch': '579ee8361396e0cfcd72ba9d194278c1d353dbb6f9c59a3cb5a38302e30fb62c',
  'cavity-onlay-proximalContact': '4b0151794b4c4387b734820436a709adb43d7cdade36d407e20bea111c7d5fdf',
  'cavity-onlay-shell': 'cd9bc9e37841493a502ae367dc62fcc1a9b3a8e72d5471f6116e12c0c65595ce',
  // Advanced 0.21.0 → 0.22.0 (Phase 6 Task 2): MECHANICAL, metadata-only (as
  // cavity-inlay-qc above — kernelVersion in the QcReport; geometry byte-identical).
  // Advanced 0.24.0 → 0.25.0 (Phase 6 Task 5): MECHANICAL, metadata-only (as
  // cavity-inlay-qc above). See CHANGELOG-kernel.md [0.25.0].
  // Advanced 0.25.0 → 0.26.0 (Phase 6 Task 6): MECHANICAL, metadata-only (as
  // cavity-inlay-qc above). See CHANGELOG-kernel.md [0.26.0].
  // Advanced (code-review-fixes): DELIBERATE, MESSAGE-ONLY — the ungated-thin-floor
  // disclosure on the cavity minWallThickness gate (as cavity-inlay-qc above; NO
  // KERNEL_VERSION bump, geometry byte-identical this run). See the fix report.
  // Advanced 0.26.0 → 0.27.0 (Feature #4): DELIBERATE, message+version (as
  // cavity-inlay-qc above — the geometric selfIntersection gate's new message +
  // bumped kernelVersion). The onlay stays PASS (the scan finds 0 self-intersecting
  // face pairs across 74854 triangles — NOT a flip); geometry byte-identical. Old
  // hash: 85f0c2b310c77bf15f7e2dd7153054c01328bc7cb7e131b12f43903366c8f9ec. See
  // CHANGELOG-kernel.md [0.27.0].
  // Advanced 0.27.0 → 0.28.0 (Phase 9 Task 3): MECHANICAL, metadata-only — the new
  // neighbour/extractNeighbourRegion op does not touch this chain; hashQcReport tracks
  // the embedded kernelVersion, every geometry stage pin above BYTE-IDENTICAL to
  // 0.27.0 (verified). Old hash: 9e1246238c81f0c416601bea80e09906786987eb8c60e4c61079aedb354fc07b. See docs/CHANGELOG-kernel.md's [0.28.0] entry.
  // Advanced 0.28.0 → 0.29.0 (Phase 9 Task 5): MECHANICAL, metadata-only — the new
  // bridge/ridgeCrest fit is not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL to 0.28.0
  // (verified). Old hash: a7d7d24e7130a049421f426201122c6f7563b2b54e15d154b2dbfb775d5f021b. See docs/CHANGELOG-kernel.md's [0.29.0] entry.
  // Advanced 0.29.0 → 0.30.0 (Phase 9 Task 6): MECHANICAL, metadata-only — the new
  // bridge/ponticUnit + connector auto-placement ops are not in this chain; hashQcReport
  // tracks the embedded kernelVersion, every geometry stage pin above BYTE-IDENTICAL to
  // 0.29.0 (verified: the whole golden suite passes at 0.29.0 with the old pins). Old hash: a76aa2b1692ea1fa39e31694cf1a3b6914d12cb815eb9769e38fd5d8c15d147b. See docs/CHANGELOG-kernel.md's [0.30.0] entry.
  // Advanced 0.30.0 → 0.31.0 (Phase 9 Task 7): MECHANICAL, metadata-only — the
  // tri-tri predicate's coplanar fix changes no gate of this chain (its report had
  // no near-coplanar pair); every geometry stage pin above BYTE-IDENTICAL (verified: the
  // whole golden suite passes at 0.30.0 with the fix). Old hash: 465956be838e4f978653a6d1fb803dbcee6b951eab2a8fe5c16aac046cfd208c. See docs/CHANGELOG-kernel.md's [0.31.0] entry.
  // Advanced 0.31.0 → 0.32.0 (Phase 10 Task 1): MECHANICAL, metadata-only — the new
  // die/extractPrepDie op is not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.31.0 with the new code). Old hash: 70f07176bac686b00efcc1ac2f56af3d47bcbfce971084c379bf5a13008fc36a. See docs/CHANGELOG-kernel.md's [0.32.0] entry.
  // Advanced 0.32.0 → 0.33.0 (Phase 10 Task 2): MECHANICAL, metadata-only — the die
  // passthrough, persistedMeshForm and the coverage check are not in this chain;
  // hashQcReport tracks the embedded kernelVersion, every geometry stage pin above
  // BYTE-IDENTICAL (verified: the whole golden suite passes at 0.32.0 with the new
  // code). Old hash: 6dce4f1fbb72188fa6cd762cf344febabc89600260e8b90bfaf2716f3eaed1af. See docs/CHANGELOG-kernel.md's [0.33.0] entry.
  // Advanced 0.33.0 → 0.34.0 (Phase 10 Task 4): MECHANICAL, metadata-only — the cervical
  // fit and the ring trim are not in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.33.0 with the new code). Old hash: 46b0f174538a89f7d8766dccf93d64c0c8b0c15bdf9c0aa759c0dc13a8f608c2. See docs/CHANGELOG-kernel.md's [0.34.0] entry.
  // Advanced 0.34.0 → 0.35.0 (cross-platform determinism): MECHANICAL, metadata-only —
  // this chain computes no transcendental; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.34.0 with the new code). Old hash: d79c599d179f9bb716e919f0c5192e4493fc8bc8b41449c1ee659ea776f887b4. See
  // docs/CHANGELOG-kernel.md's [0.35.0] entry.
  // Advanced 0.35.0 → 0.36.0 (Phase 10 Task 5): MECHANICAL, metadata-only — the morph's
  // new fixed vertices are not used in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.35.0 with the new code). Old hash: 24fb43a107371ce7ea142b7ab00eeab7886be25d65c600a05b41421cc545da85. See
  // docs/CHANGELOG-kernel.md's [0.36.0] entry.
  // Advanced 0.36.0 → 0.37.0 (Phase 11 Task 1): MECHANICAL, metadata-only — the cervical
  // fit's exact emergence outline is not used in this chain; hashQcReport tracks the embedded
  // kernelVersion, every geometry stage pin above BYTE-IDENTICAL (verified: the whole
  // golden suite passes at 0.36.0 with the new code). Old hash: df1fa38f0216f69dd7117708c79cc98f883586af5b52712330a43ff645f356e1. See
  // docs/CHANGELOG-kernel.md's [0.37.0] entry.
  // Advanced 0.37.0 → 0.38.0 (Phase 11 Task 2): MECHANICAL, metadata-only — no suggested
  // axis winner changed; hashQcReport tracks the embedded kernelVersion, every
  // geometry stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at
  // 0.37.0 with the new code, except the kernel-ops suggestAxis rankedCount). Old hash:
  // 93ac9afbb8c02585e5f1a835162288500a02f9df1f62696e6529403065f858b7. See docs/CHANGELOG-kernel.md's [0.38.0] entry.
  // Advanced 0.38.0 → 0.39.0 (Phase 12 Task 1): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.38.0
  // with the new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 77768c6aa584eb448831374fee4c1ed5b596a215001232e73e77a9bb149da4b5. See docs/CHANGELOG-kernel.md's [0.39.0] entry.
  // Advanced 0.39.0 → 0.40.0 (Phase 12 Task 2): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.39.0
  // with the new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 0f46d14e804db4653fda019eb98d857f20fda969574c83eacf4cd980993c8df9. See docs/CHANGELOG-kernel.md's [0.40.0] entry.
  // Advanced 0.40.0 → 0.41.0 (Phase 13 Task 1): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.40.0 with the
  // new code, except the P4 standin crown chain); hashQcReport tracks the embedded kernelVersion.
  // Old hash: e3c14f0d4f749ba4dc0bc8489ce6295778c8fd8a09c23565e0965f04b901a9a6. See docs/CHANGELOG-kernel.md's [0.41.0] entry.
  // Advanced 0.41.0 → 0.42.0 (Phase 13 Task 2): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.41.0 with the
  // new code); hashQcReport tracks the embedded kernelVersion. Old hash:
  // 1ef79165deea324da0248965c744516032ebe3c0cd6ca056b04b2c67c592aec9. See docs/CHANGELOG-kernel.md's [0.42.0] entry.
  // Advanced 0.42.0 → 0.43.0 (Phase 13 Task 3): MECHANICAL, metadata-only — every geometry
  // stage pin above BYTE-IDENTICAL (verified: the whole golden suite passes at 0.42.0 with the
  // new code, except the crown and real-bridge shells); hashQcReport tracks the embedded
  // kernelVersion. Old hash: 40e31909efe6fe7dbbc6876743f755ccc428b32278843a3b3e7b1c958ceccf02. See docs/CHANGELOG-kernel.md's [0.43.0] entry.
  // Advanced 0.43.0 → 0.44.0 (Phase 14 Task 1): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.43.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 957f523ae7d8d06d85327235caa3de148176867388aa4e9efccaaa1033652906. See docs/CHANGELOG-kernel.md's [0.44.0] entry.
  // Advanced 0.44.0 → 0.45.0 (Phase 14 Task 2): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.44.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: bfd2eb539dafbbb8d622479553a4887eba22219b28ca344862c83b88dac96710. See docs/CHANGELOG-kernel.md's [0.45.0] entry.
  // Advanced 0.45.0 → 0.46.0 (Phase 15 Task 3): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.45.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 5c8bc78ae5f8aa035076e0dbe1b137bb0ac4d22ea3ed1305f1527471a061179e. See docs/CHANGELOG-kernel.md's [0.46.0] entry.
  // Advanced 0.46.0 → 0.47.0 (Phase 15 Task 10): MECHANICAL, metadata-only — every geometry
  // stage is byte-identical (verified at 0.46.0 with the new code); the QC report embeds
  // kernelVersion. Old hash: 5e2c71db21290653f4bd5370265f1723b36699db3ba1b9663a700fc846bcc698. See docs/CHANGELOG-kernel.md's [0.47.0] entry.
  // Advanced 0.47.0 → 0.48.0 (Phase 15 final review, C1): MECHANICAL, metadata-only — verified:
  // the new code gives the old hash at version 0.47.0. Old hash:
  // b7dfd7df8b68b6525046449adeee12e127dc9809dbbe9253e3ecfdf71df075a8. See docs/CHANGELOG-kernel.md's [0.48.0] entry.
  'cavity-onlay-qc': '6664d55bfc602c46230536ae630cd51891b03095d64037e12f8e25acd1f27dc5',
};

const INLAY_GATE_ORDER = ['watertight', 'manifold', 'selfIntersection', 'minWallThickness', 'marginFit', 'seamDihedral', 'seating', 'contact'];
const ONLAY_GATE_ORDER = ['watertight', 'manifold', 'selfIntersection', 'minWallThickness', 'cuspCoverageThickness', 'marginFit', 'seamDihedral', 'seating', 'contact'];

// ===========================================================================
// 1. INLAY ACCEPTANCE — the full assembled chain (MUST pass; seating CLEAN)
// ===========================================================================
describe('cavity acceptance — INLAY (full assembled chain: all gates pass; seating clean 0 mm³)', () => {
  let inlay: AssembledCavity;
  let elapsedMs: number;

  beforeAll(async () => {
    resetCavityCaches();
    const t0 = performance.now();
    inlay = await assembleCavity('inlay');
    elapsedMs = performance.now() - t0;
    for (const g of inlay.qcReport.gates) {
      console.log(`[CAVITY ACCEPT inlay] ${g.gate}: passed=${g.passed} value=${g.value} threshold=${g.threshold} ${g.unit ?? ''} | ${g.message}`);
    }
    console.log(
      `[CAVITY ACCEPT inlay] margin-fit=${µm(inlay.measured.marginFitMm)} | seam=${inlay.measured.seamDihedralDeg.toFixed(4)}° | ` +
        `seating=${inlay.measured.seatingValueMm3.toExponential(3)} mm³ (≤${inlay.measured.seatingThresholdMm3.toExponential(1)}) | ` +
        `min-wall=${inlay.measured.minWallThicknessMm.toFixed(4)} mm (≥${inlay.measured.minWallThresholdMm}) | ` +
        `max-contact-residual=${µm(inlay.measured.maxContactResidualMm)} clamp=${inlay.measured.contactClampWarning} | ` +
        `shell tris=${inlay.measured.shellTriCount} watertight=${inlay.measured.shellWatertight} | full-chain runtime=${(elapsedMs / 1000).toFixed(2)} s`,
    );
  }, 300_000);

  it('runs all stages producing content-addressed outputs, in gate order', () => {
    expect(inlay.fit.meshContentHash).toBeTruthy();
    expect(inlay.patch.meshContentHash).toBeTruthy();
    expect(inlay.contact.meshContentHash).toBeTruthy();
    expect(inlay.shell.meshContentHash).toBeTruthy();
    expect(inlay.cuspCoverage).toBeNull(); // no cusp coverage on an inlay
    expect(inlay.qcReport.gates.map((g) => g.gate)).toEqual(INLAY_GATE_ORDER);
    expect(inlay.qcReport.kernelVersion).toBe(KERNEL_VERSION);
  });

  it('EVERY QC gate passes and the report is passed=true', () => {
    for (const g of inlay.qcReport.gates) expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    expect(inlay.qcReport.passed).toBe(true);
    expect(inlay.measured.shellWatertight).toBe(true);
  });

  it('margin fit ≤ 10 µm on the cavity outline (MEASURED in the assembled chain)', () => {
    expect(inlay.measured.marginFitMm).toBeLessThanOrEqual(0.010);
  });

  it('seam dihedral < 5° (G1 continuity, survived proximal adaptation)', () => {
    expect(inlay.measured.seamDihedralDeg).toBeLessThan(5);
    // The seam G1 survived the proximal contact adaptation (before ≈ after).
    expect(inlay.measured.seamDihedralAfterDeg).toBeLessThan(5);
  });

  it('seating is CLEAN — 0 mm³ empty intersection ≤ interference tolerance (the PLAN §3 element, met by the INLAY)', () => {
    expect(inlay.measured.seatingValueMm3).toBeLessThanOrEqual(inlay.measured.seatingThresholdMm3);
    expect(inlay.measured.seatingValueMm3).toBeLessThan(1e-6);
    expect(inlay.measured.seatingPassed).toBe(true);
    expect(inlay.measured.seatingAcknowledged).toBe(false); // NOT acknowledged — genuinely clean
  });

  it('min wall ≥ the INLAY minimum (1.0 mm); contact converged (no clamp)', () => {
    expect(inlay.measured.minWallThicknessMm).toBeGreaterThanOrEqual(inlay.measured.minWallThresholdMm);
    expect(inlay.measured.minWallThresholdMm).toBe(1.0);
    expect(inlay.measured.contactClampWarning).toBe(false);
    expect(inlay.qcReport.gates.find((g) => g.gate === 'contact')!.passed).toBe(true);
  });
});

describe('cavity acceptance — deliberately-SHALLOW inlay BLOCKS on thickness (gate NOT weakened)', () => {
  it('the min-wall gate FAILS with the inlay minimum and the report is blocked', async () => {
    resetCavityCaches();
    const shallow = await assembleCavity('inlay-shallow');
    const thick = shallow.qcReport.gates.find((g) => g.gate === 'minWallThickness')!;
    console.log(`[CAVITY ACCEPT inlay-shallow] minWallThickness passed=${thick.passed} value=${µm(thick.value as number)} (min ${thick.threshold} mm) | report.passed=${shallow.qcReport.passed}`);
    expect(thick.threshold).toBe(1.0);
    expect(thick.passed).toBe(false);
    expect(shallow.measured.minWallThicknessMm).toBeLessThan(1.0);
    expect(shallow.qcReport.passed).toBe(false);
  }, 300_000);
});

// ===========================================================================
// 2. ONLAY ACCEPTANCE — the full assembled chain (seating ACKNOWLEDGED, not clean)
// ===========================================================================
describe('cavity acceptance — ONLAY (full assembled chain: all gates pass OR acknowledged)', () => {
  let onlay: AssembledCavity;
  let elapsedMs: number;

  beforeAll(async () => {
    resetCavityCaches();
    const t0 = performance.now();
    onlay = await assembleCavity('onlay');
    elapsedMs = performance.now() - t0;
    for (const g of onlay.qcReport.gates) {
      console.log(`[CAVITY ACCEPT onlay] ${g.gate}: passed=${g.passed} acknowledged=${g.acknowledged ?? false} value=${g.value} threshold=${g.threshold} | ${g.message}`);
    }
    console.log(
      `[CAVITY ACCEPT onlay] margin-fit=${µm(onlay.measured.marginFitMm)} | seam=${onlay.measured.seamDihedralDeg.toFixed(4)}° | ` +
        `seating(ACK)=${onlay.measured.seatingValueMm3.toExponential(3)} mm³ | coverage=${µm(onlay.measured.cuspCoverageThicknessMm ?? 0)} (≥${onlay.measured.cuspCoverageThresholdMm}) | ` +
        `body-min-wall=${onlay.measured.minWallThicknessMm.toFixed(4)} mm | extended-outline==fixture=${onlay.measured.extendedOutlineMatchesFixture} | ` +
        `shell tris=${onlay.measured.shellTriCount} | full-chain runtime=${(elapsedMs / 1000).toFixed(2)} s`,
    );
  }, 300_000);

  it('the cuspCoverage.select op ran and its EXTENDED outline == the fixture onlay outline (the coupled T7 crux)', () => {
    expect(onlay.cuspCoverage).not.toBeNull();
    expect(onlay.cuspCoverage!.operationName).toBe('cuspCoverage.select');
    expect(onlay.measured.extendedOutlineMatchesFixture).toBe(true);
  });

  it('runs the onlay gate set (region-scoped cuspCoverage included, in order)', () => {
    expect(onlay.qcReport.gates.map((g) => g.gate)).toEqual(ONLAY_GATE_ORDER);
    expect(onlay.qcReport.kernelVersion).toBe(KERNEL_VERSION);
  });

  it('every gate passes with onlay minimums EXCEPT seating, which is ACKNOWLEDGED (passed=false + acknowledged=true)', () => {
    for (const g of onlay.qcReport.gates) {
      if (g.gate === 'seating') {
        // NOT weakened: the gate still MEASURES + FAILS; report.passed rests on the acknowledgment.
        expect(g.passed, 'seating measured pass/fail is unweakened').toBe(false);
        expect(g.acknowledged, 'seating is acknowledged with a journaled warning').toBe(true);
      } else {
        expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
      }
    }
    // report.passed is true iff every gate passed OR is acknowledged (invariant 4).
    expect(onlay.qcReport.passed).toBe(true);
    expect(onlay.measured.seatingPassed).toBe(false);
    expect(onlay.measured.seatingAcknowledged).toBe(true);
  });

  it('body min-wall ≥ onlay minimum (1.0 mm); covered cusp ≥ cusp-coverage minimum (1.5 mm)', () => {
    expect(onlay.measured.minWallThresholdMm).toBe(1.0);
    expect(onlay.measured.minWallThicknessMm).toBeGreaterThanOrEqual(1.0);
    expect(onlay.measured.cuspCoverageThresholdMm).toBe(1.5);
    expect(onlay.measured.cuspCoverageThicknessMm as number).toBeGreaterThanOrEqual(1.5);
    expect(onlay.measured.cuspCoveragePassed).toBe(true);
  });

  it('margin fit ≤ 10 µm on the extended outline; seam < 5° on the extended seam', () => {
    expect(onlay.measured.marginFitMm).toBeLessThanOrEqual(0.010);
    expect(onlay.measured.seamDihedralDeg).toBeLessThan(5);
    expect(onlay.measured.seamDihedralAfterDeg).toBeLessThan(5);
  });

  it('the ACKNOWLEDGED seating interference is BOUNDED and LOCALIZED at the known junction artifact', async () => {
    const a = await analyzeSeatingInterference(onlay.shellMesh, onlay.toothMesh);
    console.log(
      `[CAVITY ACCEPT onlay ACK SCOPE] interference=${a.volumeMm3.toExponential(3)} mm³ (ceiling ${ACK_MAX_INTERFERENCE_MM3}) verts=${a.vertexCount} ` +
        `inBand=${(a.inBandFraction * 100).toFixed(1)}% centroid=[${a.centroid.map((v) => v.toFixed(2)).join(',')}]`,
    );
    // (a) BOUNDED — comfortably below the ceiling (~50x below a gross over-seat)...
    expect(a.volumeMm3).toBeLessThan(ACK_MAX_INTERFERENCE_MM3);
    // ...and present (if the artifact ever disappears, RETIRE the acknowledgment).
    expect(a.volumeMm3).toBeGreaterThan(0);
    // (b) LOCALIZED — ≥90% of intersection verts in the junction band; centroid inside it.
    expect(a.inBandFraction).toBeGreaterThanOrEqual(JUNCTION_BAND_MIN_FRACTION);
    expect(a.centroid[1]).toBeGreaterThanOrEqual(JUNCTION_BAND.yMin);
    expect(a.centroid[1]).toBeLessThanOrEqual(JUNCTION_BAND.yMax);
    expect(a.centroid[2]).toBeGreaterThanOrEqual(JUNCTION_BAND.zMin);
    expect(a.centroid[2]).toBeLessThanOrEqual(JUNCTION_BAND.zMax);
  }, 300_000);
});

describe('cavity acceptance — thin-coverage ONLAY BLOCKS on the region-scoped gate (falsifiable, gate NOT weakened)', () => {
  it('a barely-reduced cusp fails cuspCoverage while the body still passes', async () => {
    resetCavityCaches();
    const thin = await assembleCavity('onlay-thin');
    const cov = thin.qcReport.gates.find((g) => g.gate === 'cuspCoverageThickness')!;
    const body = thin.qcReport.gates.find((g) => g.gate === 'minWallThickness')!;
    console.log(`[CAVITY ACCEPT onlay-thin] coverage=${µm(cov.value as number)} (min ${(cov.threshold as number) * 1000}µm passed=${cov.passed}); body=${µm(body.value as number)} passed=${body.passed} | report.passed=${thin.qcReport.passed}`);
    expect(cov.threshold).toBe(1.5);
    expect(cov.passed).toBe(false);
    expect(cov.value as number).toBeLessThan(1.5);
    expect(body.passed).toBe(true); // the block is coverage-specific
    expect(thin.qcReport.passed).toBe(false);
  }, 300_000);
});

// ===========================================================================
// 3. JOURNAL REPRODUCIBILITY — record → replay → bit-identical (the phase-gate crux)
// ===========================================================================
for (const restorationType of ['inlay', 'onlay'] as const) {
  describe(`cavity journal reproducibility — ${restorationType}: record → replay → bit-identical stage hashes`, () => {
    let recorded: RecordedCavityJournal;

    beforeAll(async () => {
      resetCavityCaches();
      recorded = await recordCavityJournal(restorationType);
      for (const op of recorded.operations) console.log(`[CAVITY JOURNAL ${restorationType}] ${op.id} ${op.name} → ${op.outputHashes[0]}`);
    }, 300_000);

    it('records one content-addressed Operation per stage', () => {
      const expectedNames =
        restorationType === 'onlay'
          ? ['cuspCoverage.select', 'cavityInnerSurface.build', 'cavityOcclusalPatch.build', 'cavityProximalContact.adapt', 'cavityShell.construct', 'qc.run']
          : ['cavityInnerSurface.build', 'cavityOcclusalPatch.build', 'cavityProximalContact.adapt', 'cavityShell.construct', 'qc.run'];
      expect(recorded.operations.map((op) => op.name)).toEqual(expectedNames);
      for (const op of recorded.operations) {
        expect(op.outputHashes).toHaveLength(1);
        expect(op.outputHashes[0]).toMatch(/^[0-9a-f]{64}$/);
        expect(op.kernelVersion).toBe(KERNEL_VERSION);
      }
    });

    it('replaying the journal FRESH reproduces EVERY stage hash bit-identically', async () => {
      resetCavityCaches();
      const failures = await replayCavityJournal(recorded);
      if (failures.length > 0) {
        const report = failures.map((f) => `  - ${f.stage}: expected ${f.expectedHash}, got ${f.actualHash}`).join('\n');
        throw new Error(`cavity ${restorationType} journal replay: ${failures.length} stage(s) failed to reproduce (a determinism leak — find + fix, do not loosen):\n${report}`);
      }
      expect(failures).toHaveLength(0);
    }, 300_000);

    it('the recorded stage hashes match the byte-pinned golden (KERNEL_VERSION + manifold-3d guarded)', () => {
      expect(KERNEL_VERSION, 'KERNEL_VERSION bumped → revisit the byte-pinned cavity-acceptance stage hashes').toBe(EXPECTED_KERNEL_VERSION);
      expect(installedManifoldVersion(), 'manifold-3d bumped → the WASM-dependent shell/qc stage hashes may change (deliberate golden update + changelog)').toBe(EXPECTED_MANIFOLD_VERSION);
      for (const op of recorded.operations) {
        expect(op.outputHashes[0], `stage ${op.id} drifted from its byte-pinned golden`).toBe(PINNED_STAGE_HASHES[op.id]);
      }
    });

    it('the assembled chain is itself deterministic (two records → identical hashes)', async () => {
      resetCavityCaches();
      const again = await recordCavityJournal(restorationType);
      expect(again.operations.map((op) => op.outputHashes[0])).toEqual(recorded.operations.map((op) => op.outputHashes[0]));
    }, 300_000);
  });
}

// Referenced so the stageId helper stays exercised by this suite (the ids above
// mirror it exactly; a drift would surface here).
it('stage ids follow the cavity-<type>-<stage> convention', () => {
  expect(stageId('inlay', 'shell')).toBe('cavity-inlay-shell');
  expect(stageId('onlay', 'cuspCoverage')).toBe('cavity-onlay-cuspCoverage');
});
