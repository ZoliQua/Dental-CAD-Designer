// apps/client/src/engine/cavityDesign.ts
//
// Phase 5 Task 8 — the inlay/onlay (cavity) design workflow CONTROLLER. The
// cavity analogue of engine/crownDesign.ts: imperative, engine layer, the SOLE
// client-side orchestrator of the cavity pipeline stages (T3–T7's REGISTERED
// worker jobs) in the fixed order enforced by engine/cavityWorkflow.ts. It:
//   1. dispatches the already-deterministic cavity worker jobs
//      (cavityInnerSurface, cavityOcclusalPatch, cavityProximalContact,
//      cavityShell, runInlayQc) through the WorkerPool — adding NO new
//      nondeterminism of its own;
//   2. enforces stage order (consults `canRunCavityStage` before every dispatch,
//      throwing `CavityStageOrderError` on a premature call);
//   3. content-addresses each stage's output mesh (the `hashMesh` job) and writes
//      the hash into `Restoration.stages` (`fitSurface`/`occlusalPatch`/
//      `proximalContacts`/`cuspCoverage`/`finalMesh`);
//   4. JOURNALS every completed stage as ONE COALESCED `Operation` (never
//      per-frame spam), mirroring engine/crownDesign.ts;
//   5. publishes an ephemeral UI snapshot to state/cavityStore.ts after every
//      change (committed hashes/QcReport flow through the case document);
//   6. surfaces a stage FAILURE HONESTLY (an error state; it NEVER writes a
//      stage hash/qc for a stage that failed, so a broken restoration can never
//      masquerade as a completed one — the P4 honest-failure invariant).
//
// Layer rule: engine may import kernel-workers / state / shared-types /
// clinical-profiles only (never kernel, cad-pipeline, Three.js). The kernel
// payload types are matched STRUCTURALLY here (the worker payload types are
// interfaces, so a plain object with the right fields satisfies WorkerPool.run's
// inferred payload type without importing the nominal kernel type name — the
// same layer-boundary convention crownDesign.ts documents).
import { KERNEL_VERSION, type JobName, type JobPayloadMap, type JobResultMap, type RunJobOptions } from '@dqcad/kernel-workers';
import { DEFAULT_OFFSET_VOXEL_PITCH_MM, type MaterialProfile } from '@dqcad/clinical-profiles';
import {
  NEIGHBOUR_CAPTURE_OP,
  type FdiTooth,
  type GeometryProvenance,
  type NeighbourSide,
  type Operation,
  type QcReport,
  type Restoration,
  type RestorationParams,
  type Vec3,
} from '@dqcad/shared-types';
import { caseStore } from './caseStore';
import { resolveFullMaterialProfile, resolveProfileVersion } from './materialProfile';
import {
  type CavityStage,
  canRunCavityStage,
  cavityDownstreamInvalidations,
  firstCavityOutline,
  nextRunnableCavityStage,
  cavityWorkflowGates,
} from './cavityWorkflow';
import { flattenLoop, boxMesh } from './crownGeometry';
import { indicesJson, loopJson, meshJson, type InlayExportQcContext } from './exportContext';
import { getPool } from './workers';
import {
  adjacentTeeth,
  captureMatchesDesign,
  findArchScan,
  latestNeighbourCapture,
  runNeighbourCapture,
  type CapturedNeighbour,
} from './neighbourCapture';
import type { CaptureState, CaptureSummary } from '../state/neighbourCaptureStore';
import { useCavityStore, type CavityStageGateSnapshot } from '../state/cavityStore';
import { useCaseStore } from '../state/caseStore';
import { detHypot } from '@dqcad/kernel-workers';

/** Minimal structural view of a pool that can dispatch a job (`WorkerPool`
 * satisfies it; node-lane tests inject a fake implementing exactly this). */
export interface RunnablePool {
  run<J extends JobName>(jobName: J, payload: JobPayloadMap[J], opts?: RunJobOptions): Promise<JobResultMap[J]>;
}

/** Blend width (mm) between the marginal-gap and cement-gap zones of the cavity
 * fit surface — an ALGORITHMIC smoothing parameter (not a clinical default; the
 * clinical gaps come from the material profile / `RestorationParams`). Matches
 * the T3/T6 fixture value. Journaled. */
const CAVITY_FIT_BLEND_WIDTH_MM = 0.3;

/**
 * The cavity min-wall MARGINAL-TRANSITION band width (mm) wired into the LIVE
 * `runInlayQc` call — the inlay/onlay analogue of the crown's `marginExclusionMm`
 * feather, but sized for the cavity's much larger cavosurface CONVERGENCE WEDGE,
 * and BRANCHED ON RESTORATION TYPE (Task 9 review fix — a single unconditional
 * 1.3 previously applied to onlays too, narrower than the T7-derived band):
 *
 *   - INLAY → **1.3 mm** (Task 6 derivation, measured on the MOD fixture): the
 *     fit↔patch global minimum is ALWAYS the convergence wedge (≈0.88 µm/µm from
 *     the outline), so the band must clear it — below ~1.2 mm the wedge leaks in
 *     and confounds the structural measurement; above ~1.5 mm the shallow-cavity
 *     variant over-excludes to 0 samples. 1.3 is the measured separator, pinned
 *     by the inlay-shell-acceptance golden (`MARGIN_EXCL = 1.3`).
 *   - ONLAY → **1.8 mm** (Task 7 derivation): the broad covered cusp's
 *     convergence wedge is WIDER — below ~1.6 mm it leaks into the region-scoped
 *     coverage minimum and confounds the healthy/thin cusp-coverage separation.
 *     1.8 is the measured separator, pinned by the onlay-acceptance golden
 *     (`MARGIN_EXCL = 1.8`).
 *
 * WHERE THE NUMBERS LIVE & WHY NOT THE 0.2 mm CROWN FEATHER: an inlay/onlay
 * closes along its ENTIRE cavity outline (not a single cervical margin), so the
 * fit-surface ↔ occlusal-patch convergence wedge — the restoration feathering to
 * the cavosurface margin (the marginal-seal region, governed by `marginFit`) —
 * wraps the whole perimeter and is ~one restoration-thickness wide, NOT the
 * crown's 0.2 mm finish-line feather. These are GEOMETRY-DERIVED bands documented
 * in the Task 6/7 reports + the acceptance goldens.
 *
 * PHASE 6 TASK 1 — the reviewer item is now DONE: these bands are PROMOTED into
 * `clinical-profiles` as dedicated `inlayMarginExclusionMm` (1.3) /
 * `onlayMarginExclusionMm` (1.8) fields (versioned + checksummed, the T1
 * discipline).
 *
 * FEATURE #3: the band rides into `runInlayQc` + the export context (the server
 * re-derives it from `profile.inlay/onlayMarginExclusionMm`), so it is a
 * per-material GATE field and comes from the SELECTED profile — not hardcoded
 * zirconia. Both shipped profiles happen to carry identical 1.3/1.8 bands today
 * (the bands are geometry-derived, hence currently material-independent), so
 * this is bit-identical for the current registry and the acceptance goldens do
 * NOT move; the picker still makes it material-correct for any future profile.
 */
export function cavityMarginExclusionMm(
  restorationType: 'inlay' | 'onlay',
  profile: MaterialProfile,
): number {
  return restorationType === 'onlay'
    ? profile.onlayMarginExclusionMm
    : profile.inlayMarginExclusionMm;
}

/** The proximal-contact NEIGHBOUR gap (mm) for the synthetic reference boxes —
 * mirrors the inlay-shell-acceptance golden's `gap = 0.1`. */
const NEIGHBOUR_GAP_MM = 0.1;

/** Thrown when a stage method is called before its prerequisite stage produced
 * its output — the order-enforcement guard. */
export class CavityStageOrderError extends Error {
  constructor(
    readonly stage: CavityStage,
    readonly reason: string,
  ) {
    super(`cavityDesign: stage "${stage}" cannot run yet (${reason})`);
    this.name = 'CavityStageOrderError';
  }
}

/** Thrown when a session action is attempted with no active restoration. */
export class CavityNoSessionError extends Error {
  constructor() {
    super('cavityDesign: no active cavity-design session (call start() first)');
    this.name = 'CavityNoSessionError';
  }
}

/** Thrown when a cavity session is started for a non-cavity restoration type. */
export class NonCavityRestorationError extends Error {
  constructor(readonly type: string) {
    super(`cavityDesign: restoration type "${type}" is not a cavity restoration (inlay/onlay only)`);
    this.name = 'NonCavityRestorationError';
  }
}

interface DerivedMesh {
  positions: Float64Array;
  indices: Uint32Array;
  contentHash: string;
}

/** Structural mirror of `@dqcad/cad-pipeline`'s `ContactResidualInput`. */
interface ContactResidualInput {
  kind: 'proximalMesial' | 'proximalDistal';
  targetPenetrationMm: number;
  achievedSignedDistanceMm: number;
  contactResidualMm: number;
  regionResidualMm: number;
  clampBound: boolean;
  /** ADR-022 — the neighbour geometry's provenance (fails the gate closed
   * unless `case`). */
  provenance: GeometryProvenance;
  /** Why a `placeholder` neighbour stands in (Phase 9 Task 3). */
  standInReason?: 'no-neighbour-geometry' | 'not-captured';
  /** A captured neighbour's window-border band (mm). */
  neighbourWindowBandMm?: number;
}

/**
 * ADR-022: a proximal box with no neighbour captured from the case's arch
 * scan adapts to a synthetic box — journaled, disclosed, and carried into the
 * contact gate, which fails closed on it.
 */
const CAVITY_NEIGHBOUR_PROVENANCE: GeometryProvenance = 'placeholder';

/** Thrown when a neighbour capture is asked for but the case has no arch
 * scan of the tooth's jaw. */
export class CavityCaptureUnavailableError extends Error {
  constructor() {
    super('cavityDesign: the case has no arch scan of this jaw to capture a neighbour from');
    this.name = 'CavityCaptureUnavailableError';
  }
}

/** A journaled capture re-run on reload produced a different region hash. */
export class CavityCaptureReplayMismatchError extends Error {
  constructor(side: NeighbourSide, journaled: string, replayed: string) {
    super(`cavityDesign: replaying the journaled ${side} capture gave ${replayed}, not the journaled ${journaled}`);
    this.name = 'CavityCaptureReplayMismatchError';
  }
}

/** Structural mirror of `@dqcad/cad-pipeline`'s `CoverageDivider`. */
export interface CoverageDivider {
  pointMm: Vec3;
  normalMm: Vec3;
  /** ADR-022 — where the divider came from (absent ⇒ `'case'`). */
  provenance?: GeometryProvenance;
}

interface Session {
  restorationId: string;
  tooth: FdiTooth;
  restorationType: 'inlay' | 'onlay';
  targetNodeId: string;
  toothHash: string;
  toothPositions: Float64Array;
  toothIndices: Uint32Array;
  outlinePoints: readonly Vec3[];
  outlineFlat: Float64Array;
  insertionAxis: Vec3;
  params: RestorationParams;
  bvhBuilt: boolean;
  fit: DerivedMesh | null;
  patch: (DerivedMesh & {
    seamEdges: JobResultMap['cavityOcclusalPatch']['seamEdges'];
    cavityTriangleIndices: Uint32Array;
    proximalFaces: JobResultMap['cavityOcclusalPatch']['proximalFaces'];
    seamDihedralMaxDeg: number;
  }) | null;
  contacts: (DerivedMesh & { contactInputs: ContactResidualInput[]; clampWarning: boolean }) | null;
  coverage: CoverageDivider | null;
  shell: DerivedMesh | null;
  /** Neighbours captured from the case's arch scan (or replayed). */
  captures: Partial<Record<NeighbourSide, CapturedNeighbour>>;
}

/**
 * The mesio-distal reference direction of the cavity frame: world X (the
 * frame the synthetic neighbour boxes are built in — they flank the outline's
 * X extent) made orthogonal to the insertion axis. Phase 9 Task 2: the side is
 * measured along this direction RELATIVE TO THE OUTLINE CENTROID, never by the
 * sign of a world coordinate (which only held for an origin-centred fixture).
 * Falls back to world Y when the axis is (anti)parallel to X.
 */
export function mesioDistalDirection(insertionAxis: Vec3): Vec3 {
  const project = (v: Vec3): Vec3 => {
    const d = v[0] * insertionAxis[0] + v[1] * insertionAxis[1] + v[2] * insertionAxis[2];
    return [v[0] - d * insertionAxis[0], v[1] - d * insertionAxis[1], v[2] - d * insertionAxis[2]];
  };
  let md = project([1, 0, 0]);
  if (detHypot(md[0], md[1], md[2]) < 1e-6) md = project([0, 1, 0]);
  const n = detHypot(md[0], md[1], md[2]);
  return [md[0] / n, md[1] / n, md[2] / n];
}

function centroidOf(points: readonly Vec3[]): Vec3 {
  let x = 0, y = 0, z = 0;
  for (const p of points) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  const n = points.length || 1;
  return [x / n, y / n, z / n];
}

/** Which neighbour a proximal box face adapts to: `mesial` when the face's
 * column centroid lies on the negative MD side of the outline centroid (the
 * side the mesial placeholder box is built on), else `distal`. */
export function proximalSide(columnPoints: readonly Vec3[], outlineCentroid: Vec3, md: Vec3): 'mesial' | 'distal' {
  const c = centroidOf(columnPoints);
  const along = (c[0] - outlineCentroid[0]) * md[0] + (c[1] - outlineCentroid[1]) * md[1] + (c[2] - outlineCentroid[2]) * md[2];
  return along < 0 ? 'mesial' : 'distal';
}

function nowIso(): string {
  return new Date().toISOString();
}

class CavityDesignEngine {
  private session: Session | null = null;
  private testPool: RunnablePool | null = null;

  private pool(): RunnablePool {
    return this.testPool ?? getPool();
  }

  /** TEST-ONLY: inject a fake pool so the controller's order/coalescing/
   * stage-hash logic can be unit-tested on the node lane without real workers. */
  __setPoolForTests(pool: RunnablePool | null): void {
    this.testPool = pool;
  }

  private requireSession(): Session {
    if (!this.session) throw new CavityNoSessionError();
    return this.session;
  }

  private restoration(): Restoration {
    const session = this.requireSession();
    const found = caseStore.getDocument().restorations.find((r) => r.id === session.restorationId);
    if (!found) throw new Error(`cavityDesign: restoration ${session.restorationId} no longer exists`);
    return found;
  }

  /**
   * Begins a cavity-design session for `restorationId`. Captures the target tooth
   * scan, the confirmed cavity outline, insertion axis and params, then publishes
   * the initial gate snapshot. Throws if the restoration is missing, not a cavity
   * type, has no target scan, or has no usable cavity outline.
   */
  start(restorationId: string): void {
    const restoration = caseStore.getDocument().restorations.find((r) => r.id === restorationId);
    if (!restoration) throw new Error(`cavityDesign.start: no restoration ${restorationId}`);
    if (restoration.type !== 'inlay' && restoration.type !== 'onlay') {
      throw new NonCavityRestorationError(restoration.type);
    }
    if (restoration.targetNodeId === null) throw new CavityStageOrderError('fit', 'noTargetScan');
    const outline = firstCavityOutline(restoration);
    if (!outline) throw new CavityStageOrderError('fit', 'noCavityOutline');
    const node = caseStore.getDocument().scene.find((n) => n.id === restoration.targetNodeId);
    const record = node ? caseStore.getMeshRecord(node.meshId) : undefined;
    if (!node || !record) throw new CavityStageOrderError('fit', 'noTargetScan');
    this.session = {
      restorationId,
      tooth: outline.tooth,
      restorationType: restoration.type,
      targetNodeId: restoration.targetNodeId,
      toothHash: record.contentHash,
      toothPositions: record.positions,
      toothIndices: record.indices,
      outlinePoints: outline.points,
      outlineFlat: flattenLoop(outline.points),
      insertionAxis: restoration.insertionAxis,
      params: restoration.params,
      bvhBuilt: false,
      fit: null,
      patch: null,
      contacts: null,
      coverage: null,
      shell: null,
      captures: {},
    };
    caseStore.setSelectedRestorationId(restorationId);
    this.publish({
      restorationId,
      restorationType: restoration.type,
      active: true,
      error: null,
      errorStage: null,
      capture: this.captureState(),
    });
    this.refreshGates();
  }

  clear(): void {
    this.session = null;
    useCavityStore.getState().reset();
  }

  /** TEST-ONLY: full reset (session + store + injected pool). */
  resetForTests(): void {
    this.session = null;
    this.testPool = null;
    useCavityStore.getState().reset();
  }

  // ---- publishing -------------------------------------------------------

  private gateSnapshot(): CavityStageGateSnapshot[] {
    const restoration = this.restoration();
    return cavityWorkflowGates(restoration).map((g) => ({
      stage: g.stage,
      allowed: g.allowed,
      complete: g.complete,
      reason: g.reason,
    }));
  }

  private publish(partial: Parameters<ReturnType<typeof useCavityStore.getState>['apply']>[0]): void {
    useCavityStore.getState().apply(partial);
  }

  private refreshGates(): void {
    if (!this.session) return;
    const restoration = this.restoration();
    this.publish({
      gates: this.gateSnapshot(),
      nextStage: nextRunnableCavityStage(restoration),
      designGeneration: useCavityStore.getState().designGeneration + 1,
    });
  }

  private assertRunnable(stage: CavityStage): void {
    const restoration = this.restoration();
    if (!canRunCavityStage(stage, restoration)) {
      const gate = cavityWorkflowGates(restoration).find((g) => g.stage === stage);
      throw new CavityStageOrderError(stage, gate?.reason ?? 'blocked');
    }
  }

  private async hashMesh(positions: Float64Array, indices: Uint32Array): Promise<string> {
    const { contentHash } = await this.pool().run('hashMesh', { positions, indices });
    return contentHash;
  }

  /** Commits a completed stage: writes its output hash into `Restoration.
   * stages[field]`, journals ONE coalesced Operation, and applies the
   * INVALIDATION CASCADE (cavityWorkflow's `cavityDownstreamInvalidations`) —
   * clearing every downstream stage hash + the `QcReport` this edit invalidated,
   * so a stale "PASSED" report can never survive a re-run of an earlier stage. */
  private commitStage(
    stage: CavityStage,
    field: keyof Restoration['stages'],
    contentHash: string,
    opName: string,
    params: Record<string, unknown>,
    inputHashes: readonly string[],
  ): void {
    const restoration = this.restoration();
    const invalidation = cavityDownstreamInvalidations(stage, restoration.type);
    const stages: Restoration['stages'] = { ...restoration.stages, [field]: contentHash };
    for (const invalidField of invalidation.stageFields) delete stages[invalidField];
    const next: Restoration = { ...restoration, stages, qc: invalidation.clearQc ? null : restoration.qc };
    const operation: Operation = {
      id: crypto.randomUUID(),
      name: opName,
      params: { restorationId: restoration.id, tooth: this.requireSession().tooth, ...params },
      inputHashes,
      outputHashes: [contentHash],
      kernelVersion: KERNEL_VERSION,
      timestamp: nowIso(),
    };
    caseStore.updateRestoration(next, operation);
    this.invalidateDownstream(invalidation);
  }

  /** Drops the in-memory session geometry + store summaries a commit's cascade
   * just cleared, so nothing renders a stage/QC result that no longer
   * corresponds to the current design. */
  private invalidateDownstream(invalidation: ReturnType<typeof cavityDownstreamInvalidations>): void {
    const session = this.session;
    const storePatch: Parameters<ReturnType<typeof useCavityStore.getState>['apply']>[0] = {};
    for (const field of invalidation.stageFields) {
      if (field === 'occlusalPatch') {
        if (session) session.patch = null;
        storePatch.patch = null;
      } else if (field === 'proximalContacts') {
        if (session) session.contacts = null;
        storePatch.contacts = null;
      } else if (field === 'cuspCoverage') {
        if (session) session.coverage = null;
        storePatch.coverage = null;
      } else if (field === 'finalMesh') {
        if (session) session.shell = null;
        storePatch.shell = null;
      }
    }
    if (invalidation.clearQc) storePatch.qc = null;
    if (Object.keys(storePatch).length > 0) this.publish(storePatch);
  }

  // ---- stage: fit (cavity inner surface) --------------------------------

  /**
   * Runs the cavity fit (inner) surface stage: builds a BVH for the tooth (once),
   * then the two-zone cement-gap offset + undercut blockout whose boundary loop
   * is the cavity outline. Default pitch = the clinical 20 µm; a coarser pitch is
   * a journaled parameter. One coalesced `inlay-fit-surface` op.
   */
  async runFit(opts: { pitchMm?: number } = {}): Promise<void> {
    const session = this.requireSession();
    this.assertRunnable('fit');
    const pitchMm = opts.pitchMm ?? DEFAULT_OFFSET_VOXEL_PITCH_MM;
    this.publish({ busyStage: 'fit', progress: 0, error: null, errorStage: null });
    try {
      if (!session.bvhBuilt) {
        const positionsCopy = session.toothPositions.slice();
        const indicesCopy = session.toothIndices.slice();
        await this.pool().run(
          'buildBvh',
          { contentHash: session.toothHash, positions: positionsCopy, indices: indicesCopy },
          { transfer: [positionsCopy.buffer, indicesCopy.buffer], affinityKey: session.toothHash },
        );
        session.bvhBuilt = true;
      }
      const result = await this.pool().run(
        'cavityInnerSurface',
        {
          contentHash: session.toothHash,
          pitchMm,
          marginalGapMm: session.params.marginalGapMm,
          cementGapMm: session.params.cementGapMm,
          spacerStartMm: session.params.spacerStartMm,
          blendWidthMm: CAVITY_FIT_BLEND_WIDTH_MM,
          cavityOutline: session.outlineFlat,
          insertionAxis: session.insertionAxis,
        },
        { affinityKey: session.toothHash, onProgress: (f) => this.publish({ progress: f }) },
      );
      const contentHash = await this.hashMesh(result.positions, result.indices);
      session.fit = { positions: result.positions, indices: result.indices, contentHash };
      this.commitStage(
        'fit',
        'fitSurface',
        contentHash,
        'inlay-fit-surface',
        {
          pitchMm,
          marginalGapMm: session.params.marginalGapMm,
          cementGapMm: session.params.cementGapMm,
          spacerStartMm: session.params.spacerStartMm,
          blendWidthMm: CAVITY_FIT_BLEND_WIDTH_MM,
          errorBoundMm: result.errorBoundMm,
        },
        [session.toothHash],
      );
      this.publish({
        busyStage: null,
        progress: 1,
        fit: {
          errorBoundMm: result.errorBoundMm,
          flatZoneErrorBoundMm: result.flatZoneErrorBoundMm,
          patchTriangleCount: result.patchTriangleCount,
          skirtTriangleCount: result.skirtTriangleCount,
          marginVertexCount: result.marginVertexCount,
          pitchMm,
        },
      });
      this.refreshGates();
    } catch (error) {
      this.failStage('fit', error);
      throw error;
    }
  }

  // ---- stage: patch (occlusal anatomy + G1 seam blend) ------------------

  /**
   * Runs the occlusal-patch stage: the anatomy patch fitted to the cavity outline
   * and G1-blended into the surrounding tooth (max seam dihedral < 5° measured).
   * One coalesced `inlay-occlusal-patch` op.
   */
  async runPatch(opts: { crossSegments?: number } = {}): Promise<void> {
    const session = this.requireSession();
    this.assertRunnable('patch');
    this.publish({ busyStage: 'patch', progress: 0, error: null, errorStage: null });
    try {
      const result = await this.pool().run(
        'cavityOcclusalPatch',
        {
          contentHash: session.toothHash,
          cavityOutline: session.outlineFlat,
          insertionAxis: session.insertionAxis,
          ...(opts.crossSegments !== undefined ? { crossSegments: opts.crossSegments } : {}),
        },
        { affinityKey: session.toothHash, onProgress: (f) => this.publish({ progress: f }) },
      );
      const contentHash = await this.hashMesh(result.positions, result.indices);
      session.patch = {
        positions: result.positions,
        indices: result.indices,
        contentHash,
        seamEdges: result.seamEdges,
        cavityTriangleIndices: result.cavityTriangleIndices,
        proximalFaces: result.proximalFaces,
        seamDihedralMaxDeg: result.seamDihedralMaxDeg,
      };
      this.commitStage(
        'patch',
        'occlusalPatch',
        contentHash,
        'inlay-occlusal-patch',
        {
          seamDihedralMaxDeg: result.seamDihedralMaxDeg,
          seamDihedralBoundDeg: result.seamDihedralBoundDeg,
          patchTriangleCount: result.patchTriangleCount,
          crossSegments: result.crossSegments,
        },
        session.fit ? [session.fit.contentHash] : [],
      );
      this.publish({
        busyStage: null,
        progress: 1,
        patch: {
          seamDihedralMaxDeg: result.seamDihedralMaxDeg,
          seamDihedralMeanDeg: result.seamDihedralMeanDeg,
          seamDihedralBoundDeg: result.seamDihedralBoundDeg,
          // The AUTHORITATIVE seam verdict, computed with the SAME predicate the
          // seam-dihedral gate uses (gates/seamDihedral.ts): `sampleCount > 0 AND
          // maxDeg < boundDeg`. `measureSeamDihedral` THROWS on an unmatched seam
          // edge rather than silently skipping it, so `sampleCount` equals the
          // seam-edge count whenever the measurement returns — hence an empty
          // `seamEdges` is exactly the gate's zero-sample HARD FAIL (which the
          // raw `maxDeg < bound` compare would mispaint GREEN, since maxDeg is 0
          // for an empty seam). The panel reads this boolean; it never re-derives.
          seamWithinBound:
            result.seamEdges.length > 0 &&
            result.seamDihedralMaxDeg < result.seamDihedralBoundDeg,
          patchTriangleCount: result.patchTriangleCount,
          proximalFaceCount: result.proximalFaces.length,
        },
      });
      this.refreshGates();
    } catch (error) {
      this.failStage('patch', error);
      throw error;
    }
  }

  // ---- neighbour capture (Phase 9 Task 3) -------------------------------

  /** The latest still-valid journaled capture of `side` (scan still in the
   * scene with the same mesh, cut against the current outline + axis). */
  private journaledCapture(side: NeighbourSide): Operation | undefined {
    const session = this.requireSession();
    const document = caseStore.getDocument();
    const op = latestNeighbourCapture(document.history, session.restorationId, side);
    if (!op) return undefined;
    const node = document.scene.find((n) => n.id === op.params['scanNodeId']);
    if (!node || node.meshId !== op.inputHashes[0]) return undefined;
    return captureMatchesDesign(op, session.outlineFlat, session.insertionAxis) ? op : undefined;
  }

  private captureSummary(side: NeighbourSide): CaptureSummary | null {
    const live = this.requireSession().captures[side];
    if (live) {
      return {
        capturedTriangleCount: live.capturedTriangleCount,
        capturedAreaMm2: live.capturedAreaMm2,
        windowBoundaryBandMm: live.windowBoundaryBandMm,
      };
    }
    const op = this.journaledCapture(side);
    if (!op) return null;
    return {
      capturedTriangleCount: op.params['capturedTriangleCount'] as number,
      capturedAreaMm2: op.params['capturedAreaMm2'] as number,
      windowBoundaryBandMm: op.params['windowBoundaryBandMm'] as number,
    };
  }

  private captureState(busy: CaptureState['busy'] = null): CaptureState {
    const session = this.requireSession();
    return {
      archScanAvailable: findArchScan(caseStore.getDocument(), session.tooth, session.targetNodeId) !== null,
      oppositeArchAvailable: false,
      neighbourTeeth: adjacentTeeth(session.tooth),
      mesial: this.captureSummary('mesial'),
      distal: this.captureSummary('distal'),
      antagonist: null,
      antagonistSource: null,
      busy,
    };
  }

  /**
   * Captures the `side` neighbour from the case's arch scan at `pick` (a
   * Float64 world point on that scan). One journaled `NEIGHBOUR_CAPTURE_OP`;
   * invalidates the contacts stage onward.
   */
  async captureNeighbour(side: NeighbourSide, pick: Vec3): Promise<void> {
    const session = this.requireSession();
    const scanNode = findArchScan(caseStore.getDocument(), session.tooth, session.targetNodeId);
    const record = scanNode ? caseStore.getMeshRecord(scanNode.meshId) : undefined;
    if (!scanNode || !record) throw new CavityCaptureUnavailableError();
    this.publish({ capture: this.captureState(side) });
    try {
      const capture = await runNeighbourCapture(this.pool(), {
        side,
        scanNode,
        scan: record,
        seed: pick,
        marginLoopFlat: session.outlineFlat,
        insertionAxis: session.insertionAxis,
      });
      session.captures[side] = capture;
      const restoration = this.restoration();
      const invalidation = cavityDownstreamInvalidations('patch', restoration.type);
      const stages: Restoration['stages'] = { ...restoration.stages };
      for (const field of invalidation.stageFields) delete stages[field];
      const operation: Operation = {
        id: crypto.randomUUID(),
        name: NEIGHBOUR_CAPTURE_OP,
        params: { restorationId: restoration.id, tooth: session.tooth, ...capture.params },
        inputHashes: [capture.scanMeshId],
        outputHashes: [capture.contentHash],
        kernelVersion: KERNEL_VERSION,
        timestamp: nowIso(),
      };
      caseStore.updateRestoration({ ...restoration, stages, qc: invalidation.clearQc ? null : restoration.qc }, operation);
      this.invalidateDownstream(invalidation);
      this.publish({ capture: this.captureState() });
      this.refreshGates();
    } catch (error) {
      this.publish({ capture: this.captureState() });
      this.failStage('contacts', error);
      throw error;
    }
  }

  /** The arch scan a neighbour pick lands on (the viewport raycasts only
   * this scan), or null without a session / arch scan. */
  captureScanNodeId(): string | null {
    if (!this.session) return null;
    return findArchScan(caseStore.getDocument(), this.session.tooth, this.session.targetNodeId)?.id ?? null;
  }

  /** Re-derives every still-valid journaled capture missing from the session
   * (after a reload) by REPLAYING it; the replay must reproduce the journaled
   * region hash. */
  private async restoreJournaledCaptures(): Promise<void> {
    const session = this.requireSession();
    for (const side of ['mesial', 'distal'] as const) {
      if (session.captures[side]) continue;
      const op = this.journaledCapture(side);
      if (!op) continue;
      const scanNode = caseStore.getDocument().scene.find((n) => n.id === op.params['scanNodeId'])!;
      const record = caseStore.getMeshRecord(scanNode.meshId);
      if (!record) continue;
      const capture = await runNeighbourCapture(this.pool(), {
        side,
        scanNode,
        scan: record,
        seed: op.params['seed'] as Vec3,
        marginLoopFlat: session.outlineFlat,
        insertionAxis: session.insertionAxis,
      });
      if (capture.contentHash !== op.outputHashes[0]) {
        throw new CavityCaptureReplayMismatchError(side, op.outputHashes[0]!, capture.contentHash);
      }
      session.captures[side] = capture;
    }
  }

  // ---- stage: contacts (Class II proximal box adaptation) ---------------

  /** Pairs each proximal break-through face with its neighbour. A face that
   * looks toward a neighbour captured from the case's arch scan (Phase 9
   * Task 3 — the capture's approach direction within 60° of the face's
   * direction from the outline centroid) adapts to that capture and takes its
   * side. Any other face adapts to a flanking synthetic box built from the
   * outline's mesiodistal extent (a documented `placeholder`), on the side
   * measured along the MD direction relative to the outline centroid
   * (`proximalSide`; Phase 9 Task 2 fixed the former world-`x < 0` test) —
   * flipped if a capture already took that side. */
  private buildAdaptations(session: Session): Array<{
    label: string;
    columnPoints: Float64Array;
    freeRunPoints: Float64Array;
    neighborPositions: Float64Array;
    neighborIndices: Uint32Array;
    targetPenetrationMm: number;
    capture: CapturedNeighbour | null;
  }> {
    const pts = session.outlinePoints;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
    const yMin = minY - 3, yMax = maxY + 3, zMin = minZ - 1, zMax = maxZ + 3;
    const mesialBox = boxMesh([minX - NEIGHBOUR_GAP_MM - 2, yMin, zMin], [minX - NEIGHBOUR_GAP_MM, yMax, zMax]);
    const distalBox = boxMesh([maxX + NEIGHBOUR_GAP_MM, yMin, zMin], [maxX + NEIGHBOUR_GAP_MM + 2, yMax, zMax]);
    const patch = session.patch;
    if (!patch) return [];
    const outlineCentroid = centroidOf(pts);
    const md = mesioDistalDirection(session.insertionAxis);
    const axis = session.insertionAxis;
    const capturedFor = (columnPoints: readonly Vec3[]): CapturedNeighbour | null => {
      const fc = centroidOf(columnPoints);
      const d: Vec3 = [fc[0] - outlineCentroid[0], fc[1] - outlineCentroid[1], fc[2] - outlineCentroid[2]];
      const da = d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2];
      const dp: Vec3 = [d[0] - da * axis[0], d[1] - da * axis[1], d[2] - da * axis[2]];
      const len = detHypot(dp[0], dp[1], dp[2]);
      if (len === 0) return null;
      let best: CapturedNeighbour | null = null;
      let bestCos = 0.5;
      for (const capture of [session.captures.mesial, session.captures.distal]) {
        if (!capture) continue;
        const n = capture.params['approachDirection'] as Vec3;
        const cos = (n[0] * dp[0] + n[1] * dp[1] + n[2] * dp[2]) / len;
        if (cos > bestCos) {
          bestCos = cos;
          best = capture;
        }
      }
      return best;
    };
    const faces = patch.proximalFaces.map((face) => ({ face, capture: capturedFor(face.columnPoints) }));
    const takenByCapture = new Set(faces.flatMap((f) => (f.capture ? [f.capture.side] : [])));
    return faces.map(({ face, capture }) => {
      const geometric = proximalSide(face.columnPoints, outlineCentroid, md);
      const flipped = geometric === 'mesial' ? 'distal' : 'mesial';
      const label = capture ? (capture.side as NeighbourSide) : takenByCapture.has(geometric) ? flipped : geometric;
      const box = geometric === 'mesial' ? mesialBox : distalBox;
      return {
        label,
        columnPoints: flattenLoop(face.columnPoints),
        freeRunPoints: flattenLoop(face.freeRunPoints),
        neighborPositions: capture ? capture.positions : box.positions,
        neighborIndices: capture ? capture.indices : box.indices,
        targetPenetrationMm: session.params.proximalContactPenetrationMm,
        capture,
      };
    });
  }

  /**
   * Runs the proximal-box contact adaptation (Class II): each box face adapts to
   * its neighbour at `proximalContactPenetrationMm`; the occlusal patch + seam
   * stay fixed (the seam's G1 must survive — measured before/after). One coalesced
   * `inlay-proximal-contacts` op.
   */
  async runContacts(): Promise<void> {
    const session = this.requireSession();
    this.publish({ busyStage: 'contacts', progress: 0, error: null, errorStage: null });
    // P7-T1 fix round (19b class): sync validation inside the try — post-reload
    // the gate passes from the persisted occlusalPatch hash while the session
    // fields are null; a pre-try throw would be a silent no-op.
    try {
      this.assertRunnable('contacts');
      if (!session.patch) throw new CavityStageOrderError('contacts', 'patchIncomplete');
      await this.restoreJournaledCaptures();
      const built = this.buildAdaptations(session);
      const adaptations = built.map((a) => ({
        label: a.label,
        columnPoints: a.columnPoints,
        freeRunPoints: a.freeRunPoints,
        neighborPositions: a.neighborPositions,
        neighborIndices: a.neighborIndices,
        targetPenetrationMm: a.targetPenetrationMm,
      }));
      const captureByLabel = new Map(built.map((a) => [a.label, a.capture]));
      const standInReason =
        findArchScan(caseStore.getDocument(), session.tooth, session.targetNodeId) !== null
          ? ('not-captured' as const)
          : ('no-neighbour-geometry' as const);
      const regionHashes = built.flatMap((a) => (a.capture ? [a.capture.contentHash] : []));
      const neighbourProvenance: GeometryProvenance =
        built.length > 0 && built.every((a) => a.capture !== null) ? 'case' : CAVITY_NEIGHBOUR_PROVENANCE;
      const result = await this.pool().run(
        'cavityProximalContact',
        {
          patchPositions: session.patch.positions,
          patchIndices: session.patch.indices,
          toothPositions: session.toothPositions,
          toothIndices: session.toothIndices,
          seamEdges: session.patch.seamEdges,
          cavityTriangleIndices: session.patch.cavityTriangleIndices,
          adaptations,
        },
        { onProgress: (f) => this.publish({ progress: f }) },
      );
      const contentHash = await this.hashMesh(result.positions, result.indices);
      const contactInputs: ContactResidualInput[] = result.boxes.map((b) => {
        const capture = captureByLabel.get(b.label) ?? null;
        return {
          kind: b.label === 'mesial' ? 'proximalMesial' : 'proximalDistal',
          targetPenetrationMm: b.targetPenetrationMm,
          achievedSignedDistanceMm: b.achievedSignedDistanceMm,
          contactResidualMm: b.contactResidualMm,
          regionResidualMm: b.faceResidualMm,
          clampBound: b.clampBound,
          ...(capture
            ? { provenance: 'case' as const, neighbourWindowBandMm: capture.windowBoundaryBandMm }
            : { provenance: CAVITY_NEIGHBOUR_PROVENANCE, standInReason }),
        };
      });
      session.contacts = {
        positions: result.positions,
        indices: result.indices,
        contentHash,
        contactInputs,
        clampWarning: result.clampedBoxes.length > 0,
      };
      this.commitStage(
        'contacts',
        'proximalContacts',
        contentHash,
        'inlay-proximal-contacts',
        {
          boxes: result.boxes.map((b) => ({ label: b.label, contactResidualMm: b.contactResidualMm, clampBound: b.clampBound })),
          clampedBoxes: result.clampedBoxes,
          seamDihedralMaxBeforeDeg: result.seamDihedralMaxBeforeDeg,
          seamDihedralMaxAfterDeg: result.seamDihedralMaxAfterDeg,
          neighbourProvenance,
        },
        [...(session.patch ? [session.patch.contentHash] : []), ...regionHashes],
      );
      this.publish({
        busyStage: null,
        progress: 1,
        contacts: {
          boxes: result.boxes.map((b) => ({
            label: b.label,
            targetPenetrationMm: b.targetPenetrationMm,
            achievedSignedDistanceMm: b.achievedSignedDistanceMm,
            contactResidualMm: b.contactResidualMm,
            clampBound: b.clampBound,
          })),
          clampedBoxes: [...result.clampedBoxes],
          seamDihedralMaxBeforeDeg: result.seamDihedralMaxBeforeDeg,
          seamDihedralMaxAfterDeg: result.seamDihedralMaxAfterDeg,
          neighbourProvenance,
        },
      });
      this.refreshGates();
    } catch (error) {
      this.failStage('contacts', error);
      throw error;
    }
  }

  // ---- stage: cusp coverage (ONLAY only) --------------------------------

  /** A default covered-cusp divider derived from the cavity outline bbox — a
   * plane at the outline's world min-Y extent, normal fixed at world −Y. It is
   * NOT derived from the patient's cusp anatomy, so it is tagged `placeholder`
   * (ADR-022): the covered-cusp gate fails closed on it. A real onlay would
   * derive the covered cusp from a cusp watershed (not decided by ADR-022). */
  defaultCoverageDivider(): CoverageDivider {
    const pts = this.requireSession().outlinePoints;
    let minY = Infinity, sumX = 0, sumZ = 0;
    for (const p of pts) {
      if (p[1] < minY) minY = p[1];
      sumX += p[0];
      sumZ += p[2];
    }
    const n = pts.length || 1;
    return { pointMm: [sumX / n, minY, sumZ / n], normalMm: [0, -1, 0], provenance: 'placeholder' };
  }

  /**
   * ONLAY only: commits the covered-cusp coverage divider selection (the plane
   * the region-scoped cusp-coverage thickness gate uses). Journaled as one
   * `inlay-cusp-coverage` op with a deterministic marker hash of the divider.
   */
  async selectCuspCoverage(divider: CoverageDivider): Promise<void> {
    const session = this.requireSession();
    if (session.restorationType !== 'onlay') {
      throw new CavityStageOrderError('cuspCoverage', 'contactsIncomplete');
    }
    this.assertRunnable('cuspCoverage');
    this.publish({ busyStage: 'cuspCoverage', progress: 0, error: null, errorStage: null });
    try {
      session.coverage = divider;
      // A deterministic marker (a pure function of the divider) — the coverage
      // stage produces no mesh; the marker content-addresses the selection so the
      // stages field + journal replay are reproducible.
      const marker = `coverage:${divider.pointMm.join(',')}:${divider.normalMm.join(',')}`;
      this.commitStage(
        'cuspCoverage',
        'cuspCoverage',
        marker,
        'inlay-cusp-coverage',
        { pointMm: divider.pointMm, normalMm: divider.normalMm, dividerProvenance: divider.provenance ?? 'case' },
        session.contacts ? [session.contacts.contentHash] : [],
      );
      this.publish({
        busyStage: null,
        progress: 1,
        coverage: { pointMm: divider.pointMm, normalMm: divider.normalMm, provenance: divider.provenance ?? 'case' },
      });
      this.refreshGates();
    } catch (error) {
      this.failStage('cuspCoverage', error);
      throw error;
    }
  }

  // ---- stage: shell -----------------------------------------------------

  /**
   * Constructs the watertight inlay/onlay shell from the fit surface + the adapted
   * occlusal patch, welded along their shared cavity-outline ring. HONEST FAILURE:
   * if the manifold weld rejects the input, this sets an error state and does NOT
   * write `stages.finalMesh` — the restoration stays unbuilt, QC stays blocked.
   * One coalesced `inlay-shell` op.
   */
  async constructShell(): Promise<void> {
    const session = this.requireSession();
    this.publish({ busyStage: 'shell', progress: 0, error: null, errorStage: null });
    // P7-T1 fix round (19b class): sync validation inside the try — post-reload
    // the gate passes from the persisted proximalContacts hash while the
    // session fields are null; a pre-try throw would be a silent no-op.
    try {
      this.assertRunnable('shell');
      if (!session.fit || !session.contacts) throw new CavityStageOrderError('shell', 'contactsIncomplete');
      const result = await this.pool().run(
        'cavityShell',
        {
          fitPositions: session.fit.positions,
          fitIndices: session.fit.indices,
          patchPositions: session.contacts.positions,
          patchIndices: session.contacts.indices,
        },
        { onProgress: (f) => this.publish({ progress: f }) },
      );
      const contentHash = await this.hashMesh(result.positions, result.indices);
      session.shell = { positions: result.positions, indices: result.indices, contentHash };
      this.commitStage(
        'shell',
        'finalMesh',
        contentHash,
        'inlay-shell',
        {
          watertight: result.watertight,
          componentCount: result.componentCount,
          seamRingVertexCount: result.seamRingVertexCount,
          volumeMm3: result.volumeMm3,
        },
        [session.fit.contentHash, session.contacts.contentHash],
      );
      this.publish({
        busyStage: null,
        progress: 1,
        shell: {
          watertight: result.watertight,
          componentCount: result.componentCount,
          seamRingVertexCount: result.seamRingVertexCount,
          volumeMm3: result.volumeMm3,
        },
      });
      this.refreshGates();
    } catch (error) {
      this.failStage('shell', error);
      throw error;
    }
  }

  // ---- stage: QC --------------------------------------------------------

  /** The inlay/onlay minimum-thickness gate targets from the SELECTED material
   * profile (Feature #3): e.max's 1.0/1.0 mm minimums differ from zirconia's
   * 0.5/0.5 — choosing e.max feeds e.max's minimums to the gate. Defaults to
   * zirconia for the empty/unset-material case (bit-identical to before). */
  private cavityMinimums(profile: MaterialProfile): {
    inlayMinThicknessMm: number;
    onlayMinThicknessMm: number;
  } {
    return {
      inlayMinThicknessMm: profile.inlayMinThicknessMm,
      onlayMinThicknessMm: profile.onlayMinThicknessMm,
    };
  }

  private buildQcPayload(session: Session, acknowledgedGates?: readonly string[]): JobPayloadMap['runInlayQc'] {
    if (!session.shell || !session.fit || !session.contacts || !session.patch) {
      throw new CavityStageOrderError('qc', 'shellIncomplete');
    }
    const document = caseStore.getDocument();
    const profileVersion = resolveProfileVersion(document);
    // The SELECTED material profile (Feature #3) — its thickness minimums and
    // cusp-coverage minimum drive the gates (e.max ≠ zirconia); zirconia
    // fallback for the unset-material default.
    const profile = resolveFullMaterialProfile(document);
    const coverage =
      session.restorationType === 'onlay' && session.coverage
        ? {
            coverageDivider: { pointMm: session.coverage.pointMm, normalMm: session.coverage.normalMm },
            cuspCoverageMinThicknessMm: profile.cuspCoverageMinThicknessMm,
            dividerProvenance: session.coverage.provenance ?? 'case',
          }
        : undefined;
    return {
      inlayPositions: session.shell.positions,
      inlayIndices: session.shell.indices,
      fitPositions: session.fit.positions,
      fitIndices: session.fit.indices,
      patchPositions: session.contacts.positions,
      patchIndices: session.contacts.indices,
      toothPositions: session.toothPositions,
      toothIndices: session.toothIndices,
      cavityOutline: session.outlineFlat,
      insertionAxis: session.insertionAxis,
      restorationType: session.restorationType,
      thicknessMinimums: this.cavityMinimums(profile),
      // The type-branched cavity band (NOT the crown 0.2 feather) — see
      // cavityMarginExclusionMm: inlay 1.3 (T6), onlay 1.8 (T7).
      marginExclusionMm: cavityMarginExclusionMm(session.restorationType, profile),
      ...(coverage ? { coverage } : {}),
      seamEdges: session.patch.seamEdges,
      cavityTriangleIndices: session.patch.cavityTriangleIndices,
      contacts: session.contacts.contactInputs,
      contactClampWarning: session.contacts.clampWarning,
      kernelVersion: KERNEL_VERSION,
      profileVersion,
      journalHash: session.shell.contentHash,
      ...(acknowledgedGates ? { acknowledgedGates } : {}),
    };
  }

  /**
   * Runs the full inlay/onlay QC gate suite on the constructed shell and stores
   * the `QcReport` on the restoration. One coalesced `inlay-qc` op. Requires the
   * shell to exist — a restoration with no watertight shell can never reach QC.
   */
  async runQc(): Promise<void> {
    const session = this.requireSession();
    this.publish({ busyStage: 'qc', progress: 0, error: null, errorStage: null });
    // P7-T1 (the 19b sibling sweep): the synchronous order check + payload
    // build live INSIDE the try — a pre-try throw (e.g. persisted stage hashes
    // without session state, after a reload) would escape `failStage` and
    // leave the click a silent no-op.
    try {
      this.assertRunnable('qc');
      const payload = this.buildQcPayload(session);
      const { report } = await this.pool().run('runInlayQc', payload, { onProgress: (f) => this.publish({ progress: f }) });
      this.commitQc(report, 'inlay-qc', { passed: report.passed, gateCount: report.gates.length });
      this.publish({ busyStage: null, progress: 1, qc: report });
      this.refreshGates();
    } catch (error) {
      this.failStage('qc', error);
      throw error;
    }
  }

  /**
   * Acknowledges a FAILING gate (journaled, never a silent bypass — CLAUDE.md
   * invariant 4). Re-runs QC with the gate added to `acknowledgedGates` so the
   * report's `acknowledged` flag is set by the gate runner itself. This is the
   * path the ONLAY's ~0.06 mm³ seating interference surfaces through: ACKNOWLEDGED,
   * never a clean pass. One coalesced `inlay-qc-ack` op.
   */
  async acknowledgeGate(gate: string): Promise<void> {
    const session = this.requireSession();
    this.publish({ busyStage: 'qc', error: null, errorStage: null });
    // Same defense as runQc (P7-T1): no pre-try synchronous escape.
    try {
      const restoration = this.restoration();
      if (restoration.qc === null) throw new CavityStageOrderError('qc', 'shellIncomplete');
      const alreadyAck = restoration.qc.gates.filter((g) => g.acknowledged).map((g) => g.gate);
      const acknowledgedGates = Array.from(new Set([...alreadyAck, gate]));
      const payload = this.buildQcPayload(session, acknowledgedGates);
      const { report } = await this.pool().run('runInlayQc', payload);
      this.commitQc(report, 'inlay-qc-ack', { acknowledgedGate: gate, acknowledgedGates });
      this.publish({ busyStage: null, qc: report });
      this.refreshGates();
    } catch (error) {
      this.failStage('qc', error);
      throw error;
    }
  }

  private commitQc(report: QcReport, opName: string, params: Record<string, unknown>): void {
    const restoration = this.restoration();
    const next: Restoration = { ...restoration, qc: report };
    const operation: Operation = {
      id: crypto.randomUUID(),
      name: opName,
      params: { restorationId: restoration.id, tooth: this.requireSession().tooth, ...params },
      inputHashes: this.session?.shell ? [this.session.shell.contentHash] : [],
      outputHashes: [],
      kernelVersion: KERNEL_VERSION,
      timestamp: nowIso(),
    };
    caseStore.updateRestoration(next, operation);
  }

  // ---- export access (Phase 7 Task 3) -----------------------------------

  /** The session's FINAL inlay/onlay solid for the export flow — same
   * contract as crownDesign.ts's `finalMeshForExport` (null without a live
   * session/shell; hash verified by the caller before serializing). */
  finalMeshForExport(
    restorationId: string,
  ): { positions: Float64Array; indices: Uint32Array; contentHash: string } | null {
    const session = this.session;
    if (!session || session.restorationId !== restorationId || !session.shell) return null;
    return {
      positions: session.shell.positions,
      indices: session.shell.indices,
      contentHash: session.shell.contentHash,
    };
  }

  /**
   * The RIDING QC context for the server export re-validation (Phase 7 Task 7)
   * — the fit/patch surfaces, tooth-with-cavity solid, outline, seam edges,
   * measured contacts + profile thresholds this engine's `runQc` fed the
   * worker, so the server recompute over the re-imported inlay/onlay solid +
   * this context reproduces the client `QcReport`. `null` under the same
   * no-live-session conditions as `finalMeshForExport`. Every threshold is
   * profile-sourced (invariant 7); the export schema's forbidden free knobs are
   * never present.
   */
  exportQcContext(restorationId: string): InlayExportQcContext | null {
    const session = this.session;
    if (
      !session ||
      session.restorationId !== restorationId ||
      !session.shell ||
      !session.fit ||
      !session.contacts ||
      !session.patch
    ) {
      return null;
    }
    // Same resolved profile the export request's `materialProfile` names — the
    // riding minimums equal the server-resolved profile's (no export 409).
    const profile = resolveFullMaterialProfile(caseStore.getDocument());
    const coverage =
      session.restorationType === 'onlay' && session.coverage
        ? {
            coverageDivider: {
              pointMm: [...session.coverage.pointMm],
              normalMm: [...session.coverage.normalMm],
            },
            cuspCoverageMinThicknessMm: profile.cuspCoverageMinThicknessMm,
            dividerProvenance: session.coverage.provenance ?? 'case',
          }
        : undefined;
    return {
      fitSurfaceMesh: meshJson(session.fit.positions, session.fit.indices),
      patchMesh: meshJson(session.contacts.positions, session.contacts.indices),
      toothWithCavitySolid: meshJson(session.toothPositions, session.toothIndices),
      cavityOutlineResampledPoints: loopJson(session.outlineFlat),
      insertionAxis: [...session.insertionAxis],
      thicknessMinimums: this.cavityMinimums(profile),
      marginExclusionMm: cavityMarginExclusionMm(session.restorationType, profile),
      ...(coverage ? { coverage } : {}),
      seamEdges: session.patch.seamEdges.map((e) => ({ a: [...e.a], b: [...e.b], segment: e.segment })),
      cavityTriangleIndices: indicesJson(session.patch.cavityTriangleIndices),
      contacts: [...session.contacts.contactInputs],
      contactClampWarning: session.contacts.clampWarning,
    };
  }

  // ---- failure surfacing + UI-only toggles ------------------------------

  private failStage(stage: CavityStage, error: unknown): void {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    this.publish({ busyStage: null, error: message, errorStage: stage });
  }

  clearError(): void {
    this.publish({ error: null, errorStage: null });
  }

  setFitGhostVisible(visible: boolean): void {
    this.publish({ fitGhostVisible: visible, designGeneration: useCavityStore.getState().designGeneration + 1 });
  }
}

/** The single shared cavity-design controller for the whole client. */
export const cavityDesignEngine = new CavityDesignEngine();

/** Re-exports so the panel can subscribe without importing the state modules
 * twice (mirrors crownDesign.ts's re-export style). */
export { useCavityStore };
export { useCaseStore };
