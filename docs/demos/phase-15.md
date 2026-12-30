# Phase 15 — Milling tool compensation; the intaglio on a wavy margin (M15 "Millable"): demo script + acceptance evidence

Phase 15 ([ADR-028](../adr/028-milling-tool-compensation-of-the-intaglio.md),
[ADR-029](../adr/029-the-intaglio-follows-a-wavy-margin.md),
[plan](../plans/phase-15-milling-tool-compensation.md)) makes the inner
surface of a crown something a round tool can cut, and measures whether it is.

- **The user says how the crown is made** (kernel 0.46.0). For a milled crown
  the inner surface is widened only where the chosen ball-end tool cannot
  reach. The panel shows the largest extra gap and a heatmap of it.
- **The inner surface follows a wavy margin** (kernel 0.47.0). It used to be cut
  at one height and joined to the margin with a straight skirt, up to
  0.45 mm away from the tooth, or up to 0.25 mm inside it. This changes every new crown and bridge.
- **Two new gates.** `toolAccess` measures the material the tool would leave.
  `cementGap` measures how far the inner surface lies from the intended gap.
- **QC refuses an inner surface that is not the crown's own.**

## Scope, stated plainly

- **Not proven on a machine.** No crown from this program has been milled and
  tried in for this phase. The author mills test crowns and checks their seating
  before any lab uses it.
- **No real prepared tooth was available.** The real measurements are on the
  unprepared teeth 11, 12 and 21 of one arch (`arch-case-01`). Preparations are
  covered by synthetic dies only.
- **Only one of the CAM software and this program may compensate for the tool.**
  With both active the inner surface is widened twice.
- **The zirconia enlargement range 1.10–1.40 is a placeholder** without a cited
  source. Check it against the labels of the blanks in use.
- The two milling tools in the list are generic 1.0 mm balls, not the author's own.

## The acceptance criteria

ADR-028:

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Overcut and run-down match the closed form | **Met** | `toolRelief.test.ts`: "overcut against the closed form", "carries the relief down a 6° wall until the taper absorbs it". `innerSurfaceSolid.milling.test.ts`: "sharp die with a chamfer", "shoulderless die" (clipped). `toolAccess.test.ts`: "a clipped relief fails even where nothing is left" |
| 2 | A die rounder than the tool is unchanged | **Met** | `innerSurfaceSolid.milling.test.ts`: "rounded die", byte-identical for both approaches |
| 3 | The compensated cavity contains the original | **Met** | `toolRelief.test.ts`: "never shrinks the cavity, and is byte-identical on repeat", random boxes, tapers and radii |
| 4 | `toolAccess` fails before and passes after compensation | **Met** | `toolAccess.test.ts` at 0.02 mm: "not compensated: fails for both approaches", "compensated for …: passes". The sharp die below passes with 11.3 and 11.1 µm |
| 5 | Margin loop identical; `marginFit` and `seating` pass | **Met** | `innerSurfaceSolid.milling.test.ts`: "margin untouched, never inside the die". The gates: the sharp die below, 0.00 µm and 0 mm³ (one measured run, no test) |
| 6 | A sharp die under a thin crown fails the wall gate | **Met** | `toolAccess.test.ts`: "under a thin occlusal wall the relief fails minWallThickness, which passed before" |
| 7 | Goldens unchanged for `notMilled` and older cases | **Met for 0.46.0, then replaced** | ADR-029 changes every new inner surface, by the user's decision. Saved cases keep theirs |
| 8 | The server refuses a changed tool or factor | **Met** | `export-milling.test.ts`: "is refused with … in the context", "is refused when the intaglio was journaled with …", "is refused when the journal does not hold the choice" |
| 9 | At most twice the time at 20 µm on the real scan | **Met** | tooth 11: 192 s without a tool, 250 and 249 s with one |
| 10 | Test crowns milled and seated | **Open** | needs the author's machine |

ADR-029:

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Clean surface, skirt gap 0–25 µm on the dies | **Met** | `innerSurfaceSolid.follow.test.ts`, nine dies, at 0.05 mm in `npm test` and at 0.02 mm in its opt-in run |
| 2 | `seating` passes on the synthetic dies | **Met** | golden lanes; the sharp die below |
| 3 | `cementGap` passes on them, fails on the old surface | **Met** | `cementGapDeviation.test.ts` |
| 4 | `toolAccess` passes on the sharp die with a 1.5 mm drop | **Met** | below, both approaches |
| 5 | No slower than before on tooth 11 | **Met** | Task 10 measured old and new alternating: 343 → 209 s without a tool |

## A sharp preparation, 1.5 mm margin drop, 0.02 mm pitch

The synthetic die has upright edges without any rounding and a 0.6 mm chamfer.
Tool: 1.0 mm ball, factor 1.25, so a radius of 0.40 mm in the finished crown. No
neighbours are captured, so `contact` fails closed in every run. All other gates pass.

| | no tool | `tilting` | `axisParallel` |
|---|---|---|---|
| Largest extra gap | – | 0.137 mm | 0.137 mm |
| Added volume | – | 1.83 mm³ | 2.14 mm³ |
| Height of the widened band, median | – | 0.62 mm | 1.57 mm |
| `toolAccess` (limit 25 µm) | – | 11.3 µm, passes | 11.1 µm, passes |
| `cementGap` | −4.0 to +5.1 µm | −1.6 to +136.7 µm | −1.6 to +136.7 µm |
| Thinnest wall | 0.614 mm | 0.614 mm | 0.614 mm |
| **Node:** inner surface / QC | 46 / 24 s | 82 / 36 s | 83 / 34 s |
| **Browser, GPU:** inner surface / QC | – | – | **85 / 35 s** |
| Browser, software drawing: inner surface / QC | – | 114 / 76 s | 116 / 75 s |

The widened band is the height over which the extra gap is above 5 µm, taken per
3° around the tooth. The difference between the two approaches is the run-down.
Every time is from one run. The load average (1 min) at the start was 11.1, 3.2 and 2.2 in
Node, 7.5 in the browser with a GPU, and 3.7 and 10.7 with software drawing.

## Real tooth 11 with the 1.0 mm tool at 1.25

0.02 mm pitch, whole crown with the fitted library incisor and captured
neighbours, through the client's own controller in Node.

| | no tool | `tilting` | `axisParallel` |
|---|---|---|---|
| Largest extra gap | – | 0.063 mm | 0.063 mm |
| Added volume | – | 0.0638 mm³ | 0.0645 mm³ |
| Vertices widened by more than 5 µm | – | 3.5 % | 3.5 % |
| Run-down beyond `tilting` | – | – | at most 0.30 mm high and 17 µm wide, at one spot |
| Relief clipped at the margin | – | yes | yes |
| Thinnest wall (limit 0.5 mm) | 0.293 mm | 0.293 mm | 0.293 mm |
| Inner surface | 192 s | 250 s | 249 s |
| QC | 89 s | 103 s | 103 s |
| Peak memory of the process | 1.95 GiB | 2.38 GiB | 2.53 GiB |

| Gate | no tool | `tilting` | `axisParallel` |
|---|---|---|---|
| `watertight`, `manifold`, `selfIntersection` | pass | pass | pass |
| `marginFit` | pass, 0.00 µm | pass, 0.00 µm | pass, 0.00 µm |
| `cementGap` | pass, −2.2 to +3.9 µm | pass, −2.1 to +62.1 µm | pass, −2.1 to +62.1 µm |
| `contact` | pass | pass | pass |
| `minWallThickness` | **fail** | **fail** | **fail** |
| `seating` | **fail**, 0.367 mm³ | **fail**, 0.367 mm³ | **fail**, 0.367 mm³ |
| `toolAccess` | not checked | **fail**, 53.4 µm | **fail**, 53.4 µm, and a ledge blocks the shank |

Every time is from one run. The load average (1 min) at the start was 10.1, 2.6 and 3.5.

**Why they fail.**

- `minWallThickness` and `seating` fail with and without a tool, by the same
  amount: the tooth is **unprepared**, so there is no room for a crown.
- `toolAccess` fails at one place, 0.2 mm from the margin, where the ball does not
  fit into the surface. Without a relief it would leave 60.6 µm there. The
  relief may not touch the protected zone within 0.2 mm of the margin, so it is cut off
  and only 8.6 µm of that is gained. The cut-off relief also leaves the ledge that blocks
  the shank of an axis-parallel tool.

## In the browser

Chromium 149 on an Apple M2 Max with 32 GB, development build, machine on mains power.

| 0.02 mm, `axisParallel` | sharp die | tooth 11 |
|---|---|---|
| Inner surface, GPU drawing | 85 s | **257 s**; **771 s** if the neighbours were captured first |
| QC with `cementGap`, GPU drawing | 35 s | 157 s (neighbours captured first) |
| Peak memory of the page's process | 1.6 GB | 2.2 GB |
| Inner surface / QC, software drawing | 116 / 75 s | 864 / 187 s (neighbours captured first) |

Every time is from one run. The load average (1 min) at the start was 7.5 for the sharp die and
5.3 for tooth 11 with a GPU (1.6 for the 257 s run), and 10.7 and 8.2 with software drawing.
`tilting` was not timed in the browser on tooth 11: that run was stopped.

**The crown of tooth 11 in the browser is not the one in the table above.** The inner surface has the same extra
gap and volume as in Node, but it sits in another, higher crown, because the neighbours picked there
give a cut-off peak. `contact` fails there (0.120 mm). `minWallThickness` fails too: 0.627 mm measured,
too little once the sampling margin is taken off. `seating` fails with 0.739 mm³.

- With a GPU the page stays usable. On tooth 11 a frame takes 8 ms and a click 17 to 32 ms during the build and QC.
- The panel shows a percentage from the first seconds to the end, for the inner
  surface and for QC.
- **It stops once per stage for 0.8 to 2.3 s**, longer than the project's own limit of
  50 ms. The cause was not examined.
- In QC of tooth 11 the percentage is slow at the end: 87 % after 46 s, 94 % after 155 s.
- **Capturing the neighbours first makes the build of tooth 11 three times slower**:
  771 instead of 257 s, with the same result bit for bit. In Node it is 390 instead of
  249 s. The cause is open. Until it is known, build the inner surface before you
  capture the neighbours. This advice rests on one run per case.
- Without a GPU the page is hard to use: a frame of the finished crown takes 0.6 to
  0.9 s, and a click up to 13 s.

## Known limits

1. **Refused preparations.** A preparation that bulges out past its margin, some
   sharp margin corners, and bridge abutments tilted far from the shared axis are
   refused with the place (`MarginCutError`). A full-size abutment is refused from
   15° on, a compact one from 20° on, which 0.46.0 still built.
2. **Coarse pitch.** `cementGap` can fail on sharp dies at a coarse pitch, and
   the verdict is right: the surface's own error bound is 54 µm at 0.08 mm. The sharp
   die above failed `cementGap` (−27.4 µm) and `toolAccess` (27.0 µm) at 0.07 mm. A
   pitch that needs more clearance than the die certifies is refused sooner than before
   (at 0.02 mm the need is 0.21 mm, at 0.15 mm 1.25 mm).
3. **Teeth miss the 25 µm limit with the 1.0 mm tool.** Tooth 11 reads 53.4 µm here.
   Task 10 read 46.8 / 27.7 / 45.2 µm on teeth 11 / 12 / 21 at 0.05 mm, all clipped at the margin.
4. **Onlays keep the old skirt fault**: 7 to 9 % of their skirt samples lie
   inside the tooth, up to 0.27 mm deep. Not changed in this phase.
5. **Bridges have no `cementGap` gate**, no tool compensation and no `toolAccess`
   gate. They get the corrected surface, and the report says "tool access not checked".
6. **Within 0.2 mm of the margin** neither new gate measures anything.
7. `cementGap` samples the surface. It proves nothing between the samples.
8. **`contact` does not see sculpting or the auto-thicken.** It keeps the residuals the morph
   measured. The server cannot recompute them, because it does not get the captured
   neighbours. Check the contacts by eye after a stroke near them. (`minWallThickness` had a similar
   fault. Since kernel 0.48.0 it measures the finished crown.)
9. The ball is the only tool shape. For `tilting`, shank clearance is left to the CAM.
10. The journal is written by the client. The server proves that tool, factor and
    geometry agree, not that the factor matches the blank.
11. **The build slows down after neighbour captures** (see "In the browser").
12. In bridges and cavities every acknowledgement still runs the whole QC again.
    For crowns it no longer does.

## Full local acceptance chain

| Command | Result |
|---|---|
| `npm run lint` | 0 errors (2 pre-existing warnings), exit 0 |
| `npm run typecheck` / `npm run build` | clean, exit 0 / exit 0 |
| `npm test` | 396 files / 4565 passed, 42 skipped, exit 0 |
| `npm run test:real-scan` | 9 files / 37 passed, exit 0 |
| `RUN_INNER_SURFACE_ACCEPTANCE=1` kernel lane `innerSurfaceSolid.follow` (0.02 mm) | 36 passed, exit 0 |
| `DQCAD_E2E_PORT=5187 npm run test:e2e` | 72 passed, 1 skipped (`perf.spec.ts`, env-gated as before), exit 0 (14.6 min) |

The last two rows are from kernel 0.47.0, before the final review's fixes. On 0.48.0 the e2e specs of phases 4, 5,
6, 7, 9, 10 and 15 were run again: 47 passed, exit 0.

## Needed from the author

- The machine and whether it is 5-axis; diameter and tip shape of the smallest tool
  for the inner surface.
- Whether the CAM software adds its own tool compensation.
- The enlargement factors on the labels of the blanks in use.
- Test crowns, milled and tried in.

## Demo script — a milled crown

1. Open a case with a prepared tooth, put a crown on it and confirm the margin and the
   axis. Prepare the die.
2. In **Inner surface** nothing is chosen, and the build is blocked. Choose
   **Milled**, then a tool, then type the enlargement factor from the blank's label.
   The panel shows the tool's size in the finished crown: 0.80 mm for 1.0 mm at 1.25.
3. Leave the pitch at 20 µm and build. At a coarse pitch the panel says that the
   tool access check may fail.
4. The panel shows the largest extra gap. Turn on its heatmap to see where it is.
5. Go on through anatomy, morph and shell, and run QC. `cementGap` and
   `toolAccess` are in the table. A failed one names its place and what to do.
6. Choose another tool: the inner surface and everything after it are gone and
   must be built again.
