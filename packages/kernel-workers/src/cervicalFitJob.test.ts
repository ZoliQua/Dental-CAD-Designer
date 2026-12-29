// fitCervicalRing job tests (Phase 10 Task 5) — via a real Node worker_threads
// WorkerPool. The fit itself (emergence loop, RBF, @errorBound) is covered at
// the kernel level (anatomy/cervicalFit.test.ts); these prove the JOB: it is
// byte-identical to the direct kernel call with the offset built from the
// profile values it is given, and a refusal comes back as a typed result with
// the kernel's reason (the engine falls back to the built-in template and
// says why), never a crash.
import { afterEach, describe, expect, it } from 'vitest';
import { cervicalEmergenceOffsetMm, detCos, detSin, fitCervicalRing, measureIntaglioCoverage, type Vec3 } from '@dqcad/kernel';
import { loadToothAssetInProcess } from '@dqcad/tooth-library';
import { WorkerPool } from './pool.js';

const pools: WorkerPool[] = [];
function createPool(): WorkerPool {
  const pool = new WorkerPool({ size: 1 });
  pools.push(pool);
  return pool;
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.destroy()));
});

const GAPS = { marginalGapMm: 0.02, cementGapMm: 0.05, minWallThicknessMm: 0.5 };

/** The library premolar 15 as-is, and a circular margin around its ring
 * (radius 4 mm, at the ring's mean height) — the fit pulls the ring out. */
function premolarCase(): { positions: Float64Array; indices: Uint32Array; ring: number[]; margin: Vec3[] } {
  const asset = loadToothAssetInProcess(15);
  const ring = [...asset.metadata.cervicalRing!];
  const p = asset.mesh.positions;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const v of ring) {
    cx += p[v * 3]!;
    cy += p[v * 3 + 1]!;
    cz += p[v * 3 + 2]!;
  }
  cx /= ring.length;
  cy /= ring.length;
  cz /= ring.length;
  const margin: Vec3[] = [];
  for (let i = 0; i < 96; i++) {
    const t = (2 * Math.PI * i) / 96;
    margin.push([cx + 4 * detCos(t), cy + 4 * detSin(t), cz]);
  }
  return { positions: asset.mesh.positions, indices: asset.mesh.indices, ring, margin };
}

describe('fitCervicalRing job', () => {
  it('is byte-identical to the direct kernel call, with the offset built from the profile values', async () => {
    const pool = createPool();
    const c = premolarCase();
    const result = await pool.run('fitCervicalRing', {
      positions: c.positions.slice(),
      indices: c.indices.slice(),
      cervicalRing: c.ring,
      marginLoop: new Float64Array(c.margin.flat()),
      insertionAxis: [0, 0, 1],
      ...GAPS,
    });
    const direct = fitCervicalRing({
      mesh: { positions: c.positions, indices: c.indices },
      cervicalRing: c.ring,
      marginLoop: c.margin,
      insertionAxis: [0, 0, 1],
      emergenceOffsetMm: cervicalEmergenceOffsetMm(GAPS),
    });
    if (!result.ok) throw new Error(`expected a fit, got ${result.reason}`);
    expect(Array.from(result.positions)).toEqual(Array.from(direct.mesh.positions));
    expect(Array.from(result.indices)).toEqual(Array.from(direct.mesh.indices));
    expect(result.errorBoundMm).toBe(direct.errorBoundMm);
    expect(result.emergenceOffsetMm).toBe(cervicalEmergenceOffsetMm(GAPS));
    expect(result.maxRingDisplacementMm).toBe(direct.maxRingDisplacementMm);
    expect(result.movedVertexCount).toBe(direct.movedVertexCount);
    expect(result.cervicalBlendMm).toBe(direct.cervicalBlendMm);
  });

  it('with the profile bound, refines the ring (ADR-025) and returns the refined ring — byte-identical to the direct kernel call', async () => {
    const pool = createPool();
    const c = premolarCase();
    // A 10-lobe ±0.7 mm scallop on the circular margin: the 72-vertex
    // premolar ring cannot follow it within 50 µm unrefined.
    const scalloped: Vec3[] = c.margin.map((p, i) => [p[0], p[1], p[2] + 0.7 * detCos((2 * Math.PI * 10 * i) / c.margin.length)]);
    const result = await pool.run('fitCervicalRing', {
      positions: c.positions.slice(),
      indices: c.indices.slice(),
      cervicalRing: c.ring,
      marginLoop: new Float64Array(scalloped.flat()),
      insertionAxis: [0, 0, 1],
      ...GAPS,
      maxResidualMm: 0.05,
    });
    const direct = fitCervicalRing({
      mesh: { positions: c.positions, indices: c.indices },
      cervicalRing: c.ring,
      marginLoop: scalloped,
      insertionAxis: [0, 0, 1],
      emergenceOffsetMm: cervicalEmergenceOffsetMm(GAPS),
      maxResidualMm: 0.05,
    });
    if (!result.ok) throw new Error(`expected a fit, got ${result.reason}`);
    expect(direct.ringRefineLevels).toBeGreaterThan(0);
    expect(result.cervicalRing).toEqual(direct.cervicalRing);
    expect(result.cervicalRing.length).toBeGreaterThan(c.ring.length);
    expect(result.ringVertexCount).toBe(result.cervicalRing.length);
    expect(result.ringRefineLevels).toBe(direct.ringRefineLevels);
    expect(result.maxRingRefineLevels).toBe(3);
    expect(Array.from(result.indices)).toEqual(Array.from(direct.mesh.indices));
    expect(result.errorBoundMm).toBe(direct.errorBoundMm);
  });

  it('returns the kernel refusal reason instead of throwing (a ring that is not an edge loop)', async () => {
    const pool = createPool();
    const c = premolarCase();
    const result = await pool.run('fitCervicalRing', {
      positions: c.positions.slice(),
      indices: c.indices.slice(),
      cervicalRing: [c.ring[0]!, c.ring[2]!, c.ring[4]!, c.ring[6]!],
      marginLoop: new Float64Array(c.margin.flat()),
      insertionAxis: [0, 0, 1],
      ...GAPS,
    });
    expect(result).toMatchObject({ ok: false, reason: 'ring-not-edge-loop' });
  });

  it('with the intaglio, reports the vertices the fitted template does not cover (ADR-027 Decision 2); without it, null', async () => {
    const pool = createPool();
    const c = premolarCase();
    const centre = c.margin.reduce<Vec3>((a, p) => [a[0] + p[0] / 96, a[1] + p[1] / 96, a[2] + p[2] / 96], [0, 0, 0]);
    // Under the crown's middle; 1 mm up but 20 mm to the side; far above.
    const intaglioPositions = new Float64Array([
      centre[0], centre[1], centre[2] + 1,
      centre[0] + 20, centre[1], centre[2] + 1,
      centre[0], centre[1], centre[2] + 30,
      // The margin itself: the ring is fitted outside it, so it is covered.
      ...c.margin.flat(),
    ]);
    const payload = {
      positions: c.positions,
      indices: c.indices,
      cervicalRing: c.ring,
      marginLoop: new Float64Array(c.margin.flat()),
      insertionAxis: [0, 0, 1] as Vec3,
      ...GAPS,
    };
    const result = await pool.run('fitCervicalRing', { ...payload, intaglioPositions });
    if (!result.ok) throw new Error(`expected a fit, got ${result.reason}`);
    expect(result.intaglioCoverage!.uncoveredVertexCount).toBe(2);
    expect(result.intaglioCoverage!.highestUncoveredMm!).toBeCloseTo(30, 9);
    const direct = fitCervicalRing({
      mesh: { positions: c.positions, indices: c.indices },
      cervicalRing: c.ring,
      marginLoop: c.margin,
      insertionAxis: [0, 0, 1],
      emergenceOffsetMm: cervicalEmergenceOffsetMm(GAPS),
    });
    expect(result.intaglioCoverage).toEqual(
      measureIntaglioCoverage({ outer: direct.mesh, intaglioPositions, insertionAxis: [0, 0, 1], origin: direct.marginCentroid }),
    );
    const without = await pool.run('fitCervicalRing', payload);
    expect(without).toMatchObject({ ok: true, intaglioCoverage: null });
  });
});
