// runQc job test (Phase 4 Task 9) — the crown QC-gate-suite worker job.
// cad-pipeline's gate tests cover each gate's logic; here we prove the
// payload→runCrownQc wiring, the full 9-gate report shape, monotonic per-gate
// progress to 1, and cooperative cancellation. A genuine watertight synthetic
// crown is built (buildInnerSurface + constructShell) so every gate has real
// input; contact residuals are supplied on-target inline (the morph is not the
// subject here).
import { describe, expect, it } from 'vitest';
import { buildInnerSurface, constructShell, KERNEL_VERSION, type IndexedMesh, type Vec3 } from '@dqcad/kernel';
import { JobCancelledError, type JobContext } from './jobs/context.js';
import { runQcJob } from './jobs/runQc.js';

const AXIS: Vec3 = [0, 0, 1];
const MARGIN_R = 1.2, TOP_R = 0.8, MARGIN_Z = 0.5, TOP_Z = 2.0;

function buildFrustum(mR: number, tR: number, mZ: number, tZ: number, seg: number, capTop: boolean, capBot: boolean): IndexedMesh {
  const P: number[] = [];
  const push = (x: number, y: number, z: number): number => { P.push(x, y, z); return P.length / 3 - 1; };
  const b: number[] = [], t: number[] = [];
  for (let s = 0; s < seg; s++) { const th = (2 * Math.PI * s) / seg; b.push(push(mR * Math.cos(th), mR * Math.sin(th), mZ)); }
  for (let s = 0; s < seg; s++) { const th = (2 * Math.PI * s) / seg; t.push(push(tR * Math.cos(th), tR * Math.sin(th), tZ)); }
  const tr: number[] = [];
  for (let s = 0; s < seg; s++) { const sn = (s + 1) % seg; tr.push(b[s]!, b[sn]!, t[sn]!); tr.push(b[s]!, t[sn]!, t[s]!); }
  if (capBot) { const bc = push(0, 0, mZ); for (let s = 0; s < seg; s++) { const sn = (s + 1) % seg; tr.push(bc, b[sn]!, b[s]!); } }
  if (capTop) { const tc = push(0, 0, tZ); for (let s = 0; s < seg; s++) { const sn = (s + 1) % seg; tr.push(tc, t[s]!, t[sn]!); } }
  return { positions: new Float64Array(P), indices: Uint32Array.from(tr) };
}
function marginFlat(r: number, z: number, n: number): Float64Array {
  const flat: number[] = [];
  for (let i = 0; i < n; i++) { const th = (2 * Math.PI * i) / n; flat.push(r * Math.cos(th), r * Math.sin(th), z); }
  return new Float64Array(flat);
}

async function buildPayload() {
  const die = buildFrustum(MARGIN_R, TOP_R, MARGIN_Z, TOP_Z, 96, true, true);
  const marginPts: Vec3[] = [];
  const marginFlatArr = marginFlat(MARGIN_R, MARGIN_Z, 240);
  for (let i = 0; i < marginFlatArr.length; i += 3) marginPts.push([marginFlatArr[i]!, marginFlatArr[i + 1]!, marginFlatArr[i + 2]!]);
  const inner = (await buildInnerSurface(die, { pitchMm: 0.05, marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3, marginLoop: marginPts, insertionAxis: AXIS })).mesh;
  const outer = buildFrustum(MARGIN_R + 1.0, TOP_R + 1.0, MARGIN_Z, TOP_Z + 1.0, 96, true, false);
  const shell = await constructShell(outer, inner, { insertionAxis: AXIS, marginLoop: marginPts });
  return {
    crownPositions: shell.mesh.positions, crownIndices: shell.mesh.indices,
    innerPositions: inner.positions, innerIndices: inner.indices,
    outerPositions: shell.outerUsedMesh.positions, outerIndices: shell.outerUsedMesh.indices,
    diePositions: die.positions, dieIndices: die.indices,
    marginLoop: marginFlatArr, insertionAxis: AXIS,
    minWallThicknessMm: 0.5, occlusalMinWallThicknessMm: 0.5, connectorAreaTargetMm2: 7,
    contacts: [
      { kind: 'proximalMesial', targetPenetrationMm: 0.02, achievedSignedDistanceMm: -0.02, contactResidualMm: 0.0002, regionResidualMm: 0.0003, clampBound: false },
      { kind: 'proximalDistal', targetPenetrationMm: 0.02, achievedSignedDistanceMm: -0.02, contactResidualMm: 0.0002, regionResidualMm: 0.0003, clampBound: false },
      { kind: 'antagonist', targetPenetrationMm: 0, achievedSignedDistanceMm: 0, contactResidualMm: 0.0001, regionResidualMm: 0.0001, clampBound: false },
    ],
    contactClampWarning: false,
    cementGap: { marginalGapMm: 0.02, cementGapMm: 0.05, spacerStartMm: 0.8, blendWidthMm: 0.3, overcutMm: 0 },
    kernelVersion: KERNEL_VERSION, profileVersion: '1.1.0', journalHash: 'jh',
  };
}

describe('runQcJob', () => {
  it('runs the full 9-gate report; progress climbs to 1', async () => {
    const payload = await buildPayload();
    const progresses: number[] = [];
    const ctx: JobContext = { progress: (f) => progresses.push(f), cancelled: () => false };
    const { report } = await runQcJob(payload, ctx);

    expect(report.gates.map((g) => g.gate)).toEqual([
      'watertight', 'manifold', 'selfIntersection', 'minWallThickness', 'marginFit', 'cementGap', 'seating', 'connectorCrossSection', 'contact',
    ]);
    expect(report.kernelVersion).toBe(KERNEL_VERSION);
    for (const g of report.gates) expect(g.passed, `${g.gate}: ${g.message}`).toBe(true);
    expect(report.passed).toBe(true);
    expect(progresses.at(-1)).toBe(1);
    // Monotonic non-decreasing.
    for (let i = 1; i < progresses.length; i++) expect(progresses[i]!).toBeGreaterThanOrEqual(progresses[i - 1]!);
  }, 120000);

  it('W1: SUMS the journaled healErrorBoundMm onto the contact residual (fails pre-wiring)', async () => {
    // A single 40 µm proximal contact — passes ALONE (≤ 50 µm tolerance). With a
    // 20 µm journaled morph→shell heal bound threaded through the payload the
    // contact gate must sum to 60 µm → FAIL. Pre-wiring (payload.healErrorBoundMm
    // dropped by the job) the gate reads 40 µm and PASSES — this test is red.
    const payload = await buildPayload();
    const at40um = { kind: 'proximalMesial', targetPenetrationMm: 0.02, achievedSignedDistanceMm: -0.02, contactResidualMm: 0.04, regionResidualMm: 0.0003, clampBound: false };
    const withHeal = { ...payload, contacts: [at40um], healErrorBoundMm: 0.02 };
    const ctx: JobContext = { progress: () => {}, cancelled: () => false };

    const { report } = await runQcJob(withHeal, ctx);
    const contact = report.gates.find((g) => g.gate === 'contact')!;
    expect(contact.value).toBeCloseTo(0.06, 6);
    expect(contact.passed).toBe(false);
    expect(contact.message).toContain('heal shift');

    // Control: SAME 40 µm contact, NO heal bound → 40 µm → passes (proves the
    // failure above is the summed heal bound, not the contact itself).
    const noHeal = { ...payload, contacts: [at40um] };
    const { report: r2 } = await runQcJob(noHeal, ctx);
    const c2 = r2.gates.find((g) => g.gate === 'contact')!;
    expect(c2.value).toBeCloseTo(0.04, 6);
    expect(c2.passed).toBe(true);
  }, 120000);

  it('passes toolAccess on to the gate', async () => {
    const payload = await buildPayload();
    const ctx: JobContext = { progress: () => {}, cancelled: () => false };
    const { report } = await runQcJob({ ...payload, toolAccess: { radiusMm: 0.4, approach: 'tilting', marginReliefClipped: true } }, ctx);
    expect(report.gates).toHaveLength(10);
    expect(report.gates.at(-1)).toMatchObject({ gate: 'toolAccess', passed: false });
    expect(report.gates.at(-1)!.message).toContain('clipped');
  }, 120000);

  it('passes cementGap on to the gate, and can be cancelled while that is measured', async () => {
    const payload = await buildPayload();
    const wanted = { ...payload, cementGap: { ...payload.cementGap, cementGapMm: 0.12 } };
    const { report } = await runQcJob(wanted, { progress: () => {}, cancelled: () => false });
    expect(report.gates.find((g) => g.gate === 'cementGap')).toMatchObject({ passed: false });
    let last = 0;
    const ctx: JobContext = { progress: (f) => void (last = f), cancelled: () => last > 0.6 };
    await expect(runQcJob(payload, ctx)).rejects.toBeInstanceOf(JobCancelledError);
    expect(last).toBeLessThan(0.9); // the gates themselves have not started
  }, 120000);

  it('can be cancelled during the tool measurement, between two gates\' worth of progress', async () => {
    const payload = await buildPayload();
    let last = 0;
    const ctx: JobContext = { progress: (f) => void (last = f), cancelled: () => last >= 0.75 };
    const milled = { ...payload, toolAccess: { radiusMm: 0.4, approach: 'tilting' as const, marginReliefClipped: false } };
    await expect(runQcJob(milled, ctx)).rejects.toBeInstanceOf(JobCancelledError);
    expect(last).toBeLessThan(0.9); // the gates themselves have not started
  }, 120000);

  it('throws JobCancelledError when cancelled up front', async () => {
    const payload = await buildPayload();
    const ctx: JobContext = { progress: () => {}, cancelled: () => true };
    await expect(runQcJob(payload, ctx)).rejects.toBeInstanceOf(JobCancelledError);
  }, 120000);
});
