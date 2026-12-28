// packages/cad-pipeline/src/gates/toolAccess.test.ts
//
// The toolAccess gate (ADR-028 section 4). The measurement itself is tested in
// the kernel; here: the threshold with the error bound on top, the reasons to
// fail that are not a number, and the acceptance on a sharp die at the clinical
// pitch of 0.02 mm. report.test.ts covers the wiring into `runCrownQc`.
import { afterEach, describe, expect, it } from 'vitest';
import { analyzeMesh, buildInnerSurface, type IndexedMesh, type ToolApproach, type Vec3 } from '@dqcad/kernel';
import { minWallThicknessGate } from './minWallThickness.ts';
import {
  measureToolAccessForGate,
  TOOL_ACCESS_GATE_NAME,
  TOOL_ACCESS_GATE_THRESHOLD_MM,
  toolAccessGate,
  toolAccessGateCauses,
  type ToolAccessInput,
} from './toolAccess.ts';

afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const AXIS: Vec3 = [0, 0, 1];
/** 1.0 mm ball, enlargement 1.25. */
const RADIUS_MM = 0.4;
const MARGIN_EXCLUSION_MM = 0.2;

interface Intaglio {
  readonly mesh: IndexedMesh;
  readonly marginLoop: readonly Vec3[];
  readonly marginReliefClipped: boolean;
}

const DIE_HEIGHT_MM = 1.4;
const CHAMFER_MM = 0.6;

/** A box-shaped preparation with sharp edges, margin at z = 0: a 1 mm square
 * table, walls tapered by 6°, and a 45° chamfer around their foot with rounded
 * outer corners, so that the sharp vertical edges end well above the margin. */
function sharpDie(): { mesh: IndexedMesh; marginLoop: Vec3[] } {
  const arcSteps = 24;
  const tableHalf = 0.5;
  const footHalf = tableHalf + (DIE_HEIGHT_MM - CHAMFER_MM) * Math.tan(Math.PI / 30);
  const signs = [[1, 1], [-1, 1], [-1, -1], [1, -1]] as const;
  const square = (half: number, z: number): Vec3[] => signs.map(([x, y]) => [x * half, y * half, z]);
  const rim = (z: number): Vec3[] =>
    square(footHalf, z).flatMap(([x, y], corner) =>
      Array.from({ length: arcSteps + 1 }, (_, i): Vec3 => {
        const angle = (corner + i / arcSteps) * (Math.PI / 2);
        return [x + CHAMFER_MM * Math.cos(angle), y + CHAMFER_MM * Math.sin(angle), z];
      }),
    );
  const count = 4 * (arcSteps + 1);
  // Vertices: margin, the same ring 1 mm lower, foot, table, bottom centre.
  const positions = [...rim(0), ...rim(-1), ...square(footHalf, CHAMFER_MM), ...square(tableHalf, DIE_HEIGHT_MM), [0, 0, -1]].flat();
  const [foot, table, bottom] = [2 * count, 2 * count + 4, 2 * count + 8];
  const indices: number[] = [];
  for (let k = 0; k < count; k++) {
    const next = (k + 1) % count;
    const [corner, nextCorner] = [k, next].map((i) => foot + Math.floor(i / (arcSteps + 1))) as [number, number];
    indices.push(k, next, nextCorner);
    if (corner !== nextCorner) indices.push(k, nextCorner, corner);
    indices.push(count + k, count + next, next, count + k, next, k, bottom, count + next, count + k);
  }
  for (let k = 0; k < 4; k++) {
    const next = (k + 1) % 4;
    indices.push(foot + k, foot + next, table + next, foot + k, table + next, table + k);
  }
  indices.push(table, table + 1, table + 2, table, table + 2, table + 3);

  // The margin loop, at most 0.05 mm between points.
  const margin = rim(0);
  const marginLoop = margin.flatMap((a, k) => {
    const b = margin[(k + 1) % count]!;
    const pieces = Math.ceil(Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) / 0.05);
    return Array.from({ length: pieces }, (_, i): Vec3 => [a[0] + ((b[0] - a[0]) * i) / pieces, a[1] + ((b[1] - a[1]) * i) / pieces, 0]);
  });
  return { mesh: { positions: new Float64Array(positions), indices: Uint32Array.from(indices) }, marginLoop };
}

const built = new Map<string, Promise<Intaglio>>();
/** The sharp die's intaglio at 0.02 mm, each built once. */
function sharpIntaglio(milledFor: ToolApproach | null): Promise<Intaglio> {
  const build = async (): Promise<Intaglio> => {
    const { mesh, marginLoop } = sharpDie();
    const result = await buildInnerSurface(mesh, {
      marginalGapMm: 0.02,
      cementGapMm: 0.05,
      spacerStartMm: 0.8,
      blendWidthMm: 0.3,
      pitchMm: 0.02,
      marginLoop,
      insertionAxis: AXIS,
      ...(milledFor
        ? {
            milling: {
              tool: { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach: milledFor },
              marginExclusionMm: MARGIN_EXCLUSION_MM,
            },
          }
        : {}),
    });
    return { mesh: result.mesh, marginLoop, marginReliefClipped: result.toolRelief?.marginReliefClipped ?? false };
  };
  const key = String(milledFor);
  const intaglio = built.get(key) ?? build();
  built.set(key, intaglio);
  return intaglio;
}

/** A hemispherical cavity over the rim z = 0. */
function hemisphere(radiusMm: number): Intaglio {
  const rings = Array.from({ length: 48 }, (_, i): [number, number] => {
    const latitude = (i / 48) * (Math.PI / 2);
    return [radiusMm * Math.cos(latitude), radiusMm * Math.sin(latitude)];
  });
  return revolved(rings, radiusMm);
}

/** A cavity of radius 1 mm behind a round neck; it flares to the margin. */
function neckedChamber(neckRadiusMm: number): Intaglio {
  const centre = 0.5 + Math.sqrt(1 - neckRadiusMm ** 2);
  const start = Math.asin(0.5 - centre);
  const flare = Array.from({ length: 10 }, (_, i): [number, number] => [1.2 + ((neckRadiusMm - 1.2) * i) / 10, i / 20]);
  const arc = Array.from({ length: 30 }, (_, i): [number, number] => {
    const latitude = start + ((Math.PI / 2 - start) * i) / 30;
    return [Math.cos(latitude), centre + Math.sin(latitude)];
  });
  return revolved([...flare, ...arc], centre + 1, 64);
}

/** A body of revolution from the (radius, height) of its rings, the margin
 * first, closed at `apexMm`. Wound like an intaglio. */
function revolved(profile: readonly (readonly [number, number])[], apexMm: number, around = 192): Intaglio {
  const rings = profile.length;
  const points = profile.flatMap(([radius, z]) =>
    Array.from({ length: around }, (_, k): Vec3 => {
      const angle = (k / around) * 2 * Math.PI;
      return [radius * Math.cos(angle), radius * Math.sin(angle), z];
    }),
  );
  const indices: number[] = [];
  for (let r = 0; r < rings; r++) {
    for (let k = 0; k < around; k++) {
      const [a, b] = [r * around + k, r * around + ((k + 1) % around)];
      if (r === rings - 1) indices.push(a, b, points.length);
      else indices.push(a, b, b + around, a, b + around, a + around);
    }
  }
  return {
    mesh: { positions: new Float64Array([...points, [0, 0, apexMm]].flat()), indices: Uint32Array.from(indices) },
    marginLoop: points.slice(0, around),
    marginReliefClipped: false,
  };
}

async function gate(intaglio: Intaglio, overrides: Partial<ToolAccessInput> = {}) {
  const input: ToolAccessInput = {
    innerSurfaceMesh: intaglio.mesh,
    marginResampledPoints: intaglio.marginLoop,
    insertionAxis: AXIS,
    marginExclusionMm: MARGIN_EXCLUSION_MM,
    radiusMm: RADIUS_MM,
    approach: 'tilting',
    marginReliefClipped: intaglio.marginReliefClipped,
    ...overrides,
  };
  return toolAccessGate({ ...input, measurement: await measureToolAccessForGate(input) });
}

describe('toolAccessGate', () => {
  it('a cavity wider than the tool passes; the message names the zone and, for tilting, the shank', { timeout: 60_000 }, async () => {
    const tilting = await gate(hemisphere(1));
    expect(tilting).toMatchObject({ gate: TOOL_ACCESS_GATE_NAME, passed: true, acknowledged: false, threshold: 0.025, unit: 'mm' });
    expect(TOOL_ACCESS_GATE_THRESHOLD_MM).toBe(0.025);
    expect(tilting.value).toBeGreaterThan(0);
    expect(tilting.message).toContain('200 µm');
    expect(tilting.message).toMatch(/shank clearance is left to the CAM/);
    const axisParallel = await gate(hemisphere(1), { approach: 'axisParallel' });
    expect(axisParallel.passed).toBe(true);
    expect(axisParallel.message).not.toMatch(/left to the CAM/);
  });

  it('a cavity narrower than the tool fails', async () => {
    const result = await gate(hemisphere(0.3), { marginExclusionMm: 0.05 });
    expect(result.passed).toBe(false);
    expect(result.value).toBeGreaterThan(0.16);
  });

  it('a cavity behind a neck narrower than the tool fails: the tool cannot enter', { timeout: 150_000 }, async () => {
    const result = await gate(neckedChamber(0.39));
    expect(result.passed).toBe(false);
    expect(result.message).toMatch(/no way in/);
  });

  it('the same cavity behind a neck wider than the tool passes', { timeout: 150_000 }, async () => {
    const result = await gate(neckedChamber(0.41));
    expect(result.passed, result.message).toBe(true);
  });

  it('a clipped relief fails even where nothing is left', { timeout: 60_000 }, async () => {
    const result = await gate(hemisphere(1), { marginReliefClipped: true });
    expect(result.passed).toBe(false);
    expect(result.value).toBeLessThan(0.025);
    expect(result.message).toMatch(/clipped/);
    expect(toolAccessGateCauses(result)).toEqual({ shankBlocked: false, reliefClipped: true });
    expect(toolAccessGateCauses({ ...result, passed: true })).toEqual({ shankBlocked: false, reliefClipped: false });
  });

  it('nothing to measure fails, with no value', async () => {
    const result = await gate(hemisphere(1), { marginExclusionMm: 5 });
    expect(result).toMatchObject({ passed: false, value: null });
    expect(result.message).toMatch(/MEASUREMENT FAILED/);
  });

  it('a tool smaller than the threshold cannot pass by finding no position', async () => {
    // A hole 0.03 mm wide: "no position" then reads as only r = 0.02 mm.
    const tiny = hemisphere(1);
    const squeezed = { ...tiny, mesh: { ...tiny.mesh, positions: tiny.mesh.positions.map((c, i) => (i % 3 === 0 ? c * 0.015 : c)) } };
    const marginLoop = tiny.marginLoop.map(([x, y, z]): Vec3 => [x * 0.015, y, z]);
    expect(await gate({ ...squeezed, marginLoop }, { radiusMm: 0.02 })).toMatchObject({
      passed: false,
      message: expect.stringContaining('narrower than the tool'),
    });
  });
});

describe('toolAccessGate — the work limit', () => {
  it('a measurement that stopped fails, whatever it had found, and says so', async () => {
    const intaglio = hemisphere(1);
    const input = {
      innerSurfaceMesh: intaglio.mesh,
      marginResampledPoints: intaglio.marginLoop,
      insertionAxis: AXIS,
      radiusMm: RADIUS_MM,
      approach: 'tilting' as const,
      marginReliefClipped: false,
    };
    const measurement = await measureToolAccessForGate(input);
    expect(toolAccessGate({ ...input, measurement }).passed).toBe(true);
    const stopped = toolAccessGate({ ...input, measurement: { ...measurement, workLimitReached: true, workCount: 123 } });
    expect(stopped).toMatchObject({ passed: false, acknowledged: false, value: null });
    expect(stopped.message).toMatch(/^MEASUREMENT STOPPED at its limit of 123 steps, so nothing is proven/);
    expect(stopped.message).not.toMatch(/MEASUREMENT FAILED|the tool leaves|error bound/);
  });
});

describe('toolAccessGate — sharp die at 0.02 mm (ADR-028 acceptance 4 and 6)', () => {
  it('the die is closed', () => {
    expect(analyzeMesh(sharpDie().mesh)).toMatchObject({ watertight: true, degenerateCount: 0 });
  });

  it('not compensated: fails for both approaches', { timeout: 300_000 }, async () => {
    for (const approach of ['tilting', 'axisParallel'] as const) {
      const result = await gate(await sharpIntaglio(null), { approach });
      expect(result.passed).toBe(false);
      expect(result.value).toBeGreaterThan(0.15);
    }
  });

  it.each(['tilting', 'axisParallel'] as const)('compensated for %s: passes', { timeout: 300_000 }, async (approach) => {
    const result = await gate(await sharpIntaglio(approach), { approach });
    expect(result.passed, result.message).toBe(true);
    expect(result.value).toBeLessThanOrEqual(0.025);
  });

  it('a tilting relief on an axis-parallel machine: the shank is blocked', { timeout: 300_000 }, async () => {
    const result = await gate(await sharpIntaglio('tilting'), { approach: 'axisParallel' });
    expect(result.passed).toBe(false);
    expect(result.value).toBeLessThanOrEqual(0.025); // the ball itself gets there
    expect(result.message).toMatch(/shank/);
    expect(toolAccessGateCauses(result)).toEqual({ shankBlocked: true, reliefClipped: false });
  });

  it('under a thin occlusal wall the relief fails minWallThickness, which passed before', { timeout: 300_000 }, async () => {
    // 0.62 mm over the occlusal table, of which the wall gate subtracts its
    // sampling margin of up to 0.1 mm.
    const outer = boxShell(2, DIE_HEIGHT_MM + 0.05 + 0.62);
    const wall = async (milledFor: ToolApproach | null) => {
      const { mesh, marginLoop } = await sharpIntaglio(milledFor);
      return minWallThicknessGate({
        innerSurfaceMesh: mesh,
        outerSurfaceMesh: outer,
        minWallThicknessMm: 0.5,
        occlusalMinWallThicknessMm: 0.5,
        insertionAxis: AXIS,
        marginResampledPoints: marginLoop,
        marginExclusionMm: MARGIN_EXCLUSION_MM,
      });
    };
    const [before, after] = [await wall(null), await wall('tilting')];
    expect(before.passed, before.message).toBe(true);
    expect(after.passed, after.message).toBe(false);
  });
});

/** The five outer faces of a box over z = 0, in squares of about 1 mm: the wall
 * gate's sampling margin grows with triangles larger than 3 mm. */
function boxShell(halfWidthMm: number, heightMm: number): IndexedMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const face = (origin: Vec3, u: Vec3, v: Vec3): void => {
    const n = Math.ceil(2 * halfWidthMm);
    const first = positions.length / 3;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) positions.push(...origin.map((o, k) => o + (u[k]! * i + v[k]! * j) / n));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const a = first + i * (n + 1) + j;
        indices.push(a, a + n + 1, a + n + 2, a, a + n + 2, a + 1);
      }
    }
  };
  const [h, w, z] = [halfWidthMm, 2 * halfWidthMm, heightMm];
  face([-h, -h, z], [w, 0, 0], [0, w, 0]);
  face([-h, -h, 0], [w, 0, 0], [0, 0, z]);
  face([h, h, 0], [-w, 0, 0], [0, 0, z]);
  face([h, -h, 0], [0, w, 0], [0, 0, z]);
  face([-h, h, 0], [0, -w, 0], [0, 0, z]);
  return { positions: new Float64Array(positions), indices: Uint32Array.from(indices) };
}
