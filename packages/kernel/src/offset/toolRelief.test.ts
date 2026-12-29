// packages/kernel/src/offset/toolRelief.test.ts
//
// Analytic-first tests for the milling-tool relief. Every cavity below is a
// closed-form field written straight into a grid: +Z is the insertion axis,
// negative is inside. The margin runs round the cavity's section one cut length
// below z = 0, so a vertical wall is cut at z = 0; the wall is cut and skirted,
// and the field ends below the margin, as in `buildInnerSurface`.
//
// The single 90° edge is tested on a CYLINDRICAL cavity: its only edge is the
// 90° ring between wall and ceiling. A box also has three-face corners, whose
// larger overcut would hide the edge's.
import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';
import type { Vec3 } from '../bvh/geometry.ts';
import { analyzeMesh } from '../intake/analyze.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { weldVertices } from '../intake/weld.ts';
import { clipAtMargin, marginCutLengthMm, marginCutValue, marginOutline, skirtAlongMargin, type MarginOutline } from './marginCut.ts';
import { marchingCubes, type ScalarGrid } from './marchingCubes.ts';
import {
  applyToolRelief,
  applyToolReliefCooperatively,
  effectiveToolRadiusMm,
  extractReachableCentres,
  findReliefAxes,
  InconsistentCavityFieldError,
  nearestCentre,
  openCavity,
  ToolCannotEnterError,
  ToolReliefTooLargeError,
  type CavitySurface,
  type MillingToolParams,
  type Surface,
  type ToolReliefInput,
} from './toolRelief.ts';

// Up to 6 s each on an idle machine, and three times that in the full suite.
vi.setConfig({ testTimeout: 60_000 });

/** The relief is synchronous. Without a turn of the event loop between tests, a
 * loaded machine keeps Vitest's worker from reporting for over a minute, which
 * it counts as an error. */
afterEach(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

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

/** The section of `field` at height `z`, seen from the axis: 720 points. */
function sectionLoop(field: Field, z: number, reach: number): Vec3[] {
  return Array.from({ length: 720 }, (_, i): Vec3 => {
    const a = (2 * Math.PI * (i + 0.5)) / 720;
    let [inside, outside] = [0, reach];
    for (let k = 0; k < 50; k++) {
      const middle = (inside + outside) / 2;
      if (field(middle * Math.cos(a), middle * Math.sin(a), z) < 0) inside = middle;
      else outside = middle;
    }
    return [inside * Math.cos(a), inside * Math.sin(a), z];
  });
}

function surfaceOf(field: ScalarGrid): IndexedMesh {
  const soup = marchingCubes(field, 0);
  return weldVertices({ positions: soup.positions, normals: null, triangleCount: soup.triangleCount });
}

/** The field's surface, cut near the margin and joined to it. */
function followMargin(field: ScalarGrid, outline: MarginOutline): ToolReliefInput['follow'] {
  const cutMm = marginCutLengthMm(field.pitchMm);
  const patch = clipAtMargin(surfaceOf(field), outline, cutMm);
  const { mesh: wall } = skirtAlongMargin(patch, outline, {
    cutMm,
    marginalGapMm: GAP_MM,
    signedDistance: (p) => ({ distanceMm: 1, foot: [p[0], p[1], p[2] - 1] }), // there is no die
  });
  return { wall, ownVertexCount: patch.positions.length / 3, ownTriangleCount: patch.indices.length / 3, cutMm, outline };
}

interface SampledCavity {
  readonly field: ScalarGrid;
  /** The slice at z = 0. */
  readonly zeroIndex: number;
  readonly outline: MarginOutline;
}

/** Samples `field` over ±halfX × ±halfY, from four pitches below the margin to
 * `top`. A quarter-pitch lateral offset keeps faces off the lattice. */
function sampleCavity(field: Field, halfX: number, halfY: number, top: number, pitchMm: number): SampledCavity {
  const cutMm = marginCutLengthMm(pitchMm);
  const outline = marginOutline(sectionLoop(field, -cutMm, 2 * Math.max(halfX, halfY)));
  const bottomMm = -cutMm - 4 * pitchMm;
  const zeroIndex = Math.floor(-bottomMm / pitchMm);
  const nx = Math.ceil((2 * halfX) / pitchMm) + 1;
  const ny = Math.ceil((2 * halfY) / pitchMm) + 1;
  const nz = zeroIndex + Math.ceil(top / pitchMm) + 1;
  const origin: Vec3 = [-halfX + 0.25 * pitchMm, -halfY + 0.25 * pitchMm, -zeroIndex * pitchMm];
  const grid = new Float32Array(nx * ny * nz);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const [x, y] = [origin[0] + ix * pitchMm, origin[1] + iy * pitchMm];
      for (let iz = 0; iz < nz; iz++) grid[(iz * ny + iy) * nx + ix] = field(x, y, (iz - zeroIndex) * pitchMm);
    }
  }
  return { field: { grid, dims: [nx, ny, nz], origin, pitchMm }, zeroIndex, outline };
}

function circleLoop(radius: number, z: number, count = 96): Vec3[] {
  return Array.from({ length: count }, (_, i): Vec3 => {
    const a = (2 * Math.PI * i) / count;
    return [radius * Math.cos(a), radius * Math.sin(a), z];
  });
}

const FAR_LOOP = circleLoop(50, -50);

function reliefInput(
  { field, outline }: SampledCavity,
  radiusMm: number,
  overrides: Partial<ToolReliefInput> = {},
): ToolReliefInput {
  return {
    field,
    follow: followMargin(field, outline),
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
  visit: (oldValue: number, newValue: number, position: Vec3) => void,
): void {
  // Same lattice: a grown field keeps the origin and starts at another index.
  expect(after.origin).toEqual(before.origin);
  const shift = [0, 1, 2].map((a) => (before.firstIndex?.[a] ?? 0) - (after.firstIndex?.[a] ?? 0));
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

/** Far below `errorBoundMm`: separates the refined nearest centre (at most
 * 0.0035 mm off here) from P's marching-cubes mesh (up to 0.0185 mm off). */
const OVERCUT_ACCURACY_MM = 0.005;

describe('applyToolRelief — overcut against the closed form', () => {
  it.each([
    [0.4, 0.103],
    [0.6, 0.161],
  ])('90° edge, r = %s: overcut %s mm', (radiusMm, expected) => {
    const sampled = sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05);
    const result = applyToolRelief(reliefInput(sampled, radiusMm));
    expect(Math.abs(result.maxOvercutMm - expected)).toBeLessThanOrEqual(result.errorBoundMm);
    expect(Math.abs(result.maxOvercutMm - (1 - 1 / Math.SQRT2) * (radiusMm - GAP_MM))).toBeLessThanOrEqual(OVERCUT_ACCURACY_MM);
    expect(result.residualCount).toBeGreaterThan(0);
    expect(result.marginReliefClipped).toBe(false);
    const reference = roundCavityReliefVolume(1.5, 2, GAP_MM, radiusMm);
    expect(Math.abs(result.addedVolumeMm3 / reference - 1)).toBeLessThan(0.1);
  });

  it.each([
    [0.4, 0.148],
    [0.6, 0.232],
  ])('three-face corner, r = %s: overcut %s mm', (radiusMm, expected) => {
    // Under the ceiling only: where the box's upright edges run out at the margin,
    // the ball also comes from below, and its relief is larger for r = 0.6.
    const sampled = sampleCavity(boxCavity(3, 3, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05);
    const input = reliefInput(sampled, radiusMm);
    const result = applyToolRelief(input);
    const before = buildBvh(input.follow.wall);
    const { positions } = surfaceOf(result.field);
    let overcutMm = 0;
    for (let i = 0; i < positions.length; i += 3) {
      if (positions[i + 2]! < 1) continue;
      const vertex: Vec3 = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
      overcutMm = Math.max(overcutMm, closestPoint(input.follow.wall, before, vertex).distance);
    }
    expect(Math.abs(overcutMm - expected)).toBeLessThanOrEqual(result.errorBoundMm);
    expect(Math.abs(overcutMm - (1 - 1 / Math.sqrt(3)) * (radiusMm - GAP_MM))).toBeLessThanOrEqual(OVERCUT_ACCURACY_MM);
    expect(result.maxOvercutMm).toBeGreaterThanOrEqual(overcutMm - 1e-9);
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
    const sampled = sampleCavity(roundCavity(1.5, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05);
    const input = reliefInput(sampled, 0.4);
    const first = applyToolRelief(input);
    const follow = followMargin(first.field, sampled.outline);
    expect(analyzeMesh(follow.wall)).toMatchObject({ manifoldEdges: true, componentCount: 1 });
    const second = applyToolRelief({ ...input, field: first.field, follow });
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

  it('a wall that flares towards the margin is not a residual there', () => {
    // 45° flare: the tool touches it from a centre BELOW the margin.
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

  it('a field that jumps from deep inside to outside: a typed refusal', () => {
    // A closed box whose half x > 0.3 has the wrong sign, as beside an inverted
    // part of a die: the wall between the halves is 0.05 mm from "1 mm deep".
    const inverted: Field = (x, y, z) => (x > 0.3 ? 1 : Math.min(-1, boxCavity(3, 3, 2, GAP_MM)(x, y, z)));
    // Its surface has no closed ring at the margin: the sound box lends its wall.
    const { field } = sampleCavity(inverted, 1.2, 1.2, 1.5, 0.05);
    const box = sampleCavity((x, y, z) => boxCavity(2, 2, 1, GAP_MM)(x, y, z), 1.2, 1.2, 1.5, 0.05);
    const input = { ...reliefInput(box, 0.4), field };
    expect(() => applyToolRelief(input)).toThrow(InconsistentCavityFieldError);
  });

  it.each([
    ['radiusMm', { radiusMm: 0 }],
    ['radiusMm below two pitches', { radiusMm: 0.09 }],
    ['protectMm', { protectMm: -1 }],
    ['fieldLipschitz', { fieldLipschitz: 0.9 }],
  ])('rejects an invalid %s', (_name, overrides) => {
    const sampled = sampleCavity(roundCavity(0.8, 0.8, GAP_MM), 1, 1, 1, 0.05);
    expect(() => applyToolRelief(reliefInput(sampled, 0.4, overrides))).toThrow(RangeError);
  });

  it.each([
    ['cutMm', { cutMm: 0 }],
    ['ownVertexCount', { ownVertexCount: 1e9 }],
    ['ownTriangleCount', { ownTriangleCount: 0 }],
  ])('rejects an invalid follow.%s', (_name, overrides) => {
    const input = reliefInput(sampleCavity(roundCavity(0.8, 0.8, GAP_MM), 1, 1, 1, 0.05), 0.4);
    expect(() => applyToolRelief({ ...input, follow: { ...input.follow, ...overrides } })).toThrow(RangeError);
  });
});

describe('applyToolRelief — the protected margin', () => {
  it.each(['tilting', 'axisParallel'] as const)('%s: clips the relief and leaves every protected sample alone', (approach) => {
    // A wide foot under a tall core: the foot's corner is 0.1 mm above the cut.
    const footed = union(roundCavity(1, 2, 0.45), roundCavity(1.9, 0.1, GAP_MM));
    const sampled = sampleCavity(footed, 2.2, 2.2, 2.3, 0.05);
    const marginLoop = circleLoop(1.9, -0.15);
    const result = applyToolRelief(reliefInput(sampled, 0.4, { marginLoop, protectMm: 0.2, approach }));
    expect(result.marginReliefClipped).toBe(true);
    let protectedCount = 0;
    let changedProtected = 0;
    const cutZoneMm = marginCutLengthMm(0.05) + 2 * 0.05;
    forEachInputSample(sampled.field, result.field, (oldValue, newValue, [x, y, z]) => {
      // The 96-gon loop is at most 1.1 µm inside the circle used here.
      const isProtected = marginCutValue(sampled.outline, [x, y, z]) <= cutZoneMm || Math.hypot(Math.hypot(x, y) - 1.9, z + 0.15) <= 0.2 - 0.0011;
      if (!isProtected) return;
      protectedCount++;
      if (!Object.is(oldValue, newValue)) changedProtected++;
    });
    expect(protectedCount).toBeGreaterThan(0);
    expect(changedProtected).toBe(0);
  });
});

describe('applyToolRelief — no-data samples beside a relief', () => {
  it('counts as clipped when a protected no-data sample would leave a hole', () => {
    // The groove ends just above the protected zone around the cut. With data all round
    // it is not clipped; cut the footprint close to the wall and it is.
    const cavity = roundCavity(1.5, 0.64, GAP_MM);
    const footprint: Field = (x, y, z) => (Math.hypot(x, y) > 1.575 ? Infinity : cavity(x, y, z));
    const clipped = [cavity, footprint].map(
      (field) => applyToolRelief(reliefInput(sampleCavity(field, 1.8, 1.8, 1, 0.05), 0.4)).marginReliefClipped,
    );
    expect(clipped).toEqual([false, true]);
  });
});

describe('reachable centres', () => {
  it.each([[0, 45], [0, 50], [0, 60], [20, 60]])(
    'walls flaring by %s° and %s°: the block shortcuts change nothing, below the margin either',
    (degX, degY) => {
      const [a, b] = [(degX * Math.PI) / 180, (degY * Math.PI) / 180];
      const field: Field = (x, y, z) =>
        Math.max(
          (Math.abs(x) - 1) * Math.cos(a) + z * Math.sin(a),
          (Math.abs(y) - 1) * Math.cos(b) + z * Math.sin(b),
          z - 1,
        );
      const sampled = sampleCavity(field, 1.3, 1.3, 1.3, 0.05);
      const { wall: mesh, cutMm } = followMargin(sampled.field, sampled.outline);
      const cavity = openCavity(sampled.field, sampled.outline, cutMm);
      const wall = { mesh, bvh: buildBvh(mesh) };
      const fast = extractReachableCentres(cavity, wall, 0.4, 1);
      // A huge Lipschitz constant switches the value-based shortcuts off.
      const full = extractReachableCentres(cavity, wall, 0.4, 1e6);
      expect(fast.mesh.indices.length).toBe(full.mesh.indices.length);
      let deviation = 0;
      for (const [from, to] of [[fast, full], [full, fast]] as const) {
        for (let i = 0; i < from.mesh.positions.length; i += 3) {
          const p: Vec3 = [from.mesh.positions[i]!, from.mesh.positions[i + 1]!, from.mesh.positions[i + 2]!];
          deviation = Math.max(deviation, closestPoint(to.mesh, to.bvh, p).distance);
        }
      }
      expect(deviation).toBeLessThan(1e-9);
    },
  );

  /** Vertical walls through a polyline of (x, y) points. */
  function verticalWalls(...polylines: (readonly [number, number])[][]): Surface {
    const positions: number[] = [];
    const indices: number[] = [];
    for (const line of polylines) {
      line.forEach(([x, y], i) => {
        const at = positions.length / 3;
        positions.push(x, y, -5, x, y, 5);
        if (i > 0) indices.push(at - 2, at - 1, at, at, at - 1, at + 1);
      });
    }
    const mesh = { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
    return { mesh, bvh: buildBvh(mesh) };
  }
  const post = Array.from({ length: 4001 }, (_, i): [number, number] => {
    const a = (2 * Math.PI * i) / 4000;
    return [Math.cos(a), Math.sin(a)];
  });
  const onCircle = (radius: number, a: number): Vec3 => [radius * Math.cos(a), radius * Math.sin(a), 0];

  it('nearestCentre converges beside a convex bulge of material', () => {
    // Post of radius 1, r = 0.6: centres lie on the circle of radius 1.6.
    for (const offset of [0.05, 0.3, 0.6]) {
      const c = nearestCentre([1.02, 0, 0], onCircle(1.6, offset), verticalWalls(post), 0.6, 0.05);
      expect(Math.hypot(c[0] - 1.02, c[1], c[2])).toBeLessThan(0.58 + 1e-3);
      expect(Math.hypot(c[0], c[1])).toBeGreaterThan(1.6 - 1e-3);
    }
  });

  it('nearestCentre converges in the groove between a bulge and a flat wall', () => {
    const wall = verticalWalls(post, [[1.3, -5], [1.3, 5]]);
    const expected: Vec3 = [0.7, Math.sqrt(1.6 * 1.6 - 0.7 * 0.7), 0];
    // From afar, and from so near that the first clear point is a step back.
    for (const start of [[0.5, 1.65, 0.05], [0.695, 1.45, 0]] as const) {
      const c = nearestCentre([1.2, 0.8, 0], start, wall, 0.6, 0.05);
      expect(Math.hypot(c[0] - expected[0], c[1] - expected[1], c[2] - expected[2])).toBeLessThan(2e-3);
    }
  });

  it('nearestCentre keeps apart the contacts of a slim bulge and the wall behind it', () => {
    // Post of radius 0.3, r = 0.6, wall through the post's axis.
    const slim = verticalWalls(post.map(([x, y]) => [0.3 * x, 0.3 * y]), [[0, -5], [0, 5]]);
    const expected: Vec3 = [-0.6, -Math.sqrt(0.9 * 0.9 - 0.6 * 0.6), 0];
    // From q = -0.4875 the first clear point is the start itself.
    for (const y of [-0.3875, -0.4875]) {
      const c = nearestCentre([0, y, 0], [-0.6, -0.6875, 0], slim, 0.6, 0.05);
      expect(Math.hypot(c[0] - expected[0], c[1] - expected[1], c[2] - expected[2])).toBeLessThan(2e-3);
    }
  });

  it('covers wall points between vertices that separate parts of P serve', () => {
    // A post stands 0.6 mm off the flat wall x = 1.5: the wall behind it is
    // reached round either side. The watershed, y = 0.0375, lies midway
    // between two rows of vertices, their worst case.
    const [pitchMm, radiusMm] = [0.05, 0.4];
    const field: Field = (x, y, z) => Math.max(boxCavity(3, 3, 2, GAP_MM)(x, y, z), 0.3 - Math.hypot(x - 0.6, y - 0.0375));
    // The post stands on the margin's plane, so there is no one ring to skirt.
    const sampled = sampleCavity(field, 1.8, 1.8, 2.3, pitchMm);
    const cavity = openCavity(sampled.field, sampled.outline, marginCutLengthMm(pitchMm));
    const mesh = surfaceOf(sampled.field);
    const wall: CavitySurface = {
      mesh, bvh: buildBvh(mesh), ownVertexCount: mesh.positions.length / 3, ownTriangleCount: mesh.indices.length / 3,
    };
    const axes = findReliefAxes(wall, extractReachableCentres(cavity, wall, radiusMm, 1), radiusMm, pitchMm);
    let uncovered = 0;
    for (let z = 0.6; z < 1.2; z += 0.01) {
      let nearest = Infinity;
      for (let i = 0; i < axes.length; i += 6) {
        // The ball's end of the axis is enough: it is what covers the wall.
        nearest = Math.min(nearest, Math.hypot(axes[i]! - 1.5, axes[i + 1]! - 0.0375, axes[i + 2]! - z));
      }
      uncovered = Math.max(uncovered, nearest - radiusMm);
    }
    expect(uncovered).toBeLessThanOrEqual(pitchMm / 4);
    // Two triangles share each added midpoint: it is relieved, and counted, once.
    const distinct = new Set(Array.from({ length: axes.length / 6 }, (_, i) => axes.slice(i * 6, i * 6 + 6).join()));
    expect(distinct.size).toBe(axes.length / 6);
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
    // Closed form for the real 96° edge. The ball's centre moves s along the
    // bisector, so by s·sin 48° towards each face; the shank's outer line then
    // meets the wall where the taper has absorbed what sticks out.
    const half = (Math.PI / 2 + TAPER_6) / 2;
    const outward = (0.4 - GAP_MM) * (1 - Math.sin(half));
    const beyondWall = outward - 0.4 * (1 - Math.cos(TAPER_6));
    const runDown = 0.4 - outward + beyondWall / Math.sin(TAPER_6);
    expect(runDown).toBeCloseTo(1.149, 2);
    expect(Math.abs(height - lowest - runDown)).toBeLessThanOrEqual(2 * pitchMm);
    // Draft-closed again: no value rises on the way down.
    const { grid, dims } = result.field;
    const slice = dims[0] * dims[1];
    let rising = 0;
    for (let i = sampled.zeroIndex * slice; i < grid.length - slice; i++) if (grid[i]! > grid[i + slice]!) rising++;
    expect(result.marginReliefClipped).toBe(false);
    expect(rising).toBe(0);
  });
});

describe('applyToolReliefCooperatively', () => {
  // A box with sharp edges at a fine pitch: every phase pauses.
  const input = () => reliefInput(sampleCavity(boxCavity(3, 3, 2, GAP_MM), 1.8, 1.8, 2.3, 0.05), 0.4);

  it('gives the same bytes, with progress that never falls', async () => {
    const progress: number[] = [];
    const stepped = await applyToolReliefCooperatively(input(), { onProgress: (fraction) => progress.push(fraction) });
    const direct = applyToolRelief(input());
    expect(direct.residualCount).toBeGreaterThan(0);
    expect(hashGrid(stepped.field)).toBe(hashGrid(direct.field));
    expect({ ...stepped, field: null }).toEqual({ ...direct, field: null });
    expect(progress.length).toBeGreaterThan(10);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBeLessThanOrEqual(1);
  });

  it('can be cancelled at every pause', async () => {
    let total = 0;
    await applyToolReliefCooperatively(input(), { checkCancel: async () => void total++ });
    for (const at of [1, Math.floor(total / 2), total]) {
      let pauses = 0;
      const checkCancel = async (): Promise<void> => {
        if (++pauses === at) throw new Error('cancelled');
      };
      await expect(applyToolReliefCooperatively(input(), { checkCancel })).rejects.toThrow('cancelled');
      expect(pauses).toBe(at);
    }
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
