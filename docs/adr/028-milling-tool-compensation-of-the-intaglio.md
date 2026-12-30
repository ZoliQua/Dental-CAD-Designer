# ADR-028 — Milling tool compensation of the crown intaglio

**Status:** Accepted (2026-12-30; implemented by Phase 15 — measured outcomes
at the end and in docs/demos/phase-15.md). **Not proven on a machine**:
acceptance 10 is open. ADR-029 replaces the rule that `notMilled` geometry stays
byte-identical, for new computations. Plan:
[phase-15](../plans/phase-15-milling-tool-compensation.md)
**Date:** 2026-12
**Relates:** ADR-017 (server re-validation), ADR-022 (provenance), ADR-023
(closed prep die), ADR-027 (crown height covers the intaglio).

## Intent

The program is used by its author and by dental labs. A crown must seat after
it is **milled**, not only on screen. Today the intaglio follows every sharp
edge of the preparation. A round tool cannot cut a sharp inner corner, so
material stays there and the crown does not seat. Nothing in the program
detects this.

**Goals**

1. The designed intaglio can be cut by the chosen tool.
2. Extra space appears only where the tool needs it.
3. The user sees where and how much, and what it costs in wall thickness.
4. Presintered materials use the tool size that applies after sintering.

**Non-goals:** toolpaths, tool holder and tool length checks, multi-tool
strategies, bur wear, bridge abutments, inlays and onlays. A bridge or an
inlay states "tool access not checked" in its report.

**Anti-goals:** a looser fit where no tool limit exists; a changed margin; a
silent default tool; a thin wall that is not reported.

## Context

- `buildInnerSurface` (`kernel/src/offset/innerSurfaceSolid.ts`) samples the
  cement-gap field on a dense grid in the insertion-axis frame. It
  draft-closes the cavity with a running minimum, extracts it with marching
  cubes, and stitches a skirt to the margin.
- The cavity is a level set on a grid, so the compensation is a morphological
  step on that same grid.
- The material profiles hold no tool or enlargement data.
- Zirconia is milled enlarged and shrinks when sintered. In the finished
  crown the tool therefore acts as if it were smaller. Yazigi et al. (2023,
  doi:10.3290/j.ijcd.b3836703) report that applying one preset compensation
  to all ceramics thins zirconia crowns from the inside. Only the abstract
  was read.

## Approaches

| | What it does | Trade-off |
|---|---|---|
| A. Detect only | Marks where the tool cannot reach | Quick. The crown still does not seat |
| **B. Local compensation (chosen)** | Widens the cavity only where the tool needs it, then measures | More work. Keeps the fit elsewhere |
| C. Larger cement gap | Widens the whole cavity | Simple. Loosens the fit everywhere |

The user chose B on 2026-12-27.

## Decision

### 1. The effective tool radius

`r = (toolDiameterMm + allowanceMm) / 2 / enlargementFactor`

- `toolDiameterMm` is the **smallest** tool that finishes the intaglio.
- `allowanceMm` is added to the diameter, for wear and run-out.
- `enlargementFactor` is the **linear** scale at which the blank is milled:
  1 for material milled at final size. For zirconia it is read from the blank
  label and confirmed per case. The abstract cited above says "volumetric
  shrinkage factor"; a length scales by the linear factor. Check the full
  paper before release.

The first version models a ball-end tool. A flat or bull-nose tool leaves a
different corner and is rejected, not approximated.

The milling profile also states how the tool approaches (`approach`):

- `tilting` (5-axis): the tool can lean away from the wall, so the relief stays
  a local groove at the edge. Only the ball is checked. Shank clearance is left
  to the CAM and the report says so.
- `axisParallel` (3-axis, and 4-axis until proven otherwise): the shank follows
  the ball down the wall, so the relief continues below the edge (section 2).

### 2. The construction

Let C be the draft-closed cavity and B a ball of radius r.

1. The **reachable centres** P are the points of C at least r from its
   boundary. The cavity counts as open downwards at the crop plane, where the
   tool enters.
2. The **residual** R is the part of C that no ball centred in P covers.
3. For each q in R, take its nearest centre p in P and move the ball towards q
   until it just covers it: `c = q + r · (p − q) / |p − q|`.
4. The compensated cavity C′ is C united with all these balls. For
   `axisParallel` it is then draft-closed again by the existing running
   minimum. For `tilting` it is not: C′ contains the draft-closed C, so the
   crown still seats past the groove.

Properties, before discretization:

- **It still seats.** C′ contains C. On the grid the new field is the minimum
  of the old field and the balls' field, so this holds at every sample.
- **It is millable by the ball.** C′ is a union of balls of radius r. For
  `axisParallel`, the second draft close adds the shank's path.
- **The balls are bounded.** The ball at p lies inside C, so moving it by
  `s = |p − q| − r` cuts at most s beyond C. Where R is empty, nothing
  changes.
- **`axisParallel` is not local along the wall.** The sideways overcut is
  carried down until the wall's taper absorbs it. For 0.103 mm that is about
  1.0 mm at 6° per side and 2.0 mm at 3°, and the full height on a parallel
  wall. This costs retention. The panel shows it and the journal records it.

Expected overcut beyond each face, for a sharp die corner. The cement gap g
already rounds the cavity's corner to radius g, so the overcut depends on
r − g (g = 0.05 mm):

| Corner | Overcut | Tool 1.0 mm, factor 1.25 (r = 0.40) | 1.2 mm, no factor (r = 0.60) |
|---|---|---|---|
| 90° edge | 0.293 (r − g) | 0.103 mm | 0.161 mm |
| three faces at 90° | 0.423 (r − g) | 0.148 mm | 0.232 mm |

**Limit.** The three-face corner needs `s = 0.732 (r − g)`, which is below r. If
a residual needs `s > r`, or has no reachable centre, the preparation is
narrower than the tool there (a thin incisal edge, for example). The stage then
refuses with a typed error that names the tool and marks the place. It never
substitutes a smaller tool.

### 3. The margin is protected

The skirt and the margin loop do not change. The compensation makes no change
within the profile's `marginExclusionMm` of the margin, or at the patch's
boundary ring, because that ring is the skirt's upper edge.

If a relief would reach that zone, it is clipped there and the stage reports
`marginReliefClipped`. The `toolAccess` gate then **fails**: the clipped cavity
may hold a ledge the tool cannot pass. The user can round the preparation's
edge, choose a smaller tool, or acknowledge the failure.

### 4. A new gate: `toolAccess`

- **Measures** the largest depth of material the tool would leave on the
  finished intaglio, in mm.
- **Independent of the construction:** it works from the intaglio mesh and r,
  not from the stage's grid.
- **Scope:** the intaglio outside the protected zone, which is all that lies
  within `marginExclusionMm` of the margin loop. Only the zone is excluded, and
  the report says so. The part of the skirt outside it is measured. (Changed in
  the review of 2026-12-27. The skirt used to be excluded as a whole. The
  intaglio patch is cut at one height above the highest point of the margin, so
  on a wavy margin the skirt is as tall as the margin's drop and could hide a
  real miss.)
- **The way in:** the ball must be shown to reach every position from the
  opening, or the gate fails. The zone is an obstacle on that way. A neck that
  is narrower than the tool by less than 1 µm in radius passes, because the way
  is checked with a ball 1 µm smaller. For `axisParallel` the shank's path is
  checked too.
- **Pass:** no clipped relief, and at most 0.025 mm, half of the 0.05 mm cement gap. This is a QC
  tolerance, set on engineering judgement. The gate's own error bound is added
  to the measured value.
- **Work limit:** where the cavity is about as narrow as the tool, the search
  for positions and ways in has no useful time bound, and the server measures
  meshes it was sent. The gate therefore stops after 10 million steps (one
  closest-point query, ray or piece of a sweep). Steps are counted, not time, so
  client and server stop at the same place and their reports stay equal. A
  measurement that stopped **fails** the gate with its own message. Measured at
  r = 0.4 mm: real teeth take at most 0.7 million steps, dies at most 1.4,
  chambers behind a neck of about the tool's width at most 3.1.
- **Soft gate:** it can be acknowledged and is then journaled.
- **Server:** recomputed from the intaglio mesh already sent with the export.
  Tool and factor are checked against the case journal and the profile
  registry, and the factor must lie in the material profile's allowed range.
- **Limit of that check:** the journal is written by the client, so this proves
  consistency, not that the factor matches the blank. The design review also
  found no server check that ties the submitted intaglio to the exported
  crown. That would affect `marginFit` and `minWallThickness` today, so it is
  verified and handled as its own task before this gate relies on it.

No existing threshold changes. `minWallThickness` already measures the final
intaglio, so it sees the thinning. *Amended 2026-12-30 (kernel 0.48.0): the
outer side of that measurement was the surface from before the sculpting, so a
crown ground thin with a stroke passed. The gate now reads the outer surface off
the delivered crown, and the server does the same with the exported file.* The ADR-027 floor also uses the compensated
intaglio, because the intaglio is built first.

### 5. Data

- New versioned, checksummed **milling profiles** in `clinical-profiles`: id,
  version, label, `toolDiameterMm`, `tipShape: 'ball'`, `allowanceMm`,
  `approach`.
- Material profiles gain `milledPresintered: boolean`. If true, the case must
  carry a confirmed `enlargementFactor`, within a range the profile states.
  This bumps the profile versions.
- A restoration gains `manufacturing`: either `{ method: 'notMilled' }` or
  `{ method: 'milled', millingProfile, enlargementFactor }`.
- Tool, factor, r, the largest overcut and the added volume are journaled
  with the `innerSurface` operation.

**Existing cases and "not milled"** skip the step, and their geometry stays
byte-identical. Their report says "tool access not checked". A new crown asks
for the choice before the intaglio stage. There is no preselected tool.

The server refuses an export whose crown has no choice but is not such an
existing case: its `restoration-create` operation carries kernel 0.46.0 (the
first with this step) or later, or the journal holds a choice. A crown without a
create operation is accepted. The journal is written by the client, so this
finds a choice that was left out, not a forged journal.

### 6. What the user sees

    Belső felület
      Gyártás:   (•) Marás   ( ) Nem marás
      Maró:      [ Saját gép – 1,0 mm gömbvégű  v ]
      Nagyítás:  [ 1,250 ]   (a tömb címkéjéről)
      Számított maróméret kész állapotban: 0,80 mm
      ------------------------------------------
      Legnagyobb többletrés:  0,10 mm   [Mutasd]
      Marófej hozzáférés:     megfelelt

"Mutasd" shows the extra gap as a heatmap on the intaglio, with the existing
colormap tool. All strings are added in EN, HU, DE and ES.

## Accuracy and determinism

- The step runs on the stage's grid at its journaled pitch. The builder
  derives and documents the bound for the balls' surface, including the grid
  sampling of P and R. It is reported beside the offset bound.
- Ties for the nearest centre go to the lowest grid index.
- Memory is the main risk: the dense grid is already large. The step may work
  on sub-blocks around R, if the result is identical to the full grid.

## Acceptance

1. A die with a 90° edge and one with a three-face corner match the table
   above, within the documented bound. The `axisParallel` run-down length on a
   tapered die matches overcut / tan(taper). These dies have a chamfer wide
   enough to keep the relief clear of the protected zone; a shoulderless die
   covers the clipped case and must fail the gate.
2. A die whose edges are all rounded to at least r is byte-identical with and
   without compensation.
3. The compensated cavity contains the original at every grid sample.
4. `toolAccess` fails on an uncompensated sharp die and passes on the
   compensated one.
5. The margin loop is identical, and `marginFit` and `seating` still pass.
6. A sharp die under a thin crown fails `minWallThickness`. It is not hidden.
7. All existing golden files are unchanged for `notMilled` and older cases.
8. The server refuses an export with a tampered tool or factor.
9. The step at most doubles the time of the intaglio stage at 20 µm pitch on
   the real-scan lane. If it does not, the measured time is documented.
10. **Before labs use it:** the author mills test crowns on a real machine and
    checks seating. Software tests cannot prove this.

### Measured outcomes (kernel 0.47.0, 0.02 mm pitch, 1.0 mm ball at 1.25)

- **Sharp synthetic die, 1.5 mm margin drop:** the largest overcut is 0.137 mm for
  both approaches. `toolAccess` passes with 11.3 µm (`tilting`) and 11.1 µm
  (`axisParallel`). `marginFit`, `seating` and `minWallThickness` pass.
- **Real tooth 11, unprepared:** the overcut is 0.063 mm. `toolAccess` **fails**
  with 53.4 µm for both approaches, and the relief is clipped at the margin.
- **Acceptance 9, met:** on tooth 11 the stage takes 192 s without a tool and 250
  and 249 s with one, in Node.
- **Acceptance 7** held for kernel 0.46.0. ADR-029 then changed every new intaglio.
- **Acceptance 10 is open.** It needs the author's machine.

## Needed from the author

- The machine (5-axis or not), and the diameter and tip shape of the smallest
  intaglio tool.
- Whether the CAM software adds its own tool compensation. If it does, only
  one of the two may be active.

These fill the first milling profile. They do not block the kernel work.

## Left to the builder

The distance-transform algorithm, sub-block size, the gate's sampling scheme,
module names, and the split into tasks.

## Sources

Behaviour ideas come from exocad's user-visible settings and search excerpts
of its public wiki. No exocad code, file or asset is used here.
