// packages/kernel/src/offset/innerSurfaceSolid.ts
//
// Phase 4 Task 4: the FULL crown inner-surface (intaglio / fit surface)
// construction — Task 3's two-zone cement-gap offset (innerSurfaceOffset.ts)
// EXTENDED with the two deliverables Task 4 owns:
//
//   1. REAL SOLID UNDERCUT BLOCKOUT (self-consistent — re-scanning the result
//      along the insertion axis finds ZERO undercut, by construction).
//   2. SKIRT-TO-MARGIN — the inner surface is cut a short, constant way from the
//      confirmed margin polyline and joined exactly onto it (the marginal seal),
//      so the margin-fit gap goes to ZERO at the margin (Task 4's ≤10 µm phase
//      acceptance criterion). The cut follows a wavy margin (ADR-029).
//
// Task 3's `innerSurfaceOffsetRoi` is untouched (still the offset-only op the
// display path uses); this module is a NEW op that produces the SOLID-
// consistent, margin-sealed intaglio the crown shell (Task 7) is built from.
//
// ## The blockout formulation: draft-close the cement-gap field along the axis
//
// The undercut-free requirement is, precisely: the crown must withdraw along
// the insertion axis `d` without any part of the intaglio catching on the
// die. Equivalently, the region the crown wraps (the cement-gap cavity,
// `F(x) = signedDistance(x) - gap(h(x)) < 0`) must be "draft-closed" along
// `d` — closed under moving in `-d` (down toward the margin). We enforce this
// as a MORPHOLOGICAL operation on the field, in a frame rotated so the
// insertion axis is `+Z`:
//
//     G_block(x) = min over t >= 0 of F(x + t*d)
//
// A short proof this is EXACTLY draft-closed (self-consistent by
// construction): for any x and any s > 0,
//
//     G_block(x - s*d) = min_{t>=0} F(x - s*d + t*d) = min_{u>=-s} F(x + u*d)
//                      <= min_{u>=0} F(x + u*d) = G_block(x).
//
// So `{G_block <= 0}` is closed under stepping in `-d` (a point in the cavity
// stays in the cavity all the way down its axis column). Its upper boundary —
// the extracted intaglio surface `{G_block = 0}` — is therefore SINGLE-VALUED
// along every axis column: no overhang, no re-entrant, no self-occlusion. A
// `+d` visibility ray from any surface point leaves the (downward-closed)
// solid immediately and never re-enters, and every surface normal has
// `normal . d >= 0`. Both halves of undercutScan.ts's undercut test
// (`normal . d < 0` OR occluded) are thus false by construction — see
// innerSurfaceSolid.selfconsistency.test.ts for the MEASURED residual (which
// is not exactly zero: marching-cubes discretization of the draft-closed
// field leaves a small, pitch-scaled residual near the crop/skirt seam,
// reported honestly there, NOT claimed to be zero).
//
// In the `+Z`-is-`d` frame the sweep is a per-column running minimum from the
// top of the grid down (`G[z] = min(F[z], G[z+1])`), which is O(cells), exact,
// and deterministic. cavityField.ts builds it, and says how far down it goes: a
// little below the margin, which the cut below then removes again.
//
// ## Dense field (NOT banded) — accuracy over speed
//
// The offset-only op (`innerSurfaceOffsetRoi`) samples a THIN BAND around the
// surface (fast) and marks everything else with a `+Infinity` sentinel. That
// is correct for a plain offset (the surface stays in the band) but NOT for
// the blockout: a draft-fill wall generally leaves the original surface's
// band, so the running-minimum needs a correctly-SIGNED field in the whole
// ROI, not a sentinel outside a thin shell. This module therefore samples the
// field without a band (real `signedDistance` wherever the result can depend on
// it; cavityField.ts says which samples it can skip). That is the slower, correct
// choice (CLAUDE.md's overriding rule) — the always-on tests use a compact die at
// a coarse pitch to stay fast; a clinical-pitch run is gated
// (`RUN_INNER_SURFACE_ACCEPTANCE`), same convention as Task 3.
//
// ## Milling-tool compensation (ADR-028, optional)
//
// With `milling`, toolRelief.ts opens the draft-closed field where the tool's
// ball cannot reach. It checks the ball against the finished uncompensated
// surface, skirt included, so that one is built first. The samples around the cut
// do not change, so the cut edge and the skirt are those of the uncompensated
// surface, bit for bit on every die tested. This is not guaranteed at a corner of
// the margin, where a relief can move the cut edge within its cell (toolRelief.ts,
// "The protected zone"). For a `tilting` tool the reliefs are local
// grooves and the patch is no longer draft-closed; the crown still seats, since
// the compensated cavity contains the draft-closed one.
//
// ## The lower end: cut and skirt along the margin (ADR-029)
//
// marginCut.ts does both, in the axis frame. The extracted surface is cut where it
// is `marginCutLengthMm` away from the margin (0.07 mm, or 1.4 pitches if that is
// more), and the cut edge is joined to the margin polyline (the dense
// `resampledPoints`, per margin/band.ts's CHORD-CAP rule — NEVER anchor chords).
// The skirt's lower vertices ARE the margin points, with their own bits, so the
// finished boundary loop equals the margin polyline exactly. The margin-fit gate
// measures 0 because the geometry coincides, whatever the scan's gingiva looks
// like: finding the margin is another step's work.
//
// Before kernel 0.47.0 the surface was cut by one plane above the highest margin
// point, so its skirt was as tall as the margin is wavy. The cavity op (inlays,
// onlays) still ends that way, through `skirtToMargin`.
//
// Everything is computed in the axis frame and rotated back at the end, except
// the margin points, which are copied from the input.
//
// @errorBound The offset magnitude inherits Task 3's bound verbatim (the
// dense field changes nothing about the chord bound): flat zones hold to
// `pitchMm/2 + eps_f32`, the blend zone to the Lipschitz-inflated bound (see
// innerSurfaceOffset.ts's `@errorBound`). The BLOCKOUT adds a pitch-scaled
// POSITION error on the draft-fill walls (the running minimum is
// quantized to the grid — the fill wall lands within `pitchMm/2` of the true
// draft plane, same character as the offset chord bound). The SKIRT adds NO
// approximation to the margin fit: the boundary vertices are the margin points
// themselves. Between the margin and the cut the surface is ruled and is NOT the
// cement-gap surface; marginCut.ts's `@errorBound` says what is known about its
// distance to the die. The MARGIN-FIT and SELF-CONSISTENCY residuals are MEASURED, not
// bounded a priori, and reported by the caller/gate (see this module's tests).
// The milling-tool compensation has its own bound, `toolRelief.errorBoundMm`.
import type { Vec3 } from '../bvh/geometry.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { buildBvh } from '../bvh/build.ts';
import { buildHalfedge } from '../halfedge/build.ts';
import { destinationVertex } from '../halfedge/iterate.ts';
import { findBoundaryLoops } from '../halfedge/iterate.ts';
import { analyzeMesh } from '../intake/analyze.ts';
import { orientNormalsConsistently } from '../intake/orient.ts';
import { weldVertices } from '../intake/weld.ts';
import { orthonormalBasis } from '../axis/hemisphere.ts';
import { computePseudonormals } from '../sdf/pseudonormals.ts';
import { signedClosestPoint } from '../sdf/signedDistance.ts';
import { columnStopDepthMm, draftClosedField } from './cavityField.ts';
import { marchingCubes, MIN_PITCH_MM, PitchTooSmallError, type ScalarGrid } from './marchingCubes.ts';
import {
  EmptyOffsetResultError,
  maxAbsCoordOf,
  offsetErrorBoundMm,
  offsetGridSpec,
} from './offsetMesh.ts';
import {
  BlendWidthTooNarrowError,
  blendZoneLipschitz,
  type InnerSurfaceGapParams,
} from './innerSurfaceOffset.ts';
import {
  applyToolReliefCooperatively,
  effectiveToolRadiusMm,
  overcutPerVertex,
  ToolReliefTooLargeError,
  type MillingToolParams,
} from './toolRelief.ts';
import { clipAtMargin, MarginCutError, marginCutLengthMm, marginOutline, skirtAlongMargin } from './marginCut.ts';
import { dedupLoop, MARGIN_DEDUP_EPSILON_MM } from './marginLoop.ts';
import { detAtan2, detHypot } from '../math/detMath.ts';

export { dedupLoop, MARGIN_DEDUP_EPSILON_MM };

/** How far (multiples of the max margin radius) beyond the margin the prep ROI
 * reaches horizontally — captures the whole prep tooth while excluding
 * neighbours on a full arch. An ALGORITHMIC default (not a clinical value). */
export const INNER_SURFACE_ROI_RADIUS_FACTOR = 1.6;

export interface InnerSurfaceSolidParams extends InnerSurfaceGapParams {
  /** Voxel pitch, mm — REQUIRED (clinical default lives in clinical-profiles). */
  readonly pitchMm: number;
  /** Dense on-surface margin loop (`resampledPoints`, CHORD-CAP) — the skirt
   * bottom rim, and the height field's reference. */
  readonly marginLoop: readonly Vec3[];
  /** Insertion axis (crown draw/withdrawal direction) — normalized internally.
   * The blockout draft-closes the cement-gap cavity along this axis. */
  readonly insertionAxis: Vec3;
  /** The tool that will mill the crown (ADR-028): the cavity is widened where
   * its ball cannot reach. Omitted = no compensation, byte-identical output. */
  readonly milling?: {
    readonly tool: MillingToolParams;
    /** Nothing changes within this distance of the margin, mm. */
    readonly marginExclusionMm: number;
  };
}

/** What the milling-tool compensation did (ADR-028, toolRelief.ts). */
export interface InnerSurfaceToolRelief {
  /** Effective tool radius in the finished crown, mm. */
  readonly radiusMm: number;
  /** Largest distance from the compensated surface to the uncompensated one. */
  readonly maxOvercutMm: number;
  readonly addedVolumeMm3: number;
  /** The tool needs a relief in the protected zone, which was not cut: material
   * the tool cannot remove, or a ledge it cannot pass, may remain. */
  readonly marginReliefClipped: boolean;
  /** Upper bound on the material the tool still leaves, mm, where nothing was
   * clipped. Separate from the offset's own bounds. */
  readonly errorBoundMm: number;
  /** One value per vertex of the finished `mesh`: its distance to the
   * uncompensated surface, mm. 0 where nothing changed, the margin included.
   * For display only; see `overcutPerVertex` for the measure and its bound. */
  readonly overcutMm: Float64Array;
}

/** Optional progress/cancellation hooks — a WORKER (kernel-workers) passes
 * these to report progress and cooperatively cancel across the field-grid
 * loop. They affect NO computed value, so passing them (or not) yields a
 * byte-identical mesh — the worker's byte-identity contract. */
export interface InnerSurfaceSolidHooks {
  /** Called with a fraction in [0, 1] at phase boundaries and between field
   * slices. */
  readonly onProgress?: (fraction: number) => void;
  /** Awaited between field slices and at phase boundaries — should THROW to
   * cancel (e.g. the worker's JobCancelledError). */
  readonly checkCancel?: () => Promise<void>;
}

export interface InnerSurfaceSolidResult {
  /** The finished intaglio patch (world frame): a two-zone offset, undercut-
   * blocked, with its boundary loop stitched exactly onto the margin polyline.
   * OPEN (single boundary = the margin loop) — the crown shell (Task 7) caps
   * it against the outer anatomy at the margin band. */
  readonly mesh: IndexedMesh;
  readonly stats: ReturnType<typeof analyzeMesh>;
  /** Worst-case (blend-zone) offset error bound, mm — see @errorBound. */
  readonly errorBoundMm: number;
  /** Tighter flat-zone (marginal/cement) bound, mm. */
  readonly flatZoneErrorBoundMm: number;
  /** Count of margin points the skirt bottom rim was built from (the finished
   * boundary-loop length). */
  readonly marginVertexCount: number;
  /** Count of triangles in the blocked offset patch, above the cut. They come
   * first in `mesh`. */
  readonly patchTriangleCount: number;
  /** Count of triangles between the cut and the margin. */
  readonly skirtTriangleCount: number;
  readonly marginalGapMm: number;
  readonly cementGapMm: number;
  readonly spacerStartMm: number;
  readonly blendWidthMm: number;
  readonly pitchMm: number;
  /** Present only when `milling` was given. */
  readonly toolRelief?: InnerSurfaceToolRelief;
}

function validateParams(params: InnerSurfaceSolidParams): void {
  const { pitchMm, marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm, marginLoop, insertionAxis, milling } = params;
  if (!(Number.isFinite(pitchMm) && pitchMm > 0)) {
    throw new TypeError(`innerSurfaceSolid: pitchMm must be finite and > 0, got ${pitchMm}`);
  }
  if (pitchMm < MIN_PITCH_MM) {
    throw new PitchTooSmallError(pitchMm);
  }
  if (!(Number.isFinite(marginalGapMm) && marginalGapMm >= 0)) {
    throw new TypeError(`innerSurfaceSolid: marginalGapMm must be finite and >= 0, got ${marginalGapMm}`);
  }
  if (!(Number.isFinite(cementGapMm) && cementGapMm >= 0)) {
    throw new TypeError(`innerSurfaceSolid: cementGapMm must be finite and >= 0, got ${cementGapMm}`);
  }
  if (!(Number.isFinite(spacerStartMm) && spacerStartMm > 0)) {
    throw new TypeError(`innerSurfaceSolid: spacerStartMm must be finite and > 0, got ${spacerStartMm}`);
  }
  if (!(Number.isFinite(blendWidthMm) && blendWidthMm > 0)) {
    throw new TypeError(`innerSurfaceSolid: blendWidthMm must be finite and > 0, got ${blendWidthMm}`);
  }
  const lgap = blendZoneLipschitz({ marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm });
  if (!(lgap < 1)) {
    throw new BlendWidthTooNarrowError(blendWidthMm, Math.abs(cementGapMm - marginalGapMm));
  }
  if (!marginLoop || marginLoop.length < 3) {
    throw new TypeError(`innerSurfaceSolid: marginLoop must have >= 3 points, got ${marginLoop?.length ?? 0}`);
  }
  const len = detHypot(insertionAxis[0], insertionAxis[1], insertionAxis[2]);
  if (!(len > 0)) {
    throw new TypeError('innerSurfaceSolid: insertionAxis must be a non-zero vector');
  }
  if (milling) {
    effectiveToolRadiusMm(milling.tool); // throws on an invalid tool
    if (!(Number.isFinite(milling.marginExclusionMm) && milling.marginExclusionMm >= 0)) {
      throw new RangeError(`innerSurfaceSolid: marginExclusionMm must be finite and >= 0, got ${milling.marginExclusionMm}`);
    }
  }
}

/** A rotation expressed as its three orthonormal ROW vectors `{u, v, w}`:
 * `applyR(p) = (p.u, p.v, p.w)` maps world -> the frame where `+Z` is `w`
 * (the insertion axis); `applyRT` is its inverse (transpose).
 *
 * NOTE (shared crown/cavity primitive): `AxisFrame` + `axisFrame`/`applyR`/
 * `applyRT`/`rotateMesh` are exported so the cavity inner-surface op
 * (cavity/innerSurface.ts) rotates into the SAME insertion-axis frame with the
 * SAME arithmetic — reuse, not a re-implementation. Kept out of the kernel's
 * public index (internal shared helpers, imported by relative path only). */
export interface AxisFrame {
  readonly u: Vec3;
  readonly v: Vec3;
  readonly w: Vec3;
}

export function axisFrame(insertionAxis: Vec3): AxisFrame {
  const len = detHypot(insertionAxis[0], insertionAxis[1], insertionAxis[2]);
  const w: Vec3 = [insertionAxis[0] / len, insertionAxis[1] / len, insertionAxis[2] / len];
  const { u, v } = orthonormalBasis(w);
  return { u, v, w };
}

export function applyR(f: AxisFrame, p: Vec3): Vec3 {
  return [
    p[0] * f.u[0] + p[1] * f.u[1] + p[2] * f.u[2],
    p[0] * f.v[0] + p[1] * f.v[1] + p[2] * f.v[2],
    p[0] * f.w[0] + p[1] * f.w[1] + p[2] * f.w[2],
  ];
}

export function applyRT(f: AxisFrame, q: Vec3): Vec3 {
  return [
    q[0] * f.u[0] + q[1] * f.v[0] + q[2] * f.w[0],
    q[0] * f.u[1] + q[1] * f.v[1] + q[2] * f.w[1],
    q[0] * f.u[2] + q[1] * f.v[2] + q[2] * f.w[2],
  ];
}

export function rotateMesh(mesh: IndexedMesh, f: AxisFrame): IndexedMesh {
  const n = mesh.positions.length / 3;
  const positions = new Float64Array(mesh.positions.length);
  for (let i = 0; i < n; i++) {
    const q = applyR(f, [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!]);
    positions[i * 3] = q[0];
    positions[i * 3 + 1] = q[1];
    positions[i * 3 + 2] = q[2];
  }
  return { positions, indices: mesh.indices.slice() };
}

/** The lateral band (mm) beyond the margin polygon in which the intaglio's
 * field is sampled (the outward gap band): the larger gap plus three pitches.
 * Shared with the prep-die certificate check (die/extractPrepDie.ts), so the
 * two can never disagree. */
export function innerSurfaceCropBandMm(maxGapMm: number, pitchMm: number): number {
  return maxGapMm + 3 * pitchMm;
}

/** The prep-region ROI bbox in the ROTATED (axis = `+Z`) frame: the margin
 * loop's bbox unioned with every prep vertex ABOVE the margin plane AND within
 * `INNER_SURFACE_ROI_RADIUS_FACTOR * maxMarginRadius` of the margin axis (so a
 * full-arch scan's neighbours are excluded — the ROI hugs the one prep tooth). */
function prepRoiBboxAxisFrame(
  prepRot: IndexedMesh,
  loopRot: readonly Vec3[],
): { min: Vec3; max: Vec3; centroidZ: number } {
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of loopRot) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const n = loopRot.length;
  cx /= n;
  cy /= n;
  cz /= n;
  let maxR = 0;
  for (const p of loopRot) {
    const r = detHypot(p[0] - cx, p[1] - cy);
    if (r > maxR) maxR = r;
  }
  const radiusLimit = INNER_SURFACE_ROI_RADIUS_FACTOR * maxR;
  const radiusLimitSq = radiusLimit * radiusLimit;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const grow = (x: number, y: number, z: number): void => {
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  };
  for (const p of loopRot) grow(p[0], p[1], p[2]);
  const vCount = prepRot.positions.length / 3;
  for (let v = 0; v < vCount; v++) {
    const x = prepRot.positions[v * 3]!;
    const y = prepRot.positions[v * 3 + 1]!;
    const z = prepRot.positions[v * 3 + 2]!;
    if (z < cz) continue; // below the margin plane
    const rSq = (x - cx) * (x - cx) + (y - cy) * (y - cy);
    if (rSq > radiusLimitSq) continue; // beyond the prep tooth (neighbour)
    grow(x, y, z);
  }
  return { min, max, centroidZ: cz };
}

/** Ordered vertex-index loops from the boundary halfedges (findBoundaryLoops
 * returns HALFEDGE loops — map each to its destination vertex). */
function boundaryVertexLoops(mesh: IndexedMesh): number[][] {
  const hm = buildHalfedge(mesh);
  const heLoops = findBoundaryLoops(hm);
  return heLoops.map((loop) => loop.map((he) => destinationVertex(hm, he)));
}

/** Even-odd ray-cast point-in-polygon test (2D, the axis-frame x/y plane). */
export function pointInPolygon2d(px: number, py: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i]![0], yi = poly[i]![1];
    const xj = poly[j]![0], yj = poly[j]![1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Min squared distance from `(px, py)` to the CLOSED polyline `poly` (2D). */
export function distSqToPolyline2d(px: number, py: number, poly: readonly [number, number][]): number {
  let min = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const ax = poly[i]![0], ay = poly[i]![1];
    const bx = poly[(i + 1) % n]![0], by = poly[(i + 1) % n]![1];
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    const cx = ax + t * dx - px, cy = ay + t * dy - py;
    const d = cx * cx + cy * cy;
    if (d < min) min = d;
  }
  return min;
}

/** Runs `work`, and reports a refused point in the world frame rather than the
 * axis frame. */
async function pointingInWorld<T>(frame: AxisFrame, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolReliefTooLargeError) {
      throw new ToolReliefTooLargeError(applyRT(frame, error.pointMm), error.shiftMm, error.radiusMm);
    }
    if (error instanceof MarginCutError) {
      throw new MarginCutError(error.reason, applyRT(frame, error.pointMm), error.detail);
    }
    throw error;
  }
}

/** The finished surface in the axis frame: the patch's vertices and triangles
 * first, the margin points last. */
interface JoinedSurface {
  readonly mesh: IndexedMesh;
  readonly patchVertexCount: number;
  readonly patchTriangleCount: number;
  readonly skirtTriangleCount: number;
}

/** How the skirt zipper pairs the patch boundary ring against the target
 * (margin/outline) ring.
 *
 *  - `'index'` (DEFAULT; the crown's until kernel 0.47.0): advance whichever ring is behind in
 *    normalized INDEX fraction (i/M vs j/N). Robust for a roughly-planar margin
 *    whose two rings are near-uniformly distributed; omitting the
 *    option ⇒ 'index'.
 *  - `'arcLength'` (the CAVITY — Phase 5 Task 3): advance by normalized 3-D
 *    ARC-LENGTH fraction. A true MOD cavity OUTLINE is non-planar and BREAKS
 *    THROUGH the proximal faces (the "U" drops 3+ mm), so its points are NOT
 *    proportionally distributed in index vs the patch boundary's MC points —
 *    index pairing then fabricates skirt triangles that SPAN the notch (they
 *    tilt into facing-undercut). Arc-length pairing matches the two near-parallel
 *    offset curves into a THIN, draft-safe ribbon (measured: whole-mesh undercut
 *    142 → 0 on the drafted MOD fixture — see cavity/innerSurface.analytic.test.ts).
 *    This is the ONE place the crown skirt did NOT transfer cleanly; parameterized
 *    here rather than forked. */
export type SkirtPairing = 'index' | 'arcLength';

/**
 * The CAVITY's skirt (cavity/innerSurface.ts); the crown uses marginCut.ts.
 * Stitches the intaglio patch's margin-side boundary loop onto the margin
 * polyline, returning the combined (patch + skirt) mesh. Both loops encircle
 * the insertion axis; stitched by a deterministic azimuth zipper.
 *
 * `marginLoopWorld` are the EXACT confirmed margin points (world frame) — the
 * skirt bottom rim, so the finished boundary == the margin polyline.
 */
export function skirtToMargin(
  patchWorld: IndexedMesh,
  marginLoopWorld: readonly Vec3[],
  axisUnit: Vec3,
  pairing: SkirtPairing = 'index',
): { mesh: IndexedMesh; skirtTriangleCount: number } {
  // Margin centre + a tangent basis (u, v) perpendicular to the axis, for a
  // consistent azimuth measurement of both loops.
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of marginLoopWorld) {
    cx += p[0];
    cy += p[1];
    cz += p[2];
  }
  const nMargin = marginLoopWorld.length;
  cx /= nMargin;
  cy /= nMargin;
  cz /= nMargin;
  const { u, v } = orthonormalBasis(axisUnit);
  const projAz = (p: Vec3): number => {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    const dz = p[2] - cz;
    const pu = dx * u[0] + dy * u[1] + dz * u[2];
    const pv = dx * v[0] + dy * v[1] + dz * v[2];
    return detAtan2(pv, pu);
  };

  const patchVertexCount = patchWorld.positions.length / 3;
  const loops = boundaryVertexLoops(patchWorld);
  if (loops.length === 0) {
    throw new NoBoundaryLoopError();
  }
  // The margin-side opening: the boundary loop whose centroid is nearest the
  // margin centroid (the intaglio's only large opening; a small ROI side-crop,
  // if any, sits elsewhere).
  const vpos = (i: number): Vec3 => [patchWorld.positions[i * 3]!, patchWorld.positions[i * 3 + 1]!, patchWorld.positions[i * 3 + 2]!];
  let best = 0;
  let bestScore = Infinity;
  for (let k = 0; k < loops.length; k++) {
    let lx = 0;
    let ly = 0;
    let lz = 0;
    for (const vi of loops[k]!) {
      const p = vpos(vi);
      lx += p[0];
      ly += p[1];
      lz += p[2];
    }
    const m = loops[k]!.length;
    const score = detHypot(lx / m - cx, ly / m - cy, lz / m - cz);
    // Prefer the largest loop near the margin (tie-break toward more points).
    const adj = score - loops[k]!.length * 1e-9;
    if (adj < bestScore) {
      bestScore = adj;
      best = k;
    }
  }
  const patchLoopRaw = loops[best]!;

  // Keep each ring in its NATURAL cyclic order (so a skirt edge between
  // consecutive patch-loop vertices is a REAL patch boundary edge — reusing
  // it makes the patch's former boundary interior, keeping the mesh manifold;
  // re-sorting by azimuth would fabricate non-edges and tear topology). Only
  // NORMALIZE each ring's orientation to CCW-around-the-axis and ALIGN their
  // start points, then zipper in natural order.
  const projUV = (p: Vec3): [number, number] => {
    const dx = p[0] - cx;
    const dy = p[1] - cy;
    const dz = p[2] - cz;
    return [dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]];
  };
  const signedArea = (uv: readonly [number, number][]): number => {
    let a = 0;
    const n = uv.length;
    for (let k = 0; k < n; k++) {
      const [x0, y0] = uv[k]!;
      const [x1, y1] = uv[(k + 1) % n]!;
      a += x0 * y1 - x1 * y0;
    }
    return a * 0.5;
  };

  const patchOrder = [...patchLoopRaw];
  if (signedArea(patchOrder.map((vi) => projUV(vpos(vi)))) < 0) patchOrder.reverse();

  let marginIdx = marginLoopWorld.map((_, idx) => idx);
  if (signedArea(marginIdx.map((idx) => projUV(marginLoopWorld[idx]!))) < 0) marginIdx.reverse();

  // Align the margin ring's start to the patch ring's start (nearest azimuth).
  const p0az = projAz(vpos(patchOrder[0]!));
  let startK = 0;
  let bestDiff = Infinity;
  for (let k = 0; k < marginIdx.length; k++) {
    let d = Math.abs(projAz(marginLoopWorld[marginIdx[k]!]!) - p0az);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d < bestDiff) {
      bestDiff = d;
      startK = k;
    }
  }
  marginIdx = [...marginIdx.slice(startK), ...marginIdx.slice(0, startK)];

  // Append the margin vertices after the patch vertices.
  const M = patchOrder.length;
  const N = marginIdx.length;
  const combinedPositions = new Float64Array((patchVertexCount + N) * 3);
  combinedPositions.set(patchWorld.positions, 0);
  for (let idx = 0; idx < N; idx++) {
    const p = marginLoopWorld[marginIdx[idx]!]!;
    const base = (patchVertexCount + idx) * 3;
    combinedPositions[base] = p[0];
    combinedPositions[base + 1] = p[1];
    combinedPositions[base + 2] = p[2];
  }
  const marginVi = (idx: number): number => patchVertexCount + idx; // local margin index -> combined vertex

  // Per-ring "position after advancing k steps" in [0, 1] — INDEX fraction
  // ((k)/count) for the crown, or normalized cumulative 3-D ARC-LENGTH fraction
  // for the cavity (see `SkirtPairing`'s doc). Precomputed so the zipper below
  // is O(M + N).
  const cumFractions = (count: number, posAt: (k: number) => Vec3): number[] => {
    if (pairing === 'index') {
      const f = new Array<number>(count + 1);
      for (let k = 0; k <= count; k++) f[k] = k / count;
      return f;
    }
    const cum = new Array<number>(count + 1);
    cum[0] = 0;
    for (let k = 1; k <= count; k++) {
      const a = posAt((k - 1) % count);
      const b = posAt(k % count);
      cum[k] = cum[k - 1]! + detHypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const total = cum[count]!;
    if (total > 0) for (let k = 0; k <= count; k++) cum[k]! /= total;
    return cum;
  };
  const fracP = cumFractions(M, (k) => vpos(patchOrder[k]!));
  const fracM = cumFractions(N, (k) => marginLoopWorld[marginIdx[k]!]!);

  // Zipper: advance whichever CCW ring is behind in its normalized position
  // (`fracP[i+1]` vs `fracM[j+1]`). Strictly monotone — never backtracks — so
  // it yields a clean, manifold annulus; both rings start aligned (above), so
  // proportional correspondence pairs them without crossing. Deterministic.
  const skirtTris: number[] = [];
  let i = 0;
  let j = 0;
  while (i < M || j < N) {
    const pCur = patchOrder[i % M]!;
    const mCur = marginVi(j % N);
    const advanceP = j >= N || (i < M && fracP[i + 1]! <= fracM[j + 1]!);
    if (advanceP) {
      const pNext = patchOrder[(i + 1) % M]!;
      skirtTris.push(pCur, mCur, pNext);
      i++;
    } else {
      const mNext = marginVi((j + 1) % N);
      skirtTris.push(pCur, mNext, mCur);
      j++;
    }
  }

  // Winding: the skirt triangles above are built to a consistent-DEGREE
  // annulus (each shared edge degree 2), but their winding is not yet
  // globally consistent with the patch. `buildInnerSurface` runs
  // `orientNormalsConsistently` (+ an outward flip) on the combined mesh —
  // patch and skirt are one connected component, so one flood fill makes the
  // whole intaglio consistently oriented, deterministically.
  const combinedIndices = new Uint32Array(patchWorld.indices.length + skirtTris.length);
  combinedIndices.set(patchWorld.indices, 0);
  combinedIndices.set(skirtTris, patchWorld.indices.length);

  return { mesh: { positions: combinedPositions, indices: combinedIndices }, skirtTriangleCount: skirtTris.length / 3 };
}

/** Flips EVERY triangle's winding if the surface's occlusal-most triangle
 * (the one whose normal is most parallel to the axis — the intaglio's occlusal
 * cap) points INWARD (`normal . axis < 0`). The offset patch's MC winding is
 * outward (+∇F, away from the die), so this pins the whole consistently-
 * oriented surface to that outward sign, deterministically (max |normal.axis|,
 * ties broken by lowest triangle index). */
export function flipOutwardIfNeeded(mesh: IndexedMesh, axisUnit: Vec3): IndexedMesh {
  const triCount = mesh.indices.length / 3;
  let bestT = 0;
  let bestAbs = -1;
  let bestDot = 0;
  for (let t = 0; t < triCount; t++) {
    const ia = mesh.indices[t * 3]!;
    const ib = mesh.indices[t * 3 + 1]!;
    const ic = mesh.indices[t * 3 + 2]!;
    const ax = mesh.positions[ia * 3]!, ay = mesh.positions[ia * 3 + 1]!, az = mesh.positions[ia * 3 + 2]!;
    const bx = mesh.positions[ib * 3]!, by = mesh.positions[ib * 3 + 1]!, bz = mesh.positions[ib * 3 + 2]!;
    const cx = mesh.positions[ic * 3]!, cy = mesh.positions[ic * 3 + 1]!, cz = mesh.positions[ic * 3 + 2]!;
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len = detHypot(nx, ny, nz);
    if (!(len > 0)) continue;
    const dot = (nx * axisUnit[0] + ny * axisUnit[1] + nz * axisUnit[2]) / len;
    const abs = Math.abs(dot);
    if (abs > bestAbs) {
      bestAbs = abs;
      bestDot = dot;
      bestT = t;
    }
  }
  void bestT;
  if (bestDot >= 0) return mesh;
  const flipped = mesh.indices.slice();
  for (let t = 0; t < triCount; t++) {
    const tmp = flipped[t * 3 + 1]!;
    flipped[t * 3 + 1] = flipped[t * 3 + 2]!;
    flipped[t * 3 + 2] = tmp;
  }
  return { positions: mesh.positions, indices: flipped };
}

/** Thrown when the blocked intaglio patch has no boundary loop to skirt (a
 * closed patch — should never happen given the margin-plane crop; a loud,
 * typed failure rather than a silently unsealed inner surface). */
export class NoBoundaryLoopError extends Error {
  constructor() {
    super('innerSurfaceSolid: the blocked intaglio patch has no boundary loop to skirt to the margin (expected an open cup)');
    this.name = 'NoBoundaryLoopError';
  }
}

/**
 * Builds the full crown inner surface (two-zone offset + solid undercut
 * blockout + skirt-to-margin) — see this module's doc for the formulation,
 * the draft-close correctness proof, the lower end, and @errorBound.
 * `mesh` is the FULL prep/die, a valid closed solid. Returns an OPEN patch whose
 * single boundary loop == the margin polyline.
 *
 * Deterministic: same mesh + params -> byte-identical output.
 *
 * @throws {TypeError} for invalid pitch/gaps/spacer/loop/axis, or a margin that
 * encloses no area seen along the axis.
 * @throws {PitchTooSmallError} / {BlendWidthTooNarrowError} / {NonWatertightMeshError}
 * / {SdfGridTooLargeError} / {EmptyOffsetResultError}.
 * @throws {MarginCutError} when the surface cannot be joined to the margin, with
 * the reason and the place (`pointMm`, in the frame of `mesh`). `notAtTheCut`: the
 * surface does not reach the margin there; the die swells out past it by more than
 * the crop band, dips below it, or the margin does not lie on the die.
 * @throws {RangeError} for an invalid `milling`, {ToolCannotEnterError} /
 * {ToolReliefTooLargeError} (its `pointMm` in the frame of `mesh`) when the
 * preparation is narrower than the tool, {InconsistentCavityFieldError} when the
 * die is no valid solid.
 */
export function buildInnerSurface(
  mesh: IndexedMesh,
  params: InnerSurfaceSolidParams,
  hooks?: InnerSurfaceSolidHooks,
): Promise<InnerSurfaceSolidResult> {
  return buildInnerSurfaceStoppingAt(mesh, params, columnStopDepthMm, hooks);
}

/** `buildInnerSurface` with the depth at which the field's columns stop left to
 * the caller, for the test that it changes nothing (cavityField.ts). */
export async function buildInnerSurfaceStoppingAt(
  mesh: IndexedMesh,
  params: InnerSurfaceSolidParams,
  stopDepthMm: typeof columnStopDepthMm,
  hooks: InnerSurfaceSolidHooks = {},
): Promise<InnerSurfaceSolidResult> {
  validateParams(params);
  const { pitchMm, marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm, marginLoop, insertionAxis, milling } = params;
  const gaps: InnerSurfaceGapParams = { marginalGapMm, cementGapMm, spacerStartMm, blendWidthMm };
  /** Lets a cancel message arrive between two long steps. */
  const pause = async (): Promise<void> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await hooks.checkCancel?.();
  };

  await hooks.checkCancel?.();
  hooks.onProgress?.(0);

  // The axis frame: the insertion axis is +Z.
  const frame = axisFrame(insertionAxis);
  const dieRot = rotateMesh(mesh, frame);
  const marginLoopRot = marginLoop.map((p) => applyR(frame, p));
  // The outline keeps the points it is given, so each leads back to its input.
  const marginWorld = new Map(dedupLoop(marginLoop, MARGIN_DEDUP_EPSILON_MM).map((p) => [applyR(frame, p), p] as const));
  const outline = marginOutline([...marginWorld.keys()]);
  const cutMm = marginCutLengthMm(pitchMm);

  const roi = prepRoiBboxAxisFrame(dieRot, marginLoopRot);
  const bvh = buildBvh(dieRot);
  const pseudonormals = computePseudonormals(dieRot);
  const maxGapMm = Math.max(marginalGapMm, cementGapMm);
  const spec = offsetGridSpec({ min: roi.min, max: roi.max }, maxGapMm, pitchMm);
  hooks.onProgress?.(0.05);

  const field = await draftClosedField(
    {
      die: dieRot, bvh, pseudonormals, gaps, pitchMm, marginLoop: marginLoopRot, outline,
      bboxMm: spec.bboxMm,
      paddingMm: spec.padding,
      cropBandMm: innerSurfaceCropBandMm(maxGapMm, pitchMm),
      stopDepthMm: stopDepthMm(gaps, pitchMm, milling !== undefined),
    },
    { checkCancel: hooks.checkCancel, onProgress: (fraction) => hooks.onProgress?.(0.05 + 0.75 * fraction) },
  );

  /** Extracts the surface of a field, cuts it near the margin and joins it. */
  const joinToMargin = async (from: ScalarGrid): Promise<JoinedSurface> => {
    const soup = marchingCubes(from, 0);
    if (soup.triangleCount === 0) throw new EmptyOffsetResultError(0);
    const surface = weldVertices({ positions: soup.positions, normals: null, triangleCount: soup.triangleCount });
    await pause();
    const patch = clipAtMargin(surface, outline, cutMm);
    await pause();
    const skirt = skirtAlongMargin(patch, outline, {
      cutMm,
      marginalGapMm,
      signedDistance: (p) => {
        const { signedDistance, point } = signedClosestPoint(dieRot, bvh, pseudonormals, p);
        return { distanceMm: signedDistance, foot: point };
      },
    });
    await pause();
    return {
      mesh: skirt.mesh,
      patchVertexCount: patch.positions.length / 3,
      patchTriangleCount: patch.indices.length / 3,
      skirtTriangleCount: skirt.skirtTriangleCount,
    };
  };

  const lgap = blendZoneLipschitz(gaps);
  const { joined, toolRelief } = await pointingInWorld(frame, async () => {
    const plain = await joinToMargin(field);
    if (!milling) return { joined: plain, toolRelief: undefined };
    const radiusMm = effectiveToolRadiusMm(milling.tool);
    const relief = await applyToolReliefCooperatively(
      {
        field,
        fieldLipschitz: 1 + lgap,
        follow: {
          wall: plain.mesh,
          ownVertexCount: plain.patchVertexCount,
          ownTriangleCount: plain.patchTriangleCount,
          cutMm,
          outline,
        },
        marginLoop: marginLoopRot,
        protectMm: milling.marginExclusionMm,
        radiusMm,
        approach: milling.tool.approach,
      },
      { checkCancel: hooks.checkCancel, onProgress: (fraction) => hooks.onProgress?.(0.8 + 0.1 * fraction) },
    );
    await hooks.checkCancel?.();
    const compensated = relief.field === field ? plain : await joinToMargin(relief.field);
    const { maxOvercutMm, addedVolumeMm3, marginReliefClipped, errorBoundMm } = relief;
    const overcutMm = await overcutPerVertex(compensated.mesh.positions, field, relief, { checkCancel: hooks.checkCancel });
    const report: InnerSurfaceToolRelief = { radiusMm, maxOvercutMm, addedVolumeMm3, marginReliefClipped, errorBoundMm, overcutMm };
    return { joined: compensated, toolRelief: report };
  });
  hooks.onProgress?.(0.9);

  // Back to the world frame; the margin points come last, as they were given.
  const positions = new Float64Array(joined.mesh.positions.length);
  const firstMarginVertex = positions.length / 3 - outline.loop.length;
  for (let v = 0; v < firstMarginVertex; v++) {
    const base = v * 3;
    const from = joined.mesh.positions;
    positions.set(applyRT(frame, [from[base]!, from[base + 1]!, from[base + 2]!]), base);
  }
  outline.loop.forEach((p, k) => {
    const given = marginWorld.get(p);
    if (given === undefined) throw new Error('innerSurfaceSolid: the outline holds a point that is not on the margin');
    positions.set(given, (firstMarginVertex + k) * 3);
  });

  // Make patch and skirt (one connected component) consistently oriented, then
  // flip the whole surface OUTWARD (away from the die) if its occlusal-most
  // triangle points inward — the offset patch's MC winding is outward, so the
  // reference triangle fixes the global sign deterministically.
  const oriented = orientNormalsConsistently({ positions, indices: joined.mesh.indices }).mesh;
  const finalMesh = flipOutwardIfNeeded(oriented, frame.w);
  const stats = analyzeMesh(finalMesh);

  const maxAbs = maxAbsCoordOf({ min: roi.min, max: roi.max }, spec.padding);
  const flatZoneErrorBoundMm = offsetErrorBoundMm(pitchMm, maxAbs);
  const f32Terms = flatZoneErrorBoundMm - pitchMm / 2;
  hooks.onProgress?.(1);

  return {
    mesh: finalMesh,
    stats,
    errorBoundMm: ((1 + lgap) / (1 - lgap)) * (pitchMm / 2) + f32Terms,
    flatZoneErrorBoundMm,
    marginVertexCount: outline.loop.length,
    patchTriangleCount: joined.patchTriangleCount,
    skirtTriangleCount: joined.skirtTriangleCount,
    marginalGapMm,
    cementGapMm,
    spacerStartMm,
    blendWidthMm,
    pitchMm,
    ...(toolRelief ? { toolRelief } : {}),
  };
}
