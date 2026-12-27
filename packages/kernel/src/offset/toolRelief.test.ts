// packages/kernel/src/offset/toolRelief.test.ts
//
// Analytic-first tests for the milling-tool relief. Every cavity below is a
// closed-form field written straight into a grid: +Z is the insertion axis,
// z = 0 is the crop plane, negative is inside, slices below the crop plane are
// the `+Infinity` sentinel, exactly like `buildInnerSurface`'s field.
//
// The single 90° edge is tested on a CYLINDRICAL cavity: its only edge is the
// 90° ring between wall and ceiling. A box also has three-face corners, whose
// larger overcut would hide the edge's.
import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../bvh/geometry.ts';
import { analyzeMesh } from '../intake/analyze.ts';
import { weldVertices } from '../intake/weld.ts';
import { marchingCubes, type ScalarGrid } from './marchingCubes.ts';
import {
  applyToolRelief,
  effectiveToolRadiusMm,
  ToolCannotEnterError,
  ToolReliefTooLargeError,
  type MillingToolParams,
  type ToolReliefInput,
} from './toolRelief.ts';

/** Cement gap the design tables assume: it rounds the cavity's corners. */
const GAP_MM = 0.05;
const TAPER_6 = (6 * Math.PI) / 180;

type Field = (x: number, y: number, z: number) => number;

/** Rounds the convex corner between two or three faces to `g`, given the
 * signed distances (positive outside) to the faces. */
function roundedCorner(g: number, a: number, b: number, c = -Infinity): number {
  const qa = a + g;
  const qb = b + g;
  const qc = c + g;
  return Math.hypot(Math.max(qa, 0), Math.max(qb, 0), Math.max(qc, 0)) + Math.min(Math.max(qa, qb, qc), 0) - g;
}

function boxCavity(widthX: number, widthY: number, height: number, g: number): Field {
  return (x, y, z) => roundedCorner(g, Math.abs(x) - widthX / 2, Math.abs(y) - widthY / 2, z - height);
}

/** Circular cavity; `taper` is the angle of the wall to the axis. The wall
 * meets the ceiling at `radius`. */
function roundCavity(radius: number, height: number, g: number, taper = 0): Field {
  const cos = Math.cos(taper);
  const sin = Math.sin(taper);
  if (taper === 0) return (x, y, z) => roundedCorner(g, Math.hypot(x, y) - radius, z - height);
  return (x, y, z) => {
    // Section plane: distance to the wedge {wall <= -g, ceiling <= -g}, less g.
    const rho = Math.hypot(x, y);
    const wall = (rho - radius) * cos + (z - height) * sin + g;
    const ceiling = z - height + g;
    // The inset wedge's corner, and the two edge directions leaving it.
    const cz = height - g;
    const crho = radius + (g * sin - g) / cos;
    const alongCeiling = -(rho - crho);
    const alongWall = (rho - crho) * sin - (z - cz) * cos;
    if (wall <= 0 && ceiling <= 0) return Math.max(wall, ceiling) - g;
    if (ceiling > 0 && alongCeiling >= 0) return ceiling - g;
    if (wall > 0 && alongWall >= 0) return wall - g;
    return Math.hypot(rho - crho, z - cz) - g;
  };
}

function union(a: Field, b: Field): Field {
  return (x, y, z) => Math.min(a(x, y, z), b(x, y, z));
}

/** Samples `field` over ±halfX × ±halfY × [-3 pitch, top], cropped at z = 0.
 * A quarter-pitch lateral offset keeps faces off the lattice. */
function sampleCavity(
  field: Field,
  halfX: number,
  halfY: number,
  top: number,
  pitchMm: number,
): { field: ScalarGrid; zCutIndex: number } {
  const zCutIndex = 3;
  const nx = Math.ceil((2 * halfX) / pitchMm) + 1;
  const ny = Math.ceil((2 * halfY) / pitchMm) + 1;
  const nz = zCutIndex + Math.ceil(top / pitchMm) + 1;
  const origin: Vec3 = [-halfX + 0.25 * pitchMm, -halfY + 0.25 * pitchMm, -zCutIndex * pitchMm];
  const grid = new Float32Array(nx * ny * nz).fill(Number.POSITIVE_INFINITY);
  for (let iz = zCutIndex; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        grid[(iz * ny + iy) * nx + ix] = field(
          origin[0] + ix * pitchMm,
          origin[1] + iy * pitchMm,
          (iz - zCutIndex) * pitchMm,
        );
      }
    }
  }
  return { field: { grid, dims: [nx, ny, nz], origin, pitchMm }, zCutIndex };
}

function circleLoop(radius: number, z: number, count = 96): Vec3[] {
  return Array.from({ length: count }, (_, i): Vec3 => {
    const a = (2 * Math.PI * i) / count;
    return [radius * Math.cos(a), radius * Math.sin(a), z];
  });
}

const FAR_LOOP = circleLoop(50, -50);

function reliefInput(
  sampled: { field: ScalarGrid; zCutIndex: number },
  radiusMm: number,
  overrides: Partial<ToolReliefInput> = {},
): ToolReliefInput {
  return {
    ...sampled,
    fieldLipschitz: 1,
    marginLoop: FAR_LOOP,
    protectMm: 0,
    radiusMm,
    approach: 'tilting',
    ...overrides,
  };
}

function hashGrid(field: ScalarGrid): string {
  const { grid } = field;
  return createHash('sha256')
    .update(new Uint8Array(grid.buffer, grid.byteOffset, grid.byteLength))
    .update(JSON.stringify([field.dims, field.origin, field.pitchMm]))
    .digest('hex');
}

/** Calls `visit` for each sample of the INPUT grid with its old and new value. */
function forEachInputSample(
  before: ScalarGrid,
  after: ScalarGrid,
  visit: (oldValue: number, newValue: number, position: Vec3, iz: number) => void,
): void {
  const shift = [0, 1, 2].map((a) => Math.round((before.origin[a]! - after.origin[a]!) / before.pitchMm));
  const [nx, ny, nz] = before.dims;
  const [mx, my] = after.dims;
  for (let iz = 0; iz < nz; iz++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const moved = ((iz + shift[2]!) * my + iy + shift[1]!) * mx + ix + shift[0]!;
        visit(
          before.grid[(iz * ny + iy) * nx + ix]!,
          after.grid[moved]!,
          [
            before.origin[0] + ix * before.pitchMm,
            before.origin[1] + iy * before.pitchMm,
            before.origin[2] + iz * before.pitchMm,
          ],
          iz,
        );
      }
    }
  }
}

/** Added volume for an untapered `roundCavity`, without any 3D grid: ADR-028's
 * balls in the section plane, integrated over the section and revolved. In the
 * section, the reachable centres are the quadrant rho <= R - r, z <= H - r. */
function roundCavityReliefVolume(radius: number, height: number, g: number, r: number): number {
  const wallPoints: [number, number][] = [];
  for (let t = g; t <= r; t += 0.005) wallPoints.push([radius - t, height], [radius, height - t]);
  for (let a = 0; a <= 90; a += 2) {
    const angle = (a * Math.PI) / 180;
    wallPoints.push([radius - g + g * Math.cos(angle), height - g + g * Math.sin(angle)]);
  }
  const balls = wallPoints.map(([rho, z]): [number, number] => {
    const toRho = Math.min(rho, radius - r) - rho;
    const toZ = Math.min(z, height - r) - z;
    const d = Math.hypot(toRho, toZ);
    return [rho + (r * toRho) / d, z + (r * toZ) / d];
  });
  const step = 0.005;
  let volume = 0;
  // A ball's centre is at most r inside the faces, so it cuts them within 2r.
  for (let rho = radius - 2 * r + step / 2; rho < radius + r; rho += step) {
    for (let z = height - 2 * r + step / 2; z < height + r; z += step) {
      if (roundedCorner(g, rho - radius, z - height) < 0) continue;
      if (balls.some(([bRho, bZ]) => (rho - bRho) ** 2 + (z - bZ) ** 2 < r * r)) {
        volume += 2 * Math.PI * rho * step * step;
      }
    }
  }
  return volume;
}

describe('effectiveToolRadiusMm', () => {
  const tool: MillingToolParams = { toolDiameterMm: 1, allowanceMm: 0, enlargementFactor: 1.25, approach: 'tilting' };

  it('divides the tool by the enlargement and adds the allowance to the diameter', () => {
    expect(effectiveToolRadiusMm(tool)).toBe(0.4);
    expect(effectiveToolRadiusMm({ ...tool, allowanceMm: 0.1, enlargementFactor: 1 })).toBeCloseTo(0.55, 12);
  });

  it.each([
    ['toolDiameterMm', 0],
    ['toolDiameterMm', Number.NaN],
    ['toolDiameterMm', Infinity],
    ['allowanceMm', -0.01],
    ['allowanceMm', Number.NaN],
    ['enlargementFactor', 0.99],
    ['enlargementFactor', Infinity],
  ] as const)('rejects %s = %s', (key, value) => {
    expect(() => effectiveToolRadiusMm({ ...tool, [key]: value })).toThrow(RangeError);
  });
});

describe('applyToolRelief — overcut against the closed form', () => {
  it.each([
    [0.4, 0.103],
    [0.6, 0.161],
  ])('90° edge, r = %s: overcut %s mm', (radiusMm, expected) => {
    const sampled = sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05);
    const result = applyToolRelief(reliefInput(sampled, radiusMm));
    expect(Math.abs(result.maxOvercutMm - expected)).toBeLessThanOrEqual(result.errorBoundMm);
    expect(result.residualCount).toBeGreaterThan(0);
    expect(result.marginReliefClipped).toBe(false);
    const reference = roundCavityReliefVolume(1.5, 2, GAP_MM, radiusMm);
    expect(Math.abs(result.addedVolumeMm3 / reference - 1)).toBeLessThan(0.1);
  });

  it.each([
    [0.4, 0.148],
    [0.6, 0.232],
  ])('three-face corner, r = %s: overcut %s mm', (radiusMm, expected) => {
    const result = applyToolRelief(reliefInput(sampleCavity(boxCavity(3, 3, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05), radiusMm));
    expect(Math.abs(result.maxOvercutMm - expected)).toBeLessThanOrEqual(result.errorBoundMm);
  });

  it('the error bound halves with the pitch, and fits the 0.025 mm gate at 0.02 mm pitch', () => {
    const boundAt = (pitchMm: number): number =>
      applyToolRelief(reliefInput(sampleCavity(roundCavity(0.5, 0.5, GAP_MM), 0.6, 0.6, 0.6, pitchMm), 0.4)).errorBoundMm;
    const ratio = boundAt(0.025) / boundAt(0.05);
    expect(ratio).toBeGreaterThanOrEqual(0.4);
    expect(ratio).toBeLessThanOrEqual(0.6);
    expect(boundAt(0.02)).toBeLessThan(0.025);
  });

  it('grows the grid when a relief leaves it, with the same result', () => {
    // The same lattice, cut 0.1 mm and 0.05 mm beyond the cavity.
    const roomy = applyToolRelief(reliefInput(sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05), 0.4));
    const tight = sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.6, 1.6, 2.05, 0.05);
    const result = applyToolRelief(reliefInput(tight, 0.4));
    for (const axis of [0, 1, 2] as const) expect(result.field.dims[axis]).toBeGreaterThan(tight.field.dims[axis]);
    expect(result.field.origin[2]).toBe(tight.field.origin[2]);
    expect(result.maxOvercutMm).toBeCloseTo(roomy.maxOvercutMm, 6);
    expect(result.addedVolumeMm3).toBeCloseTo(roomy.addedVolumeMm3, 5);
  });

  it('holds for a field steeper than a distance, whose bound is wider', () => {
    const steep: Field = (x, y, z) => 1.3 * roundCavity(1.5, 2, GAP_MM)(x, y, z);
    const sampled = sampleCavity(steep, 1.8, 1.8, 2.3, 0.05);
    const result = applyToolRelief(reliefInput(sampled, 0.4, { fieldLipschitz: 1.3 }));
    const plain = applyToolRelief(reliefInput(sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05), 0.4));
    expect(Math.abs(result.maxOvercutMm - 0.103)).toBeLessThanOrEqual(result.errorBoundMm);
    expect(result.errorBoundMm).toBeCloseTo(plain.errorBoundMm + 0.3 * 0.025, 12);
  });

  it('leaves the compensated surface manifold and reachable: a second pass finds at most the bound', () => {
    const input = reliefInput(sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05), 0.4);
    const first = applyToolRelief(input);
    const soup = marchingCubes(first.field, 0);
    const stats = analyzeMesh(weldVertices({ positions: soup.positions, normals: null, triangleCount: soup.triangleCount }));
    expect(stats.manifoldEdges).toBe(true);
    const second = applyToolRelief({ ...input, field: first.field });
    expect(second.maxOvercutMm).toBeLessThanOrEqual(first.errorBoundMm);
  });
});

describe('applyToolRelief — where nothing is needed, or nothing is possible', () => {
  it('returns the input object when every edge is rounder than the tool', () => {
    const input = reliefInput(sampleCavity(boxCavity(3, 3, 2, 0.45), 1.8, 1.8, 2.3, 0.05), 0.4);
    const result = applyToolRelief(input);
    expect(result.field).toBe(input.field);
    expect(result).toMatchObject({ maxOvercutMm: 0, addedVolumeMm3: 0, residualCount: 0, marginReliefClipped: false });
  });

  it('a wall that flares towards the crop plane is not a residual there', () => {
    // 45° flare: the tool touches it from a centre BELOW the crop plane.
    const flare = roundCavity(1.2, 2, 0.45, Math.PI / 4);
    const input = reliefInput(sampleCavity(flare, 3.6, 3.6, 2.3, 0.05), 0.4);
    expect(applyToolRelief(input).field).toBe(input.field);
  });

  it('a cavity narrower than the tool: ToolCannotEnterError', () => {
    const input = reliefInput(sampleCavity(boxCavity(0.7, 3, 2, GAP_MM), 0.7, 1.8, 2.3, 0.05), 0.4);
    expect(() => applyToolRelief(input)).toThrow(ToolCannotEnterError);
    expect(() => applyToolRelief(input)).toThrow(expect.objectContaining({ radiusMm: 0.4 }));
  });

  it('a slot narrower than the tool: ToolReliefTooLargeError that marks the slot', () => {
    const slotted = union(boxCavity(3, 3, 2, GAP_MM), boxCavity(0.5, 3, 3, GAP_MM));
    const input = reliefInput(sampleCavity(slotted, 1.8, 1.8, 3.3, 0.05), 0.4);
    let caught: unknown;
    try {
      applyToolRelief(input);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ToolReliefTooLargeError);
    const error = caught as ToolReliefTooLargeError;
    expect(error.radiusMm).toBe(0.4);
    expect(error.shiftMm).toBeGreaterThan(0.4);
    expect(Math.abs(error.pointMm[0])).toBeLessThanOrEqual(0.25 + 0.05);
    expect(error.pointMm[2]).toBeGreaterThan(2);
  });

  it.each([
    ['radiusMm', { radiusMm: 0 }],
    ['radiusMm below two pitches', { radiusMm: 0.09 }],
    ['protectMm', { protectMm: -1 }],
    ['fieldLipschitz', { fieldLipschitz: 0.9 }],
    ['zCutIndex', { zCutIndex: 1000 }],
  ])('rejects an invalid %s', (_name, overrides) => {
    const sampled = sampleCavity(roundCavity(0.8, 0.8, GAP_MM), 1, 1, 1, 0.05);
    expect(() => applyToolRelief(reliefInput(sampled, 0.4, overrides))).toThrow(RangeError);
  });
});

describe('applyToolRelief — the protected margin', () => {
  it.each(['tilting', 'axisParallel'] as const)('%s: clips the relief and leaves every protected sample alone', (approach) => {
    // A wide foot 0.1 mm tall under a tall core: the foot's corner is 0.1 mm
    // above the crop plane.
    const footed = union(roundCavity(1, 2, 0.45), roundCavity(1.9, 0.1, GAP_MM));
    const sampled = sampleCavity(footed, 2.2, 2.2, 2.3, 0.05);
    const marginLoop = circleLoop(1.9, -0.15);
    const result = applyToolRelief(reliefInput(sampled, 0.4, { marginLoop, protectMm: 0.2, approach }));
    expect(result.marginReliefClipped).toBe(true);
    let protectedCount = 0;
    let changedProtected = 0;
    forEachInputSample(sampled.field, result.field, (oldValue, newValue, [x, y, z], iz) => {
      // The 96-gon loop is at most 1.1 µm inside the circle used here.
      const isProtected = iz <= sampled.zCutIndex + 1 || Math.hypot(Math.hypot(x, y) - 1.9, z + 0.15) <= 0.2 - 0.0011;
      if (!isProtected) return;
      protectedCount++;
      if (!Object.is(oldValue, newValue)) changedProtected++;
    });
    expect(protectedCount).toBeGreaterThan(0);
    expect(changedProtected).toBe(0);
  });
});

describe('applyToolRelief — axisParallel', () => {
  it('carries the relief down a 6° wall until the taper absorbs it', () => {
    const height = 2.5;
    const pitchMm = 0.05;
    const sampled = sampleCavity(roundCavity(1.5, height, GAP_MM, TAPER_6), 2.1, 2.1, height + 0.3, pitchMm);
    const result = applyToolRelief(reliefInput(sampled, 0.4, { approach: 'axisParallel' }));
    let lowest = Infinity;
    forEachInputSample(sampled.field, result.field, (oldValue, newValue, position) => {
      if (oldValue >= 0 && newValue < 0) lowest = Math.min(lowest, position[2]);
    });
    const tolerance = result.errorBoundMm / Math.tan(TAPER_6) + pitchMm;
    expect(Math.abs(height - lowest - 0.98)).toBeLessThanOrEqual(tolerance);
    // Draft-closed again: no value rises on the way down.
    const { grid, dims } = result.field;
    const slice = dims[0] * dims[1];
    let rising = 0;
    for (let i = sampled.zCutIndex * slice; i < grid.length - slice; i++) if (grid[i]! > grid[i + slice]!) rising++;
    expect(result.marginReliefClipped).toBe(false);
    expect(rising).toBe(0);
  });
});

describe('applyToolRelief — properties', () => {
  it('never shrinks the cavity, and is byte-identical on repeat', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1.4, max: 2.2, noNaN: true }),
        fc.double({ min: 1.4, max: 2.2, noNaN: true }),
        fc.double({ min: 0.8, max: 1.6, noNaN: true }),
        fc.double({ min: 0, max: 0.2, noNaN: true }),
        fc.double({ min: 0.25, max: 0.6, noNaN: true }),
        fc.constantFrom('tilting' as const, 'axisParallel' as const),
        (widthX, widthY, height, taper, radiusMm, approach) => {
          const cos = Math.cos(taper);
          const sin = Math.sin(taper);
          const field: Field = (x, y, z) =>
            Math.max(
              (Math.abs(x) - widthX / 2) * cos + (z - height) * sin,
              (Math.abs(y) - widthY / 2) * cos + (z - height) * sin,
              z - height,
            );
          const input = reliefInput(sampleCavity(field, 1.6, 1.6, height + 0.2, 0.1), radiusMm, { approach });
          const before = hashGrid(input.field);
          const first = applyToolRelief(input);
          const second = applyToolRelief(input);
          expect(hashGrid(input.field)).toBe(before); // the input is not mutated
          expect(hashGrid(second.field)).toBe(hashGrid(first.field));
          expect({ ...second, field: null }).toEqual({ ...first, field: null });
          let raised = 0;
          forEachInputSample(input.field, first.field, (oldValue, newValue) => {
            if (newValue > oldValue) raised++;
          });
          expect(raised).toBe(0);
        },
      ),
      { numRuns: 25, seed: 28 },
    );
  });
});
