# ADR-029 — The intaglio follows a wavy margin

**Status:** Approved by the user 2026-12-28; implementation in
[phase 15](../plans/phase-15-milling-tool-compensation.md), Tasks 9–11.
**Relates:** ADR-023 (closed prep die), ADR-027, ADR-028 (milling tool
compensation).

## Problem

`buildInnerSurface` cuts the cement-gap surface at one plane, just above the
**highest** margin point, and joins it to the margin with a straight skirt.
On a wavy margin the skirt is as tall as the margin's drop (1.4–2.1 mm on the
teeth of `arch-case-01`). In that band the crown does not follow the die.

Measured, skirt to die, µm (intended gap 20–50; negative = inside the die):

| Die | min | median | max |
|---|---|---|---|
| planar margin | 0.2 | 9 | 20 |
| chamfer, drop 1.5 mm | −7 | 95 | 331 |
| flat shoulder, drop 1.5 mm | 1 | 175 | 442 |
| tooth 11 (unprepared) | −239 | 85 | 447 |

No gate reports a gap that is too large. `marginFit` measures only the margin
line, which is exact by construction. The band also blocks the tool relief of
ADR-028, so `toolAccess` fails on wavy margins.

## Approaches

| | Result | |
|---|---|---|
| A. Cut at a constant height above the margin | Good on chamfers; 170 µm on a flat shoulder | rejected |
| B. Cut at a constant distance from the margin | Good; no usable edge where the wall bulges past the margin | rejected |
| C. Sheared grid | Fails like A; breaks the relief's distances | rejected |
| **D. B inside the margin outline, A outside it** | Good on every die tried | **chosen** |

## Decision

1. **Field.** The cement-gap field and the draft close run to below the lowest
   margin point. A column stops early once it is deep inside the cavity; the
   spike found the result bit-identical and faster than today.
2. **Cut.** The extracted mesh is clipped exactly where
   `hypot(max(s, 0), max(t, 0)) = c`. `s` is the 2D distance inside the margin
   outline and `t` the height above the nearest margin point. `c` = 0.07 mm, or
   1.4 pitches if that is more; an algorithmic length, not a clinical value.
3. **Skirt.** About 0.07 mm tall. Each ring vertex is paired with its nearest
   margin point. Where the plain skirt would touch the die, two intermediate
   rings move it off. The margin loop itself stays exact.
4. **Refusal.** A ring that runs backwards along the margin is a typed error
   with its place, not a folded surface.
5. **Scope.** Every new or recomputed crown, milled or not, and bridge
   abutments. Inlays and onlays keep their own construction; whether they have
   the same fault is measured and reported, not changed here.
6. **Tool relief.** ADR-028's relief uses the real wall down to the cut, not a
   straight extension of it. The zone within `marginExclusionMm` of the margin
   stays protected.

## New gate: `cementGap`

- **Measures** how far the finished intaglio lies from its target: the intended
  gap, draft-closed along the insertion axis. Extra gap over an undercut is part
  of the target, so it reads 0.
- **Pass:** within ±0.025 mm, beyond 0.2 mm from the margin. Correct crowns read
  −7 to +10 µm (−21 at a sharp edge); the faulty ones 161 to 421 µm. This is a
  QC tolerance set on engineering judgement.
- **Milled crowns:** the limit on the wide side grows by the overcut the tool
  relief reports, and the message says so.
- **Crown reports only.** Bridge abutments get the corrected surface, not the
  gate.
- **Soft gate**, journaled when acknowledged. Computed again on the server from
  the die and intaglio already sent. It samples, so the report states the
  sample spacing and claims no proven bound.

## Consequences

- **Golden geometry changes** for crowns and bridges: new kernel version, a
  changelog entry, and a before/after table for each moved value. The user
  approved this on 2026-12-28. This replaces ADR-028's rule that `notMilled`
  geometry stays byte-identical, for new computations.
- **Saved cases** keep their stored surface until it is recomputed. When QC runs
  again on an old crown, the new gate measures it too and may fail it. The way
  out is to rebuild the intaglio.
- On a planar margin the surface changes by at most 16 µm, and only within
  0.2 mm of the margin.

## Acceptance

1. On the dies above and an undercut die: one boundary loop, one component,
   manifold, no self-intersection, boundary equal to the margin, and a skirt gap
   between 0 and 25 µm at 0.05 and 0.02 mm pitch.
2. `seating` passes on every seatable synthetic die.
3. `cementGap` passes on them, and fails on today's surface at a 1.5 mm drop and
   on an intaglio built 0.35 mm too wide.
4. `toolAccess` passes on the sharp 1.5 mm drop die for both approaches.
5. The stage takes at most today's time at 0.02 mm pitch on tooth 11.

## Known limits

- The unprepared teeth 11 and 21 still fail `toolAccess` (47 and 45 µm) in the
  spike; the cause is not isolated. No real **prepared** tooth was available.
- Tooth 12 overhangs its own margin by 54 µm along its axis. No cut fixes that.
- A bulge wider than the footprint mask (gap plus three pitches) still cuts into
  the die. `seating` reports it.
