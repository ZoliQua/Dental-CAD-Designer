// apps/server/src/export-request.testutil.ts
//
// Phase 7 Task 4 — shared test harness for the export endpoint suites: builds
// the FULL client-side export request state (the Task 3 machinery mirrored
// server-test-side, since apps/server cannot import apps/client engine code)
// against a REAL app instance:
//
//   serialize bytes with the T2 io export writers (exactly what the client's
//   `exportRestorationMesh` worker job runs) → journal the `restoration-export`
//   Operation (the T3 op shape, ack ops included) → persist the case document
//   through the real PUT route (the N5 sequencing contract: case saved BEFORE
//   the export request) → hash the SAVED journal with the SAME shared
//   `hashCaseJournal` → assemble `{ request, qcContext }`.
//
// Tamper knobs (`mutateBytes`, `mutateHistory`, `skipPersistExportOp`) keep
// ALL derived bookkeeping CONSISTENT with the mutation — that is what makes
// the falsifiable rejection tests strong: a byte-flip test with a stale hash
// would only prove the hash gate works, not that the re-validation itself
// catches consistent adversarial tampering. NOT a `.test.ts` — imported by
// the export suites, never run as a suite itself.
import type { FastifyInstance } from 'fastify';
import { STANDARD_ZIRCONIA_PROFILE, type MaterialProfile } from '@dqcad/clinical-profiles';
import { encodeFinalMeshContainer, exportPlyBinary, exportStlBinary, writeStlBinary } from '@dqcad/io';
import { indexedToSoup, KERNEL_VERSION, type IndexedMesh } from '@dqcad/kernel';
import { hashCaseJournal } from '@dqcad/kernel-workers/journal-hash';
import { BRIDGE_ABUTMENT_SURFACES_OP, BRIDGE_PONTIC_OP, CROWN_DIE_EXTRACT_OP, CROWN_SHELL_OP } from '@dqcad/shared-types';
import type {
  CaseDocument,
  ExportAcknowledgment,
  FdiTooth,
  Manufacturing,
  Operation,
  QcReport,
  Restoration,
  RestorationExportRequest,
  RestorationType,
} from '@dqcad/shared-types';
import { crownDieMargin, crownScanMesh, preparedCrownDie } from './crown-qc-fixture.testutil.js';
import { hashMesh } from './journal-replay.js';
import { sha256HexOf } from './mesh-storage.js';

/** Fixed op timestamp — `Operation.timestamp` is audit-display-only and
 * excluded from the journal hash; a constant keeps harness output
 * deterministic. */
const OP_TIMESTAMP = '2026-01-01T00:00:00.000Z';

let opCounter = 0;
/** Deterministic op ids (`Operation.id` is excluded from the journal hash,
 * but stable ids make failure output reproducible). */
function nextOpId(prefix: string): string {
  opCounter += 1;
  return `${prefix}-${opCounter}`;
}

/** Mirrors the client's `exportStlHeaderText` (exportFlow.ts): a pure
 * function of journaled params only — never a timestamp. */
export function exportHeaderText(type: RestorationType, teeth: readonly FdiTooth[]): string {
  return `DenCAD; units=mm; ${type} ${teeth.join(' ')}`;
}

/** Strips the byte-derived solid + the request-derived metadata from a
 * serialized validate-qc body, leaving exactly the export `qcContext` (the
 * same subtraction schemas.ts performs on the schema side). */
export function toExportQcContext(
  validateQcBody: Record<string, unknown>,
  solidKey: 'crownSolid' | 'inlaySolid' | 'assembledSolid',
): Record<string, unknown> {
  const ctx = { ...validateQcBody };
  for (const key of [
    solidKey,
    'restorationType',
    'kernelVersion',
    'profileVersion',
    'journalHash',
    'acknowledgedGates',
    'clientReport',
  ]) {
    delete ctx[key];
  }
  return ctx;
}

export interface ExportHarnessOptions {
  app: FastifyInstance;
  restorationType: RestorationType;
  teeth: readonly FdiTooth[];
  /** Bridge only — subset of `teeth`; defaults to `[]`. */
  pontics?: readonly FdiTooth[];
  /** The f64 final restoration solid the bytes serialize. */
  finalMesh: IndexedMesh;
  /** The client QC report — `journalHash` MUST equal `hashMesh(finalMesh)`
   * and `profileVersion` MUST equal the REAL registry profile's version
   * (the identities the real flow guarantees; asserted here). */
  clientReport: QcReport;
  /** The riding context (`toExportQcContext` output). */
  qcContext: Record<string, unknown>;
  format: 'stl' | 'ply';
  /** The REGISTRY profile whose thresholds the fixture was designed against
   * (F1: the server resolves + pins it). Defaults to standard zirconia; the
   * inlay/onlay fixtures use the e.max profile (their 1.0/1.5 mm minimums
   * are the e.max IFU values). */
  profile?: MaterialProfile;
  /** The settings the case is saved with, if they are not `profile`'s: a case
   * from before a profile bump. */
  savedSettings?: CaseDocument['settings'];
  restorationId?: string;
  /** STL only: the journaled header text, if it is not today's
   * `exportHeaderText` (a file exported before the app was renamed). `null`
   * journals none, so the bytes carry the writer's default header. */
  headerText?: string | null;
  /** Tamper knob: transforms the serialized bytes BEFORE any hashing/op
   * construction, so every derived field stays consistent with the
   * mutation (the strong falsifiability setup). */
  mutateBytes?: (bytes: Uint8Array) => Uint8Array;
  /** Tamper knob: transforms the PERSISTED history; `caseJournalHash` and
   * `journalOperationCount` are recomputed over the MUTATED history so the
   * hash gate passes and the deeper journal verification is what must
   * catch it. */
  mutateHistory?: (history: Operation[]) => Operation[];
  /** Tamper knob: persist the case WITHOUT the export op while the request
   * still hashes the full journal — the N5 "case not saved before export"
   * scenario (journal-hash mismatch). */
  skipPersistExportOp?: boolean;
  /** Persist the CLEAN `finalMesh` container server-side (POST
   * /api/final-meshes) so the export endpoint's MANDATORY outer-envelope
   * certification (step 10.5) can resolve `stages.finalMesh` to the design
   * solid. **Default true** as of Phase 7 Task 8: finalMesh persistence is now
   * MANDATORY at the release gate (the normal client flow always uploads
   * before exporting), so a harness that omits it is refused
   * `export-final-mesh-not-persisted`. Suites proving the not-persisted refusal
   * set it explicitly false. Note: the CLEAN mesh is always what is persisted;
   * `mutateBytes` tampers only the DELIVERED bytes — exactly the F2
   * construction (persisted clean solid vs tampered delivered bytes → the
   * step-10.5 outer-envelope check catches it). */
  persistFinalMesh?: boolean;
  /** Bridge only (Phase 9 Task 6): persist the case as a bridge built from
   * its own scans — a target-scan node, a gingiva node, and the
   * abutment-surfaces / pontic stage ops that sealed the saved stage hashes
   * with `geometrySource: 'case'` — so the context's (implicit) `case` claim
   * is traceable. Without it a bridge context must declare its provenance. */
  traceBridgeToCase?: boolean;
  /** Crown only (Phase 10 Task 2): persist the case as a crown designed on
   * its prepared die — the target scan (the crown fixture's die scan, its STL
   * bytes stored through POST /api/meshes), the confirmed margin, and the
   * `crown-die-extract` op that sealed `stages.prepDie` — so the export's
   * step-10.6 re-extraction can trace the riding die. **Default true** for a
   * crown (every crown export now needs it). */
  traceCrownDie?: boolean;
  /** Crown only: store the target scan's bytes (default true). `false`
   * leaves the case naming a scan the server does not hold. */
  persistCrownScan?: boolean;
  /** Crown only: the intaglio hash the saved case records
   * (`stages.innerSurface`). Default: the riding intaglio's own hash, so a
   * tampered riding intaglio has CONSISTENT bookkeeping and only its geometry
   * can give it away. */
  innerSurfaceStageHash?: string;
  /** Crown only (ADR-028): the saved milling choice. Default: none, a case from
   * before Phase 15. Its ops go in through `mutateHistory`. */
  manufacturing?: Manufacturing;
}

/** The content hash of a qcContext mesh (plain number arrays). */
function contextMeshHash(mesh: unknown): string {
  const { positions, indices } = mesh as { positions: number[]; indices: number[] };
  return hashMesh({ positions: Float64Array.from(positions), indices: Uint32Array.from(indices) });
}

/** The traced crown case's scan node / mesh identities (`traceCrownDie`). */
export const TRACED_CROWN_CASE = {
  scanNodeId: 'node-crown-scan',
  scanMeshId: hashMesh(crownScanMesh()),
} as const;

/** The stand-in identities of the traced bridge case (`traceBridgeToCase`). */
export const TRACED_BRIDGE_CASE = {
  targetMeshId: sha256HexOf(new TextEncoder().encode('traced-bridge-target-scan')),
  gingivaMeshId: sha256HexOf(new TextEncoder().encode('traced-bridge-gingiva-scan')),
  abutmentSurfacesHash: sha256HexOf(new TextEncoder().encode('traced-bridge-abutment-surfaces')),
  ponticHash: sha256HexOf(new TextEncoder().encode('traced-bridge-pontic')),
} as const;

function sceneNode(id: string, meshId: string, role: 'upperJaw' | 'gingiva' | 'prepDie'): CaseDocument['scene'][number] {
  return { id, meshId, role, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], visible: true, opacity: 1 };
}

export interface ExportHarness {
  body: { request: RestorationExportRequest; qcContext: Record<string, unknown> };
  request: RestorationExportRequest;
  bytes: Uint8Array;
  caseId: string;
  restorationId: string;
  finalMeshHash: string;
  ackOps: readonly Operation[];
  exportOp: Operation;
  persistedDocument: CaseDocument;
}

function ackOpNameFor(type: RestorationType): string {
  return type === 'bridge' ? 'bridge-qc-ack' : type === 'crown' ? 'crown-qc-ack' : 'inlay-qc-ack';
}

/** The acknowledgments a client would assemble (`collectAcknowledgments`):
 * one per acknowledged gate in the report, snapshot + journal ref. */
function acknowledgmentsFromReport(report: QcReport, ackOpIdByGate: ReadonlyMap<string, string>): ExportAcknowledgment[] {
  return report.gates
    .filter((g) => g.acknowledged)
    .map((g) => ({
      gate: g.gate,
      message: g.message,
      value: g.value,
      threshold: g.threshold,
      unit: g.unit,
      operationId: ackOpIdByGate.get(g.gate) ?? null,
    }));
}

/**
 * Builds the full persisted-case + request state (see the module doc).
 * Asserts its own preconditions loudly (report freshness identity, profile
 * version consistency) — a harness misuse must fail the test, not produce a
 * confusing endpoint rejection.
 */
export async function buildExportHarness(options: ExportHarnessOptions): Promise<ExportHarness> {
  const { app, restorationType, teeth, finalMesh, clientReport, qcContext, format } = options;
  const finalMeshHash = hashMesh(finalMesh);
  if (clientReport.journalHash !== finalMeshHash) {
    throw new Error(
      `buildExportHarness: clientReport.journalHash (${clientReport.journalHash}) must equal ` +
        `hashMesh(finalMesh) (${finalMeshHash}) — run the client QC with the freshness identity`,
    );
  }
  // The REAL registry profile identity (F1 fix round): the server resolves +
  // checksum-verifies the profile from @dqcad/clinical-profiles, so the
  // harness ships the genuine id/version/checksum (a fabricated checksum is
  // now a 409 — proven by its own negative test via cloneBody tampering).
  const profile = options.profile ?? STANDARD_ZIRCONIA_PROFILE;
  if (clientReport.profileVersion !== profile.version) {
    throw new Error(
      `buildExportHarness: clientReport.profileVersion (${clientReport.profileVersion}) must equal the ` +
        `registry profile version (${profile.version}) — run the client QC with profileVersion overridden`,
    );
  }
  const restorationId = options.restorationId ?? `resto-${restorationType}-${nextOpId('h')}`;

  // 1. Serialize with the T2 export writers (what the worker job runs),
  //    then apply the byte tamper knob BEFORE any bookkeeping.
  const headerText =
    format === 'stl' && options.headerText !== null
      ? (options.headerText ?? exportHeaderText(restorationType, teeth))
      : undefined;
  const cleanBytes =
    format === 'stl' ? exportStlBinary(finalMesh, { headerText }) : exportPlyBinary(finalMesh);
  const bytes = options.mutateBytes ? options.mutateBytes(cleanBytes) : cleanBytes;
  const bytesSha256 = sha256HexOf(bytes);
  const byteLength = bytes.byteLength;

  // 2. Journal ops: one ack op per acknowledged gate (the journaled
  //    acknowledgment the export refs), then the restoration-export op (the
  //    T3 op shape, exportFlow.ts).
  const ackOps: Operation[] = clientReport.gates
    .filter((g) => g.acknowledged)
    .map((g) => ({
      id: nextOpId('ack-op'),
      name: ackOpNameFor(restorationType),
      params: { restorationId, acknowledgedGate: g.gate, acknowledgedGates: [g.gate] },
      inputHashes: [finalMeshHash],
      outputHashes: [],
      kernelVersion: KERNEL_VERSION,
      timestamp: OP_TIMESTAMP,
    }));
  const ackOpIdByGate = new Map(ackOps.map((op) => [op.params['acknowledgedGate'] as string, op.id]));
  const acknowledgments = acknowledgmentsFromReport(clientReport, ackOpIdByGate);

  const exportOp: Operation = {
    id: nextOpId('export-op'),
    name: 'restoration-export',
    params: {
      restorationId,
      restorationType,
      teeth: [...teeth],
      format,
      ...(headerText === undefined ? {} : { headerText }),
      byteLength,
      acknowledgedGates: acknowledgments.map((a) => a.gate),
      ackOperationIds: acknowledgments.map((a) => a.operationId),
    },
    inputHashes: [finalMeshHash],
    outputHashes: [bytesSha256],
    kernelVersion: KERNEL_VERSION,
    timestamp: OP_TIMESTAMP,
  };

  const traced = options.traceBridgeToCase === true && restorationType === 'bridge';
  const caseBuildOps: Operation[] = traced
    ? [
        {
          id: nextOpId('bridge-abutments-op'),
          name: BRIDGE_ABUTMENT_SURFACES_OP,
          params: { restorationId, geometrySource: 'case' },
          inputHashes: [TRACED_BRIDGE_CASE.targetMeshId],
          outputHashes: [TRACED_BRIDGE_CASE.abutmentSurfacesHash],
          kernelVersion: KERNEL_VERSION,
          timestamp: OP_TIMESTAMP,
        },
        {
          id: nextOpId('bridge-pontic-op'),
          name: BRIDGE_PONTIC_OP,
          params: { restorationId, geometrySource: 'case', style: 'hygienic' },
          inputHashes: [TRACED_BRIDGE_CASE.gingivaMeshId, TRACED_BRIDGE_CASE.abutmentSurfacesHash],
          outputHashes: [TRACED_BRIDGE_CASE.ponticHash],
          kernelVersion: KERNEL_VERSION,
          timestamp: OP_TIMESTAMP,
        },
      ]
    : [];
  const tracedCrown = restorationType === 'crown' && (options.traceCrownDie ?? true);
  const crownDieHash = tracedCrown ? hashMesh(preparedCrownDie()) : null;
  if (tracedCrown) {
    caseBuildOps.push({
      id: nextOpId('crown-die-op'),
      name: CROWN_DIE_EXTRACT_OP,
      params: {
        restorationId,
        tooth: teeth[0]!,
        scanNodeId: TRACED_CROWN_CASE.scanNodeId,
        scanForm: 'persisted-stl',
        marginLoop: crownDieMargin().flat(),
        insertionAxis: [0, 0, 1],
      },
      inputHashes: [TRACED_CROWN_CASE.scanMeshId],
      outputHashes: [crownDieHash!],
      kernelVersion: KERNEL_VERSION,
      timestamp: OP_TIMESTAMP,
    });
  }
  if (qcContext['cervicalRingTrim'] === true) {
    caseBuildOps.push({
      id: nextOpId('crown-shell-op'),
      name: CROWN_SHELL_OP,
      params: { restorationId, cervicalRingTrim: true },
      inputHashes: [],
      outputHashes: [],
      kernelVersion: KERNEL_VERSION,
      timestamp: OP_TIMESTAMP,
    });
  }
  const fullHistory: Operation[] = [...caseBuildOps, ...ackOps, exportOp];
  let persistedHistory: Operation[] = options.skipPersistExportOp ? [...caseBuildOps, ...ackOps] : fullHistory;
  if (options.mutateHistory) {
    persistedHistory = options.mutateHistory(persistedHistory.map((op) => ({ ...op, params: { ...op.params } })));
  }

  // 3. Create + persist the case through the REAL routes (N5: saved before
  //    the export request is sent).
  const created = await app.inject({
    method: 'POST',
    url: '/api/cases',
    payload: { name: `export-harness-${restorationId}` },
  });
  if (created.statusCode !== 201) {
    throw new Error(`buildExportHarness: case create failed (${created.statusCode}): ${created.body}`);
  }
  const caseId = (created.json() as { id: string }).id;

  // 3a. A traced crown's target scan: its persisted STL bytes, stored the way
  // the client's save stores them (POST /api/meshes).
  let crownScanFileHash: string | null = null;
  if (tracedCrown) {
    const scanBytes = writeStlBinary(indexedToSoup(crownScanMesh()));
    crownScanFileHash = sha256HexOf(scanBytes);
    if (options.persistCrownScan ?? true) {
      const posted = await app.inject({
        method: 'POST',
        url: '/api/meshes',
        headers: { 'content-type': 'application/octet-stream' },
        payload: Buffer.from(scanBytes),
      });
      if (posted.statusCode !== 200) {
        throw new Error(`buildExportHarness: crown scan persist failed (${posted.statusCode}): ${posted.body}`);
      }
    }
  }

  const restoration: Restoration = {
    id: restorationId,
    type: restorationType,
    teeth: [...teeth],
    pontics: [...(options.pontics ?? [])],
    targetNodeId: traced ? 'node-target-scan' : tracedCrown ? TRACED_CROWN_CASE.scanNodeId : null,
    marginLines: tracedCrown
      ? { [teeth[0]!]: { anchors: [], closed: true, resampledPoints: crownDieMargin() } }
      : {},
    insertionAxis: [0, 0, 1],
    params: {
      cementGapMm: 0.05,
      marginalGapMm: 0.02,
      spacerStartMm: 0.8,
      minWallThicknessMm: 0.5,
      proximalContactPenetrationMm: 0.02,
      occlusalContactMm: 0,
    },
    stages: traced
      ? {
          bridgeAbutmentSurfaces: TRACED_BRIDGE_CASE.abutmentSurfacesHash,
          bridgePontic: TRACED_BRIDGE_CASE.ponticHash,
          finalMesh: finalMeshHash,
        }
      : tracedCrown
        ? {
            prepDie: crownDieHash!,
            innerSurface: options.innerSurfaceStageHash ?? contextMeshHash(qcContext['innerSurfaceMesh']),
            finalMesh: finalMeshHash,
          }
        : { finalMesh: finalMeshHash },
    qc: clientReport,
    ...(options.manufacturing ? { manufacturing: options.manufacturing } : {}),
  };
  const persistedDocument: CaseDocument = {
    id: caseId,
    schemaVersion: 2,
    createdAt: OP_TIMESTAMP,
    meshes: tracedCrown
      ? [
          {
            id: 'mesh-crown-scan',
            contentHash: TRACED_CROWN_CASE.scanMeshId,
            name: 'crown-scan.stl',
            unit: 'mm',
            triangleCount: crownScanMesh().indices.length / 3,
            fileHash: crownScanFileHash!,
          },
        ]
      : [],
    scene: traced
      ? [
          sceneNode('node-target-scan', TRACED_BRIDGE_CASE.targetMeshId, 'upperJaw'),
          sceneNode('node-gingiva-scan', TRACED_BRIDGE_CASE.gingivaMeshId, 'gingiva'),
        ]
      : tracedCrown
        ? [sceneNode(TRACED_CROWN_CASE.scanNodeId, TRACED_CROWN_CASE.scanMeshId, 'prepDie')]
        : [],
    restorations: [restoration],
    measurements: [],
    history: persistedHistory,
    settings: options.savedSettings ?? { materialProfileId: profile.id, profileVersion: profile.version },
  };
  const put = await app.inject({ method: 'PUT', url: `/api/cases/${caseId}`, payload: persistedDocument });
  if (put.statusCode !== 200) {
    throw new Error(`buildExportHarness: case save failed (${put.statusCode}): ${put.body}`);
  }

  // 3b. Phase 7 Task 6 (Part A): persist the CLEAN finalMesh container so the
  // export endpoint can certify the delivered outer envelope against it. The
  // returned content hash MUST equal `finalMeshHash` (the container reconstructs
  // the exact Float64 solid) — asserted, the "impossible by construction,
  // assert anyway" discipline.
  if (options.persistFinalMesh ?? true) {
    const container = encodeFinalMeshContainer({
      positions: finalMesh.positions,
      indices: finalMesh.indices,
    });
    const posted = await app.inject({
      method: 'POST',
      url: '/api/final-meshes',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from(container),
    });
    if (posted.statusCode !== 200) {
      throw new Error(`buildExportHarness: finalMesh persist failed (${posted.statusCode}): ${posted.body}`);
    }
    const postedHash = (posted.json() as { contentHash: string }).contentHash;
    if (postedHash !== finalMeshHash) {
      throw new Error(
        `buildExportHarness: persisted finalMesh contentHash (${postedHash}) != hashMesh(finalMesh) (${finalMeshHash})`,
      );
    }
  }

  // 4. The request. `caseJournalHash` covers the journal the CLIENT believes
  //    it saved: the full history normally; the MUTATED history when
  //    `mutateHistory` simulates a consistent adversary (hash gate passes,
  //    deeper verification must catch); the full history when
  //    `skipPersistExportOp` simulates the missed save (hash gate catches).
  const hashedHistory = options.mutateHistory ? persistedHistory : fullHistory;
  const request: RestorationExportRequest = {
    schemaVersion: 1,
    caseId,
    restorationId,
    restorationType,
    teeth: [...teeth],
    format,
    ...(headerText === undefined ? {} : { headerText }),
    meshContentHash: finalMeshHash,
    exportOperationId: exportOp.id,
    bytesBase64: Buffer.from(bytes).toString('base64'),
    bytesSha256,
    byteLength,
    qcReport: clientReport,
    acknowledgments,
    caseJournalHash: await hashCaseJournal(hashedHistory),
    journalOperationCount: hashedHistory.length,
    materialProfile: { id: profile.id, version: profile.version, checksum: profile.checksum },
    kernelVersion: KERNEL_VERSION,
  };

  return {
    body: { request, qcContext },
    request,
    bytes,
    caseId,
    restorationId,
    finalMeshHash,
    ackOps,
    exportOp,
    persistedDocument,
  };
}

/** Deep-clones a harness body through JSON — for per-test tampering of a
 * shared harness without cross-test contamination. */
export function cloneBody(body: ExportHarness['body']): ExportHarness['body'] {
  return JSON.parse(JSON.stringify(body)) as ExportHarness['body'];
}
