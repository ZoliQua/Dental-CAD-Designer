// test/golden/crown-open-arch-acceptance.test.ts
//
// Phase 10 Task 3 — THE ACCEPTANCE of the crown on an OPEN scan (phase
// acceptance 1 + 2, ADR-023 Decision 1). The closed-form open-arch prep case
// (kernel die/die.test-fixtures.ts `openArchPrepCase`: a shouldered prep die
// and two neighbour crowns on an open gingival sheet with a base cut) is
// imported through binary STL as the app imports it, and driven through the
// REAL client controller (engine/crownDesign.ts) on a real Node WorkerPool:
//
//   prepare die → intaglio → capture the neighbours from the scan (one pick
//   each) → anatomy → morph → shell → QC,
//
// in two lanes:
//
//   - the BUILT-IN template on tooth 11 (Task 3; the user opts out of the
//     library template, journaled);
//   - the fitted LIBRARY template on premolar 15 (Task 5 — the default when
//     the server's library is reachable; a premolar site per the Task 4
//     decision: the round die is a premolar-shaped preparation). Until
//     kernel 0.43.0 every crown gate passed here (phase acceptance 1),
//     with the crown 10 mm above its neighbours (Phase 14, below): the
//     template is fitted to the margin (crown-cervical-fit), the morph
//     holds the fitted ring, and the shell trims along it.
//
// Asserted for the built-in lane:
//   1. the QC verdict, measured on case geometry (no stand-in): eight of the
//      nine crown gates pass — watertight, manifold, self-intersection,
//      margin fit (0.00 µm), cement gap, seating on the extracted die, connector (N/A)
//      and contact against the captured neighbours. `minWallThickness` FAILS,
//      honestly: the built-in template is plane-trimmed at the margin, so its
//      cervical wall is a wedge, ~0.20 mm thick 0.2 mm above the margin (just
//      outside the profile's 0.2 mm finish-line band) on the crown solid as
//      built. The gate is right; the cure is the cervical fit (Task 4), and
//      the all-gates-pass lane is the fitted library template's (below);
//   2. the die is certified: a synthetic floor closes the open scan, and its
//      clearance (≥ the required clearance, and covering the intaglio built)
//      is journaled with the die op;
//   3. every stage op names the case inputs it consumed (the scan, the die,
//      the captures);
//   4. the pipeline twin (`runPrepDieStage`) cuts the identical die from the
//      same scan — the engine, the pipeline and (export-die.test.ts) the
//      server agree;
//   5. a fresh session rebuilt from the same case reproduces every stage hash
//      bit-identically (pinned in test-fixtures/golden/crown-open-arch.json,
//      version-guarded; both lanes).
//
// Plus env-gated real lanes (RUN_CROWN_REAL_DIE=1): real arch-case-01 tooth
// 11 through die extraction and the intaglio, recording the certificate and
// the intaglio's margin fit (the tooth is unprepared, so only these two
// stages are asserted); and, through the engine, the library incisor fitted
// to the real margin, morphed, shelled and QC'd, with its measured verdict
// (Phase 12 Task 3).
//
// Phase 11 Task 4 adds a third pinned lane: the fitted library INCISOR 11
// (asset 1.3.0) on the same open-arch case, with its measured verdict.
//
// Phase 14 Task 1 (ADR-027): with no antagonist the crown's height comes
// from the captured neighbours' occlusal level, lifted to cover the
// intaglio. This fixture's die is taller than its neighbours, so every lane
// reports the lift (asserted), and the premolar's occlusal wall now fails
// by about 10 µm. A fourth pinned lane, a consistent arch (a short
// preparation between full-height neighbours), places the crown at the
// neighbours' level with no lift; with Task 2's contact height band every
// gate passes there.
//
// It lives in test/ because it needs the client engine and the kernel's test
// fixtures together (the bridge-case-acceptance precedent).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KERNEL_VERSION, WorkerPool } from '@dqcad/kernel-workers';
import { parseStl, writeStlBinary } from '@dqcad/io';
import {
  detHypot,
  AXIS_DEFAULT_ROI_RADIUS_MM,
  PREP_DIE_DEFAULT_REQUIRED_CLEARANCE_MM,
  analyzeMesh,
  buildBvh,
  buildHalfedge,
  closestPoint,
  assertPrepDieCoversInnerSurface,
  extractMarginRegion,
  findBoundaryLoops,
  intake,
  prepDieInnerSurfaceNeeds,
  suggestInsertionAxis,
  type IndexedMesh,
} from '@dqcad/kernel';
import { openArchPrepCase } from '@dqcad/kernel/die-fixtures';
import { marginFitGate, runInnerSurfaceStage, runPrepDieStage, type PipelineMaterialProfile } from '@dqcad/cad-pipeline';
import { STARTER_TOOTH_ASSETS } from '@dqcad/tooth-library';
import { CROWN_DIE_EXTRACT_OP, NEIGHBOUR_CAPTURE_OP, type FdiTooth, type QcReport, type Vec3 } from '@dqcad/shared-types';
import { caseStore } from '../../apps/client/src/engine/caseStore.ts';
import { crownDesignEngine, type RunnablePool } from '../../apps/client/src/engine/crownDesign.ts';
import { setManufacturing } from '../../apps/client/src/engine/manufacturing.ts';
import { createRestoration } from '../../apps/client/src/engine/restorations.ts';
import { useServerStatusStore } from '../../apps/client/src/state/serverStatusStore.ts';
import { useCrownStore } from '../../apps/client/src/state/crownStore.ts';
import { __resetToothLibraryCacheForTests } from '../../apps/client/src/engine/toothLibrary.ts';
import type { MeshStats } from '../../apps/client/src/engine/repair.ts';
import { repoRoot } from '../../scripts/kernel-ops-lib.ts';
import { loadUpperjawMesh } from './upperjaw-mesh.ts';

const TOOTH = 11 as FdiTooth;
/** The library lane's site (Phase 10 Task 5, the Task 4 decision): a
 * premolar — the round prep die is a premolar/molar-shaped preparation, and
 * the placeholder library incisor cannot cover it. */
const LIBRARY_TOOTH = 15 as FdiTooth;
/** The intaglio pitch (a journaled parameter): coarser than the clinical
 * 20 µm to keep the golden in minutes — the bridge-case golden's pitch. */
const PITCH_MM = 0.06;
const EXPECTED_KERNEL_VERSION = '0.47.0';
const EXPECTED_MANIFOLD_VERSION = '3.5.1';
const PRINT = process.env['PRINT_CROWN_OPEN_ARCH_PINS'] === '1';
const RUN_REAL = process.env['RUN_CROWN_REAL_DIE'] === '1';
/** The real lane's measured QC verdict (2026-11-16, kernel 0.45.0). The
 * tooth is unprepared, so the wall and seating gates fail, as with the
 * built-in template. The contact gate PASSES: each proximal contact vertex
 * lies in the anterior band [0.60, 0.95] of the crown's height (ADR-027
 * Decision 3), and both targets are verified on 21's and 12's real captured
 * surface (0.0 µm). Under 0.41.0–0.44.0 the mesial contact was the crown's
 * globally nearest, cervical, vertex and failed on the capture's synthetic
 * closure (ADR-026); under ≤ 0.40.0 it drifted 65 µm unflagged.
 * Self-intersection passes (the azimuth-paired seam, 0.43.0). No gate is
 * weakened. */
const MEASURED_REAL_FAILING_GATES: string[] = ['minWallThickness', 'seating'];

interface Pin {
  kernelVersion: string;
  manifoldVersion: string;
  /** The built-in lane (Task 3). */
  stages: Record<string, string>;
  /** The fitted library lane (Task 5). */
  libraryStages: Record<string, string>;
  /** The fitted library incisor 11 lane (Phase 11 Task 4). */
  incisorStages: Record<string, string>;
  /** The consistent-arch premolar lane (Phase 14 Task 1). */
  consistentStages: Record<string, string>;
}
const PIN_PATH = join(repoRoot, 'test-fixtures', 'golden', 'crown-open-arch.json');
const PIN = PRINT ? null : (JSON.parse(readFileSync(PIN_PATH, 'utf8')) as Pin);

const STATS: MeshStats = {
  watertight: false,
  manifoldEdges: true,
  componentCount: 1,
  bbox: { min: [0, 0, 0], max: [1, 1, 1] },
  surfaceAreaMm2: 1,
  signedVolumeMm3: null,
  degenerateCount: 0,
  boundaryEdgeCount: 0,
};

const pool = new WorkerPool();

/** The scan as the app imports it: binary STL bytes (Float32 vertices)
 * parsed and welded by the same intake the import worker runs. */
function viaStl(mesh: IndexedMesh): IndexedMesh {
  const triangleCount = mesh.indices.length / 3;
  const soup = new Float64Array(triangleCount * 9);
  for (let t = 0; t < triangleCount; t++) {
    for (let v = 0; v < 3; v++) {
      const vi = mesh.indices[t * 3 + v]!;
      for (let k = 0; k < 3; k++) soup[t * 9 + v * 3 + k] = mesh.positions[vi * 3 + k]!;
    }
  }
  const bytes = writeStlBinary({ positions: soup, normals: null, triangleCount });
  return intake({ kind: 'soup', soup: parseStl(bytes).soup }).mesh;
}

function hashMesh(mesh: IndexedMesh): string {
  const h = createHash('sha256');
  h.update(Buffer.from(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength));
  h.update(Buffer.from(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
  return h.digest('hex');
}

/** What a click on the scan gives: the scan vertex nearest `target`. */
function pickOn(scan: IndexedMesh, target: Vec3): Vec3 {
  let best = Infinity;
  let at: Vec3 = [0, 0, 0];
  for (let i = 0; i < scan.positions.length; i += 3) {
    const d = detHypot(scan.positions[i]! - target[0], scan.positions[i + 1]! - target[1], scan.positions[i + 2]! - target[2]);
    if (d < best) {
      best = d;
      at = [scan.positions[i]!, scan.positions[i + 1]!, scan.positions[i + 2]!];
    }
  }
  return at;
}

const arch = openArchPrepCase();
const scan = viaStl(arch.scan);
/** The confirmed margin as the imported (Float32) scan holds it. */
const marginLoop: Vec3[] = arch.marginLoop.map((p): Vec3 => [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])]);
/** Phase 14 Task 1: a short preparation between full-height neighbours. */
const consistentArch = openArchPrepCase({ topZMm: 4.0, neighbours: { centreMm: 8.4, radiusMm: 3.5, heightMm: 9.0 } });
const consistentScan = viaStl(consistentArch.scan);
const CONSISTENT = {
  input: {
    mesh: consistentScan,
    margin: consistentArch.marginLoop.map((p): Vec3 => [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])]),
    axis: consistentArch.insertionAxis,
    name: 'open-arch-consistent-15.stl',
  },
  scan: consistentScan,
  neighbours: consistentArch.params.neighbours!,
};

/** The server's tooth library, as `GET /api/tooth-library/:fdi` and
 * `GET /api/meshes/:hash` serve it (the starter set, current version). */
const libraryFetch = (async (url: string) => {
  for (const asset of STARTER_TOOTH_ASSETS.values()) {
    if (url === `/api/tooth-library/${asset.metadata.fdi}`) return Response.json(asset.metadata);
    if (url === `/api/meshes/${asset.metadata.meshChecksum}`) return new Response(asset.meshBytes.slice());
  }
  return new Response('', { status: 404 });
}) as typeof fetch;

interface CaseInput {
  readonly mesh: IndexedMesh;
  readonly margin: Vec3[];
  readonly axis: Vec3;
  readonly name: string;
}

/** A fresh case: the open scan (or `input`'s) + a crown on `tooth` with its
 * margin and axis. */
async function setupCase(
  tooth: FdiTooth = TOOTH,
  input: CaseInput = { mesh: scan, margin: marginLoop, axis: arch.insertionAxis, name: 'open-arch-prep-11.stl' },
): Promise<{ restorationId: string; scanMeshId: string }> {
  caseStore.resetForTests();
  crownDesignEngine.resetForTests();
  __resetToothLibraryCacheForTests();
  crownDesignEngine.__setPoolForTests(pool as unknown as RunnablePool);
  useServerStatusStore.getState().setStatus('online');
  const { contentHash } = await pool.run('hashMesh', { positions: input.mesh.positions.slice(), indices: input.mesh.indices.slice() });
  caseStore.registerImportedMesh({
    contentHash,
    name: input.name,
    format: 'stl',
    positions: input.mesh.positions,
    indices: input.mesh.indices,
    stats: STATS,
    report: { weldEpsilonMm: 1e-6, steps: [] },
    operations: [],
  });
  const node = caseStore.addSceneNode(contentHash, 'upperJaw');
  const restoration = createRestoration({ type: 'crown', teeth: [tooth], targetNodeId: node.id });
  caseStore.updateRestoration(
    {
      ...restoration,
      marginLines: { [tooth]: { anchors: [], closed: true, resampledPoints: input.margin } },
      insertionAxis: input.axis,
    },
    {
      id: 'op-margin-axis',
      name: 'margin-edit',
      params: {},
      inputHashes: [],
      outputHashes: [],
      kernelVersion: 'test',
      timestamp: new Date(0).toISOString(),
    },
  );
  setManufacturing(restoration.id, { method: 'notMilled' });
  return { restorationId: restoration.id, scanMeshId: contentHash };
}

function restorationOf(id: string) {
  return caseStore.getDocument().restorations.find((r) => r.id === id)!;
}

function opOf(name: string) {
  return caseStore.getDocument().history.filter((o) => o.name === name).pop()!;
}

/** The whole crown through the real controller. Mesial lies at −X, the
 * built-in placement's convention; each neighbour is picked on its crown.
 * `builtin`: the user opts out of the library template (journaled); with
 * `library` the server's starter library is reachable and the default — the
 * fitted library template — applies. */
async function designCrown(
  template: 'builtin' | 'library' = 'builtin',
  tooth: FdiTooth = TOOTH,
  c: { input: CaseInput; scan: IndexedMesh; neighbours: { centreMm: number; heightMm: number } } = {
    input: { mesh: scan, margin: marginLoop, axis: arch.insertionAxis, name: 'open-arch-prep-11.stl' },
    scan,
    neighbours: arch.params.neighbours!,
  },
): Promise<{ restorationId: string; scanMeshId: string; report: QcReport; stages: Record<string, string> }> {
  const ids = await setupCase(tooth, c.input);
  const n = c.neighbours;
  if (template === 'library') crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
  crownDesignEngine.start(ids.restorationId);
  if (template === 'builtin') crownDesignEngine.setUseLibraryAnatomy(false);
  await crownDesignEngine.runPrepDie();
  await crownDesignEngine.runInnerSurface({ pitchMm: PITCH_MM });
  await crownDesignEngine.captureNeighbour('mesial', pickOn(c.scan, [-n.centreMm, 0, n.heightMm]));
  await crownDesignEngine.captureNeighbour('distal', pickOn(c.scan, [n.centreMm, 0, n.heightMm]));
  await crownDesignEngine.placeAnatomyAuto();
  await crownDesignEngine.runMorph();
  await crownDesignEngine.constructShell();
  await crownDesignEngine.runQc();
  const r = restorationOf(ids.restorationId);
  return { ...ids, report: r.qc!, stages: { ...(r.stages as Record<string, string>) } };
}

/** ADR-027: the placement's journaled height datum. */
interface HeightDatum {
  source: string;
  neighbourLevelMm: number | null;
  floorHeightMm: number | null;
  occlusalReductionShortfallMm: number;
}
function heightDatum(): HeightDatum {
  const d = opOf('crown-anatomy').params['occlusoGingivalDatum'] as HeightDatum;
  console.log(`[crown-open-arch] height datum ${JSON.stringify(d)}`);
  return d;
}

function table(report: QcReport): string {
  return report.gates.map((g) => `  ${g.passed ? '✓' : '✗'} ${g.gate.padEnd(22)} ${g.message.slice(0, 170)}`).join('\n');
}

beforeAll(() => {
  const manifold = JSON.parse(readFileSync(join(repoRoot, 'node_modules', 'manifold-3d', 'package.json'), 'utf8')) as { version: string };
  expect(manifold.version, 'the pins below are valid for this manifold-3d version only').toBe(EXPECTED_MANIFOLD_VERSION);
  expect(KERNEL_VERSION, 'the stage pins are valid for this kernel version only').toBe(EXPECTED_KERNEL_VERSION);
  if (PIN) {
    expect(PIN.kernelVersion).toBe(EXPECTED_KERNEL_VERSION);
    expect(PIN.manifoldVersion).toBe(EXPECTED_MANIFOLD_VERSION);
  }
});

afterAll(async () => {
  crownDesignEngine.resetForTests();
  caseStore.resetForTests();
  useServerStatusStore.getState().setStatus('unknown');
  await pool.destroy();
});

const GATES = [
  'watertight',
  'manifold',
  'selfIntersection',
  'minWallThickness',
  'marginFit',
  'cementGap',
  'seating',
  'connectorCrossSection',
  'contact',
];

describe('Phase 10 Task 3 — the crown on an open scan (built-in template)', () => {
  it('the imported scan is open (one base-cut boundary) — the die must be closed synthetically', () => {
    const stats = analyzeMesh(scan);
    expect(stats.watertight).toBe(false);
    expect(findBoundaryLoops(buildHalfedge(scan))).toHaveLength(1);
  });

  it('eight gates pass on case geometry, the cervical wall fails honestly; the die is certified; every stage op names its inputs; the hashes are pinned', async () => {
    const { restorationId, scanMeshId, report, stages } = await designCrown();
    console.log(`[crown-open-arch] kernel ${EXPECTED_KERNEL_VERSION}, pitch ${PITCH_MM} mm\n${table(report)}`);

    // 1. The verdict, measured on case geometry.
    expect(report.gates.map((g) => g.gate)).toEqual(GATES);
    for (const g of report.gates) {
      expect(g.inputProvenance, g.gate).toBeUndefined();
      if (g.gate === 'minWallThickness') continue;
      expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    }
    // The built-in template's plane-trimmed cervical wedge (see the module
    // doc): thinner than the profile minimum just above the finish-line band.
    const wall = report.gates.find((g) => g.gate === 'minWallThickness')!;
    expect(wall.passed, wall.message).toBe(false);
    expect(wall.value!).toBeGreaterThan(0.1);
    expect(wall.value!).toBeLessThan(wall.threshold!);
    expect(report.passed).toBe(false);
    // ADR-027: the crown's height comes from the captured neighbours. This
    // fixture's die (5.5 mm above its margin) is taller than its neighbours'
    // level (4.98 mm), so the floor lifts the top (measured 2026-11-16).
    const d = heightDatum();
    expect(d.source).toBe('neighbours');
    expect(d.neighbourLevelMm!).toBeCloseTo(4.978306, 5);
    expect(d.occlusalReductionShortfallMm).toBeCloseTo(1.071028, 5);

    // 2. The die: closed synthetically, certified, journaled.
    const dieOp = opOf(CROWN_DIE_EXTRACT_OP);
    const p = dieOp.params;
    console.log(
      `[crown-open-arch] die kept=${String(p['keptTriangleCount'])} synthetic=${String(p['syntheticTriangleCount'])} ` +
        `folds dropped=${String(p['foldTrianglesDropped'])} clearance=${String(p['clearanceMm'])} mm ` +
        `floor=${String(p['floorHeightMm'])} volume=${String(p['volumeMm3'])} mm³`,
    );
    expect(dieOp.inputHashes).toEqual([scanMeshId]);
    expect(dieOp.outputHashes).toEqual([stages['prepDie']]);
    expect(p['scanForm']).toBe('persisted-stl');
    expect(p['syntheticTriangleCount'] as number).toBeGreaterThan(0);
    expect(p['floorHeightMm']).not.toBeNull();
    const clearanceMm = p['clearanceMm'] as number;
    expect(clearanceMm).toBeGreaterThanOrEqual(PREP_DIE_DEFAULT_REQUIRED_CLEARANCE_MM);
    const rp = restorationOf(restorationId).params;
    const needs = prepDieInnerSurfaceNeeds({ marginalGapMm: rp.marginalGapMm, cementGapMm: rp.cementGapMm }, PITCH_MM);
    expect(clearanceMm).toBeGreaterThanOrEqual(needs.requiredClearanceMm);

    // 3. Every stage op names the case inputs it consumed.
    expect(opOf('crown-inner-surface').inputHashes).toContain(stages['prepDie']);
    const captures = caseStore
      .getDocument()
      .history.filter((o) => o.name === NEIGHBOUR_CAPTURE_OP && o.params['restorationId'] === restorationId);
    expect(captures.map((o) => o.params['side']).sort()).toEqual(['distal', 'mesial']);
    for (const c of captures) expect(c.inputHashes[0]).toBe(scanMeshId);
    const anatomy = opOf('crown-anatomy');
    for (const c of captures) expect(anatomy.inputHashes).toContain(c.outputHashes[0]);
    expect(anatomy.params['neighbourProvenance']).toBe('case');
    expect(anatomy.params['anatomySource']).toMatchObject({ origin: 'builtin' });

    // 4. The pipeline twin cuts the identical die.
    const twin = runPrepDieStage(
      {
        restorationId,
        restorationType: 'crown',
        materialProfile: { restorationParams: rp } as PipelineMaterialProfile,
        insertionAxis: arch.insertionAxis,
        targetMesh: { contentHash: scanMeshId, mesh: scan },
        marginLoops: { [TOOTH]: { closed: true, resampledPoints: marginLoop } },
        neighbors: {},
        antagonist: null,
        stages: {},
      },
      TOOTH,
      { hashMesh },
    );
    expect(twin.meshContentHash).toBe(stages['prepDie']);

    // 5. The pins (recorded by an independent run). Re-pin mode
    // (PRINT_CROWN_OPEN_ARCH_PINS=1, after a deliberate change) prints them.
    if (PIN) expect(stages).toEqual(PIN.stages);
    else console.log(`[crown-open-arch][pins] ${JSON.stringify(stages)}`);
  }, 1_800_000);
});

describe('Phase 10 Task 5 — the crown on an open scan, fitted library template (premolar 15)', () => {
  // The measured verdict (2026-11-16, kernel 0.44.0, ADR-027). Until 0.43.0
  // every gate passed here, but with the crown's top 10 mm above the
  // neighbours' (the uniform scale, with no height datum). The crown now
  // stands on the neighbours' level, lifted to cover the intaglio: this die
  // (5.5 mm, a flat dome Ø 3.8 mm) sits under the premolar's central fossa,
  // so the cusps rise 4.48 mm above the neighbours' level (the reported
  // shortfall). Covering along the axis leaves a thin normal wall on one
  // occlusal slope: 495 µm under 0.44.0, 489 µm under 0.45.0 (the contacts
  // move into their band, ADR-027 Decision 3), against 500 µm. The minimum
  // wall fails by about 10 µm. No gate is weakened. The all-gates lane is the
  // consistent arch (Phase 14, below).
  it('eight gates pass on case geometry; the crown covers the intaglio above the neighbours\' level, the shortfall reported; the occlusal wall fails by about 10 µm', async () => {
    const { report, stages } = await designCrown('library', LIBRARY_TOOTH);
    const fitOp = opOf('crown-cervical-fit');
    console.log(
      `[crown-open-arch library] fit residual ${((fitOp.params['errorBoundMm'] as number) * 1000).toFixed(1)} µm, ` +
        `emergence ${String(fitOp.params['emergenceOffsetMm'])} mm, ring ${String(fitOp.params['ringVertexCount'])} verts\n${table(report)}`,
    );

    // 1. The verdict, measured on case geometry (no stand-in input).
    expect(report.gates.map((g) => g.gate)).toEqual(GATES);
    for (const g of report.gates) {
      expect(g.inputProvenance, g.gate).toBeUndefined();
      if (g.gate === 'minWallThickness') continue;
      expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    }
    const wall = report.gates.find((g) => g.gate === 'minWallThickness')!;
    expect(wall.passed, wall.message).toBe(false);
    expect(wall.value!).toBeGreaterThan(0.48);
    expect(wall.value!).toBeLessThan(wall.threshold!);
    const d = heightDatum();
    expect(d.source).toBe('neighbours');
    expect(d.neighbourLevelMm!).toBeCloseTo(4.978306, 5);
    expect(d.occlusalReductionShortfallMm).toBeCloseTo(4.477864, 5);

    // 2. The template: the verified library premolar, fitted within the bound.
    const anatomy = opOf('crown-anatomy');
    expect(anatomy.params['anatomySource']).toMatchObject({ origin: 'library', fdi: 15, version: '1.3.0' });
    expect(anatomy.inputHashes).toContain(STARTER_TOOTH_ASSETS.get(LIBRARY_TOOTH)!.metadata.meshChecksum);
    expect(fitOp.inputHashes).toEqual([anatomy.outputHashes[0]]);
    expect(fitOp.outputHashes).toEqual([stages['anatomyPlacement']]);
    expect(fitOp.params['errorBoundMm'] as number).toBeLessThanOrEqual(fitOp.params['maxResidualMm'] as number);

    // 3. The morph held the fitted ring, and the shell trimmed along it.
    expect(opOf('crown-morph').params['fixedCervicalRingVertexCount']).toBe(fitOp.params['ringVertexCount']);
    expect(opOf('crown-shell').params['cervicalRingTrim']).toBe(true);

    // 4. The pins.
    if (PIN) expect(stages).toEqual(PIN.libraryStages);
    else console.log(`[crown-open-arch][library-pins] ${JSON.stringify(stages)}`);
  }, 1_800_000);
});

describe('Phase 14 — a consistent arch: the library premolar on the neighbours\' level, its contacts in their band (ADR-027)', () => {
  // The same open-arch case with a short preparation (die top 4.0 + 1.0 dome,
  // 3.5 mm above the margin) between full-height neighbours (9.0 mm above
  // the gingiva, 7.48 mm above the margin): the intaglio floor (6.33 mm)
  // lies below the neighbours' level, so the crown's top is AT the level and
  // nothing is lifted (Task 1, kernel 0.44.0). Under 0.44.0 the contact gate
  // failed on SYNTHETIC SURFACE for both sides: the dome-shaped neighbours
  // are widest at the gingiva, below the capture's cervical cut, and the
  // contact vertex was the crown's globally nearest one there. Under 0.45.0
  // (Task 2) each proximal contact vertex lies in the posterior band
  // [0.45, 0.90] of the crown's height, where the captured neighbour is real
  // surface. The measured verdict (2026-11-16): EVERY gate passes.
  it('the crown\'s top is at the neighbours\' level, no shortfall; every gate passes, the contacts on real neighbour surface; the hashes are pinned', async () => {
    const { report, stages } = await designCrown('library', LIBRARY_TOOTH, CONSISTENT);
    console.log(`[crown-open-arch consistent] \n${table(report)}`);
    expect(report.gates.map((g) => g.gate)).toEqual(GATES);
    for (const g of report.gates) {
      expect(g.inputProvenance, g.gate).toBeUndefined();
      expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    }
    expect(report.passed).toBe(true);
    expect(report.gates.find((g) => g.gate === 'contact')!.message).not.toMatch(/SYNTHETIC SURFACE/);
    expect(opOf('crown-morph').params['contactHeightBand']).toEqual([0.45, 0.9]);
    const d = heightDatum();
    expect(d.source).toBe('neighbours');
    expect(d.neighbourLevelMm!).toBeCloseTo(7.484941, 5);
    expect(d.floorHeightMm!).toBeLessThan(d.neighbourLevelMm!);
    expect(d.occlusalReductionShortfallMm).toBe(0);

    if (PIN) expect(stages).toEqual(PIN.consistentStages);
    else console.log(`[crown-open-arch][consistent-pins] ${JSON.stringify(stages)}`);
  }, 1_800_000);
});

describe('Phase 11 Task 4 — the crown on an open scan, fitted library INCISOR 11 (asset 1.3.0)', () => {
  // The measured verdict (2026-11-08; the wall and the datum re-measured
  // 2026-11-16 under ADR-027). The 1.3.0 incisor is placed and
  // fitted (residual 5.3 µm), and eight gates pass on case geometry: no
  // self-intersection, the margin and seating clean, both contacts
  // reached. The minimum wall fails (343 µm axial, 416 µm occlusal against
  // 500 µm): this die is ROUND — a premolar-shaped preparation, Ø 3.8 mm at
  // its top — and an incisor's lingual fossa and thin incisal third lie
  // inside that radius plus the wall. A real incisor preparation is
  // reduced lingually and incisally; that fixture is a tracked pending. No
  // gate is weakened (Phase 11 acceptance 3: the honest verdict).
  it('eight gates pass on case geometry, the minimum wall fails on this round die; the library incisor is fitted; the hashes are pinned', async () => {
    const { report, stages } = await designCrown('library', 11 as FdiTooth);
    const fitOp = opOf('crown-cervical-fit');
    console.log(
      `[crown-open-arch incisor] fit residual ${((fitOp.params['errorBoundMm'] as number) * 1000).toFixed(1)} µm\n${table(report)}`,
    );
    expect(report.gates.map((g) => g.gate)).toEqual(GATES);
    for (const g of report.gates) {
      expect(g.inputProvenance, g.gate).toBeUndefined();
      if (g.gate === 'minWallThickness') continue;
      expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    }
    const wall = report.gates.find((g) => g.gate === 'minWallThickness')!;
    expect(wall.passed, wall.message).toBe(false);
    expect(wall.value!).toBeGreaterThan(0.1);
    expect(wall.value!).toBeLessThan(wall.threshold!);
    // ADR-027 (2026-11-16): the round die lies inside the incisor's thin
    // incisal third, so covering it lifts the incisal edge 7.13 mm above the
    // neighbours' level.
    const d = heightDatum();
    expect(d.source).toBe('neighbours');
    expect(d.occlusalReductionShortfallMm).toBeCloseTo(7.128683, 5);

    const anatomy = opOf('crown-anatomy');
    expect(anatomy.params['anatomySource']).toMatchObject({ origin: 'library', fdi: 11, version: '1.3.0' });
    expect(anatomy.inputHashes).toContain(STARTER_TOOTH_ASSETS.get(11 as FdiTooth)!.metadata.meshChecksum);
    expect(fitOp.params['errorBoundMm'] as number).toBeLessThanOrEqual(fitOp.params['maxResidualMm'] as number);
    expect(opOf('crown-morph').params['fixedCervicalRingVertexCount']).toBe(fitOp.params['ringVertexCount']);

    if (PIN) expect(stages).toEqual(PIN.incisorStages);
    else console.log(`[crown-open-arch][incisor-pins] ${JSON.stringify(stages)}`);
  }, 1_800_000);
});

describe('Phase 15 Task 10b — a library template that does not cover the intaglio is refused (ADR-027 Decision 2)', () => {
  // The incisor lane above, with the template made narrower by an engine scale
  // override (the user's own move goes the same way; the panel offers translation
  // only). At 0.7 of its width the fitted incisor leaves part of the round die
  // outside: no height covers that.
  it('the incisor at 0.7 of its width falls back to the built-in template with the typed reason; at full width it is kept', async () => {
    const ids = await setupCase(TOOTH);
    const n = arch.params.neighbours!;
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(ids.restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: PITCH_MM });
    await crownDesignEngine.captureNeighbour('mesial', pickOn(scan, [-n.centreMm, 0, n.heightMm]));
    await crownDesignEngine.captureNeighbour('distal', pickOn(scan, [n.centreMm, 0, n.heightMm]));

    await crownDesignEngine.commitAnatomyTransform({ scale: { md: 1, bl: 1 } });
    expect(opOf('crown-anatomy').params['anatomySource']).toMatchObject({ origin: 'library', fdi: 11 });
    expect(useCrownStore.getState().anatomy?.cervicalFit).not.toBeNull();

    await crownDesignEngine.commitAnatomyTransform({ scale: { md: 0.7, bl: 0.7 } });
    const source = opOf('crown-anatomy').params['anatomySource'] as { detail: string };
    console.log(`[crown-open-arch 0.7 wide] ${JSON.stringify(source)}`);
    expect(source).toMatchObject({ origin: 'builtin', reason: 'intaglioNotCovered' });
    expect(source.detail).toMatch(/^[1-9]\d*; \d+\.\d\d mm$/);
    expect(useCrownStore.getState().anatomy?.anatomySource).toMatchObject({ origin: 'builtin', reason: 'intaglioNotCovered' });
    expect(useCrownStore.getState().anatomy?.cervicalFit).toBeNull();
  }, 1_800_000);
});

// The engine on the real scan, as e2e phase9-crown drives it: die, intaglio,
// both neighbours captured on the scan, then the default anatomy (the
// library incisor fitted to the real margin), morph, shell and QC.
//
// History: Phase 11 made the fit take this margin (it used to refuse it as
// not star-shaped) but refused it over the bound (178 µm). Phase 12
// (kernel 0.39.0 / 0.40.0, ADR-025) made the outline height continuous and
// the ring adaptive.
describe.skipIf(!RUN_REAL)('Phase 12 Task 3 — REAL arch-case-01 tooth 11: the fitted library incisor [RUN_CROWN_REAL_DIE=1]', () => {
  it('the library incisor is fitted within the bound on the real margin; the later gates report the unprepared tooth honestly', async () => {
    const upper = loadUpperjawMesh();
    const bvh = buildBvh(upper);
    const readRef = (fdi: number): Reference =>
      JSON.parse(readFileSync(join(repoRoot, 'test-fixtures', 'margins', 'arch-case-01', `${fdi}.reference.json`), 'utf8')) as Reference;
    const ref = readRef(11);
    const loop: Vec3[] = ref.resampledPoints.map((q) => [q[0], q[1], q[2]]);
    const seeds = ref.anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const axis = suggestInsertionAxis(upper, bvh, extractMarginRegion(upper, buildHalfedge(upper), seeds, AXIS_DEFAULT_ROI_RADIUS_MM)).best.direction;
    const ids = await setupCase(TOOTH, { mesh: upper, margin: loop, axis, name: 'arch-case-01-upperjaw.stl' });
    crownDesignEngine.__setToothLibraryFetchForTests(libraryFetch);
    crownDesignEngine.start(ids.restorationId);
    await crownDesignEngine.runPrepDie();
    await crownDesignEngine.runInnerSurface({ pitchMm: PITCH_MM });
    // The pick points: each neighbour's reference-trace centroid, lifted
    // 3 mm along the axis and snapped to the scan (e2e phase9-crown's).
    for (const [side, fdi] of [['mesial', 21], ['distal', 12]] as const) {
      const pts = readRef(fdi).resampledPoints;
      const c = pts.reduce<Vec3>((acc, p) => [acc[0] + p[0] / pts.length, acc[1] + p[1] / pts.length, acc[2] + p[2] / pts.length], [0, 0, 0]);
      await crownDesignEngine.captureNeighbour(side, closestPoint(upper, bvh, [c[0] + axis[0] * 3, c[1] + axis[1] * 3, c[2] + axis[2] * 3]).point);
    }
    await crownDesignEngine.placeAnatomyAuto();
    const source = opOf('crown-anatomy').params['anatomySource'] as { origin: string; reason?: string; detail?: string; fdi?: number; version?: string };
    const fitOp = caseStore.getDocument().history.filter((o) => o.name === 'crown-cervical-fit').pop();
    console.log(
      `[CROWN-REAL #11 library] source ${JSON.stringify({ origin: source.origin, reason: source.reason, detail: source.detail, version: source.version })}` +
        (fitOp
          ? ` fit residual ${((fitOp.params['errorBoundMm'] as number) * 1000).toFixed(1)} µm, ring ${String(fitOp.params['templateRingVertexCount'])} → ${String(fitOp.params['ringVertexCount'])} ` +
            `(${String(fitOp.params['ringRefineLevels'])} levels), moved ≤ ${(fitOp.params['maxRingDisplacementMm'] as number).toFixed(3)} mm`
          : ''),
    );
    expect(source).toMatchObject({ origin: 'library', fdi: 11, version: '1.3.0' });
    expect(fitOp!.params['errorBoundMm'] as number).toBeLessThanOrEqual(fitOp!.params['maxResidualMm'] as number);

    // ADR-027 (measured 2026-11-16, kernel 0.44.0): the neighbours' level at
    // the site is 4.54 mm above the margin. The intaglio follows the
    // unprepared tooth, so covering it lifts the crown's top to 8.93 mm (it
    // stood at 11.68 mm under the uniform scale). The 4.40 mm lift is the
    // unprepared tooth's true message: insufficient occlusal reduction.
    const datum = opOf('crown-anatomy').params['occlusoGingivalDatum'] as {
      source: string;
      neighbourLevelMm: number;
      occlusalReductionShortfallMm: number;
    };
    console.log(`[CROWN-REAL #11 library] height datum ${JSON.stringify(datum)}`);
    expect(datum.source).toBe('neighbours');
    expect(datum.neighbourLevelMm).toBeCloseTo(4.535057, 5);
    expect(datum.occlusalReductionShortfallMm).toBeCloseTo(4.397774, 5);
    await crownDesignEngine.runMorph();
    console.log(
      `[CROWN-REAL #11 library] morph contacts ${JSON.stringify(
        useCrownStore.getState().morph?.contacts.map((c) => ({ kind: c.kind, achieved: c.achievedSignedDistanceMm, residual: c.contactResidualMm })),
      )}`,
    );
    await crownDesignEngine.constructShell();
    await crownDesignEngine.runQc();
    const report = restorationOf(ids.restorationId).qc!;
    console.log(`[CROWN-REAL #11 library] QC\n${table(report)}`);
    for (const g of report.gates) expect(g.inputProvenance, g.gate).toBeUndefined();
    const failing = report.gates.filter((g) => !g.passed).map((g) => g.gate).sort();
    expect(failing).toEqual(MEASURED_REAL_FAILING_GATES);
    // ADR-027 Decision 3: both contacts in the anterior band, on real
    // neighbour surface, verified.
    const contact = report.gates.find((g) => g.gate === 'contact')!;
    expect(contact.passed, contact.message).toBe(true);
    expect(contact.message).not.toMatch(/SYNTHETIC SURFACE/);
    expect(opOf('crown-morph').params['contactHeightBand']).toEqual([0.6, 0.95]);
  }, 1_800_000);
});

interface Reference {
  resampledPoints: readonly [number, number, number][];
  anchors: readonly { triangleIndex: number; barycentric: readonly [number, number, number] }[];
}

// The real lane runs the PIPELINE twin (the die stage, then the intaglio
// stage on the die, as the engine does) — the engine on this scan is covered
// by e2e phase9-crown.
describe.skipIf(!RUN_REAL)('Phase 10 Task 3 — REAL arch-case-01 tooth 11: die + intaglio [RUN_CROWN_REAL_DIE=1]', () => {
  it('extracts a certified die from the open scan and builds the intaglio on it; records the margin fit', async () => {
    const upper = loadUpperjawMesh();
    const ref = JSON.parse(
      readFileSync(join(repoRoot, 'test-fixtures', 'margins', 'arch-case-01', '11.reference.json'), 'utf8'),
    ) as Reference;
    const loop: Vec3[] = ref.resampledPoints.map((q) => [q[0], q[1], q[2]]);
    const seeds = ref.anchors.map((a) => ({ triangleIndex: a.triangleIndex, barycentric: a.barycentric as Vec3 }));
    const axis = suggestInsertionAxis(
      upper,
      buildBvh(upper),
      extractMarginRegion(upper, buildHalfedge(upper), seeds, AXIS_DEFAULT_ROI_RADIUS_MM),
    ).best.direction;
    const restorationParams = {
      cementGapMm: 0.05,
      marginalGapMm: 0.02,
      spacerStartMm: 0.8,
      minWallThicknessMm: 0.5,
      proximalContactPenetrationMm: 0.02,
      occlusalContactMm: 0,
    };
    const ctx = {
      restorationId: 'arch-case-01-11',
      restorationType: 'crown' as const,
      materialProfile: { restorationParams } as PipelineMaterialProfile,
      insertionAxis: axis,
      targetMesh: { contentHash: hashMesh(upper), mesh: upper },
      marginLoops: { [TOOTH]: { closed: true, resampledPoints: loop } },
      neighbors: {},
      antagonist: null,
      stages: {},
    };
    const t0 = performance.now();
    const die = runPrepDieStage(ctx, TOOTH, { hashMesh });
    const dieMs = performance.now() - t0;
    expect(die.die.floorHeightMm).not.toBeNull();
    expect(die.die.clearanceMm).toBeGreaterThanOrEqual(PREP_DIE_DEFAULT_REQUIRED_CLEARANCE_MM);
    // The certificate covers this intaglio (the worker job's check).
    assertPrepDieCoversInnerSurface(die.die, restorationParams, PITCH_MM);

    const t1 = performance.now();
    const inner = await runInnerSurfaceStage(
      { ...ctx, targetMesh: { contentHash: die.meshContentHash!, mesh: die.mesh! } },
      TOOTH,
      { pitchMm: PITCH_MM, hashMesh },
    );
    const innerMs = performance.now() - t1;
    const fit = marginFitGate({ innerSurfaceMesh: inner.mesh!, marginResampledPoints: loop });
    console.log(
      `[CROWN-REAL-DIE #11] die kept=${die.die.keptTriangleCount} synthetic=${die.die.syntheticTriangleCount} ` +
        `folds dropped=${die.die.foldTrianglesDropped} clearance=${die.die.clearanceMm.toFixed(4)} mm (${dieMs.toFixed(0)} ms); ` +
        `intaglio ${inner.mesh!.indices.length / 3} tris at ${PITCH_MM} mm (${innerMs.toFixed(0)} ms); ${fit.message}`,
    );
    expect(analyzeMesh(die.mesh!).watertight).toBe(true);
    expect(fit.passed, fit.message).toBe(true);
  }, 1_800_000);
});

