// packages/kernel/src/shell/crownOuterSurface.ts
//
// Phase 15 final review (C1) — the outer surface of a DELIVERED crown.
//
// The wall gate needs the crown's outer surface. The surface the shell was built
// from is not it: auto-thicken, the heal and every sculpt stroke move the crown
// away from it. Measured against that surface, a crown ground down to 0.05 mm
// passed with 0.65 mm. So the outer surface is taken out of the crown itself.
//
// `constructShell` makes a crown of three parts: the intaglio, the outer surface,
// and the margin-band seam between their rims. It stitches the intaglio in
// verbatim, and the manifold round trip only rounds its vertices to Float32. So:
//
//   • a triangle is the INTAGLIO's if all its corners are intaglio vertices;
//   • it is the SEAM's if a corner lies on the intaglio's rim: every seam triangle
//     has one, and no outer triangle has;
//   • every other triangle is the OUTER surface.
//
// Vertices are compared EXACTLY, as Float32 values, not within a distance. An outer
// surface that was pushed onto the intaglio is thus still outer, and its wall reads
// 0. An intaglio that is not the crown's leaves the crown's own intaglio in the
// result, and the wall also reads 0: the gate fails, it does not pass. (Only a PART
// of the right intaglio is not noticed here; `measureIntaglioBinding`'s module doc
// says where it is.)
//
// ## The seam
//
// The seam runs from the margin out to the outer surface's rim. Its distance to the
// intaglio is never more than its distance to the margin, so any crown whose seam
// is measured has less than the minimum wall just outside the margin band.
//
// The caller says what to do. A template whose cervix was FITTED has its rim on the
// emergence loop, a full wall's thickness from the margin (ADR-023 Decision 2). Its
// seam is the planned underside of that wall: `'omitted'`, which gives the surface the
// shell stitched (`ConstructShellResult.outerUsedMesh`). For any other crown nothing
// says that the seam is sound: `'included'`. Such a crown fails the wall gate, as it
// did when the closed template was measured.
//
// @errorBound The result has the crown's vertices rounded to Float32: relative
// ≤ 2^-24, below 0.008 µm under 256 mm. A crown straight from the shell has Float32
// vertices already; a sculpted one is rounded exactly as its STL is, so that the
// client measures the surface the server measures.
import type { IndexedMesh } from '../mesh/types.ts';
import { buildHalfedge } from '../halfedge/build.ts';
import { destinationVertex, findBoundaryLoops } from '../halfedge/iterate.ts';

/** The vertex's Float32 position; -0 and 0 give the same key. */
function float32Key(positions: Float64Array, vertex: number): string {
  const at = (axis: number): number => Math.fround(positions[vertex * 3 + axis]!);
  return `${at(0)},${at(1)},${at(2)}`;
}

/**
 * The outer surface of `crown`, whose intaglio is `intaglio` — see the module doc.
 * An open mesh, compacted in the order of the crown's triangles, so it does not
 * depend on how the crown's vertices are numbered. Deterministic.
 */
export function extractCrownOuterSurface(crown: IndexedMesh, intaglio: IndexedMesh, seam: 'included' | 'omitted'): IndexedMesh {
  const intaglioKeys = new Set<string>();
  for (let v = 0; v < intaglio.positions.length / 3; v++) intaglioKeys.add(float32Key(intaglio.positions, v));
  const rimKeys = new Set<string>();
  const halfedges = buildHalfedge(intaglio);
  for (const loop of findBoundaryLoops(halfedges)) {
    for (const he of loop) rimKeys.add(float32Key(intaglio.positions, destinationVertex(halfedges, he)));
  }

  const vertexCount = crown.positions.length / 3;
  const onIntaglio = new Uint8Array(vertexCount);
  const onRim = new Uint8Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    const key = float32Key(crown.positions, v);
    if (intaglioKeys.has(key)) onIntaglio[v] = 1;
    if (rimKeys.has(key)) onRim[v] = 1;
  }

  const remap = new Int32Array(vertexCount).fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < crown.indices.length; t += 3) {
    const corners = [crown.indices[t]!, crown.indices[t + 1]!, crown.indices[t + 2]!];
    if (corners.every((v) => onIntaglio[v] === 1) || (seam === 'omitted' && corners.some((v) => onRim[v] === 1))) continue;
    for (const v of corners) {
      if (remap[v] === -1) {
        remap[v] = positions.length / 3;
        for (let axis = 0; axis < 3; axis++) positions.push(Math.fround(crown.positions[v * 3 + axis]!));
      }
      indices.push(remap[v]!);
    }
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}
