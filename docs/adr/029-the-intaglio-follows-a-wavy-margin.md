# ADR-029 — The intaglio follows a wavy margin

**Status:** Accepted (approved by the user 2026-12-28; implemented by
[phase 15](../plans/phase-15-milling-tool-compensation.md), Tasks 9–11, kernel
0.47.0 — measured outcomes below and in docs/demos/phase-15.md)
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
   the same fault is measured and reported, not changed here. Measured, skirt to
   tooth, minimum / median / maximum in µm: inlays 0 / 13.6 / 61.8 and
   0 / 13.3 / 38.7; onlays −179 / 20 / 425 and −269 / 20 / 425, chamfered −90 and
   −92 / 20 / 425. Onlays have the fault: 7 to 9 % of their skirt samples lie
   inside the tooth.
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
- On a planar margin the surface changes only within 0.2 mm of the margin.
  Measured in the implementation: up to 23 µm on a chamfer and 73 µm on a flat
  shoulder (the spike saw 16). At those points the new surface is on target and
  the old one was not.
- **Memory.** On tooth 11 at 0.02 mm the peak rises from 1.14 to 1.29 GB without a
  tool, from 1.19 to 1.74 GB with a 1.0 mm tool tilting and from 1.40 to 2.05 GB
  with it parallel to the axis. The time falls by about a third.
- **A coarse pitch is refused sooner on a shallow die.** The field reads four
  pitches below the margin, so the die must certify the larger gap plus eight
  pitches (was four): 1.25 mm at 150 µm, 0.53 mm at 60 µm, 0.21 mm at the default
  20 µm. The synthetic die of e2e phase 4 certifies 1.00 mm, tooth 11 0.73 mm and
  tooth 12 0.51 mm.

## Acceptance

1. On the dies above and an undercut die: one boundary loop, one component,
   manifold, no self-intersection, boundary equal to the margin, and a skirt gap
   between 0 and 25 µm at 0.05 and 0.02 mm pitch.
2. `seating` passes on every seatable synthetic die.
3. `cementGap` passes on them, and fails on today's surface at a 1.5 mm drop and
   on an intaglio built 0.35 mm too wide.
4. `toolAccess` passes on the sharp 1.5 mm drop die for both approaches.
5. The stage takes at most today's time at 0.02 mm pitch on tooth 11.

## Measured outcomes

- All five criteria are met on the synthetic dies and tooth 11
  ([phase-15.md](../demos/phase-15.md)).
- On the sharp die with a 1.5 mm drop, at 0.02 mm, `cementGap` reads −4.0 to
  +5.1 µm without a tool, and `toolAccess` passes for both approaches.
- `cementGap` on tooth 11 at 0.02 mm reads −2.2 to +3.9 µm without a tool.
- Not proven on a machine, and on no real prepared tooth.

## Known limits

- The unprepared teeth 11 and 21 still fail `toolAccess` (47 and 45 µm) in the
  spike. On tooth 11 the relief is clipped at the zone near the margin that it must not
  touch ([phase-15.md](../demos/phase-15.md)). No real **prepared** tooth was available.
- Tooth 12 overhangs its own margin by 54 µm along its axis. No cut fixes that.
- A preparation that bulges out past the footprint mask is refused:
  `MarginCutError` with the reason `notAtTheCut` and the place. How far it may
  bulge out depends on the pitch: about 1.6 pitches more than the gap.
- For the same reason a bridge abutment tilted far from the shared axis is
  refused. Skirt to die in µm at a 0.06 mm pitch:

  | Tilt | compact die, before | now | full-size die, before | now |
  |---|---|---|---|---|
  | 10° | 0 to 23 | 0 to 24 | −2 to 50 | 0 to 25 |
  | 15° | 0 to 51 | 0 to 52 | −1273 to 161 | refused |
  | 20° | 0 to 92 | refused | −691 to 82 | refused |
  | 30° | −199 to 54 | refused | −1487 to 50 | refused |

  At 20° the compact die was built before without cutting into the tooth, and is
  refused now.
- Where the wall drafts less at the margin than atan(gap / cut distance), about
  13 to 16 degrees, the skirt leans out over the insertion axis. On a compact
  die with an 11.5 degree wall it leans by 15 µm, less than the marginal gap.
