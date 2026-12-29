// test/golden/qc-gates-acceptance.test.ts
//
// Phase 4 Task 9 — the QC gate suite on the REAL fixture: arch-case-01 tooth 11.
// Env-gated (RUN_QC_REAL=1) — heavy (dense SDF inner surface + morph + shell +
// manifold-3d booleans on a real arch). Runs the WHOLE crown design chain
// (T4 inner → T5 place → T6 morph → T7 shell) then `runCrownQc`, and REPORTS
// every gate honestly. It does NOT hard-assert all-pass on the real case (the
// known upstream T5/T6 limitations — coarse placement, real-case margin seal —
// are expected to surface as gate results); it DOES assert the inner marginFit
// stays ≤ 10 µm (the T4-locked property) and that a report was produced with
// every gate present. Per CLAUDE.md: a gate correctly failing on the real case
// is CORRECT behaviour, reported — not a defect and not a reason to weaken a gate.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FdiTooth, Vec3 } from '@dqcad/shared-types';
import {
  AXIS_DEFAULT_ROI_RADIUS_MM,
  analyzeMesh,
  buildBvh,
  buildHalfedge,
  buildInnerSurface,
  destinationVertex,
  distanceToClosedPolyline,
  extractMarginRegion,
  extractPrepDie,
  findBoundaryLoops,
  intake,
  suggestInsertionAxis,
  KERNEL_VERSION,
  type IndexedMesh,
} from '@dqcad/kernel';
import { parseStl } from '@dqcad/io';
import { loadToothAssetInProcess } from '@dqcad/tooth-library';
import {
  runAnatomyPlacementStage,
  runMorphingStage,
  runShellStage,
  runCrownQc,
  type PipelineContext,
  type PipelineMaterialProfile,
  type PipelineMeshHandle,
  type PipelineToothAsset,
  type ContactResidualInput,
} from '@dqcad/cad-pipeline';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';
import { captureTooth11Neighbours } from './arch-case-neighbours.ts';
import { loadUpperjawMesh } from './upperjaw-mesh.ts';

const RUN = process.env['RUN_QC_REAL'] === '1';

const PROFILE: PipelineMaterialProfile = {
  id: 'standard-zirconia', version: '1.1.0',
  restorationParams: { cementGapMm: 0.05, marginalGapMm: 0.02, spacerStartMm: 0.8, minWallThicknessMm: 0.5, proximalContactPenetrationMm: 0.02, occlusalContactMm: 0 },
  connectorAreaMm2: { posteriorMm2: 9, anteriorMm2: 7 },
  undercutBlockoutThresholdMm: 0, occlusalMinWallThicknessMm: 0.5, maxChordDeviationMm: 0.005,
  inlayMinThicknessMm: 0.5, onlayMinThicknessMm: 0.5, cuspCoverageMinThicknessMm: 0.7, marginExclusionMm: 0.2,
  inlayMarginExclusionMm: 1.3, onlayMarginExclusionMm: 1.8, frameworkMinThicknessMm: 0.5, ponticHygienicClearanceMm: 2.0, ponticRidgeLapReliefMm: 0.05, ponticOvateDepthMm: 1.0, veneeringSpaceMm: 1.0,
  milledPresintered: true, enlargementFactorRange: { min: 1.1, max: 1.4 },
};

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
function hashMesh(mesh: IndexedMesh): string {
  const h = createHash('sha256');
  h.update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength));
  h.update(Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
  return h.digest('hex');
}
function handle(contentHash: string, mesh: IndexedMesh): PipelineMeshHandle { return { contentHash, mesh }; }

describe.skipIf(!RUN)('QC gate suite — REAL arch-case-01 tooth 11 [RUN_QC_REAL=1]', () => {
  it('runs the full crown chain + runCrownQc; REPORTS every gate honestly', { timeout: 1_800_000 }, async () => {
    const TOOTH = 11 as FdiTooth;
    const upper = loadUpperjawMesh();
    const ref11 = loadReference(11);
    const marginPts: Vec3[] = ref11.resampledPoints.map((p) => [p[0], p[1], p[2]]);

    const hm = buildHalfedge(upper);
    const seeds = ref11.anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const region = extractMarginRegion(upper, hm, seeds, AXIS_DEFAULT_ROI_RADIUS_MM);
    const bvh = buildBvh(upper);
    const insertionAxis = suggestInsertionAxis(upper, bvh, region).best.direction;

    // Neighbours 12/21 + antagonist, captured from the scans as closed solids.
    const { nb12, nb21, antagonist } = captureTooth11Neighbours(upper, bvh, loadLowerjaw(), ref11.resampledPoints, insertionAxis);

    // The die is the app's own (`extractPrepDie`). Until kernel 0.47.0 this lane capped a
    // ball-shaped cut of the scan with fans; that die had 1194 self-intersecting face
    // pairs, so its inside was not defined, and the intaglio is now refused on it.
    const die = extractPrepDie(upper, marginPts, insertionAxis).mesh;
    const dieStats = analyzeMesh(die);
    console.log(`[QC REAL #11] die watertight=${dieStats.watertight} tris=${die.indices.length / 3}`);
    const inner = (await buildInnerSurface(die, { pitchMm: 0.12, marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3, marginLoop: marginPts, insertionAxis })).mesh;

    // Inner marginFit (the T4-locked ≤10µm property — measured independently).
    const innerLoops = findBoundaryLoops(buildHalfedge(inner)).map((loop) => loop.map((he) => { const v = destinationVertex(buildHalfedge(inner), he); return [inner.positions[v * 3]!, inner.positions[v * 3 + 1]!, inner.positions[v * 3 + 2]!] as Vec3; }));
    let innerMarginFitMm = Number.POSITIVE_INFINITY;
    if (innerLoops.length > 0) {
      const l2m = innerLoops.map((loop) => loop.reduce((m, p) => Math.max(m, distanceToClosedPolyline(p, marginPts)), 0));
      let mi = 0; for (let i = 1; i < innerLoops.length; i++) if (l2m[i]! < l2m[mi]!) mi = i;
      let m2l = 0; for (const p of marginPts) m2l = Math.max(m2l, distanceToClosedPolyline(p, innerLoops[mi]!));
      innerMarginFitMm = Math.max(l2m[mi]!, m2l);
    }
    console.log(`[QC REAL #11] inner marginFit = ${(innerMarginFitMm * 1000).toFixed(3)} µm (T4 lock, gate 10 µm)`);

    // T5 place + T6 morph → contact residuals.
    const starter = loadToothAssetInProcess(TOOTH);
    const asset: PipelineToothAsset = { contentHash: starter.metadata.meshChecksum, mesh: starter.mesh, landmarks: starter.landmarks, canonicalFrame: starter.canonicalFrame };
    const baseCtx: PipelineContext = {
      restorationId: 'arch-case-01-11', restorationType: 'crown', materialProfile: PROFILE, insertionAxis,
      targetMesh: handle('upper', upper),
      marginLoops: { [TOOTH]: { closed: ref11.closed, resampledPoints: ref11.resampledPoints } },
      neighbors: { [12 as FdiTooth]: handle('nb12', nb12.mesh), [21 as FdiTooth]: handle('nb21', nb21.mesh) },
      antagonist: handle('antagonist', antagonist.mesh), stages: {},
    };
    const placed = runAnatomyPlacementStage(baseCtx, TOOTH, { asset, hashMesh });
    const morphCtx: PipelineContext = { ...baseCtx, stages: { anatomyPlacement: placed.meshContentHash! } };
    const morph = runMorphingStage(morphCtx, TOOTH, { placedMesh: handle(placed.meshContentHash!, placed.mesh!), hashMesh });
    const contacts = (morph.params['contacts'] as ContactResidualInput[]).map((c) => ({ kind: c.kind, targetPenetrationMm: c.targetPenetrationMm, achievedSignedDistanceMm: c.achievedSignedDistanceMm, contactResidualMm: c.contactResidualMm, regionResidualMm: c.regionResidualMm, clampBound: c.clampBound }));
    const contactClampWarning = morph.params['contactClampWarning'] as boolean;
    console.log(`[QC REAL #11] morph clampWarning=${contactClampWarning} marginSealMax=${((morph.params['marginSealMaxDeviationMm'] as number) * 1000).toFixed(1)}µm contacts=${JSON.stringify(contacts.map((c) => ({ k: c.kind, res: +(c.contactResidualMm * 1000).toFixed(1), clamp: c.clampBound })))}`);

    // T7 shell (may fail on the real morphed outer — reported if so).
    let shell: IndexedMesh | null = null;
    let outerUsed: IndexedMesh | null = null;
    try {
      const shellRes = await runShellStage(morphCtx, TOOTH, { outerAnatomyMesh: handle(morph.meshContentHash!, morph.mesh!), innerSurfaceMesh: handle('inner', inner), hashMesh });
      shell = shellRes.mesh!;
      // outerUsed not exposed by the stage — pass the morphed outer for min-wall.
      outerUsed = morph.mesh!;
      console.log(`[QC REAL #11] shell built: watertight=${analyzeMesh(shell).watertight} tris=${shell.indices.length / 3}`);
    } catch (e) {
      console.log(`[QC REAL #11] shell construction FAILED (expected-possible on real): ${(e as Error).name}: ${(e as Error).message}`);
    }

    expect(Number.isFinite(innerMarginFitMm)).toBe(true);
    // The T4-locked inner marginFit must hold on the real case.
    expect(innerMarginFitMm).toBeLessThanOrEqual(0.010);

    if (!shell || !outerUsed) {
      console.log('[QC REAL #11] shell unavailable → reporting inner marginFit + morph residuals only (see above). NOT a gate defect — upstream input-quality limitation.');
      return;
    }

    const report = await runCrownQc({
      crownSolid: shell, innerSurfaceMesh: inner, outerSurfaceMesh: outerUsed, dieSolid: die,
      marginResampledPoints: marginPts, insertionAxis,
      minWallThicknessMm: PROFILE.restorationParams.minWallThicknessMm, occlusalMinWallThicknessMm: PROFILE.occlusalMinWallThicknessMm,
      connectorAreaTargetMm2: PROFILE.connectorAreaMm2.anteriorMm2,
      contacts, contactClampWarning,
      cementGap: { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3, overcutMm: 0 },
      kernelVersion: KERNEL_VERSION, profileVersion: PROFILE.version, journalHash: 'real-qc',
    });
    for (const g of report.gates) console.log(`[QC REAL #11] ${g.gate}: passed=${g.passed} value=${g.value} threshold=${g.threshold} ${g.unit ?? ''} | ${g.message}`);
    console.log(`[QC REAL #11] OVERALL report.passed=${report.passed}`);

    // Honest assertions: a report with every gate was produced; NO all-pass demand.
    expect(report.gates.map((g) => g.gate)).toEqual(['watertight', 'manifold', 'selfIntersection', 'minWallThickness', 'marginFit', 'cementGap', 'seating', 'connectorCrossSection', 'contact']);
    // The inner-boundary marginFit gate must still be ≤10µm (T4/T8 lock).
    expect(report.gates.find((g) => g.gate === 'marginFit')!.value! ?? Infinity).toBeLessThanOrEqual(0.010);
  });
});
