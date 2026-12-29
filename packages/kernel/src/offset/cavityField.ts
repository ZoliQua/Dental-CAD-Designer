// packages/kernel/src/offset/cavityField.ts
//
// The scalar field that the crown intaglio is extracted from, in the axis frame
// (+Z = the insertion axis): F = signed distance to the die minus the cement gap,
// draft-closed by a running minimum down every column (innerSurfaceSolid.ts has
// the formulation and its proof). Negative inside the cavity, 0 on the intaglio.
//
// ## Which samples are computed
//
// Every query costs a search of the die, so only what the result can depend on is
// computed. Columns run from the top of the grid downwards.
//
//  * Footprint. A column is computed if it lies inside the margin's outline or
//    within the crop band of it; the neighbours on a full arch stay out. The
//    others are `+Infinity`, "no data", which marching cubes skips.
//  * Lower end. The grid ends at most `BELOW_MARGIN_PITCHES` = 4 pitches below the
//    lowest margin point. Outside the outline a column ends as far below its own nearest
//    margin point; below that it is no data. The surface is cut at least 1.4
//    pitches ABOVE the margin afterwards (marginCut.ts), and a cell is sqrt(3)
//    pitches across, so every triangle the cut splits lies in computed cells.
//  * Early stop. Once the running minimum of a column is below -T, everything
//    below it is that deep too. The column then repeats the minimum it had.
//
// ## The early stop changes no output (with a tool: as far as tested)
//
// Two samples at a distance d differ by at most d + D, with D = |cement gap -
// marginal gap|: the signed distance changes by at most d, and the gap lies
// between those two values. (The blend's Lipschitz constant L alone would not
// do: the gap is a function of the nearest die point, which jumps where two parts
// of the die are equally near.) A running minimum inherits the bound.
//
//  * Marching cubes uses the values of a cell only if the cell has a corner >= 0.
//    All its corners are then >= -(sqrt(3) p + D), p being the pitch. With
//    T >= sqrt(3) p + D, no such cell has a repeated sample, nor one whose real
//    value a repeated one replaces: both are negative, and all that counts of
//    them is the sign.
//  * With a milling tool, toolRelief.ts also writes. It leaves every sample alone
//    that is at or below -2 p (1 + L), so T must be at least that. It reads values
//    elsewhere only as a lower bound on the depth, and a repeated value is less
//    deep than the real one. Its volume counts samples deeper than p/2 as full.
//    One step is not proven. toolRelief.ts skips a whole block when the value at
//    its middle is deep enough, by the Lipschitz constant 1 + L. Where the nearest
//    die point jumps, only d + D holds, so a skipped block can hold a sample
//    that is less deep than assumed. A repeated value is less deep, so the
//    stopped field skips the same blocks or fewer. If the two results ever differ,
//    the stopped field's is the one that looked at more samples. The tests
//    compare both, byte for byte, on wavy dies with a tool: no difference.
//
// This needs the signed distance to be one, i.e. a die that is a valid solid. On a
// die with crossing or inverted parts the sign can jump, and the stop can hide it.
import type { Vec3 } from '../bvh/geometry.ts';
import { computeTwoZoneSdfGridSlice, blendZoneLipschitz, type InnerSurfaceGapParams } from './innerSurfaceOffset.ts';
import type { MarginOutline } from './marginCut.ts';
import type { ScalarGrid } from './marchingCubes.ts';
import { sdfGridDims } from '../sdf/grid.ts';
import type { StepHooks } from './steps.ts';

/** How far below the margin the field reaches, in pitches. */
export const BELOW_MARGIN_PITCHES = 4;
/** toolRelief.ts leaves samples deeper than so many pitches alone. */
export const RELIEF_WRITE_MARGIN_PITCHES = 2;
/** Covers the grid's Float32 rounding. */
const STOP_SLACK_PITCHES = 0.1;
/** Slices computed between two turns of the event loop. Scheduling only. */
const SLICES_PER_YIELD = 4;

/** The depth T at which a column may stop: see this module's doc. */
export function columnStopDepthMm(gaps: InnerSurfaceGapParams, pitchMm: number, withTool: boolean): number {
  const cells = Math.sqrt(3) * pitchMm + Math.abs(gaps.cementGapMm - gaps.marginalGapMm);
  const relief = withTool ? RELIEF_WRITE_MARGIN_PITCHES * pitchMm * (1 + blendZoneLipschitz(gaps)) : 0;
  return Math.max(cells, relief) + STOP_SLACK_PITCHES * pitchMm;
}

type SliceArgs = Parameters<typeof computeTwoZoneSdfGridSlice>;

export interface CavityFieldInput {
  readonly die: SliceArgs[0];
  readonly bvh: SliceArgs[1];
  readonly pseudonormals: SliceArgs[2];
  readonly gaps: InnerSurfaceGapParams;
  readonly pitchMm: number;
  /** The margin, for the gap's height above it. */
  readonly marginLoop: readonly Vec3[];
  readonly outline: MarginOutline;
  /** The preparation's box. The grid is padded by `paddingMm` around it, and its
   * lattice starts at the padded corner. */
  readonly bboxMm: { readonly min: Vec3; readonly max: Vec3 };
  readonly paddingMm: number;
  /** Columns farther than this outside the outline are not computed. */
  readonly cropBandMm: number;
  /** `columnStopDepthMm`; `Infinity` computes every column to its end. */
  readonly stopDepthMm: number;
}

/** The draft-closed field. Deterministic; the hooks change no value. */
export async function draftClosedField(input: CavityFieldInput, hooks: StepHooks = {}): Promise<ScalarGrid> {
  const { die, bvh, pseudonormals, gaps, pitchMm, marginLoop, outline, cropBandMm, stopDepthMm } = input;
  const box = { min: [...input.bboxMm.min] as Vec3, max: [...input.bboxMm.max] as Vec3 };
  const { dims, origin } = sdfGridDims({ bboxMm: box, pitchMm, padding: input.paddingMm });
  const [nx, ny] = dims;
  const sliceCells = nx * ny;

  let lowestMargin = Infinity;
  for (const p of outline.loop) lowestMargin = Math.min(lowestMargin, p[2]);
  const belowMm = BELOW_MARGIN_PITCHES * pitchMm;
  // The lattice stays; only its first slice moves, up or down.
  const firstZ = Math.ceil((lowestMargin - belowMm - origin[2]) / pitchMm);
  const nz = dims[2] - firstZ;

  /** Below this height a column has no data. */
  const endsAt = new Float64Array(sliceCells);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const { insideMm, heightMm } = outline.foot(origin[0] + ix * pitchMm, origin[1] + iy * pitchMm);
      endsAt[iy * nx + ix] = insideMm >= 0 ? -Infinity : insideMm >= -cropBandMm ? heightMm - belowMm : Infinity;
    }
  }

  const grid = new Float32Array(sliceCells * nz);
  const mask = new Uint8Array(sliceCells);
  for (let iz = nz - 1; iz >= 0; iz--) {
    const height = origin[2] + (firstZ + iz) * pitchMm;
    const base = iz * sliceCells;
    const above = iz === nz - 1 ? null : grid.subarray(base + sliceCells, base + 2 * sliceCells);
    for (let i = 0; i < sliceCells; i++) {
      mask[i] = height >= endsAt[i]! && !(above !== null && above[i]! < -stopDepthMm) ? 1 : 0;
    }
    const slice = computeTwoZoneSdfGridSlice(
      die, bvh, pseudonormals, [nx, ny, 1], [origin[0], origin[1], height], pitchMm, 0, mask, gaps, marginLoop,
    );
    if (above !== null) {
      for (let i = 0; i < sliceCells; i++) {
        // The running minimum; a stopped column goes on with the value it had.
        if (above[i]! < slice[i]! && height >= endsAt[i]!) slice[i] = above[i]!;
      }
    }
    grid.set(slice, base);
    await hooks.checkCancel?.();
    hooks.onProgress?.((nz - iz) / nz);
    if (iz % SLICES_PER_YIELD === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return { grid, dims: [nx, ny, nz], origin, pitchMm, firstIndex: [0, 0, firstZ] };
}
