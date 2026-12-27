// packages/kernel/src/shell/intaglioBinding.ts
//
// Phase 15 Task 1 (ADR-028 Decision 4) — is this intaglio the crown's own?
//
// `marginFit` and `minWallThickness` measure the intaglio as a separate
// surface, not the delivered crown. Their result is worth nothing if that
// surface is not the one inside the crown: after a sculpt stroke with the fit
// surface unlocked, or with a tampered export request.
//
// `constructShell` stitches the intaglio into the crown verbatim, and
// auto-thicken and the locked sculpt move only the outer surface. So every
// intaglio vertex lies on the crown's surface, up to the Float32 step of the
// manifold round trip. `measureIntaglioBinding` checks exactly that.
//
// ## What it does NOT prove: that the intaglio is complete
//
// A PART of the crown's intaglio also lies on the crown, so it is bound too.
// The reverse distance (crown vertex → intaglio ∪ outer) would catch a missing
// part, but it cannot be used: the outer surface QC holds is the morphed one,
// from before the auto-thicken, the heal and the sculpt, so a legitimate crown
// is far from it. Measured on the frustum crown: 800 µm after an auto-thicken,
// 50 µm after a heal, 300 µm after a 0.3 mm locked stroke. A missing part is
// caught at the export instead: the server requires the submitted intaglio to
// hash to the case's `stages.innerSurface`.
//
// @errorBound The distance is exact Float64 (closest point on triangle),
// sampled at the intaglio's vertices. The legitimate deviation is the Float32
// step of `cleanupMesh` (boolean/manifold.ts): ≤ 1.2e-7 relative, so ≤ 0.12 µm
// for a coordinate of 1000 mm.
import type { Vec3 } from '../bvh/geometry.ts';
import type { IndexedMesh } from '../mesh/types.ts';
import { buildBvh } from '../bvh/build.ts';
import { closestPoint } from '../bvh/closestPoint.ts';

/** How far an intaglio vertex may lie from its own crown, mm. Covers the
 * Float32 step (see the module doc); not a clinical value. */
export const INTAGLIO_BINDING_TOLERANCE_MM = 0.001;

export interface IntaglioBinding {
  /** The largest distance from an intaglio vertex to the crown's surface, mm.
   * `Infinity` for an intaglio that is empty or has a non-finite vertex. */
  readonly innerToCrownMm: number;
  /** `innerToCrownMm` ≤ {@link INTAGLIO_BINDING_TOLERANCE_MM}. */
  readonly bound: boolean;
}

/** Thrown when QC is given an intaglio that is not the crown's own. */
export class IntaglioBindingError extends Error {
  readonly binding: IntaglioBinding;
  constructor(binding: IntaglioBinding) {
    super(
      `the intaglio is not the one inside this crown: it lies up to ${(binding.innerToCrownMm * 1000).toFixed(3)} µm off ` +
        `the crown's surface (tolerance ${(INTAGLIO_BINDING_TOLERANCE_MM * 1000).toFixed(0)} µm), so the margin-fit ` +
        'and wall gates would not describe this crown. Rebuild the shell.',
    );
    this.name = 'IntaglioBindingError';
    this.binding = binding;
  }
}

function farthestVertexDistance(from: IndexedMesh, to: IndexedMesh): number {
  if (from.positions.length === 0) return Infinity;
  const bvh = buildBvh(to);
  let max = 0;
  for (let i = 0; i < from.positions.length; i += 3) {
    const vertex: Vec3 = [from.positions[i]!, from.positions[i + 1]!, from.positions[i + 2]!];
    if (!vertex.every(Number.isFinite)) return Infinity;
    max = Math.max(max, closestPoint(to, bvh, vertex).distance);
  }
  return max;
}

/**
 * Measures whether `inner` is the intaglio of `crown` — see the module doc for
 * what this proves and what it does not. Deterministic, exact Float64.
 */
export function measureIntaglioBinding(crown: IndexedMesh, inner: IndexedMesh): IntaglioBinding {
  const innerToCrownMm = farthestVertexDistance(inner, crown);
  return { innerToCrownMm, bound: innerToCrownMm <= INTAGLIO_BINDING_TOLERANCE_MM };
}
