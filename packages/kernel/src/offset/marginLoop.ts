// packages/kernel/src/offset/marginLoop.ts
//
// The margin loop's deduplication, shared by every op that ends on the margin.
// In a file of its own so that such ops need not import one another.
import type { Vec3 } from '../bvh/geometry.ts';
import { MESH_WELD_EPSILON_MM } from '../intake/weld.ts';
import { detHypot } from '../math/detMath.ts';

/** Margin-loop dedup epsilon — the mesh weld epsilon (margin `resampledPoints`
 * share an exact point at every segment boundary; see margin/band.ts).
 * Exported: the cavity inner-surface op (cavity/innerSurface.ts) reuses the
 * SAME dedup epsilon for the cavity outline (the shared skirt machinery). */
export const MARGIN_DEDUP_EPSILON_MM = MESH_WELD_EPSILON_MM;

/** Deduplicates consecutive near-identical loop points (within `eps`),
 * including the closing wraparound — same rule as margin/band.ts's
 * `marginLoopPolyline` (`resampledPoints` share a point at every segment
 * boundary). Guards the skirt against degenerate (zero-length) triangles. */
export function dedupLoop(loop: readonly Vec3[], eps: number): Vec3[] {
  const d3 = (a: Vec3, b: Vec3): number => detHypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const out: Vec3[] = [loop[0]!];
  for (let i = 1; i < loop.length; i++) {
    if (d3(out[out.length - 1]!, loop[i]!) > eps) out.push(loop[i]!);
  }
  if (out.length > 1 && d3(out[out.length - 1]!, out[0]!) <= eps) out.pop();
  return out;
}
