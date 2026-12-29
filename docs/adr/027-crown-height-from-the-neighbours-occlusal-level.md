# ADR-027 — Crown height from the neighbours' occlusal level when there is no antagonist

**Status:** Accepted (2026-11-16; implemented by Phase 14 — measured
outcomes in docs/demos/phase-14.md)
**Date:** 2026-11
**Relates:** ADR-022 (case provenance; the captured neighbour), ADR-026
(verified contacts; its open consequence, the contact location).

## Context

Phase 13 left one clinical open item: on real `arch-case-01` tooth 11 the
morph picks a cervical vertex as the mesial contact vertex, because it is the
crown's globally nearest point to 21 (docs/demos/phase-13.md, open item 1).
The proposed fix was a proximal contact height band. Before building it,
the real lane was measured (2026-11-16, kernel 0.43.0, the axis-projected
height `h` above the margin centroid):

| quantity | value |
|---|---|
| natural tooth 11 on the scan (unprepared): incisal edge | 5.64 mm |
| tooth 21 / tooth 12 on the scan: highest point above their own margin | 5.70 / 5.62 mm |
| the placed library incisor's highest point | **11.68 mm** |
| distance from that point to the nearest scan surface | **6.05 mm** |
| the captured neighbours' real surface, as a fraction of the crown's height | 0.00–0.29 (21), 0.00–0.47 (12) |

**1. Without an antagonist the crown has no height datum.** The placement
(`anatomy/placement.ts`) scales the occluso-gingival axis to the antagonist
when there is one. Without one it reuses the mesio-distal scale, which keeps
the library tooth's proportions. On this arch that makes the crown about
twice as tall as the teeth beside it, 6 mm proud of the arch. Every
downstream result inherits this. The crown's lower third is the only part
near the neighbours, so the contact falls cervically. A contact height band
cannot fix that: in the incisal third the band would choose a vertex 2–5 mm
from 21.

**2. The gates pass a crown that is twice too tall.** No gate measures the
crown against the neighbours. The synthetic premolar lane (Phase 10 Task 5)
passes every gate with its crown about 10 mm above the neighbours' tops.

**3. A prototype measured the plain neighbour level.** Scaling the height to
the neighbours' occlusal level, interpolated at the site, gives:

| lane | neighbour level | intaglio top | outcome |
|---|---|---|---|
| real tooth 11 (unprepared) | 4.72 mm | ≈ 5.7 mm | the die pierces the crown: wall 0 µm, 1036 self-intersecting pairs |
| synthetic open-arch die | 4.98 mm | ≈ 5.6 mm | wall 0–2 µm, 730–1099 self-intersecting pairs |

On both, the die is taller than the neighbours' level. On the real tooth this
is true: it is unprepared. The synthetic fixture's die (5.5 mm above its
margin) is also 0.5 mm taller than its neighbours (6.5 mm above the gingiva,
the margin at 1.5 mm). A crown that the die pierces is not a solid. The
right report is "the preparation is too tall for its neighbours by X mm", not
a cascade of self-intersections.

**4. A capture can truncate the neighbour.** A captured neighbour is cut by a
ball of `radiusMm` around the pick (`neighbour/extractNeighbourRegion.ts`,
rule 3). Within `windowBoundaryBandMm` of that sphere, its highest point can
be a cut, not the tooth's top. On the real lane the captured tops match the
scan's tops (21: 8.283 vs 8.287 mm; 12: 10.288 vs 10.294 mm), so the ball
does not truncate them. That is a property of this capture, not a guarantee.

## Decision

### 1. The neighbours' occlusal level is the height datum when there is no antagonist

- `solveAnatomyPlacement` takes an optional `neighbourOcclusalDatum`, which
  holds, per side, the capture's window: the seed, `radiusMm`,
  `windowBoundaryBandMm`, and the count of leading real vertices.
- **Peak.** Each side's peak is its real vertex with the largest height
  `(p − origin)·og`. On an exact tie, the lowest index wins. A capture's
  closure vertices share their real vertices' heights but sit displaced
  along the approach direction, so they are excluded.
- **Truncation.** A peak is **truncated** when its distance to the seed
  exceeds `radiusMm − windowBoundaryBandMm`: the ball may have cut the tooth
  there.
- **Level.** The level is the line through the two peaks, evaluated at the
  site: their heights interpolated linearly by their mesio-distal position
  `u = (p − origin)·md`. The interpolation parameter is clamped to [0, 1].
  It is linear, so the arch's tilt along `md` cancels to first order. It
  needs no per-tooth clinical rule.
- **Scale.** The O-G scale puts the library tooth's highest point at the
  level: `scaleOG = level / nativeTop`. Here `nativeTop` is the library
  mesh's highest point above its canonical origin along its canonical O-G
  axis, not its whole extent, because the target is a height above the
  origin. The antagonist rule is unchanged.
- **When it applies.** The engine passes the datum only when there is no
  antagonist and both proximal neighbours are case captures (ADR-022
  provenance `case`). A stand-in has no anatomical top.
- **Fallback.** A truncated peak, a missing side, or a non-positive level
  falls back to today's uniform scale. The reason is journaled and shown:
  `neighbourPeakTruncated`, `neighbourNotCaptured` or `levelNotAbove`.

### 2. The crown covers the intaglio, and the shortfall is reported

- The datum carries the intaglio and the profile's
  `occlusalMinWallThicknessMm` (t).
- **The floor** is the lowest O-G scale at which every *reachable* intaglio
  point q lies at least t below the crown's outer surface, along `og`.
  - The O-G scale is linear about the origin, so the placed surface over a
    lateral position is `s · H₁`, where H₁ is its height at scale 1. That
    gives `s_floor = max over reachable q of (h(q) + t) / H₁(q)`.
  - H₁ is the topmost hit of a ray cast down `−og` through q's lateral
    position. A point whose ray misses the library constrains nothing.
  - **Reachable** (amended 2026-12-29, Phase 15): h(q) + t > 0, and the
    template's footprint, its projection along `og`, holds the whole disc of
    radius t around q's lateral position. The O-G scale moves nothing
    sideways. A point nearer than t to the footprint's outline therefore has
    less than t of wall beside it at every height, and only a wider crown
    gives it t. The radius is t itself, not a new number.
  - The kernel probes the disc with 32 rays on its circumscribed polygon,
    points taken by descending quotient. Only the disc's centre and the
    polygon's vertices are probed. That assumes a footprint with no hole inside
    the disc, and no slot or notch narrower than the ray spacing (0.1 mm at
    t = 0.5).
    If no point is reachable the floor is 0 and the level decides.
- **Refusal** (amended 2026-12-29, Phase 15). The floor promises nothing for
  the points it drops. So after the cervical fit of a *library* template, a
  ray along the insertion axis is cast through every intaglio vertex. If one
  has no fitted surface above it, or lies at or above that surface, the
  template is refused with the reason `intaglioNotCovered` (the number of such
  points and the highest one's height). The built-in template is used instead,
  journaled and shown, as for a refused fit.
  - Vertices on the margin count like any other. The fit puts the cervical
    ring outside the margin by the gap, the minimum wall and the gate's
    sampling margin, so the two surfaces do not meet there. The least cover
    over a margin vertex is 1.2 mm on the lanes that are accepted.
  - The check runs whatever set the height. A template that an antagonist or
    the user's own move (or an engine scale override; the panel offers
    translation only) leaves too low or too far aside is refused too. The panel
    then says that the move may be the cause and still applies to the built-in
    template.
  - The built-in template is not checked. It has no fit and no further
    fallback, and its gates judge it.
- **No height limit.** "No taller than the uniform scale" would refuse real
  tooth 12, whose floor (1.071) is above its uniform scale (1.043) although
  the crown covers the preparation. A tall crown that covers is reported as
  the shortfall. A template that is too narrow is what the refusal is for.
- If the level is below the floor, the crown's top is placed at the floor.
  The difference is reported as `occlusalReductionShortfallMm`, journaled
  with the placement, and shown as a warning in the crown panel. It is how
  far the crown stands above its neighbours to cover the preparation: the
  occlusal reduction is insufficient for this anatomy.
- The floor holds along the axis, not normal to the surface. On a slope the
  normal wall is thinner, and the minimum-wall gate measures it. No gate
  changes.
- **Rejected on measurement:** an apex-only floor (the intaglio's top plus
  t). It let the die pierce the premolar's central fossa and the incisor's
  incisal third, with 687 and 1159 self-intersecting face pairs (Phase 14
  Task 1).

### 3. The proximal contact vertex lies in a profile height band

- The morph's contact vertex is the nearest non-fixed vertex whose
  fractional height above the margin lies in the profile's proximal contact
  band:
  - `PROXIMAL_CONTACT_BAND_ANTERIOR` = [0.60, 0.95] of the crown height
    (incisal third to its junction with the middle third);
  - `PROXIMAL_CONTACT_BAND_POSTERIOR` = [0.45, 0.90] (the occlusal and
    middle thirds' junction).
  - Both are documented clinical placeholders in `clinical-profiles`.
- The band rides on `MorphContactInput.heightBand?`: the axis and the
  fraction pair. The kernel measures heights from the margin loop's vertex
  centroid, as a fraction of the placed tooth's highest vertex. Absent means
  today's global nearest vertex, bit for bit.
- The engine passes the band only when a datum set the crown's height (an
  antagonist, or the neighbours under Decision 1). A fraction of an
  unanchored height locates nothing (see "Found during implementation").
- An empty band (no vertex) is a `RangeError` before any root-find. It
  cannot happen on a placed crown, whose height runs from 0 to 1.
- Whether the banded contact reaches real neighbour surface is measured on
  the real lane and asserted, whatever it is.

## Consequences

- Kernel 0.44.0 (Decisions 1–2) and 0.45.0 (Decision 3). Each is proven at
  the previous version with the new code. The datum and the band are opt-in
  inputs, so without them every kernel path is unchanged. The crown lanes
  that pass them move, and each moved pin is named.
- The synthetic open-arch lanes report the 0.5 mm shortfall of their own
  fixture. The fixture is not edited to hide it. Whether a corrected fixture
  is added beside it is a Phase 14 plan decision, made on measurement.
- Bridges (pontic placement) keep the uniform fallback. They are a later
  phase.
- The real tooth 11 is expected to report a shortfall of about the intaglio
  top minus the neighbour level, around 1.4 mm. That is the true clinical
  message for an unprepared tooth.

## Found during implementation (Phase 14)

- **The floor covers every intaglio point, not only the apex.** An apex-only
  floor let the die pierce the premolar's central fossa and the incisor's
  incisal third: 687 and 1159 self-intersecting face pairs. Decision 2
  records the covering floor. On the synthetic open-arch die it lifts the
  premolar 4.48 mm and the incisor 7.13 mm above the neighbours. That is
  the true message for a flat 5.5 mm preparation under these anatomies.
- **The band needs an anchored height.**
  - In the e2e placement the neighbour datum falls back: a neighbour's
    highest captured point lies within its capture ball's border band. The
    crown then keeps the uniform height, about twice the neighbours'.
  - There the band placed the mesial contact vertex several millimetres
    from 21. The morph closed the gap with a bulge that self-intersected.
  - So the engine applies the band only when the height is anchored, and
    the e2e verdict stays Phase 13's.
  - Limiting how far a contact may be morphed is a separate, open question.
- **Real tooth 11 (golden).** The neighbour level is 4.54 mm. Covering the
  unprepared tooth lifts the crown to 8.93 mm (11.68 mm before), a 4.40 mm
  shortfall. Both contacts lie in the anterior band, on 21's and 12's real
  surface, verified to 0.0 µm. The contact gate passes. Only the wall and
  seating gates fail, because the tooth is unprepared.

## Amendment (Phase 15, 2026-12-29): the floor counts only reachable points

Kernel 0.47.0 brings the intaglio down to a wavy margin (ADR-029). Some of its
new vertices lie a hair inside the template's outline, where H₁ goes to 0 and
the quotient has no limit. The old rule then set the crown's height from
them. On real tooth 11 the fit refused the result (`no-anchors`) and the
library anatomy was lost. At a 0.05 mm pitch an 81 mm crown was accepted.

Floor as an O-G scale, library template, t = 0.5 mm:

| lane | pitch (mm) | every point | reachable points | height (mm) |
|---|---|---|---|---|
| real tooth 11 | 0.06 / 0.05 / 0.02 | 314.8 / 7.40 / 314.8 | 0.817 / 0.817 / 0.817 | 8.93 |
| real tooth 12 | 0.06 / 0.05 / 0.02 | 129.5 / 107.5 / 327753 | 1.071 / 1.071 / 1.071 | 10.04 |
| real tooth 21 | 0.06 / 0.05 / 0.02 | 115.3 / 3347 / 6918 | 1.923 / 1.921 / 1.927 | 21.0 |
| premolar, incisor, consistent arch | 0.06 | 0.991, 1.107, 0.663 | the same, bit for bit | 9.46, 12.11, 6.33 |

Tooth 21 is wider than its template. The cervical fit refuses it already
(`margin-not-star-shaped`), so it keeps the built-in template.

**Rejected on measurement:** counting only points under a surface less steep
than some angle (at 45° and 60° it drops the incisor's lingual fossa, and at
45° the die pierces the crown); counting only intaglio points that face
occlusally, or that lie above some height (the bad points stay on teeth 12
and 21).
