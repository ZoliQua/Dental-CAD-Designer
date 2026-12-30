// apps/client/src/engine/crownDesign.test.ts
//
// Node-lane unit tests for the crown-design CONTROLLER (Phase 4 Task 10),
// driven through a deterministic FAKE pool (injected via `__setPoolForTests`)
// so order enforcement, coalesced journaling, stage-hash updates and HONEST
// failure surfacing are all exercised without spinning up real Web Workers
// (the real 5-stage pipeline is proven in ui/CrownDesignPanel.dom.test.tsx's
// browser lane). Mirrors state/axisStore.test.ts's node-lane + the browser
// lane split.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JobCancelledError, WorkerPool, type JobPayloadMap, type RunJobOptions } from '@dqcad/kernel-workers';
import { EMAX_LITHIUM_DISILICATE_PROFILE, KNOWN_MILLING_PROFILES, STANDARD_ZIRCONIA_PROFILE } from '@dqcad/clinical-profiles';
import type { Manufacturing } from '@dqcad/shared-types';
import type { MeshStats } from './repair';
import { caseStore } from './caseStore';
import { createRestoration } from './restorations';
import { setManufacturing, TOOL_ACCESS_GATE_THRESHOLD_MM } from './manufacturing';
import { crownDesignEngine, CrownNoSessionError, CrownStageOrderError, type RunnablePool } from './crownDesign';
import { boxMesh, buildFrustum, builtinLibraryTooth, marginCircleVecs } from './crownGeometry';
import { canRunStage } from './crownWorkflow';
import { useCrownStore } from '../state/crownStore';
import { useServerStatusStore } from '../state/serverStatusStore';
import { __resetToothLibraryCacheForTests } from './toothLibrary';

const STATS: MeshStats = {
  watertight: true,
  manifoldEdges: true,
  componentCount: 1,
  bbox: { min: [-2, -2, 0], max: [2, 2, 3] },
  surfaceAreaMm2: 1,
  signedVolumeMm3: 1,
  degenerateCount: 0,
  boundaryEdgeCount: 0,
};
const REPORT = { weldEpsilonMm: 1e-6, steps: [] };

/** A tiny valid indexed mesh (one tetra) the fake stage jobs hand back — the
 * geometry is irrelevant to the controller's bookkeeping. `tag` perturbs a
 * coordinate so different stages' meshes hash distinctly. */
function tetra(tag: number): { positions: Float64Array; indices: Uint32Array } {
  return {
    positions: Float64Array.from([tag, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
  };
}

interface FakeCall {
  job: string;
  payload: unknown;
}

class FakePool {
  calls: FakeCall[] = [];
  extractCalls = 0;
  failToothAsset = false;
  /** The fetched asset's cervical ring (`null`: an asset version without one). */
  assetCervicalRing: number[] | null = [0, 1, 2];
  /** The cervical fit's residual, or a refusal reason. */
  fitErrorBoundMm = 0.011;
  fitRefusal: string | null = null;
  /** ADR-027: what the fitted template leaves uncovered. */
  intaglioCoverage: { uncoveredVertexCount: number; highestUncoveredMm: number | null; highestUncoveredPoint: number[] | null } = {
    uncoveredVertexCount: 0,
    highestUncoveredMm: null,
    highestUncoveredPoint: null,
  };
  /** The ring the fit returns (refined when longer than the asset's). */
  fitRing: number[] = [0, 1, 2];
  private hashCounter = 0;
  failShell = false;
  failResolveMorph = false;
  /** Also return a proximal contact from the morph (ADR-022 provenance tests). */
  withProximalContact = false;
  /** The proximal contact's target lies on synthetic surface (ADR-026). */
  proximalOnSynthetic = false;
  /** ADR-027: the placement reports a uniform height (no datum set it). */
  placeUniform = false;
  /** The extracted die's first coordinate (its hash is `region-<tag>`, so a
   * replay reproduces it unless the tag changes). */
  dieTag = 30;
  /** The die's certificate (`Infinity`: the scan closed the die itself). */
  dieClearanceMm = 0.73;
  failDie = false;
  /** ADR-028: the largest extra gap the relief for the tool makes. */
  maxOvercutMm = 0.1;
  /** ADR-028: the relief for the tool was clipped at the margin zone. */
  reliefClipped = false;

  readonly run: RunnablePool['run'] = (async (job: string, payload: unknown): Promise<unknown> => {
    this.calls.push({ job, payload });
    switch (job) {
      case 'buildBvh':
        return {};
      case 'loadToothAsset': {
        if (this.failToothAsset) {
          const err = new Error('mesh bytes do not match metadata.meshChecksum');
          err.name = 'ToothMeshChecksumError';
          throw err;
        }
        return {
          ...tetra(40),
          landmarks: { incisalEdge: [0, 0, 10] },
          cervicalRing: this.assetCervicalRing,
          canonicalFrame: { origin: [0, 0, 0], mesialDistal: [1, 0, 0], buccoLingual: [0, 1, 0], occlusoGingival: [0, 0, 1] },
          metadata: { fdi: 11, version: '1.1.0', toothType: 'incisor', provenance: 'PLACEHOLDER-ANATOMY: generated', assetKind: 'generator', meshChecksum: 'c'.repeat(64), metadataChecksum: 'd'.repeat(64) },
        };
      }
      case 'fitCervicalRing': {
        if (this.fitRefusal !== null) return { ok: false, reason: this.fitRefusal, message: `cervicalFit: ${this.fitRefusal} — test` };
        return {
          ok: true,
          ...tetra(41),
          errorBoundMm: this.fitErrorBoundMm,
          ringToLoopMm: this.fitErrorBoundMm,
          loopToRingMm: this.fitErrorBoundMm / 2,
          maxRingDisplacementMm: 0.8,
          ringVertexCount: this.fitRing.length,
          cervicalRing: [...this.fitRing],
          ringRefineLevels: this.fitRing.length > 3 ? 1 : 0,
          maxRingRefineLevels: 3,
          ringSplitToleranceMm: 0.025,
          anchorCount: 64,
          movedVertexCount: 120,
          emergenceOffsetMm: 0.651,
          cervicalBlendMm: 2,
          blendHeightMm: 2.4,
          intaglioCoverage: this.intaglioCoverage,
        };
      }
      case 'extractNeighbourRegion': {
        const p = payload as { seed: number[]; options?: { approach?: string } };
        this.extractCalls += 1;
        return {
          ...tetra(20 + p.seed[0]!),
          capturedTriangleCount: 512,
          sourceTriangleIndices: Uint32Array.from([1, 2]),
          seedOnSurface: p.seed,
          approachDirection: [Math.sign(p.seed[0]!), 0, 0],
          separatingPlanePoint: [0, 0, 0],
          capturedAreaMm2: 16,
          windowBoundaryBandMm: 0.25,
          foldTrianglesDropped: 0,
          approach: p.options?.approach ?? 'proximal',
          radiusMm: 6,
          minFacingCos: 0.1,
          cervicalOffsetMm: 0,
          closureDepthMm: 2,
        };
      }
      case 'hashMesh': {
        // Deterministic per geometry for the captured regions (replay must
        // reproduce the journaled hash); a counter for the stage meshes.
        const first = (payload as { positions: Float64Array }).positions[0]!;
        if (first >= 15) return { contentHash: `region-${first}` };
        this.hashCounter += 1;
        return { contentHash: `hash-${this.hashCounter}` };
      }
      case 'extractPrepDie': {
        if (this.failDie) {
          const err = new Error('extractPrepDie: the die\'s synthetic closure is only 0.1000 mm from the region the intaglio reads');
          err.name = 'PrepDieClearanceError';
          throw err;
        }
        return {
          // A tall die (apex 4 mm up the axis) on a short scan: the anatomy
          // height must come from the die.
          positions: Float64Array.from([this.dieTag, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 4]),
          indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
          keptTriangleCount: 3,
          syntheticTriangleCount: this.dieClearanceMm === Infinity ? 0 : 1,
          sourceTriangleIndices: Uint32Array.from([0, 1, 2]),
          rimVertexCount: this.dieClearanceMm === Infinity ? 0 : 3,
          foldTrianglesDropped: 0,
          clearanceMm: this.dieClearanceMm,
          marginMinHeightMm: 0.5,
          floorHeightMm: this.dieClearanceMm === Infinity ? null : -1,
          volumeMm3: 2,
          insertionAxis: (payload as { insertionAxis: number[] }).insertionAxis,
          radialSkirtMm: 1.5,
          depthSkirtMm: 1,
          protectBandMm: 0.5,
          floorGapMm: 0.5,
          requiredClearanceMm: 0.25,
        };
      }
      case 'innerSurface': {
        const milling = (payload as { milling?: { tool: { toolDiameterMm: number; enlargementFactor: number } } }).milling;
        const toolRelief = milling && {
          radiusMm: milling.tool.toolDiameterMm / 2 / milling.tool.enlargementFactor,
          maxOvercutMm: this.maxOvercutMm,
          addedVolumeMm3: 0.2,
          marginReliefClipped: this.reliefClipped,
          errorBoundMm: 0.018,
          overcutMm: Float64Array.of(0, 0, this.maxOvercutMm / 2, this.maxOvercutMm),
        };
        return { ...(toolRelief ? { toolRelief } : {}), ...tetra(2), stats: STATS, errorBoundMm: 0.005, flatZoneErrorBoundMm: 0.005, patchTriangleCount: 4, skirtTriangleCount: 2, marginVertexCount: 64, marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3, pitchMm: 0.1 };
      }
      case 'placeAnatomy': {
        // ADR-027: with the neighbour datum, the fake reports a 0.4 mm floor lift.
        const withDatum = (payload as { neighbourOcclusalDatum?: unknown }).neighbourOcclusalDatum !== undefined;
        return {
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], ...tetra(3), originMm: [0, 0, 0], mesialDistal: [1, 0, 0], buccoLingual: [0, 1, 0], occlusoGingival: [0, 0, 1], scaleMesialDistal: 1.1, scaleBuccoLingual: 1.0, scaleOcclusoGingival: 0.9, nativeMesialDistalWidthMm: 2, nativeOcclusoGingivalHeightMm: 4, targetMesialDistalWidthMm: 2.2, targetOcclusoGingivalHeightMm: 3.6, usedProximalGap: true, antagonistUsed: !withDatum, occlusoGingivalReoriented: false,
          occlusoGingivalDatum: withDatum
            ? { source: 'neighbours', neighbourLevelMm: 3, floorHeightMm: 3.4, occlusalReductionShortfallMm: 0.4 }
            : { source: this.placeUniform ? 'uniform' : 'antagonist', neighbourLevelMm: null, floorHeightMm: null, occlusalReductionShortfallMm: 0 },
        };
      }
      case 'morphAnatomy':
      case 'resolveMorph': {
        if (job === 'resolveMorph' && this.failResolveMorph) {
          const err = new Error('resolveMorph worker rejected');
          err.name = 'MorphSolveError';
          throw err;
        }
        const strengths = (payload as { strengths?: { antagonist?: number } }).strengths;
        const antStrength = strengths?.antagonist ?? 1;
        return {
          ...tetra(4),
          contacts: [
            { kind: 'antagonist', strength: antStrength, targetPenetrationMm: 0, achievedSignedDistanceMm: -0.01 * antStrength, contactResidualMm: 0.001, regionMinSignedDistanceMm: -0.02, regionMeanSignedDistanceMm: -0.01, regionRmsSignedDistanceMm: 0.01, facingVertexCount: 10, regionResidualMm: 0.001, clampBound: false, targetOnSyntheticSurface: false },
            ...(this.withProximalContact
              ? [{ kind: 'proximalMesial', strength: 1, targetPenetrationMm: 0.02, achievedSignedDistanceMm: -0.02, contactResidualMm: 0.001, regionMinSignedDistanceMm: -0.02, regionMeanSignedDistanceMm: -0.01, regionRmsSignedDistanceMm: 0.01, facingVertexCount: 10, regionResidualMm: 0.001, clampBound: false, targetOnSyntheticSurface: this.proximalOnSynthetic }]
              : []),
          ],
          maxContactResidualMm: 0.001,
          errorBoundMm: 0.002,
          clampedContacts: [],
          marginSealMaxDeviationMm: 0.003,
          marginSealAtFinishLineMm: 0.001,
          marginSealBetweenPinsMm: 0.002,
          controlPointCount: 12,
          heatmaps: [{ kind: 'antagonist', distances: Float64Array.from([0.1, 0.2, 0.3, 0.4]), min: 0, max: 1, mean: 0.5, rms: 0.5 }],
        };
      }
      case 'constructShell':
        if (this.failShell) {
          const err = new Error('manifold boolean produced a non-manifold result');
          err.name = 'NonManifoldInputError';
          throw err;
        }
        return { ...tetra(5), watertight: true, componentCount: 1, seamTriangleCount: 8, outerRimVertexCount: 64, innerRimVertexCount: 64, volumeMm3: 12.5, minWallThicknessMm: 0.6, minOcclusalWallThicknessMm: 0.7, minAxialWallThicknessMm: 0.6, thicknessSampleSpacingMm: 0.2, errorBoundMm: 0.01, autoThickenApplied: false, autoThickenDisplacedVertexCount: 0, autoThickenClampedVertexCount: 0, autoThickenMaxAppliedMm: 0, thicknessHeatmap: Float64Array.from([0.5, 0.6, 0.7, 0.8]), outerUsedPositions: tetra(7).positions, outerUsedIndices: tetra(7).indices };
      case 'applySculptStroke':
        return { ...tetra(6), watertight: true, componentCount: 1, movedVertexCount: 5, peakDisplacementMm: 0.08, clampedStrokeCount: 0, lockedVertexCount: 3, sculptableVertexCount: 20 };
      case 'runQc': {
        const acknowledged = ((payload as { acknowledgedGates?: string[] }).acknowledgedGates ?? []);
        const gates = [
          { gate: 'watertight', passed: true, acknowledged: false, value: null, threshold: null, unit: null, message: 'ok' },
          { gate: 'minWallThickness', passed: false, acknowledged: acknowledged.includes('minWallThickness'), value: 0.4, threshold: 0.5, unit: 'mm', message: 'thin' },
        ];
        const passed = gates.every((g) => g.passed || g.acknowledged);
        const { kernelVersion, profileVersion, journalHash } = payload as JobPayloadMap['runQc'];
        return { report: { gates, passed, kernelVersion, profileVersion, journalHash } };
      }
      default:
        throw new Error(`FakePool: unexpected job ${job}`);
    }
  }) as RunnablePool['run'];
}

let fake: FakePool;
let restorationId: string;

function setup(): string {
  caseStore.registerImportedMesh({
    contentHash: 'die',
    name: 'die.stl',
    format: 'stl',
    positions: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
    stats: STATS,
    report: REPORT,
    operations: [],
  });
  const node = caseStore.addSceneNode('die', 'prepDie');
  const restoration = createRestoration({ type: 'crown', teeth: [11], targetNodeId: node.id });
  caseStore.updateRestoration(
    { ...restoration, marginLines: { 11: { anchors: [], closed: true, resampledPoints: marginCircleVecs(0, 0, 1.2, 0.5, 64) } } },
    { id: 'm', name: 'margin-edit', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: new Date().toISOString() },
  );
  setManufacturing(restoration.id, { method: 'notMilled' });
  return restoration.id;
}

function anatomyInput() {
  return {
    library: builtinLibraryTooth(1.2, 0.5, 4, 1.0, 24),
    antagonist: boxMesh([-1, -1, 5], [1, 1, 6]),
  };
}

function currentRestoration() {
  return caseStore.getDocument().restorations.find((r) => r.id === restorationId)!;
}

/** Puts `report` in place of the crown's report, by default an equal copy: one
 * that this session's QC did not write, so an acknowledgment runs QC again. */
function replaceReport(report = structuredClone(currentRestoration().qc!), changes: object = {}): void {
  caseStore.updateRestoration({ ...currentRestoration(), ...changes, qc: report }, { ...caseStore.getDocument().history.at(-1)!, id: crypto.randomUUID(), name: 'test' });
}

function opsNamed(name: string): number {
  return caseStore.getDocument().history.filter((o) => o.name === name).length;
}

beforeEach(() => {
  caseStore.resetForTests();
  crownDesignEngine.resetForTests();
  fake = new FakePool();
  crownDesignEngine.__setPoolForTests(fake);
  restorationId = setup();
});

afterEach(() => {
  crownDesignEngine.resetForTests();
  caseStore.resetForTests();
});

describe('crownDesign controller — order enforcement', () => {
  it('start() throws without a target scan', () => {
    const r = createRestoration({ type: 'crown', teeth: [21], targetNodeId: null });
    expect(() => crownDesignEngine.start(r.id)).toThrow(CrownStageOrderError);
  });

  it('refuses to place anatomy before the inner surface', async () => {
    crownDesignEngine.start(restorationId);
    await expect(crownDesignEngine.placeAnatomy(anatomyInput())).rejects.toBeInstanceOf(CrownStageOrderError);
  });

  it('refuses to construct the shell before morph', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await expect(crownDesignEngine.constructShell()).rejects.toBeInstanceOf(CrownStageOrderError);
  });

  it('refuses QC before the shell', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await expect(crownDesignEngine.runQc()).rejects.toBeInstanceOf(CrownStageOrderError);
  });
});

describe('crownDesign controller — the prepared die (Phase 10 Task 2, ADR-023)', () => {
  function dieOp() {
    return caseStore.getDocument().history.filter((o) => o.name === 'crown-die-extract').pop();
  }

  it('cuts the die from the target scan as one journaled op: scan mesh in, die hash out, margin + axis + certificate in params', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    const call = fake.calls.find((c) => c.job === 'extractPrepDie')!;
    expect(call.payload).toMatchObject({ contentHash: 'die', insertionAxis: [0, 0, 1] });
    expect(currentRestoration().stages.prepDie).toBe('region-30');
    const op = dieOp()!;
    expect(op.inputHashes).toEqual(['die']);
    expect(op.outputHashes).toEqual(['region-30']);
    const node = caseStore.getDocument().scene.find((n) => n.meshId === 'die')!;
    expect(op.params).toMatchObject({
      restorationId,
      tooth: 11,
      scanNodeId: node.id,
      scanForm: 'persisted-stl',
      insertionAxis: [0, 0, 1],
      keptTriangleCount: 3,
      syntheticTriangleCount: 1,
      foldTrianglesDropped: 0,
      clearanceMm: 0.73,
      radialSkirtMm: 1.5,
      depthSkirtMm: 1,
      protectBandMm: 0.5,
      floorGapMm: 0.5,
      requiredClearanceMm: 0.25,
    });
    expect((op.params.marginLoop as number[]).length).toBe(64 * 3);
    expect(useCrownStore.getState().prepDie).toMatchObject({ keptTriangleCount: 3, syntheticTriangleCount: 1, clearanceMm: 0.73 });
    expect(useCrownStore.getState().gates.find((g) => g.stage === 'innerSurface')?.allowed).toBe(true);
  });

  it('journals a die the scan closed itself with no certificate value (null), not Infinity', async () => {
    fake.dieClearanceMm = Infinity;
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    expect(dieOp()!.params.clearanceMm).toBeNull();
    expect(dieOp()!.params.syntheticTriangleCount).toBe(0);
    expect(useCrownStore.getState().prepDie?.clearanceMm).toBeNull();
  });

  it('the intaglio, seating QC and the export die are the extracted die, never the whole scan', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    const bvh = fake.calls.filter((c) => c.job === 'buildBvh').map((c) => (c.payload as { contentHash: string }).contentHash);
    expect(bvh).toContain('region-30');
    const inner = fake.calls.find((c) => c.job === 'innerSurface')!.payload as {
      contentHash: string;
      prepDieCertificate: { clearanceMm: number; protectBandMm: number };
    };
    expect(inner.contentHash).toBe('region-30');
    expect(inner.prepDieCertificate).toEqual({ clearanceMm: 0.73, protectBandMm: 0.5 });
    const innerOp = caseStore.getDocument().history.filter((o) => o.name === 'crown-inner-surface').pop()!;
    expect(innerOp.inputHashes).toEqual(['region-30']);

    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
    const qc = fake.calls.find((c) => c.job === 'runQc')!.payload as { diePositions: Float64Array };
    expect(qc.diePositions[0]).toBe(30);
    expect(crownDesignEngine.exportQcContext(restorationId)!.dieSolid.positions[0]).toBe(30);
  });

  it('sizes the built-in anatomy from the die height ALONG the insertion axis', async () => {
    const tilted: [number, number, number] = [0, Math.SQRT1_2, Math.SQRT1_2];
    caseStore.updateRestoration(
      { ...currentRestoration(), insertionAxis: tilted },
      { id: 'a', name: 'axis-confirm', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: new Date().toISOString() },
    );
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    const place = fake.calls.find((c) => c.job === 'placeAnatomy')!.payload as { libraryPositions: Float64Array };
    let maxZ = -Infinity;
    for (let i = 2; i < place.libraryPositions.length; i += 3) maxZ = Math.max(maxZ, place.libraryPositions[i]!);
    // The die apex (0, 0, 4) is (0, 0, 3.5) from the margin centroid: 3.5·√½
    // along the axis, so the height is that × 1.3 + 0.5 (above 2 × 1.2).
    const along = 3.5 * Math.SQRT1_2;
    expect(maxZ - 0.5).toBeCloseTo(along * 1.3 + 0.5, 9);
  });

  it('a die the op refuses is surfaced on the die step and writes no stage', async () => {
    fake.failDie = true;
    crownDesignEngine.start(restorationId);
    await expect(crownDesignEngine.runPrepDie()).rejects.toThrow(/synthetic closure/);
    expect(currentRestoration().stages.prepDie).toBeUndefined();
    expect(useCrownStore.getState().errorStage).toBe('prepDie');
    expect(useCrownStore.getState().error).toMatch(/^PrepDieClearanceError/);
    await expect(crownDesignEngine.runInnerSurface({ pitchMm: 0.1 })).rejects.toBeInstanceOf(CrownStageOrderError);
  });

  it('re-preparing the die invalidates the intaglio and everything after it', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runPrepDie();
    expect(currentRestoration().stages.innerSurface).toBeUndefined();
    expect(currentRestoration().stages.anatomyPlacement).toBeUndefined();
    expect(useCrownStore.getState().inner).toBeNull();
  });

  it('after a reload the journaled die is re-derived by REPLAY (identical hash) before the intaglio runs', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    crownDesignEngine.clear();
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().prepDie).toMatchObject({ keptTriangleCount: 3 });
    const before = fake.calls.filter((c) => c.job === 'extractPrepDie').length;
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    expect(fake.calls.filter((c) => c.job === 'extractPrepDie').length).toBe(before + 1);
    expect((fake.calls.find((c) => c.job === 'innerSurface')!.payload as { contentHash: string }).contentHash).toBe('region-30');
    expect(opsNamed('crown-die-extract')).toBe(1);
  });

  it('a replay that does not reproduce the journaled die hash is refused, visibly', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    crownDesignEngine.clear();
    fake.dieTag = 31;
    crownDesignEngine.start(restorationId);
    await expect(crownDesignEngine.runInnerSurface({ pitchMm: 0.1 })).rejects.toThrow(/replaying the journaled die/);
    expect(useCrownStore.getState().error).toMatch(/^CrownDieReplayMismatchError/);
    expect(fake.calls.some((c) => c.job === 'innerSurface')).toBe(false);
  });
});

describe('crownDesign controller — happy path + stage hashes', () => {
  async function runToShell(): Promise<void> {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
  }

  it('writes each stage hash into Restoration.stages in order', async () => {
    crownDesignEngine.start(restorationId);
    expect(currentRestoration().stages).toEqual({});

    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    expect(currentRestoration().stages.innerSurface).toBeTypeOf('string');

    await crownDesignEngine.placeAnatomy(anatomyInput());
    expect(currentRestoration().stages.anatomyPlacement).toBeTypeOf('string');

    await crownDesignEngine.runMorph();
    expect(currentRestoration().stages.morphState).toBeTypeOf('string');

    await crownDesignEngine.constructShell();
    expect(currentRestoration().stages.finalMesh).toBeTypeOf('string');
  });

  it('runs QC and stores the QcReport on the restoration', async () => {
    await runToShell();
    await crownDesignEngine.runQc();
    const qc = currentRestoration().qc;
    expect(qc).not.toBeNull();
    expect(qc?.gates.length).toBe(2);
    expect(qc?.passed).toBe(false); // minWallThickness fails, unacknowledged
    expect(useCrownStore.getState().qc?.passed).toBe(false);
  });

  it('acknowledging a failing gate flips overall passed and journals it', async () => {
    await runToShell();
    await crownDesignEngine.runQc();
    await crownDesignEngine.acknowledgeGate('minWallThickness');
    const qc = currentRestoration().qc!;
    expect(qc.passed).toBe(true);
    expect(qc.gates.find((g) => g.gate === 'minWallThickness')?.acknowledged).toBe(true);
    expect(opsNamed('crown-qc-ack')).toBe(1);
  });
});

describe('crownDesign controller — finalMeshForExport (Phase 7 Task 3)', () => {
  it('returns null without a session/shell or for the wrong restoration, and the live shell (hash-matching stages.finalMesh) once built', async () => {
    expect(crownDesignEngine.finalMeshForExport(restorationId)).toBeNull();
    crownDesignEngine.start(restorationId);
    expect(crownDesignEngine.finalMeshForExport(restorationId)).toBeNull();
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    expect(crownDesignEngine.finalMeshForExport('someone-else')).toBeNull();
    const mesh = crownDesignEngine.finalMeshForExport(restorationId);
    expect(mesh).not.toBeNull();
    expect(mesh!.contentHash).toBe(currentRestoration().stages.finalMesh);
    expect(mesh!.positions).toBeInstanceOf(Float64Array);
    expect(mesh!.indices).toBeInstanceOf(Uint32Array);
  });
});

describe('crownDesign controller — neighbour provenance (ADR-022)', () => {
  it('auto-place tags the synthetic neighbour boxes placeholder: journaled, published, and carried on each proximal contact into QC + export', async () => {
    fake.withProximalContact = true;
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    const anatomyOp = caseStore.getDocument().history.filter((o) => o.name === 'crown-anatomy').pop()!;
    expect(anatomyOp.params.neighbourProvenance).toBe('placeholder');
    expect(useCrownStore.getState().anatomy?.neighbourProvenance).toBe('placeholder');

    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
    const qcCall = [...fake.calls].reverse().find((c) => c.job === 'runQc')!;
    const contacts = (qcCall.payload as { contacts: Array<{ kind: string; provenance?: string }> }).contacts;
    expect(contacts.find((c) => c.kind === 'proximalMesial')?.provenance).toBe('placeholder');
    // The antagonist is the case's own antagonist scan.
    expect(contacts.find((c) => c.kind === 'antagonist')?.provenance).toBe('case');
    const ctx = crownDesignEngine.exportQcContext(restorationId)!;
    expect(ctx.contacts.find((c) => c.kind === 'proximalMesial')?.provenance).toBe('placeholder');
  });

  const neighbour = boxMesh([-3, -1, 0], [-2, 1, 3]);
  const journaled = () => caseStore.getDocument().history.filter((o) => o.name === 'crown-anatomy').at(-1)!.params.neighbourProvenance;

  async function runToInner(): Promise<void> {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
  }

  it('without a neighbour the provenance is null: nothing was measured on the patient', async () => {
    await runToInner();
    await crownDesignEngine.placeAnatomy(anatomyInput());
    expect(journaled()).toBeNull();
    expect(useCrownStore.getState().anatomy!.neighbourProvenance).toBeNull();
    // Also when the caller claims one for a neighbour that is not there.
    await crownDesignEngine.placeAnatomy({ ...anatomyInput(), neighbourProvenance: 'case' });
    expect(journaled()).toBeNull();
  });

  it.each(['mesialNeighbor', 'distalNeighbor'] as const)('a %s without a provenance is refused, and nothing changes', async (side) => {
    await runToInner();
    await crownDesignEngine.placeAnatomy(anatomyInput());
    const before = caseStore.getDocument();
    const shown = useCrownStore.getState().anatomy;
    const jobs = fake.calls.length;
    await expect(crownDesignEngine.placeAnatomy({ ...anatomyInput(), [side]: neighbour })).rejects.toMatchObject({
      name: 'CrownNeighbourProvenanceError',
      side: side === 'mesialNeighbor' ? 'mesial' : 'distal',
    });
    expect(caseStore.getDocument()).toBe(before);
    expect(fake.calls).toHaveLength(jobs);
    expect(useCrownStore.getState()).toMatchObject({ busyStage: null, errorStage: 'anatomy' });
    expect(useCrownStore.getState().anatomy).toBe(shown);
    await crownDesignEngine.runMorph(); // the placed tooth is still there
  });

  it('a neighbour is journaled with the provenance it came with, the worse of the two sides', async () => {
    await runToInner();
    await crownDesignEngine.placeAnatomy({ ...anatomyInput(), mesialNeighbor: neighbour, neighbourProvenance: 'demo-fixture' });
    expect(journaled()).toBe('demo-fixture');
    const both = { ...anatomyInput(), mesialNeighbor: neighbour, distalNeighbor: neighbour };
    await crownDesignEngine.placeAnatomy({ ...both, neighbourSides: { mesial: { provenance: 'case' }, distal: { provenance: 'placeholder' } } });
    expect(journaled()).toBe('placeholder');
    await crownDesignEngine.placeAnatomy({ ...both, neighbourSides: { mesial: { provenance: 'case' }, distal: { provenance: 'case' } } });
    expect(journaled()).toBe('case');
    expect(useCrownStore.getState().anatomy!.neighbourProvenance).toBe('case');
  });
});

describe('crownDesign controller — neighbour + antagonist capture (Phase 9 Task 3)', () => {
  function addScan(contentHash: string, role: 'upperJaw' | 'lowerJaw' | 'antagonist'): string {
    caseStore.registerImportedMesh({
      contentHash,
      name: `${contentHash}.stl`,
      format: 'stl',
      positions: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
      indices: Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2]),
      stats: STATS,
      report: REPORT,
      operations: [],
    });
    return caseStore.addSceneNode(contentHash, role).id;
  }

  function lastOp(name: string) {
    return caseStore.getDocument().history.filter((o) => o.name === name).pop();
  }

  async function placeWithMorph(): Promise<void> {
    fake.withProximalContact = true;
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
  }

  it('without an arch scan: capture is refused and the stand-in says "no neighbour geometry in this case"', async () => {
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().capture.archScanAvailable).toBe(false);
    await expect(crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1])).rejects.toThrow(/no .*arch scan/i);
    await placeWithMorph();
    const mesial = crownDesignEngine.exportQcContext(restorationId)!.contacts.find((c) => c.kind === 'proximalMesial')!;
    expect(mesial.provenance).toBe('placeholder');
    expect(mesial.standInReason).toBe('no-neighbour-geometry');
  });

  it('captures a neighbour from the upper-arch scan: one journaled op (scan hash in, region hash out), downstream invalidated', async () => {
    const archNode = addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().capture.archScanAvailable).toBe(true);
    expect(useCrownStore.getState().capture.neighbourTeeth).toEqual({ mesial: 21, distal: 12 });
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    expect(currentRestoration().stages.anatomyPlacement).toBeTypeOf('string');

    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    const op = lastOp('neighbour-capture')!;
    expect(op.params).toMatchObject({ restorationId, side: 'mesial', scanNodeId: archNode, seed: [-3, 0, 1], windowBoundaryBandMm: 0.25 });
    expect(op.inputHashes).toEqual(['upper-arch']);
    expect(op.outputHashes).toEqual(['region-17']);
    expect(currentRestoration().stages.anatomyPlacement).toBeUndefined();
    expect(currentRestoration().stages.innerSurface).toBeTypeOf('string');
    expect(useCrownStore.getState().capture.mesial).toMatchObject({ windowBoundaryBandMm: 0.25, capturedTriangleCount: 512 });
  });

  it('with both sides captured the proximal contacts are case-derived, carry the window band, and the anatomy op proves its inputs', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    await crownDesignEngine.captureNeighbour('distal', [3, 0, 1]);
    await placeWithMorph();
    const place = [...fake.calls].reverse().find((c) => c.job === 'placeAnatomy')!.payload as {
      mesialNeighborPositions: Float64Array;
      distalNeighborPositions: Float64Array;
    };
    expect(place.mesialNeighborPositions[0]).toBe(17); // the captured region (tetra(20 + -3))
    expect(place.distalNeighborPositions[0]).toBe(23);
    const anatomyOp = lastOp('crown-anatomy')!;
    expect(anatomyOp.params.neighbourProvenance).toBe('case');
    expect(anatomyOp.inputHashes).toEqual(expect.arrayContaining(['region-17', 'region-23']));
    expect(useCrownStore.getState().anatomy?.neighbourProvenance).toBe('case');
    const mesial = crownDesignEngine.exportQcContext(restorationId)!.contacts.find((c) => c.kind === 'proximalMesial')!;
    expect(mesial.provenance).toBe('case');
    expect(mesial.neighbourWindowBandMm).toBe(0.25);
    expect(mesial.standInReason).toBeUndefined();
  });

  it('ADR-026: a captured side tells the morph how many of its triangles are the scan; a stand-in tells nothing', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    await placeWithMorph();
    const contacts = ([...fake.calls].reverse().find((c) => c.job === 'morphAnatomy')!.payload as { contacts: { kind: string; realTriangleCount?: number }[] }).contacts;
    expect(contacts.find((c) => c.kind === 'proximalMesial')!.realTriangleCount).toBe(512);
    expect(contacts.find((c) => c.kind === 'proximalDistal')!).not.toHaveProperty('realTriangleCount');
    // Derived from the journaled capture: the anatomy op does not journal it again.
    expect(JSON.stringify(lastOp('crown-anatomy')!.params)).not.toMatch(/realTriangleCount/);
    // Not flagged: nothing extra is journaled, and nothing extra is exported.
    expect(lastOp('crown-morph')!.params).not.toHaveProperty('syntheticSurfaceContacts');
    const mesial = crownDesignEngine.exportQcContext(restorationId)!.contacts.find((c) => c.kind === 'proximalMesial')!;
    expect(mesial).not.toHaveProperty('targetOnSyntheticSurface');
  });

  it("ADR-027: each proximal contact carries the tooth's height band (anterior for 11); the band is journaled with the morph", async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    await placeWithMorph();
    const contacts = ([...fake.calls].reverse().find((c) => c.job === 'morphAnatomy')!.payload as {
      contacts: { kind: string; heightBand?: { axis: number[]; minFraction: number; maxFraction: number } }[];
    }).contacts;
    for (const kind of ['proximalMesial', 'proximalDistal']) {
      expect(contacts.find((c) => c.kind === kind)!.heightBand).toEqual({ axis: [0, 0, 1], minFraction: 0.6, maxFraction: 0.95 });
    }
    expect(contacts.find((c) => c.kind === 'antagonist')?.heightBand).toBeUndefined();
    expect(lastOp('crown-morph')!.params.contactHeightBand).toEqual([0.6, 0.95]);
  });

  it('ADR-027: with no datum setting the height (uniform), no band is passed or journaled — the nearest vertex, as before', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    fake.placeUniform = true;
    await placeWithMorph();
    const contacts = ([...fake.calls].reverse().find((c) => c.job === 'morphAnatomy')!.payload as { contacts: object[] }).contacts;
    for (const c of contacts) expect(c).not.toHaveProperty('heightBand');
    expect(lastOp('crown-morph')!.params).not.toHaveProperty('contactHeightBand');
  });

  it('ADR-026: a contact on synthetic surface is journaled, shown, and sent to the server gate', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    fake.proximalOnSynthetic = true;
    await placeWithMorph();
    expect(lastOp('crown-morph')!.params.syntheticSurfaceContacts).toEqual(['proximalMesial']);
    expect(useCrownStore.getState().morph!.contacts.find((c) => c.kind === 'proximalMesial')!.targetOnSyntheticSurface).toBe(true);
    const mesial = crownDesignEngine.exportQcContext(restorationId)!.contacts.find((c) => c.kind === 'proximalMesial')!;
    expect(mesial.targetOnSyntheticSurface).toBe(true);
  });

  it("ADR-027: both sides captured, no antagonist: the placement gets the neighbours' datum; its report is journaled and shown", async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    await crownDesignEngine.captureNeighbour('distal', [3, 0, 1]);
    await placeWithMorph();
    const place = [...fake.calls].reverse().find((c) => c.job === 'placeAnatomy')!.payload as {
      neighbourOcclusalDatum?: {
        mesial: { seedMm: number[]; radiusMm: number; windowBoundaryBandMm: number; realVertexCount: number };
        distal: { seedMm: number[] };
        intaglioPositions: Float64Array;
        occlusalMinWallThicknessMm: number;
      };
    };
    const d = place.neighbourOcclusalDatum!;
    // The window from the journaled capture (seedOnSurface, radius, band);
    // the closure doubles the vertices, so half are scan (tetra: 4 → 2).
    expect(d.mesial).toEqual({ seedMm: [-3, 0, 1], radiusMm: 6, windowBoundaryBandMm: 0.25, realVertexCount: 2 });
    expect(d.distal.seedMm).toEqual([3, 0, 1]);
    expect(d.intaglioPositions[0]).toBe(2); // the intaglio (tetra(2))
    expect(d.occlusalMinWallThicknessMm).toBe(0.5); // the standard profile
    expect(lastOp('crown-anatomy')!.params.occlusoGingivalDatum).toEqual({
      source: 'neighbours',
      neighbourLevelMm: 3,
      floorHeightMm: 3.4,
      occlusalReductionShortfallMm: 0.4,
    });
    expect(useCrownStore.getState().anatomy!.heightDatum).toEqual({
      source: 'neighbours',
      neighbourLevelMm: 3,
      floorHeightMm: 3.4,
      occlusalReductionShortfallMm: 0.4,
    });
  });

  it('ADR-027: a stand-in side passes no datum, journals nothing new, and shows "capture both neighbours"', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('distal', [3, 0, 1]);
    await placeWithMorph();
    const place = [...fake.calls].reverse().find((c) => c.job === 'placeAnatomy')!.payload as object;
    expect(place).not.toHaveProperty('neighbourOcclusalDatum');
    expect(lastOp('crown-anatomy')!.params).not.toHaveProperty('occlusoGingivalDatum');
  });

  it('one side captured: the other stays a placeholder "not yet captured"', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('distal', [3, 0, 1]);
    await placeWithMorph();
    expect(lastOp('crown-anatomy')!.params.neighbourProvenance).toBe('placeholder');
    const mesial = crownDesignEngine.exportQcContext(restorationId)!.contacts.find((c) => c.kind === 'proximalMesial')!;
    expect(mesial.provenance).toBe('placeholder');
    expect(mesial.standInReason).toBe('not-captured');
  });

  it('a reload restores the journaled captures by REPLAYING them (identical region hash), never by trusting a cache', async () => {
    addScan('upper-arch', 'upperJaw');
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.captureNeighbour('mesial', [-3, 0, 1]);
    await crownDesignEngine.captureNeighbour('distal', [3, 0, 1]);
    crownDesignEngine.clear();
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().capture.mesial).toMatchObject({ windowBoundaryBandMm: 0.25 });
    const before = fake.extractCalls;
    await placeWithMorph();
    expect(fake.extractCalls).toBe(before + 2);
    expect(lastOp('crown-anatomy')!.params.neighbourProvenance).toBe('case');
  });

  it('the opposite arch is used as antagonist only after explicit confirmation (journaled, case-derived)', async () => {
    addScan('upper-arch', 'upperJaw');
    const lowerNode = addScan('lower-arch', 'lowerJaw');
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().capture.oppositeArchAvailable).toBe(true);
    expect(useCrownStore.getState().capture.antagonistSource).toBeNull();
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    let place = [...fake.calls].reverse().find((c) => c.job === 'placeAnatomy')!.payload as { antagonistPositions: Float64Array | null };
    expect(place.antagonistPositions).toBeNull();

    await crownDesignEngine.confirmOppositeArchAntagonist();
    const op = lastOp('antagonist-confirm')!;
    expect(op.params).toMatchObject({ restorationId, scanNodeId: lowerNode, approach: 'occlusal' });
    // Seeded at the margin centroid (the kernel snaps it onto the scan).
    expect((op.params.seed as number[])[2]).toBeCloseTo(0.5, 12);
    expect(op.inputHashes).toEqual(['lower-arch']);
    expect(useCrownStore.getState().capture.antagonistSource).toBe('oppositeArch');
    await crownDesignEngine.placeAnatomyAuto();
    place = [...fake.calls].reverse().find((c) => c.job === 'placeAnatomy')!.payload as { antagonistPositions: Float64Array | null };
    expect(place.antagonistPositions?.[0]).toBe(20); // the captured occlusal region (tetra(20 + 0))
    expect(lastOp('crown-anatomy')!.inputHashes).toContain('region-20');
  });

  it('an antagonist-role scan still wins over the opposite arch (no confirmation needed)', () => {
    addScan('lower-arch', 'lowerJaw');
    addScan('ant', 'antagonist');
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().capture.antagonistSource).toBe('antagonistScan');
  });
});

describe('crownDesign controller — anatomy from the tooth library (Phase 9 Task 4, Phase 10 Task 5)', () => {
  const libraryFetch = (async (url: string) => {
    if (url === '/api/tooth-library/11') return Response.json({ fdi: 11, meshChecksum: 'c'.repeat(64) });
    if (url === `/api/meshes/${'c'.repeat(64)}`) return new Response(new Uint8Array([1, 2, 3]));
    return new Response('', { status: 404 });
  }) as typeof fetch;

  afterEach(() => {
    useServerStatusStore.getState().setStatus('unknown');
    __resetToothLibraryCacheForTests();
  });

  function lastCall<T>(job: string): T {
    return [...fake.calls].reverse().find((c) => c.job === job)!.payload as T;
  }
  function lastPlace() {
    return lastCall<{ libraryPositions: Float64Array; landmarks: Record<string, number[]> }>('placeAnatomy');
  }
  function lastOp(name: string) {
    return caseStore.getDocument().history.filter((o) => o.name === name).pop()!;
  }
  async function toAnatomy(): Promise<void> {
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
  }

  it('by default the verified library template is placed AND fitted: a crown-anatomy op, then a crown-cervical-fit op whose output is the anatomy stage', async () => {
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().useLibraryAnatomy).toBe(true);
    await toAnatomy();
    expect(lastPlace().libraryPositions[0]).toBe(40);
    // The fit gets the asset's ring, the margin, the axis and the profile values.
    const fit = lastCall<{ positions: Float64Array; cervicalRing: number[]; marginalGapMm: number; cementGapMm: number; minWallThicknessMm: number }>('fitCervicalRing');
    expect(fit.positions[0]).toBe(3); // the PLACED mesh
    expect(fit.cervicalRing).toEqual([0, 1, 2]);
    const rp = currentRestoration().params;
    expect(fit).toMatchObject({ marginalGapMm: rp.marginalGapMm, cementGapMm: rp.cementGapMm, minWallThicknessMm: rp.minWallThicknessMm });
    // ADR-025: the fit gets the profile's bound, so it can refine the ring.
    expect(lastCall<{ maxResidualMm?: number }>('fitCervicalRing').maxResidualMm).toBe(0.05);
    const place = lastOp('crown-anatomy');
    const fitOp = lastOp('crown-cervical-fit');
    expect(caseStore.getDocument().history.indexOf(fitOp)).toBeGreaterThan(caseStore.getDocument().history.indexOf(place));
    expect(fitOp.inputHashes).toEqual([place.outputHashes[0]]);
    expect(fitOp.outputHashes).toEqual(['region-41']);
    expect(fitOp.params).toMatchObject({ errorBoundMm: 0.011, maxResidualMm: 0.05, emergenceOffsetMm: 0.651, ringVertexCount: 3 });
    expect(currentRestoration().stages.anatomyPlacement).toBe('region-41');
    expect(place.params.anatomySource).toMatchObject({ origin: 'library', fdi: 11, version: '1.1.0' });
    expect(place.inputHashes).toContain('c'.repeat(64));
    expect(useCrownStore.getState().anatomy?.cervicalFit).toMatchObject({ errorBoundMm: 0.011, maxResidualMm: 0.05 });
  });

  it('a refined ring (ADR-025): the morph holds and the shell trims along the FITTED ring, not the asset\'s; the fit op journals the refinement', async () => {
    fake.fitRing = [0, 3, 1, 2];
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    expect(lastOp('crown-cervical-fit').params).toMatchObject({
      ringVertexCount: 4,
      templateRingVertexCount: 3,
      ringRefineLevels: 1,
      maxRingRefineLevels: 3,
      ringSplitToleranceMm: 0.025,
    });
    // ADR-026 Decision 3: the fit is asked to split to the profile's tolerance.
    expect(lastCall<{ maxResidualMm?: number; ringSplitToleranceMm?: number }>('fitCervicalRing')).toMatchObject({
      maxResidualMm: 0.05,
      ringSplitToleranceMm: 0.025,
    });
    expect(useCrownStore.getState().anatomy?.cervicalFit).toMatchObject({ ringVertexCount: 4, ringVertexCountAdded: 1 });
    await crownDesignEngine.runMorph();
    expect(lastCall<{ fixedVertexIndices?: number[] }>('morphAnatomy').fixedVertexIndices).toEqual([0, 3, 1, 2]);
    expect(lastOp('crown-morph').params).toMatchObject({ fixedCervicalRingVertexCount: 4 });
    await crownDesignEngine.constructShell();
    expect(lastCall<{ outerCervicalRing?: number[] }>('constructShell').outerCervicalRing).toEqual([0, 3, 1, 2]);
  });

  it('the shell trims along the fitted ring', async () => {
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    await crownDesignEngine.runMorph();
    // The morph holds the fitted ring exactly where the fit put it.
    expect(lastCall<{ fixedVertexIndices?: number[] }>('morphAnatomy').fixedVertexIndices).toEqual([0, 1, 2]);
    expect(lastOp('crown-morph').params).toMatchObject({ fixedCervicalRingVertexCount: 3 });
    await crownDesignEngine.constructShell();
    expect(lastCall<{ outerCervicalRing?: number[] }>('constructShell').outerCervicalRing).toEqual([0, 1, 2]);
    expect(lastOp('crown-shell').params).toMatchObject({ cervicalRingTrim: true });
  });

  it('opting out is one journaled op that invalidates anatomy onward and survives a reload; the built-in template then shells with the plane trim', async () => {
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    crownDesignEngine.setUseLibraryAnatomy(false);
    expect(lastOp('crown-anatomy-template').params).toMatchObject({ restorationId, template: 'builtin' });
    expect(currentRestoration().stages.anatomyPlacement).toBeUndefined();
    crownDesignEngine.clear();
    crownDesignEngine.start(restorationId);
    expect(useCrownStore.getState().useLibraryAnatomy).toBe(false);
    const fitsBefore = fake.calls.filter((c) => c.job === 'fitCervicalRing').length;
    await toAnatomy();
    expect(fake.calls.filter((c) => c.job === 'fitCervicalRing').length).toBe(fitsBefore);
    expect(lastOp('crown-anatomy').params.anatomySource).toEqual({ origin: 'builtin', reason: 'notSelected', detail: null });
    expect(useCrownStore.getState().anatomy?.cervicalFit).toBeNull();
    await crownDesignEngine.runMorph();
    expect(lastCall<{ fixedVertexIndices?: number[] }>('morphAnatomy').fixedVertexIndices).toBeUndefined();
    await crownDesignEngine.constructShell();
    expect(lastCall<{ outerCervicalRing?: number[] }>('constructShell').outerCervicalRing).toBeUndefined();
  });

  it('with no captured neighbours, the placeholder boxes flank the fitted template emergence outline, not the margin', async () => {
    const boxMinX = () => {
      const p = lastCall<{ distalNeighborPositions: Float64Array }>('placeAnatomy').distalNeighborPositions;
      let m = Infinity;
      for (let i = 0; i < p.length; i += 3) m = Math.min(m, p[i]!);
      return m;
    };
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    // margin radius 1.2; emergence 0.651 (zirconia: 0.05 + 0.5 + 0.1 + 0.001); gap 0.1
    expect(boxMinX()).toBeCloseTo(1.2 + 0.651 + 0.1, 9);
    crownDesignEngine.setUseLibraryAnatomy(false);
    await crownDesignEngine.placeAnatomyAuto();
    expect(boxMinX()).toBeCloseTo(1.2 + 0.1, 9);
  });

  it('an asset without a cervical ring is not fitted: the built-in template, labelled noCervicalRing', async () => {
    fake.assetCervicalRing = null;
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    expect(fake.calls.some((c) => c.job === 'fitCervicalRing')).toBe(false);
    expect(lastPlace().libraryPositions[0]).not.toBe(40);
    expect(lastOp('crown-anatomy').params.anatomySource).toMatchObject({ origin: 'builtin', reason: 'noCervicalRing' });
    expect(opsNamed('crown-cervical-fit')).toBe(0);
  });

  it('a refused fit: the built-in template, the kernel reason named', async () => {
    fake.fitRefusal = 'ring-not-star-shaped';
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    expect(lastPlace().libraryPositions[0]).not.toBe(40);
    expect(lastOp('crown-anatomy').params.anatomySource).toMatchObject({ origin: 'builtin', reason: 'fitRefused', detail: expect.stringMatching(/ring-not-star-shaped/) });
    expect(opsNamed('crown-cervical-fit')).toBe(0);
  });

  it('a fit over the bound: the built-in template, the residual and the bound named', async () => {
    fake.fitErrorBoundMm = 0.08;
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    expect(lastPlace().libraryPositions[0]).not.toBe(40);
    expect(lastOp('crown-anatomy').params.anatomySource).toMatchObject({ origin: 'builtin', reason: 'fitOverBound', detail: expect.stringMatching(/80 µm.*50 µm/) });
    expect(opsNamed('crown-cervical-fit')).toBe(0);
  });

  it('a fitted template that does not cover the intaglio is refused (ADR-027): the built-in template, the count and the height named, journaled and shown', async () => {
    fake.intaglioCoverage = { uncoveredVertexCount: 1766, highestUncoveredMm: 3.2149, highestUncoveredPoint: [1, 2, 3] };
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    // The fit is given the crown's inner surface to check against.
    expect(lastCall<{ intaglioPositions?: Float64Array }>('fitCervicalRing').intaglioPositions?.[0]).toBe(2);
    expect(lastPlace().libraryPositions[0]).not.toBe(40);
    const source = { origin: 'builtin', reason: 'intaglioNotCovered', detail: '1766; 3.21 mm' };
    expect(lastOp('crown-anatomy').params.anatomySource).toEqual(source);
    expect(useCrownStore.getState().anatomy?.anatomySource).toEqual(source);
    expect(useCrownStore.getState().anatomy?.cervicalFit).toBeNull();
    // The built-in template has no further fallback and is not checked.
    expect(opsNamed('crown-anatomy')).toBe(1);
    expect(fake.calls.filter((c) => c.job === 'fitCervicalRing')).toHaveLength(1);
    expect(opsNamed('crown-cervical-fit')).toBe(0);
  });

  it('client-only mode: the built-in placeholder, labelled with why', async () => {
    useServerStatusStore.getState().setStatus('offline');
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    expect(fake.calls.some((c) => c.job === 'loadToothAsset')).toBe(false);
    expect(lastOp('crown-anatomy').params.anatomySource).toEqual({ origin: 'builtin', reason: 'offline', detail: null });
    expect(useCrownStore.getState().anatomy?.anatomySource).toEqual({ origin: 'builtin', reason: 'offline', detail: null });
  });

  it('an asset failing verification is never placed: the placeholder, with the error named', async () => {
    fake.failToothAsset = true;
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(restorationId);
    await toAnatomy();
    expect(lastPlace().libraryPositions[0]).not.toBe(40);
    expect(lastOp('crown-anatomy').params.anatomySource).toMatchObject({ origin: 'builtin', reason: 'verificationFailed' });
    expect(useCrownStore.getState().anatomy?.anatomySource).toMatchObject({ detail: expect.stringMatching(/^ToothMeshChecksumError/) });
  });
});

describe('crownDesign controller — coalesced journaling', () => {
  it('journals exactly one op per completed stage', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    expect(opsNamed('crown-inner-surface')).toBe(1);
    expect(opsNamed('crown-anatomy')).toBe(1);
    expect(opsNamed('crown-morph')).toBe(1); // initial morph
    expect(opsNamed('crown-shell')).toBe(1);
  });

  it('a LIVE strength preview journals nothing; the commit journals exactly one', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    const afterInitialMorph = opsNamed('crown-morph');

    // Drag: several live re-solves, zero journal entries.
    await crownDesignEngine.previewMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.8 });
    await crownDesignEngine.previewMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.6 });
    expect(opsNamed('crown-morph')).toBe(afterInitialMorph);

    // Release/commit: exactly one more coalesced op.
    await crownDesignEngine.commitMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.6 });
    expect(opsNamed('crown-morph')).toBe(afterInitialMorph + 1);
  });

  it('each sculpt stroke is one coalesced op that re-writes finalMesh', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    const shellHash1 = currentRestoration().stages.finalMesh;

    await crownDesignEngine.applySculptStroke({ center: [0, 0, 3], radiusMm: 0.5, strength: 0.1, brush: 'add' });
    await crownDesignEngine.applySculptStroke({ center: [0, 0, 3], radiusMm: 0.5, strength: 0.1, brush: 'smooth' });
    expect(opsNamed('crown-sculpt')).toBe(2);
    expect(currentRestoration().stages.finalMesh).not.toBe(shellHash1); // re-written
  });
});

describe('crownDesign controller — session guards + UI-only actions', () => {
  it('throws CrownNoSessionError when acting without a session', async () => {
    await expect(crownDesignEngine.runInnerSurface()).rejects.toBeInstanceOf(CrownNoSessionError);
    await expect(crownDesignEngine.runPrepDie()).rejects.toBeInstanceOf(CrownNoSessionError);
    await expect(crownDesignEngine.placeAnatomyAuto()).rejects.toBeInstanceOf(CrownNoSessionError);
  });

  it('previewMorphStrengths before a morph plan exists throws (order guard)', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await expect(
      crownDesignEngine.previewMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.5 }),
    ).rejects.toBeInstanceOf(CrownStageOrderError);
  });

  it('overlay/brush/strength setters publish UI state without journaling', () => {
    crownDesignEngine.start(restorationId);
    const before = caseStore.getDocument().history.length;
    crownDesignEngine.setInnerGhostVisible(false);
    crownDesignEngine.setContactHeatmapVisible(false);
    crownDesignEngine.setThicknessHeatmapVisible(false);
    crownDesignEngine.setBrush('smooth');
    crownDesignEngine.setBrushRadius(1.2);
    crownDesignEngine.setBrushStrength(0.25);
    crownDesignEngine.setOuterLock(false);
    crownDesignEngine.setStrength('antagonist', 0.4);
    crownDesignEngine.clearError();
    const s = useCrownStore.getState();
    expect(s.innerGhostVisible).toBe(false);
    expect(s.brush).toBe('smooth');
    expect(s.brushRadiusMm).toBe(1.2);
    expect(s.outerLock).toBe(false);
    expect(s.strengths.antagonist).toBe(0.4);
    expect(caseStore.getDocument().history.length).toBe(before); // no journal
  });

  it('exposes design render nodes (Float32, plus inner ghost) after stages run', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    const nodes = crownDesignEngine.getDesignRenderNodes();
    // main placed design + inner-surface ghost (ghost on by default).
    expect(nodes.length).toBe(2);
    expect(nodes[0]!.positions).toBeInstanceOf(Float32Array);
    expect(nodes.some((n) => n.opacity < 1)).toBe(true); // the ghost
  });

  it('a manual transform commit re-places the anatomy as one coalesced op (manual=true)', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    expect(useCrownStore.getState().anatomy?.manual).toBe(false);
    await crownDesignEngine.commitAnatomyTransform({ translationMm: [0.1, 0, 0] });
    expect(useCrownStore.getState().anatomy?.manual).toBe(true);
    expect(opsNamed('crown-anatomy')).toBe(2); // auto + one manual commit
  });

  it('applies a thickness heatmap colour buffer to the shell design node', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    const [main] = crownDesignEngine.getDesignRenderNodes();
    expect(main?.colors).toBeInstanceOf(Float32Array);
    // Turning the thickness overlay off drops the colours.
    crownDesignEngine.setThicknessHeatmapVisible(false);
    expect(crownDesignEngine.getDesignRenderNodes()[0]?.colors).toBeUndefined();
  });

  it('clear() ends the session and empties the design render nodes', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    crownDesignEngine.clear();
    expect(useCrownStore.getState().active).toBe(false);
    expect(crownDesignEngine.getDesignRenderNodes()).toEqual([]);
  });
});

describe('crownDesign controller — invalidation cascade (stale QC can never display)', () => {
  async function runToQc(): Promise<void> {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
  }

  it('CRITICAL: a sculpt stroke after a PASSED QC clears qc (report can never go stale-but-shown)', async () => {
    await runToQc();
    // Acknowledge the one failing gate so the report reads PASSED.
    await crownDesignEngine.acknowledgeGate('minWallThickness');
    expect(currentRestoration().qc?.passed).toBe(true);
    const finalMeshBefore = currentRestoration().stages.finalMesh;

    await crownDesignEngine.applySculptStroke({ center: [0, 0, 3], radiusMm: 0.5, strength: 0.1, brush: 'add' });

    const r = currentRestoration();
    // The sculpt re-wrote finalMesh AND invalidated the (now stale) QcReport.
    expect(r.stages.finalMesh).not.toBe(finalMeshBefore);
    expect(r.qc).toBeNull();
    expect(useCrownStore.getState().qc).toBeNull();
  });

  it('a morph re-commit invalidates the shell (finalMesh) AND qc', async () => {
    await runToQc();
    expect(currentRestoration().stages.finalMesh).toBeTypeOf('string');
    expect(currentRestoration().qc).not.toBeNull();

    await crownDesignEngine.commitMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.5 });

    const r = currentRestoration();
    expect(r.stages.finalMesh).toBeUndefined(); // shell hash cleared
    expect(r.qc).toBeNull();
    // Shell + QC are order-blocked again until the shell is reconstructed.
    expect(canRunStage('qc', r, STANDARD_ZIRCONIA_PROFILE)).toBe(false);
  });

  it('re-running the inner surface invalidates anatomy, morph, shell AND qc', async () => {
    await runToQc();
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    const r = currentRestoration();
    expect(r.stages.anatomyPlacement).toBeUndefined();
    expect(r.stages.morphState).toBeUndefined();
    expect(r.stages.finalMesh).toBeUndefined();
    expect(r.qc).toBeNull();
    expect(r.stages.innerSurface).toBeTypeOf('string'); // its own output stands
  });
});

describe('crownDesign controller — silent-failure defense at the QC call sites (P7-T1, the 19b sibling sweep)', () => {
  // The 19b shape: persisted stage hashes say "qc may run" (as after a page
  // reload) but the in-memory session has no shell — the pre-try session-shape
  // check used to throw its CrownStageOrderError BEFORE the try block, so the
  // click silently no-op'd. Both call sites must surface it VISIBLY.
  function persistStagesWithoutSession(qcReport: import('@dqcad/shared-types').QcReport | null): void {
    caseStore.updateRestoration(
      { ...currentRestoration(), stages: { ...currentRestoration().stages, finalMesh: 'persisted-shell-hash' }, qc: qcReport },
      { id: 'p', name: 'test-persist', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: new Date().toISOString() },
    );
  }
  const minimalReport: import('@dqcad/shared-types').QcReport = {
    gates: [{ gate: 'minWallThickness', passed: false, acknowledged: false, value: 0.3, threshold: 0.5, unit: 'mm', message: 'thin' }],
    passed: false,
    kernelVersion: 'test',
    profileVersion: 'test',
    journalHash: 'persisted-shell-hash',
  };

  it('runQc: a CrownStageOrderError from the session-shape check lands in the visible error state', async () => {
    crownDesignEngine.start(restorationId);
    persistStagesWithoutSession(null);

    await expect(crownDesignEngine.runQc()).rejects.toThrow(CrownStageOrderError);

    const store = useCrownStore.getState();
    expect(store.error).toMatch(/CrownStageOrderError/);
    expect(store.errorStage).toBe('qc');
    expect(store.busyStage).toBeNull();
  });

  it('acknowledgeGate: a CrownStageOrderError from the session-shape check lands in the visible error state', async () => {
    crownDesignEngine.start(restorationId);
    persistStagesWithoutSession(minimalReport);

    await expect(crownDesignEngine.acknowledgeGate('minWallThickness')).rejects.toThrow(CrownStageOrderError);

    const store = useCrownStore.getState();
    expect(store.error).toMatch(/CrownStageOrderError/);
    expect(store.errorStage).toBe('qc');
    expect(store.busyStage).toBeNull();
  });

  // P7-T1 fix round (review finding 1): the same class at the MID-WORKFLOW
  // actions — post-reload the stage gates pass from persisted hashes while the
  // session fields are null; the panel's fire-and-forget run() wrapper swallows
  // the rejection, so a pre-try throw is a silent no-op.
  it('runMorph: a CrownStageOrderError from the session-shape check lands in the visible error state', async () => {
    crownDesignEngine.start(restorationId);
    caseStore.updateRestoration(
      { ...currentRestoration(), stages: { ...currentRestoration().stages, anatomyPlacement: 'persisted-anatomy-hash' } },
      { id: 'p2', name: 'test-persist', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: new Date().toISOString() },
    );

    await expect(crownDesignEngine.runMorph()).rejects.toThrow(CrownStageOrderError);

    const store = useCrownStore.getState();
    expect(store.error).toMatch(/CrownStageOrderError/);
    expect(store.errorStage).toBe('morph');
    expect(store.busyStage).toBeNull();
  });

  it('constructShell: a CrownStageOrderError from the session-shape check lands in the visible error state', async () => {
    crownDesignEngine.start(restorationId);
    caseStore.updateRestoration(
      { ...currentRestoration(), stages: { ...currentRestoration().stages, morphState: 'persisted-morph-hash' } },
      { id: 'p3', name: 'test-persist', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: new Date().toISOString() },
    );

    await expect(crownDesignEngine.constructShell()).rejects.toThrow(CrownStageOrderError);

    const store = useCrownStore.getState();
    expect(store.error).toMatch(/CrownStageOrderError/);
    expect(store.errorStage).toBe('shell');
    expect(store.busyStage).toBeNull();
  });

  // H6 (the SAME 19b class the siblings above were hardened against, but at the
  // sculpt call site): post-reload `start()` rebuilds the session with
  // `shell: null` while persisted `stages.finalMesh` keeps the freeform gate
  // `allowed`, so the sculpt button is ENABLED. Before the fix the
  // `session.shell` null-check threw its CrownStageOrderError OUTSIDE the try,
  // so `failStage` never ran and the click was a fully silent no-op (no error
  // banner, no busy indicator) — the UI's fire-and-forget run() swallowed it.
  it('applySculptStroke: a CrownStageOrderError from the session-shape check lands in the visible error state', async () => {
    crownDesignEngine.start(restorationId);
    persistStagesWithoutSession(null);

    await expect(
      crownDesignEngine.applySculptStroke({ center: [0, 0, 3], radiusMm: 0.5, strength: 0.1, brush: 'add' }),
    ).rejects.toThrow(CrownStageOrderError);

    const store = useCrownStore.getState();
    expect(store.error).toMatch(/CrownStageOrderError/);
    expect(store.errorStage).toBe('freeform');
    expect(store.busyStage).toBeNull();
  });
});

describe('crownDesign controller — previewMorphStrengths worker-reject safety (MEDIUM)', () => {
  // Called fire-and-forget on every slider move; without a try/catch a worker
  // rejection leaves `morphBusy` stuck true forever (the "updating…" indicator
  // never clears) AND the error is swallowed by the panel's run() wrapper.
  it('a worker rejection surfaces the error and clears morphBusy (never stuck on)', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph(); // establishes the cached morph plan
    expect(useCrownStore.getState().morphBusy).toBe(false);

    fake.failResolveMorph = true;
    await expect(
      crownDesignEngine.previewMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.5 }),
    ).rejects.toThrow(/resolveMorph worker rejected/);

    const store = useCrownStore.getState();
    expect(store.morphBusy).toBe(false); // FAILS pre-fix: stuck true
    expect(store.error).toMatch(/MorphSolveError/); // FAILS pre-fix: swallowed
    expect(store.errorStage).toBe('morph');
  });
});

describe('crownDesign controller — HONEST failure surfacing', () => {
  it('a shell failure sets an error state and never writes finalMesh (QC stays blocked)', async () => {
    fake.failShell = true;
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();

    await expect(crownDesignEngine.constructShell()).rejects.toThrow();

    const store = useCrownStore.getState();
    // The honest error surface carries the failing error's CLASS NAME (the
    // shell's NonManifoldInputError), not just a generic message.
    expect(store.error).toMatch(/NonManifoldInputError/);
    expect(store.errorStage).toBe('shell');
    // The crown is NOT built — no finalMesh, and QC cannot run.
    expect(currentRestoration().stages.finalMesh).toBeUndefined();
    await expect(crownDesignEngine.runQc()).rejects.toBeInstanceOf(CrownStageOrderError);
    // No fake "passing" report was fabricated.
    expect(currentRestoration().qc).toBeNull();
  });
});

describe('crownDesign controller — material profile wiring (Feature #3)', () => {
  async function runToShell(): Promise<void> {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
  }

  function lastRunQcPayload(): Record<string, unknown> {
    const call = [...fake.calls].reverse().find((c) => c.job === 'runQc');
    if (!call) throw new Error('no runQc call captured');
    return call.payload as Record<string, unknown>;
  }

  it('the DEFAULT (unset material) case runs QC + exports with ZIRCONIA thresholds', async () => {
    await runToShell();
    await crownDesignEngine.runQc();
    expect(lastRunQcPayload().occlusalMinWallThicknessMm).toBe(
      STANDARD_ZIRCONIA_PROFILE.occlusalMinWallThicknessMm,
    );
    expect(crownDesignEngine.exportQcContext(restorationId)!.occlusalMinWallThicknessMm).toBe(
      STANDARD_ZIRCONIA_PROFILE.occlusalMinWallThicknessMm,
    );
  });

  it('choosing e.max makes QC + the export context use e.max thresholds/version (round-trips server pinning with NO 409)', async () => {
    await runToShell();
    // The picker's action: switch the case material to e.max.
    caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
    await crownDesignEngine.runQc();

    // 1. The QC run used e.max's DIVERGENT occlusal minimum (1.0, not 0.5)...
    const payload = lastRunQcPayload();
    expect(payload.occlusalMinWallThicknessMm).toBe(EMAX_LITHIUM_DISILICATE_PROFILE.occlusalMinWallThicknessMm);
    expect(payload.occlusalMinWallThicknessMm).toBe(1.0);
    // ...stamped with e.max's version (the QC/export profile-version agreement).
    expect(payload.profileVersion).toBe(EMAX_LITHIUM_DISILICATE_PROFILE.version);

    // 2. The export request context carries e.max's threshold values, so they
    //    equal the values the SERVER resolves from e.max@version (export-profile.ts
    //    verifyProfileThresholds) — i.e. no export-profile-threshold-mismatch (409).
    const ctx = crownDesignEngine.exportQcContext(restorationId)!;
    expect(ctx.occlusalMinWallThicknessMm).toBe(EMAX_LITHIUM_DISILICATE_PROFILE.occlusalMinWallThicknessMm);
    expect(ctx.connectorAreaTargetMm2).toBe(EMAX_LITHIUM_DISILICATE_PROFILE.connectorAreaMm2.anteriorMm2);
    expect(ctx.marginExclusionMm).toBe(EMAX_LITHIUM_DISILICATE_PROFILE.marginExclusionMm);
    // The crown wall minimum stays the SAVED restoration parameter (the server's
    // crown authority), independent of the profile.
    expect(ctx.minWallThicknessMm).toBe(currentRestoration().params.minWallThicknessMm);
  });
});

describe('crownDesign controller — QC is tied to the crown\'s own intaglio (Phase 15 Task 1)', () => {
  // The REAL jobs on a frustum crown: the check is geometry, a fake pool has none.
  const pool = new WorkerPool();
  afterAll(async () => {
    await pool.destroy();
  });

  /** A real crown up to the shell, on a closed frustum preparation. */
  async function buildRealShell(): Promise<string> {
    caseStore.resetForTests();
    crownDesignEngine.resetForTests();
    crownDesignEngine.__setPoolForTests(pool as unknown as RunnablePool);
    const die = buildFrustum(1.2, 0.8, 0.5, 2.0, 96, true, true);
    caseStore.registerImportedMesh({ contentHash: 'real-die', name: 'die.stl', format: 'stl', ...die, stats: STATS, report: REPORT, operations: [] });
    const node = caseStore.addSceneNode('real-die', 'prepDie');
    const restoration = createRestoration({ type: 'crown', teeth: [11], targetNodeId: node.id });
    caseStore.updateRestoration(
      { ...restoration, marginLines: { 11: { anchors: [], closed: true, resampledPoints: marginCircleVecs(0, 0, 1.2, 0.5, 96) } } },
      { id: 'm', name: 'margin-edit', params: {}, inputHashes: [], outputHashes: [], kernelVersion: 'test', timestamp: new Date(0).toISOString() },
    );
    setManufacturing(restoration.id, { method: 'notMilled' });
    crownDesignEngine.start(restoration.id);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomyAuto();
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    return restoration.id;
  }

  it('the relief bound told before the build is the one the build reports (ADR-028)', async () => {
    const id = await buildRealShell();
    const { id: profileId, version, checksum } = KNOWN_MILLING_PROFILES[0]!;
    setManufacturing(id, { method: 'milled', millingProfile: { id: profileId, version, checksum }, enlargementFactor: 1.25 });
    for (const pitchMm of [0.1, 0.08]) {
      const told = crownDesignEngine.toolReliefBoundAt(pitchMm)!;
      await crownDesignEngine.runInnerSurface({ pitchMm });
      const op = caseStore.getDocument().history.filter((o) => o.name === 'crown-inner-surface').at(-1)!;
      const reported = op.params['toolReliefErrorBoundMm'] as number;
      // Only the Float32 terms differ: the build knows the grid's corners.
      expect(Math.abs(told - reported)).toBeLessThan(1e-5);
    }
  }, 120_000);

  const qcOf = (id: string) => caseStore.getDocument().restorations.find((r) => r.id === id)!.qc;
  /** The middle of the intaglio's occlusal cap: the die's top + the cement gap. */
  const FIT_SURFACE_STROKE = { center: [0, 0, 2.05], radiusMm: 0.5, strength: 0.05, brush: 'add' } as const;

  /** A stroke on the crown's highest point, which is on the outer surface. */
  function outerStroke(id: string) {
    const { positions } = crownDesignEngine.finalMeshForExport(id)!;
    let top = 0;
    for (let i = 0; i < positions.length; i += 3) if (positions[i + 2]! > positions[top + 2]!) top = i;
    return { center: [positions[top]!, positions[top + 1]!, positions[top + 2]!] as [number, number, number], radiusMm: 0.5, strength: 0.05, brush: 'add' as const };
  }

  it('QC runs after a stroke on the outer surface with the fit surface locked', async () => {
    const id = await buildRealShell();
    await crownDesignEngine.applySculptStroke(outerStroke(id));
    expect(useCrownStore.getState().sculpt!.movedVertexCount).toBeGreaterThan(0);
    await crownDesignEngine.runQc();
    expect(qcOf(id)!.gates).toHaveLength(9);
  }, 120_000);

  it('QC measures the wall of the crown as it is after a stroke, and hands the server no other outer surface (C1)', async () => {
    const id = await buildRealShell();
    // This small crown is thinnest at its locked cervical rim, so the gate's value
    // stays; its message gives the occlusal wall.
    const occlusalWallUm = async () => {
      await crownDesignEngine.runQc();
      const { message } = qcOf(id)!.gates.find((g) => g.gate === 'minWallThickness')!;
      return Number(/occlusal (\d+) µm/.exec(message)![1]);
    };
    const before = await occlusalWallUm();
    // One stroke that lowers the whole outer surface by about 30 µm.
    await crownDesignEngine.applySculptStroke({ center: [0, 0, 1], radiusMm: 3, strength: 0.05, brush: 'remove' });
    expect(useCrownStore.getState().sculpt!.peakDisplacementMm).toBeGreaterThan(0.03);
    expect(await occlusalWallUm()).toBeLessThan(before - 15);
    expect(crownDesignEngine.exportQcContext(id)).not.toHaveProperty('outerSurfaceMesh');
  }, 120_000);

  it('QC refuses after an unlocked fit-surface stroke; rebuilding the shell clears it', async () => {
    const id = await buildRealShell();
    crownDesignEngine.setOuterLock(false);
    await crownDesignEngine.applySculptStroke(FIT_SURFACE_STROKE);
    expect(useCrownStore.getState().sculpt!.movedVertexCount).toBeGreaterThan(0);

    // The error crosses the worker boundary by name, not by class.
    await expect(crownDesignEngine.runQc()).rejects.toMatchObject({ name: 'IntaglioBindingError' });
    expect(useCrownStore.getState()).toMatchObject({ errorStage: 'qc', busyStage: null });
    expect(useCrownStore.getState().error).toMatch(/^IntaglioBindingError: /);
    expect(qcOf(id)).toBeNull();

    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
    expect(qcOf(id)!.gates).toHaveLength(9);
  }, 120_000);
});

describe('crownDesign controller — the milling choice (ADR-028)', () => {
  const [TILTING, AXIS_PARALLEL] = KNOWN_MILLING_PROFILES;
  const milled = (enlargementFactor = 1.25, { id, version, checksum } = TILTING!): Manufacturing => ({
    method: 'milled',
    millingProfile: { id, version, checksum },
    enlargementFactor,
  });
  const lastOp = (name: string) => caseStore.getDocument().history.filter((op) => op.name === name).at(-1)!;
  const lastPayload = (job: string) => fake.calls.filter((c) => c.job === job).at(-1)!.payload as Record<string, unknown>;
  const gateReason = () => useCrownStore.getState().gates.find((g) => g.stage === 'innerSurface')!.reason;

  async function runToQc(): Promise<void> {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
  }

  it('without a choice the intaglio is blocked, and no job is sent', async () => {
    const without = { ...currentRestoration() };
    delete without.manufacturing;
    caseStore.updateRestoration(without, { ...lastOp('margin-edit'), id: 'drop' });
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    expect(gateReason()).toBe('manufacturingNotChosen');
    await expect(crownDesignEngine.runInnerSurface()).rejects.toMatchObject({ reason: 'manufacturingNotChosen' });
    expect(fake.calls.some((c) => c.job === 'innerSurface')).toBe(false);
    setManufacturing(restorationId, { method: 'notMilled' });
    expect(gateReason()).toBeNull();
  });

  it('factor 1.25 on e.max blocks the intaglio', async () => {
    caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
    setManufacturing(restorationId, milled());
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    expect(gateReason()).toBe('enlargementFactorOutOfRange');
    await expect(crownDesignEngine.runInnerSurface()).rejects.toMatchObject({ reason: 'enlargementFactorOutOfRange' });
    // Not a silent click.
    expect(useCrownStore.getState()).toMatchObject({ errorStage: 'innerSurface', busyStage: null });
  });

  it('a milled crown sends the tool to the job and journals tool, factor and relief', async () => {
    setManufacturing(restorationId, milled());
    fake.reliefClipped = true;
    await runToQc();
    expect(lastPayload('innerSurface')['milling']).toEqual({
      tool: { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach: 'tilting' },
      marginExclusionMm: STANDARD_ZIRCONIA_PROFILE.marginExclusionMm,
    });
    expect(lastOp('crown-inner-surface').params).toMatchObject({
      millingProfileId: TILTING!.id,
      millingProfileVersion: TILTING!.version,
      enlargementFactor: 1.25,
      radiusMm: 0.4,
      maxOvercutMm: 0.1,
      addedVolumeMm3: 0.2,
      marginReliefClipped: true,
      toolReliefErrorBoundMm: 0.018,
    });
  });

  it('the extra gap is shown on the inner surface, on request, and is no journaled value', async () => {
    setManufacturing(restorationId, milled(1.25));
    await runToQc();
    expect(JSON.stringify(lastOp('crown-inner-surface').params)).not.toContain('overcutMm"');
    expect(useCrownStore.getState().inner?.toolRelief).toEqual({ maxOvercutMm: 0.1, marginReliefClipped: false });
    const ids = () => crownDesignEngine.getDesignRenderNodes().map((n) => n.id);
    expect(ids()).toContain(`crown-design-${restorationId}`);

    crownDesignEngine.setOvercutHeatmapVisible(true);
    expect(ids()).toEqual([`crown-overcut-${restorationId}`]);
    const colors = crownDesignEngine.getDesignRenderNodes()[0]!.colors!;
    const rgb = [0, 1, 2, 3].map((v) => Array.from(colors.subarray(v * 3, v * 3 + 3), (c) => Number(c.toFixed(2))));
    // Zero is blue, half of the largest gap white, the largest red.
    expect(rgb).toEqual([[0.1, 0.35, 0.85], [0.1, 0.35, 0.85], [1, 1, 1], [0.85, 0.15, 0.1]]);

    setManufacturing(restorationId, milled(1.25, AXIS_PARALLEL));
    expect(ids()).toEqual([]);
  });

  it('without an extra gap there is no heatmap: a range of 0 to 0 would be drawn white', async () => {
    fake.maxOvercutMm = 0;
    setManufacturing(restorationId, milled(1.25));
    await runToQc();
    crownDesignEngine.setOvercutHeatmapVisible(true);
    expect(crownDesignEngine.getDesignRenderNodes().map((n) => n.id)).toContain(`crown-design-${restorationId}`);
  });

  it.each([
    ['anatomy', () => crownDesignEngine.placeAnatomy(anatomyInput())],
    ['morph', () => crownDesignEngine.runMorph()],
    ['morph strengths', () => crownDesignEngine.commitMorphStrengths({ proximalMesial: 1, proximalDistal: 1, antagonist: 0.5 })],
    ['shell', () => crownDesignEngine.constructShell()],
    ['freeform', () => crownDesignEngine.applySculptStroke({ center: [0, 0, 0], radiusMm: 1, strength: 0.1, brush: 'add' })],
  ] as const)('the heatmap does not hide the result of a later stage (%s)', async (_stage, run) => {
    setManufacturing(restorationId, milled(1.25));
    await runToQc();
    crownDesignEngine.setOvercutHeatmapVisible(true);
    await run();
    expect(useCrownStore.getState().overcutHeatmapVisible).toBe(false);
    expect(crownDesignEngine.getDesignRenderNodes()[0]!.id).toBe(`crown-design-${restorationId}`);
  });

  it('the heatmap stays on through QC and a rebuild of the inner surface: neither has a surface it hides', async () => {
    setManufacturing(restorationId, milled(1.25));
    await runToQc();
    crownDesignEngine.setOvercutHeatmapVisible(true);
    await crownDesignEngine.runQc();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    expect(useCrownStore.getState().overcutHeatmapVisible).toBe(true);
  });

  it('a crown that is not milled has no extra gap to show', async () => {
    setManufacturing(restorationId, { method: 'notMilled' });
    await runToQc();
    crownDesignEngine.setOvercutHeatmapVisible(true);
    expect(useCrownStore.getState().inner?.toolRelief).toBeNull();
    expect(crownDesignEngine.getDesignRenderNodes().map((n) => n.id)).toContain(`crown-design-${restorationId}`);
    expect(crownDesignEngine.toolReliefBoundAt(0.05)).toBeNull();
  });

  it('the relief bound at a pitch is known before the build, and passes the gate limit where the pitch is coarse', () => {
    crownDesignEngine.start(restorationId);
    expect(crownDesignEngine.toolReliefBoundAt(0.02)).toBeNull(); // nothing chosen
    setManufacturing(restorationId, milled(1.25));
    expect(crownDesignEngine.toolReliefBoundAt(0.02)!).toBeLessThan(TOOL_ACCESS_GATE_THRESHOLD_MM);
    expect(crownDesignEngine.toolReliefBoundAt(0.05)!).toBeGreaterThan(TOOL_ACCESS_GATE_THRESHOLD_MM);
    for (const pitch of [0, -1, Number.NaN]) expect(crownDesignEngine.toolReliefBoundAt(pitch)).toBeNull();
  });

  it('QC, its re-run on an acknowledgment, and the export context carry the same toolAccess', async () => {
    setManufacturing(restorationId, milled(1.25, AXIS_PARALLEL));
    await runToQc();
    const toolAccess = { radiusMm: 0.4, approach: 'axisParallel', marginReliefClipped: false };
    expect(lastPayload('runQc')['toolAccess']).toEqual(toolAccess);
    replaceReport();
    await crownDesignEngine.acknowledgeGate('minWallThickness');
    expect(lastPayload('runQc')).toMatchObject({ toolAccess, acknowledgedGates: ['minWallThickness'] });
    expect(crownDesignEngine.exportQcContext(restorationId)!.toolAccess).toEqual(toolAccess);
  });

  it('QC, its re-run on an acknowledgment, and the export context hold the crown to the gaps it was built with', async () => {
    const gaps = { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3 };
    await runToQc();
    expect(lastOp('crown-inner-surface').params).toMatchObject(gaps);
    expect(lastPayload('runQc')['cementGap']).toEqual({ ...gaps, overcutMm: 0 });

    setManufacturing(restorationId, milled(1.25));
    await runToQc();
    const cementGap = { ...gaps, overcutMm: lastOp('crown-inner-surface').params['maxOvercutMm'] };
    expect(cementGap.overcutMm).toBe(0.1);
    expect(lastPayload('runQc')['cementGap']).toEqual(cementGap);
    replaceReport();
    await crownDesignEngine.acknowledgeGate('minWallThickness');
    expect(lastPayload('runQc')).toMatchObject({ cementGap, acknowledgedGates: ['minWallThickness'] });
    expect(crownDesignEngine.exportQcContext(restorationId)!.cementGap).toEqual(cementGap);
  });

  it('"not milled": the job, the op, QC and the export context are those of before', async () => {
    await runToQc();
    expect(lastPayload('innerSurface')).not.toHaveProperty('milling');
    expect(Object.keys(lastOp('crown-inner-surface').params)).toEqual([
      'restorationId', 'tooth', 'pitchMm', 'marginalGapMm', 'cementGapMm', 'spacerStartMm', 'blendWidthMm', 'errorBoundMm',
    ]);
    expect(lastPayload('runQc')).not.toHaveProperty('toolAccess');
    expect(crownDesignEngine.exportQcContext(restorationId)).not.toHaveProperty('toolAccess');
  });

  it('a new choice drops the intaglio, everything after it, QC and its acknowledgments; the die stays', async () => {
    await runToQc();
    await crownDesignEngine.acknowledgeGate('minWallThickness');
    const opsBefore = caseStore.getDocument().history.length;
    setManufacturing(restorationId, milled());
    const r = currentRestoration();
    expect(Object.keys(r.stages)).toEqual(['prepDie']);
    expect(r.qc).toBeNull();
    expect(caseStore.getDocument().history.slice(opsBefore).map((op) => op.name)).toEqual(['crown-manufacturing']);
    // Nothing of the old crown is left in the session either.
    expect(crownDesignEngine.finalMeshForExport(restorationId)).toBeNull();
    expect(crownDesignEngine.exportQcContext(restorationId)).toBeNull();
    expect(crownDesignEngine.getDesignRenderNodes()).toEqual([]);
    expect(useCrownStore.getState()).toMatchObject({ inner: null, anatomy: null, morph: null, shell: null, qc: null, nextStage: 'innerSurface' });
  });

  it('refuses a new choice while a stage runs: its result would belong to the old one', async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    const running = crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    expect(() => setManufacturing(restorationId, milled())).toThrow(/running/);
    await running;
    expect(currentRestoration().manufacturing).toEqual({ method: 'notMilled' });
  });

  it('a material the factor does not fit, chosen afterwards, blocks QC with a visible reason', async () => {
    setManufacturing(restorationId, milled());
    await runToQc();
    caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
    await expect(crownDesignEngine.runQc()).rejects.toMatchObject({ reason: 'enlargementFactorOutOfRange' });
    // The old report is gone, so there is nothing to acknowledge.
    expect(currentRestoration().qc).toBeNull();
    await expect(crownDesignEngine.acknowledgeGate('minWallThickness')).rejects.toBeInstanceOf(CrownStageOrderError);
    expect(useCrownStore.getState().errorStage).toBe('qc');
  });

  it('the gates follow the material, both ways (r1 I2)', async () => {
    setManufacturing(restorationId, milled());
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    const innerGate = () => useCrownStore.getState().gates.find((g) => g.stage === 'innerSurface')!;
    expect(innerGate()).toMatchObject({ allowed: true, reason: null });
    caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
    expect(innerGate()).toMatchObject({ allowed: false, reason: 'enlargementFactorOutOfRange' });
    expect(useCrownStore.getState().nextStage).toBeNull();
    caseStore.setMaterialProfile(STANDARD_ZIRCONIA_PROFILE.id);
    expect(innerGate()).toMatchObject({ allowed: true, reason: null });
    expect(useCrownStore.getState().nextStage).toBe('innerSurface');
  });

  it('a change of the material also takes the old report off the panel', async () => {
    await runToQc();
    caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
    expect(currentRestoration().qc).toBeNull();
    expect(useCrownStore.getState().qc).toBeNull();
  });
});

describe('crownDesign controller — a result that comes too late (ADR-028, r1 I1)', () => {
  const { id, version, checksum } = KNOWN_MILLING_PROFILES[0]!;
  const milled: Manufacturing = { method: 'milled', millingProfile: { id, version, checksum }, enlargementFactor: 1.25 };
  const STRENGTHS = { proximalMesial: 1, proximalDistal: 1, antagonist: 0.5 };
  const journal = () => caseStore.getDocument().history.map((op) => op.name);

  /** Holds the next result of `job` back until `release`. */
  function holdBack(job: string): { begun: Promise<void>; release: () => void } {
    let release!: () => void;
    let begin!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const begun = new Promise<void>((resolve) => (begin = resolve));
    let held = false;
    const run = fake.run as (...args: unknown[]) => Promise<unknown>;
    crownDesignEngine.__setPoolForTests({
      run: async (...args: unknown[]) => {
        const result = await run(...args);
        if (args[0] === job && !held) {
          held = true;
          begin();
          await released;
        }
        return result;
      },
    } as unknown as RunnablePool);
    return { begun, release };
  }

  /** Every stage, in order: its job, and how the panel runs it. */
  const STAGES: readonly (readonly [string, string, () => Promise<void>])[] = [
    ['prepDie', 'extractPrepDie', () => crownDesignEngine.runPrepDie()],
    ['innerSurface', 'innerSurface', () => crownDesignEngine.runInnerSurface({ pitchMm: 0.1 })],
    ['anatomy', 'placeAnatomy', () => crownDesignEngine.placeAnatomy(anatomyInput())],
    ['morph', 'morphAnatomy', () => crownDesignEngine.runMorph()],
    ['morph', 'resolveMorph', () => crownDesignEngine.commitMorphStrengths(STRENGTHS)],
    ['shell', 'constructShell', () => crownDesignEngine.constructShell()],
    ['freeform', 'applySculptStroke', () => crownDesignEngine.applySculptStroke({ center: [0, 0, 0], radiusMm: 1, strength: 0.1, brush: 'add' })],
    ['qc', 'runQc', () => crownDesignEngine.runQc()],
    ['qc', 'runQc', () => {
      replaceReport(); // else no job runs
      return crownDesignEngine.acknowledgeGate('minWallThickness');
    }],
  ];

  async function runBefore(index: number): Promise<void> {
    crownDesignEngine.start(restorationId);
    for (const [, , run] of STAGES.slice(0, index)) await run();
  }

  it.each(STAGES.map(([stage, job], index) => ({ stage, job, index })))(
    '$stage ($job, step $index): closed, another choice, opened again: nothing is stored, and the panel says so',
    async ({ stage, job, index }) => {
      await runBefore(index);
      const { begun, release } = holdBack(job);
      const running = STAGES[index]![2]();
      const settled = expect(running).rejects.toMatchObject({ name: 'CrownDesignChangedError', stage });
      await begun;
      crownDesignEngine.clear();
      setManufacturing(restorationId, milled);
      crownDesignEngine.start(restorationId);
      const [before, ops] = [currentRestoration(), journal()];
      release();
      await settled;
      expect(currentRestoration()).toBe(before);
      expect(journal()).toEqual(ops);
      expect(useCrownStore.getState()).toMatchObject({ errorStage: stage, inner: null, anatomy: null, morph: null, shell: null, qc: null });
      expect(useCrownStore.getState().error).toMatch(/^CrownDesignChangedError: /);
    },
  );

  it('opened again with the same choice: still discarded, the new session has not built it', async () => {
    await runBefore(1);
    const { begun, release } = holdBack('innerSurface');
    const settled = expect(crownDesignEngine.runInnerSurface({ pitchMm: 0.1 })).rejects.toMatchObject({ name: 'CrownDesignChangedError' });
    await begun;
    crownDesignEngine.start(restorationId);
    release();
    await settled;
    expect(currentRestoration().stages.innerSurface).toBeUndefined();
  });

  it('a late result does not end the stage that runs in the new session', async () => {
    await runBefore(1);
    const inner = holdBack('innerSurface');
    const settled = expect(crownDesignEngine.runInnerSurface({ pitchMm: 0.1 })).rejects.toMatchObject({ name: 'CrownDesignChangedError' });
    await inner.begun;
    crownDesignEngine.start(restorationId);
    const die = holdBack('extractPrepDie');
    const preparing = crownDesignEngine.runPrepDie();
    await die.begun;
    inner.release();
    await settled;
    expect(useCrownStore.getState().busyStage).toBe('prepDie');
    die.release();
    await preparing;
  });

  it('a preview that lands while the intaglio is built does not open the way for another choice', async () => {
    await runBefore(4);
    const preview = holdBack('resolveMorph');
    const previewing = crownDesignEngine.previewMorphStrengths(STRENGTHS);
    await preview.begun;
    const inner = holdBack('innerSurface');
    const running = crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await inner.begun;
    preview.release();
    await previewing;
    expect(useCrownStore.getState()).toMatchObject({ busyStage: 'innerSurface', morphBusy: false });
    expect(() => setManufacturing(restorationId, milled)).toThrow(/running/);
    inner.release();
    await running;
    expect(currentRestoration().manufacturing).toEqual({ method: 'notMilled' });
    expect(useCrownStore.getState().morph).toBeNull();
  });

  it('nor does a preview that fails meanwhile', async () => {
    await runBefore(4);
    fake.failResolveMorph = true;
    const inner = holdBack('innerSurface');
    const running = crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await inner.begun;
    await expect(crownDesignEngine.previewMorphStrengths(STRENGTHS)).rejects.toThrow('resolveMorph');
    expect(useCrownStore.getState()).toMatchObject({ busyStage: 'innerSurface', morphBusy: false, errorStage: 'morph' });
    inner.release();
    await running;
  });

  it('a preview that lands after a new choice does not bring the old morph back (r1 minor 2)', async () => {
    await runBefore(4);
    const { begun, release } = holdBack('resolveMorph');
    const previewing = crownDesignEngine.previewMorphStrengths(STRENGTHS);
    await begun;
    setManufacturing(restorationId, milled);
    release();
    await previewing;
    expect(useCrownStore.getState()).toMatchObject({ morph: null, morphBusy: false });
    expect(crownDesignEngine.getDesignRenderNodes()).toEqual([]);
  });

  it('a material changed while the intaglio is built for a tool, or QC runs: discarded', async () => {
    setManufacturing(restorationId, milled);
    for (const [index, job] of [[1, 'innerSurface'], [7, 'runQc']] as const) {
      caseStore.setMaterialProfile(STANDARD_ZIRCONIA_PROFILE.id);
      await runBefore(index);
      const { begun, release } = holdBack(job);
      const settled = expect(STAGES[index]![2]()).rejects.toMatchObject({ name: 'CrownDesignChangedError' });
      await begun;
      caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
      const ops = journal();
      release();
      await settled;
      expect(journal()).toEqual(ops);
      expect(currentRestoration().qc).toBeNull();
    }
  });

  it('a neighbour captured for a closed crown is not stored', async () => {
    await runBefore(1);
    const { begun, release } = holdBack('extractNeighbourRegion');
    const node = caseStore.addSceneNode('die', 'upperJaw');
    expect(node.role).toBe('upperJaw');
    const settled = expect(crownDesignEngine.captureNeighbour('mesial', [1, 0, 0])).rejects.toMatchObject({ name: 'CrownDesignChangedError' });
    await begun;
    crownDesignEngine.start(restorationId);
    const ops = journal();
    release();
    await settled;
    expect(journal()).toEqual(ops);
  });

  /** The case has an arch scan, so that a neighbour can be captured. */
  function captureMesial(x = 1): Promise<void> {
    if (!caseStore.getDocument().scene.some((n) => n.role === 'upperJaw')) caseStore.addSceneNode('die', 'upperJaw');
    return crownDesignEngine.captureNeighbour('mesial', [x, 0, 0]);
  }

  it.each(STAGES.map(([stage, job], index) => ({ stage, job, index })).slice(2))(
    '$stage ($job, step $index): a neighbour captured meanwhile drops what the stage started from, so its result is discarded',
    async ({ stage, job, index }) => {
      await runBefore(index);
      const { begun, release } = holdBack(job);
      const settled = expect(STAGES[index]![2]()).rejects.toMatchObject({ name: 'CrownDesignChangedError', stage });
      await begun;
      await captureMesial();
      const [before, ops] = [currentRestoration(), journal()];
      expect(Object.keys(before.stages)).toEqual(['prepDie', 'innerSurface']);
      release();
      await settled;
      expect(currentRestoration()).toBe(before);
      expect(journal()).toEqual(ops);
      expect(useCrownStore.getState()).toMatchObject({ busyStage: null, errorStage: stage, anatomy: null, morph: null, shell: null, qc: null });
    },
  );

  it.each(STAGES.map(([stage, job], index) => ({ stage, job, index })).slice(1))(
    '$stage ($job, step $index): the die prepared again meanwhile: discarded',
    async ({ stage, job, index }) => {
      await runBefore(index);
      const { begun, release } = holdBack(job);
      const settled = expect(STAGES[index]![2]()).rejects.toMatchObject({ name: 'CrownDesignChangedError', stage });
      await begun;
      await crownDesignEngine.runPrepDie();
      const before = currentRestoration();
      release();
      await settled;
      expect(currentRestoration()).toBe(before);
      expect(Object.keys(before.stages)).toEqual(['prepDie']);
    },
  );

  it('a captured neighbour is not replaced by the replay of an older capture that ends later', async () => {
    await runBefore(2);
    await captureMesial(1);
    crownDesignEngine.start(restorationId); // as after a reload: the capture is replayed from the journal
    const { begun, release } = holdBack('extractNeighbourRegion');
    const placing = crownDesignEngine.placeAnatomyAuto();
    await begun;
    await captureMesial(2);
    release();
    await placing;
    const anatomy = caseStore.getDocument().history.filter((op) => op.name === 'crown-anatomy').at(-1)!;
    expect(anatomy.inputHashes).toContain('region-22');
    expect(anatomy.inputHashes).not.toContain('region-21');
  });

  it('a proximal contact whose neighbour has no known origin is refused, not taken for the patient\'s', async () => {
    await runBefore(3); // `anatomyInput()` names no neighbour and no provenance
    fake.withProximalContact = true;
    const ops = journal();
    await expect(crownDesignEngine.runMorph()).rejects.toThrow(/proximalMesial.*provenance/);
    expect(journal()).toEqual(ops);
    expect(currentRestoration().stages.morphState).toBeUndefined();
    expect(useCrownStore.getState()).toMatchObject({ busyStage: null, errorStage: 'morph', morph: null });
  });

  it('loading a case ends the session, also when it is the same case (r1 minor 1)', async () => {
    setManufacturing(restorationId, milled);
    await runBefore(7);
    const saved = structuredClone(caseStore.getDocument());
    caseStore.loadDocument({
      ...saved,
      restorations: saved.restorations.map((r) => ({ ...r, manufacturing: { method: 'notMilled' as const } })),
    });
    expect(useCrownStore.getState()).toMatchObject({ active: false, restorationId: null });
    expect(crownDesignEngine.exportQcContext(restorationId)).toBeNull();
    await expect(crownDesignEngine.runQc()).rejects.toBeInstanceOf(CrownNoSessionError);
    expect(fake.calls.some((c) => c.job === 'runQc')).toBe(false);
  });
});

describe('crownDesign controller — an acknowledgment repeats QC only if something changed', () => {
  const qcRuns = () => fake.calls.filter((c) => c.job === 'runQc').length;
  const acknowledge = () => crownDesignEngine.acknowledgeGate('minWallThickness');

  beforeEach(async () => {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
  });

  it('unchanged: no job, and the report and the journal entry are those of a rerun', async () => {
    const before = currentRestoration().qc!;
    const outcome = () => {
      const { params, inputHashes, outputHashes, name } = caseStore.getDocument().history.at(-1)!;
      return { qc: currentRestoration().qc, shown: useCrownStore.getState().qc, params, inputHashes, outputHashes, name };
    };
    await acknowledge();
    expect(qcRuns()).toBe(1);
    expect(useCrownStore.getState().busyStage).toBeNull();
    const reused = outcome();
    replaceReport(structuredClone(before));
    await acknowledge();
    expect(qcRuns()).toBe(2);
    expect(reused).toEqual(outcome());
    expect(reused).toMatchObject({ name: 'crown-qc-ack', qc: { passed: true } });
  });

  it('a second acknowledgment builds on the first, without a job', async () => {
    await acknowledge();
    await acknowledge();
    expect(qcRuns()).toBe(1);
    expect(currentRestoration().qc!.passed).toBe(true);
  });

  it.each([
    ['the shell', async () => {
      const { qc } = currentRestoration();
      await crownDesignEngine.applySculptStroke({ center: [0, 0, 0], radiusMm: 1, strength: 0.1, brush: 'add' });
      replaceReport(qc!);
    }],
    ['the material', () => {
      const { qc } = currentRestoration();
      caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id);
      replaceReport(qc!);
    }],
    ['the milling choice', () => replaceReport(currentRestoration().qc!, { manufacturing: { method: 'notMilled' } })],
    ['the kernel version', () => replaceReport({ ...currentRestoration().qc!, kernelVersion: '0.0.1' })],
    ['the profile version', () => replaceReport({ ...currentRestoration().qc!, profileVersion: '0.0.1' })],
    ['the hash in the report', () => replaceReport({ ...currentRestoration().qc!, journalHash: 'other' })],
  ] as const)('%s changed: QC runs again', async (_, change) => {
    await change();
    await acknowledge();
    expect(qcRuns()).toBe(2);
    expect(currentRestoration().qc!.gates[1]).toMatchObject({ gate: 'minWallThickness', acknowledged: true });
  });
});

describe('crownDesign controller — a long QC run', () => {
  /** Runs QC on a pool whose job reports progress by hand and ends when told to,
   * or with JobCancelledError on the abort signal, as the real pool's does. */
  async function longQc(): Promise<{ opts: RunJobOptions; ended: Promise<unknown> }> {
    crownDesignEngine.start(restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: 0.1 });
    await crownDesignEngine.placeAnatomy(anatomyInput());
    await crownDesignEngine.runMorph();
    await crownDesignEngine.constructShell();
    let opts!: RunJobOptions;
    crownDesignEngine.__setPoolForTests({
      run: (_job: string, _payload: unknown, given: RunJobOptions) => {
        opts = given;
        return new Promise((_, reject) => given.signal!.addEventListener('abort', () => reject(new JobCancelledError())));
      },
    } as unknown as RunnablePool);
    const ended = crownDesignEngine.runQc().catch((error: unknown) => error);
    return { opts, ended };
  }

  it('publishes its progress', async () => {
    const { opts } = await longQc();
    opts.onProgress!(0.42);
    expect(useCrownStore.getState()).toMatchObject({ busyStage: 'qc', progress: 0.42 });
    expect(opts.signal!.aborted).toBe(false);
  });

  it.each([
    ['the crown is closed', () => crownDesignEngine.clear()],
    ['the crown is opened again', () => crownDesignEngine.start(restorationId)],
    ['the material changes', () => caseStore.setMaterialProfile(EMAX_LITHIUM_DISILICATE_PROFILE.id)],
  ])('is cancelled when %s, and its progress is not shown', async (_, discard) => {
    const { opts, ended } = await longQc();
    discard();
    opts.onProgress!(0.42);
    expect(opts.signal!.aborted).toBe(true);
    expect(useCrownStore.getState().progress).not.toBe(0.42);
    expect(await ended).toMatchObject({ name: 'CrownDesignChangedError', stage: 'qc' });
  });
});
