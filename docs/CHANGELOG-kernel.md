# Kernel Changelog

## Policy

`packages/kernel/src/index.ts`'s `KERNEL_VERSION` and every golden-fixture
file under `test-fixtures/{intake,curvature,offset,golden}/` together form
one reproducibility contract (PLAN.md §6: "Deterministic, versioned
operations... Journal reproducibility"; CLAUDE.md: "Golden hashes change
ONLY with a deliberate kernel version bump + changelog entry explaining the
numerical difference. A 'small numeric diff' in golden files is a red
flag — investigate, don't regenerate").

**The rule:**

1. A golden fixture's committed hash may change **only** in the same commit
   that bumps `KERNEL_VERSION`.
2. That commit **must** add an entry below explaining, in terms a reviewer
   can independently judge, _why_ the kernel's numerical output changed
   (a bug fix, a new/adjusted algorithm, a precision improvement, ...) —
   not just "regenerated goldens".
3. This policy is machine-enforced by TWO layers, not one — each catches a
   failure mode the other cannot:
   - **Test layer** — `test/golden/kernel-ops.test.ts` (backed by
     `test/golden/goldenEnforcement.ts`'s pure rule + its own
     synthetic-input unit tests) fails the build automatically if a golden
     hash differs from the committed file while `KERNEL_VERSION` is
     unchanged. This catches "kernel behavior changed, developer forgot to
     regenerate the golden file". It does **not** catch a golden file that
     WAS regenerated and committed — a regenerated file always matches
     itself, regardless of whether `KERNEL_VERSION` was bumped or this
     changelog was updated.
   - **CI base-ref gate** — `scripts/check-golden-version-gate.ts`, run as
     its own step in `.github/workflows/ci.yml` (`fetch-depth: 0`, diffs the
     push/PR against a base ref — see that script's module doc for the
     exact push-vs-pull_request ref logic). This is the layer that closes
     the test layer's gap: it fails the build if ANY golden-pinned file
     changed in the diffed range without **both** a `KERNEL_VERSION` bump
     **and** a new changelog entry mentioning the new version — i.e. it
     catches "golden file regenerated (and self-consistent) but the bump +
     changelog discipline was skipped". It applies uniformly to
     `test-fixtures/golden/kernel-ops.json` AND, per the same enumeration in
     that script (`GOLDEN_PATH_PATTERNS`), `test-fixtures/intake/*.golden.json`,
     `test-fixtures/curvature/*.golden.json`, and
     `test-fixtures/offset/*.golden.json` (Tasks 4/3/7's earlier goldens,
     predating the kernel-ops suite) — the same discipline these older
     goldens previously followed "by convention" only is now the same
     automated gate.
   - **What neither layer catches:** a force-push / history rewrite that
     replaces the base ref the CI gate diffs against, or a reviewer
     approving a PR without reading the diff. Both mechanisms above assume
     normal, non-rewritten git history and a range that actually reflects
     what changed — a rewritten history can make the diffed range itself
     dishonest. That residual case stays code-review territory; no
     automated mechanism here can make a rewritten history retroactively
     honest.
4. To regenerate `test-fixtures/golden/kernel-ops.json` after a legitimate,
   changelogged kernel change: `npx tsx scripts/generate-kernel-goldens.ts`
   (it double-runs every op and refuses to write a non-reproducible result —
   see that script's module doc), review the diff, then commit the refreshed
   file together with the `KERNEL_VERSION` bump and this changelog entry.

## Unversioned — the exported files carry the new name (2026-12-30)

**No version bump: no number the kernel computes changed. The app is now called
DenCAD, and that name is in the header of the exported files. Eleven pins of
exported bytes and traceability documents moved.**

- **The change.** The STL header `DQ-Dental-CAD …` is now `DenCAD …`, and so is the
  PLY comment. The rest of both texts is unchanged. The bytes after them are too.
- **The pins.** Six in `export-serialization.test.ts`, three in the `io` export
  tests, one in the traceability package and one in the server. Each of those tests
  still exports or builds with the old text as well and must get the old hash back.
- **Why no bump.** The version names the kernel's numerical output. This is the
  documented change of the export format that those pins allow for. A bump
  would also make the server refuse the QC reports of cases saved on 0.48.0 for no
  reason.
- **What it means for a replay.** The STL header text is journaled, so an old STL
  export replays to its old bytes. The PLY comment is not journaled: a PLY
  exported before the rename has the same geometry but another file hash if it is
  written again.
- **Old files.** Archives, saved cases and traceability documents from before the
  rename still open and validate (`rename-compat.test.ts`). An STL without a journaled
  header text is accepted with the old default header too.

## [0.48.0] — Phase 15 final review: the wall gate measures the delivered crown

**No geometry changes. Every geometry pin is BYTE-IDENTICAL. One report moved in value:
the standin crown's `crown-standin-qc`. The cavity and bridge `*-qc` pins, the pin
files and the server traceability golden advance by their version string only
(verified: the new code gives the old hashes at version `0.47.0`).**

- **The defect.** The crown gate `minWallThickness` measured from the intaglio to the
  outer surface the shell was built from. Freeform sculpting changes the crown
  afterwards. A crown ground down to 0.05 mm passed in the client, and the server
  released the export.
- **New `extractCrownOuterSurface(crown, intaglio, seam)`**: the crown's triangles that
  are not intaglio, with or without the margin-band seam, found by exact Float32 vertex
  matching. The same bytes come out of the Float64 crown and of a re-imported STL or PLY. Error
  bound: one Float32 rounding, below 0.008 µm within 256 mm.
- **`runCrownQc` no longer takes an `outerSurfaceMesh`**; it reads the surface off
  `crownSolid`. An export request that still sends one is refused.
- **The seam.** Its new input `cervicalRingTrim` says that the outer surface was cut
  along a fitted cervical ring. Only then is the seam left out, as before. Otherwise it
  counts, so a crown from the built-in template keeps failing the gate at its collar.
  The server accepts the claim only if the crown's latest `crown-shell` op makes it
  (`export-cervical-trim-mismatch`).
- **Values.** Unsculpted crowns whose shell was cut along a fitted ring keep their value.
  An unsculpted crown from the built-in template can read slightly more: its
  outer surface used to be the closed template, whose underside lies a little closer
  than the crown's own (0.1221 → 0.1262 mm on the test frustum, 0.195 → 0.203 mm on the
  open-arch crown; both still fail). The standin crown is
  sculpted: 0.99913 → 1.00038 mm, same verdict.

## [0.47.0] — Phase 15 Task 10: the intaglio follows a wavy margin

**A deliberate change of every crown and bridge intaglio (ADR-029), approved by
the user on 2026-12-28. Pins moved: `innerSurface` and what contains it (shell,
sculpted crown, final mesh, exported bytes) in the P4 standin crown, the four
open-arch lanes and the bridge built from the case; `constructShell` in
`kernel-ops.json`; the server traceability golden. Inlay, onlay, anatomy
placement, morph, prep die, margin, intake and synthetic-bridge geometry is
BYTE-IDENTICAL, verified at `0.46.0` with the new code; the cavity and
synthetic-bridge `*-qc` pins advance by their version string only. No gate
verdict changed in any golden.**

- **The defect.** `buildInnerSurface` cut the offset surface at one plane above
  the highest margin point and joined it to the margin with a straight skirt.
  On a wavy margin that skirt was as tall as the margin's drop, and there the
  crown did not follow the die.
- **The change.**
  - The field runs to four pitches below the lowest margin point. A column stops
    once it is too deep inside the cavity to matter (`offset/cavityField.ts`).
  - The surface is clipped at `hypot(max(s, 0), max(t, 0)) = c`, with `s` the
    distance inside the margin outline, `t` the height above the nearest margin
    point, and `c` the larger of 0.07 mm and 1.4 pitches (`offset/marginCut.ts`).
  - The skirt is a strip of about that height. It runs along the margin and stays
    off the die. Its points keep their order along the margin where the die has a
    valley; on tooth 11 at 0.02 mm it crossed itself there (4 pairs, now 0).
  - The tool relief (ADR-028) reads the real wall down to the cut. It protects
    the cut and the skirt as well as `marginExclusionMm`. Near the margin of a
    sharp upright edge the relief is slightly larger than before: 0.247 instead of
    0.232 mm for r = 0.6 mm, because the ball also comes from below the margin.
- **Measured, skirt to die** (intended gap 20–50 µm; negative = inside the die),
  minimum / median / maximum in µm at a 0.05 mm pitch:

  | `arch-case-01` | 0.46.0 | 0.47.0 | Self-intersections |
  |---|---|---|---|
  | tooth 11 | −238 / 79 / 446 | 0 / 13 / 26 | 0 → 0 |
  | tooth 12 | −251 / 39 / 194 | 0 / 13 / 65 | 0 → 0 |
  | tooth 21 | −99 / 73 / 344 | 0 / 13 / 46 | 39 → 0 |

  The margins of the golden crowns and bridges are planar: 0 to 20 µm before and
  after. There the new surface differs only within 0.2 mm of the margin.
- **The pontic and the connectors** of the bridge built from the case move with
  the abutments, because both are placed from the abutments' vertices. The
  pontic's outer surface moves by 0.1 µm at most. The connectors move by up to
  53 µm and keep their 11.31 mm² cross-section.
- **New refusal.** `MarginCutError`, with a reason and the place in the mesh's
  own frame: a margin that runs backwards, a surface that falls apart at the
  margin, or a preparation that bulges out past the margin (`notAtTheCut`).
  Before, such a bulge cut into the die without a word. A bridge abutment tilted
  far beyond its own taper is refused for the same reason (ADR-029, Known limits).
- `prepDieInnerSurfaceNeeds` asks for the larger gap plus eight pitches of
  clearance (was four), because the field now reads below the margin. A coarse
  pitch is therefore refused sooner on a shallow die (`PrepDieCoverageError`). At
  150 µm the need is 1.25 mm (was 0.65); the synthetic die of e2e phase 4 certifies
  1.00 mm and tooth 11 0.73 mm. At 60 µm it is 0.53 mm (was 0.29); tooth 12
  certifies 0.51 mm. At the default 20 µm it is 0.21 mm.
- **`errorBoundMm`** keeps its meaning and value. The skirt lies between the
  margin and the cut, not on the offset surface.
- **New measurement `measureCementGapDeviation`** (Task 11): how far a finished
  intaglio lies from the draft-closed gap surface, computed without the
  construction. It feeds the new crown gate `cementGap`. No geometry changes; the
  report of every crown gains a gate, so hashes that contain one move. It also
  holds for a marginal gap wider than the cement gap.
- **The crown-height floor counts only reachable points** (Task 10b, ADR-027
  Decision 2, amended). The new intaglio has vertices a hair inside the
  template's outline. There the floor `(h + t) / H₁` has no limit: it was a
  scale of 314.8 on real tooth 11 at a 0.06 mm pitch and 7.4 (an 81 mm crown)
  at 0.05 mm. A point now counts only if the template's footprint holds the
  disc of radius t, the occlusal minimum wall, around it. No height gives the
  others t. Tooth 11 is at 0.817 and tooth 12 at 1.071 at 0.06, 0.05 and
  0.02 mm. No pin moved: the golden lanes' floors are bit-identical, and real
  tooth 11 is back at its 4.397774 mm shortfall.
- **New `measureIntaglioCoverage`**: the intaglio vertices a fitted template
  does not cover along the insertion axis. The `fitCervicalRing` job returns it
  when given the intaglio, and the client refuses a library template that
  leaves any uncovered (`intaglioNotCovered`).

## [0.46.0] — Phase 15 Task 3: the intaglio is compensated for the milling tool

**A deliberate, opt-in intaglio change (ADR-028, sections 1–3). No geometry
pin moved: every lane is BYTE-IDENTICAL, verified at `0.45.0` with the new
code (golden suite and server traceability). The crown, cavity and
synthetic-bridge `*-qc` pins, `kernel-ops.json`, the open-arch and bridge-case
files and the server traceability golden advance by their version string only.**

- **The defect.** The intaglio followed every sharp edge of the preparation. A
  ball-end tool cannot cut a sharp inner corner, so material stays there and the
  milled crown does not seat.
- **The change.** `buildInnerSurface` takes `milling { tool, marginExclusionMm }`.
  Between the draft close and marching cubes, `applyToolRelief` opens the
  cavity where a ball of `(toolDiameterMm + allowanceMm) / 2 / enlargementFactor`
  cannot reach.
  - The result carries `toolRelief`: radius, largest overcut, added volume,
    `marginReliefClipped` and its own error bound. The offset's bounds are
    unchanged.
  - The patch's boundary ring, the skirt and the margin loop are those of the
    uncompensated surface, to the last bit. For that, a grown grid keeps its
    lattice: `ScalarGrid` gains an optional `firstIndex`.
  - No sample changes within `marginExclusionMm` of the margin. A relief that
    needs one is clipped and reported. What a clip would leave open (a hole
    beside the footprint, a bubble cut off from the cavity) is closed again.
  - A preparation narrower than the tool is refused: `ToolReliefTooLargeError`
    with the place in the mesh's own frame, or `ToolCannotEnterError`. A die
    that is no valid solid is `InconsistentCavityFieldError`.
- **When it applies.** Only with `milling`. No caller passes it yet.
- **`@errorBound`** in `offset/toolRelief.ts`; 0.018–0.020 mm at a 0.02 mm pitch
  and a 0.40 mm radius.

## Unversioned — `detHypot` replaces `Math.hypot` (2026-12-27)

**No version bump: every output on V8 (Node, Chromium) is byte-identical and
no golden pin moved. Outputs in other browsers' engines change, to match.**

- **The defect.** 0.35.0 left `Math.hypot` in place because it agrees across
  V8's targets. It does not agree across engines: ECMAScript leaves it
  implementation-approximated. On 300 000 random vectors Firefox 149 returned
  other bits than V8 for 35 % of two-argument and 7 % of three-argument calls,
  and Safari's engine for about 35 % of both. PLAN.md §7 targets Firefox, and
  the server compares the client's QC report exactly, so a Firefox client
  could be refused a correct design. With another conforming `hypot` swapped
  in, 7 pinned kernel ops changed hash.
- **The fix.** `math/detMath.ts` gains `detHypot`, V8's own algorithm in plain
  IEEE arithmetic. Kernel, workers, pipeline and the client engine's geometry
  modules call it; lint now rejects `Math.hypot` there.
- `@errorBound` < 4.5 ulp (derived); 2 ulp measured.

## [0.45.0] — Phase 14 Task 2: the proximal contact in its clinical height band

**A deliberate, opt-in morph change (ADR-027 Decision 3). Pins moved: the
four open-arch lanes' `morphState` and `finalMesh`. Their placement is
unchanged, and so is every stage before the morph. Every lane without the
band is BYTE-IDENTICAL in geometry, verified at `0.44.0` with the new code.
The P4 standin crown, cavity inlay/onlay and synthetic-bridge `*-qc` pins,
`kernel-ops.json` and the server traceability golden advance by their
version string only.**

- **The defect.** The morph's contact vertex was the tooth's globally
  nearest vertex to the neighbour.
  - On a neighbour widest at the gingiva, that is a cervical vertex. On
    real tooth 11 it fell below 21's capture window, so the verified target
    lay on the capture's synthetic closure (ADR-026, Phase 13).
  - Clinically, a proximal contact lies in the incisal third (anterior
    teeth) or at the occlusal/middle thirds' junction (posterior teeth),
    never at the cervix.
- **The rule.** `MorphContactInput.heightBand { axis, minFraction,
  maxFraction }`:
  - Only vertices whose height above the margin loop's vertex centroid,
    as a fraction of the tooth's highest vertex, lies in the band are
    eligible. The lowest index wins on an exact tie.
  - An empty band throws `MorphEmptyContactBandError`, never a silent
    global fallback.
  - The bands are `clinical-profiles`' `PROXIMAL_CONTACT_BAND_ANTERIOR`
    [0.60, 0.95] (FDI x1–x3) and `PROXIMAL_CONTACT_BAND_POSTERIOR`
    [0.45, 0.90] (x4–x8), both documented clinical placeholders.
- **When it applies.** The engine passes the band for proximal contacts only
  when a datum set the crown's height (an antagonist, or the neighbours under
  0.44.0), and journals it as `contactHeightBand`.
  - Found during implementation: on the e2e placement the neighbour datum
    falls back (a truncated peak), and the crown keeps the uniform height,
    about twice the neighbours'.
  - There the band put the mesial contact vertex several millimetres from
    21. The morph closed the gap with a bulge that self-intersected. A
    fraction of an unanchored height locates nothing, so the band is not
    applied there, and the e2e verdict is Phase 13's.
- **Measured (2026-11-16):**
  - **Real tooth 11 (golden):** both contacts reach their targets on 21's
    and 12's real captured surface (0.0 µm). The contact gate PASSES. Only
    the unprepared tooth's wall and seating gates fail.
  - **Consistent open-arch lane:** EVERY gate passes.
  - **Open-arch premolar:** the occlusal wall is 489 µm (was 495 µm), with
    contacts at a 30.9 µm worst residual, within tolerance.
  - **Built-in and incisor lanes:** verdicts unchanged.

## [0.44.0] — Phase 14 Task 1: crown height from the neighbours' occlusal level

**A deliberate, opt-in placement change (ADR-027 Decisions 1–2). The crown
lanes whose neighbours are case captures, with no antagonist, move: the
open-arch built-in, library premolar and library incisor lanes'
`anatomyPlacement`, `morphState` and `finalMesh` pins. Every lane without
the datum is BYTE-IDENTICAL in geometry, verified at `0.43.0` with the new
code. Advanced by their version string only: the P4 standin crown, cavity
inlay/onlay and synthetic-bridge `*-qc` pins, `kernel-ops.json` and the
server traceability golden.**

- **The defect.** With no antagonist, `solveAnatomyPlacement` scaled the
  occluso-gingival axis by the mesio-distal scale, which keeps the library
  tooth's proportions but has no height datum.
  - On real `arch-case-01` tooth 11 the crown's top stood 11.68 mm above
    the margin. The scan's own teeth are 5.6–5.7 mm, so the crown was 6.05 mm
    from the nearest scan surface.
  - On the synthetic open-arch case the premolar stood about 10 mm above its
    neighbours. Every gate passed, because no gate measures height against
    the neighbours.
- **The datum** (`neighbourOcclusalDatum`, passed by the engine only when
  both proximal sides are case captures and there is no antagonist):
  - Each side's peak is its highest real (scan) vertex along `og`. A peak
    within the capture ball's border band of its sphere may be a cut, so it
    falls back to uniform with `neighbourPeakTruncated`.
  - The level is the line through the two peaks at the site (clamped). The
    library tooth's top is placed there: `scaleOG = height / nativeTop`.
- **The floor.** The top is lifted to the lowest O-G scale at which every
  intaglio point lies at least `occlusalMinWallThicknessMm` below the
  crown's outer surface along `og`. The O-G scale is linear about the
  origin, so this is `max (h + t) / H₁`, with `H₁` the topmost downward
  ray hit at scale 1. The lift is reported as
  `occlusalReductionShortfallMm` and shown in the panel.
  - A first, apex-only floor (the intaglio's top + t) was measured and
    rejected. It let the die pierce the premolar's central fossa and the
    incisor's incisal third (687 and 1159 self-intersecting face pairs).
- **Measured (2026-11-16):**
  - The open-arch fixture's die (5.5 mm) is taller than its neighbours'
    level (4.98 mm). The floor lifts the built-in crown by 1.07 mm, the
    premolar by 4.48 mm and the incisor by 7.13 mm.
  - Verdicts:
    - the built-in lane is unchanged;
    - the incisor's wall fails as before;
    - the premolar now fails the minimum wall by 5 µm (495 µm normal wall on
      one occlusal slope). Covering along the axis is not a normal
      thickness.
  - A new consistent lane (3.5 mm prep between 9.0 mm neighbours) places the
    crown at the neighbours' level (7.48 mm, floor 6.33 mm, no lift). Every
    gate passes except the contact, which lands on the capture's synthetic
    closure (Task 2).

## [0.43.0] — Phase 13 Task 3: the margin seam pairs the rims by azimuth

**A deliberate geometry fix in the shell's margin seam. Every crown shell
and the real bridge's assembled mesh move. Every stage before the shell is
BYTE-IDENTICAL: prep die, intaglio, placement, fit and morph. Verified at
`0.42.0` with the new code. Moved pins:
- `kernel-ops.json` `constructShell` (its volume changed by 4e-15 mm³);
- the P4 standin crown's shell, freeform and qc;
- the P4 crown STL/PLY export;
- the open-arch library premolar and incisor `finalMesh` (the built-in-template
  lane did not move);
- the real bridge's three `finalMesh` pins;
- the server traceability golden.

The cavity and synthetic-bridge `*-qc` pins advance by their version string
only.**

- **The defect.** `stitchMarginBand` zips the outer rim, which is the
  trimmed anatomy's cervical ring, to the inner rim, which is the intaglio's
  margin rim. It advanced whichever rim was behind in normalized INDEX (i/M
  vs j/N).
  - This pairs correctly only when both rims are sampled uniformly in the
    same parameter.
  - A cervical ring refined where the margin scallops (ADR-025/026) is not
    sampled that way, and neither is a fitted ring whose vertices sit at
    their own azimuths. The seam's triangles then skew by up to a quarter
    turn.
- **Measured on real tooth 11.**
  - Under `0.42.0` (ring split to 25 µm, 72 → 91 vertices) the golden real
    lane had 20 self-intersecting face pairs.
  - Classified geometrically, every pair was an intaglio triangle (0 µm from
    the intaglio, 0.3–0.7 mm from the margin) crossing a seam triangle
    (145–195 µm off the intaglio, 470–550 µm off the outer surface,
    150–200 µm from the margin).
  - The result was non-monotone in the ring size: none at 73 vertices, 20
    pairs at 91, none at 102.
  - The e2e placement's self-intersection, open since Phase 12, was the same
    defect.
- **The fix.** The zipper merges the two rims' unwrapped azimuths, measured
  around the inner rim's vertex centroid, the same pairing the cervical fit
  uses.
  - Each seam triangle now spans at most the larger of the two rims' azimuth
    gaps. This is proven by a fast-check property over random star-shaped
    rims, and by a quarter-refined ring that the index pairing skewed.
  - A rim that is not star-shaped (azimuth not strictly increasing) falls
    back to normalized projected arc length for both rims.
- **Result.** Real tooth 11 has no self-intersection in either the golden
  real lane or the e2e. Every golden lane's QC verdict is unchanged.

## [0.42.0] — Phase 13 Task 2: the ring split tolerance

**A new optional input. A call without it is byte-identical. Every golden
geometry and journal-replay pin is BYTE-IDENTICAL to `[0.41.0]`: the
open-arch library lanes fit well under 25 µm unrefined. This was verified by
running the whole golden suite and the server project at `0.41.0` with the
new code: no pin moved. The acceptance `*-qc` pins and the server
traceability golden advance only because the QcReport embeds
`kernelVersion`.**

- **`fitCervicalRing` splits the ring to a tolerance below the bound**
  (ADR-026 Decision 3).
  - New input `ringSplitToleranceMm`: the profile's new
    `CERVICAL_RING_SPLIT_TOLERANCE_MM` (25 µm, half the bound). It requires
    `maxResidualMm` and must lie in `(0, maxResidualMm]`. Absent, the bound
    itself is used, as in ADR-025.
  - The result echoes `ringSplitToleranceMm` (`null` without a bound). The
    engine journals it with the fit.
  - The bound and its `fitOverBound` refusal are unchanged.
- **Measured.**
  - The scallop: 44.9 µm at 88 ring vertices → 20.4 µm at 112.
  - The real trace with a 72-vertex template: 42.6 µm → 24.8 µm at 84.
  - Real tooth 11, golden real lane: 49.1 µm → 23.8 µm (72 → 91).
  - Real tooth 11, e2e: 49.5 µm → 24.9 µm (72 → 85).
- **A measured consequence, fixed in `[0.43.0]`.** In the golden real lane
  the denser ring made the shell's margin seam fold through the intaglio (20
  self-intersecting face pairs, 150–200 µm from the margin). The seam's
  zipper paired the rims by index, not by azimuth.

## [0.41.0] — Phase 13 Task 1: verified contact targets on real neighbour surface

**A deliberate numerical change to the morph's contact targets. The P4
standin crown's morph and everything downstream of it move, and so do its
export byte pins. Verified at `0.40.0` with the new code: across the whole
golden suite and the server project, only the P4 standin crown chain moved
(`crown-standin-morphing` and the P4 crown STL/PLY export pins), because its
contacts now reach their targets. Every other geometry and journal-replay
pin is BYTE-IDENTICAL. The acceptance `*-qc` pins and the server
traceability golden advance because the QcReport embeds `kernelVersion` (and,
for the standin, because its crown moved).**

- **The contact-target root-find is verified** (ADR-026 Decision 1).
  - The fixed-direction Newton steps (`newtonContactTarget`, unchanged) are
    accepted only if `|s(T) + t| ≤ CONTACT_TARGET_TOLERANCE_MM` (1e-6 mm).
  - Otherwise `CONTACT_PROJECTION_STEPS` (8) closest-point projection steps
    move the target onto the `−t` level set. The step direction is the signed
    distance's gradient, or the closest face's outward normal below
    `CONTACT_GRADIENT_NOISE_MM` (1e-9 mm).
  - Neither accepted (within the travel bound) ⇒ the contact is unreached
    (`clampBound`), never an unflagged miss.
- **A contact counts only on real neighbour surface** (Decision 2).
  - New input `MorphContactInput.realTriangleCount`: a captured neighbour's
    `capturedTriangleCount`.
  - A target whose penetration only the capture's synthetic closure provides
    is reported `targetOnSyntheticSurface`, and the contact gate fails
    closed on it.
- **Why the P4 standin moved.** Two old defects, both unflagged before:
  - A contact vertex lying on the neighbour surface up to rounding: its
    closest-point direction is 1e-15 mm of noise, Newton never moved, and
    the contact stayed 20 µm off target. This was the coupling diagnostic's
    mesial contact.
  - A slowly converging fixed line: the standin's worst contact residual was
    6.584 µm and is now 0.000 µm (`max-contact-residual`).
- **Measured on real tooth 11.** The mesial contact's line grazed a corner of
  the captured solid, 0.14 mm above its cervical cut, and drifted to
  +45 µm unflagged. Its level-set target lies on the closure wall, so it is
  now flagged as on synthetic surface (golden real lane). In the e2e
  placement the mesial contact reaches its target on real surface, and the
  distal contact has no verified target and is flagged unreached (120 µm).
  The contact gate fails in both, for a stated reason.

## [0.40.0] — Phase 12 Task 2: the adaptive cervical ring

**A new optional input. A fit that already met the bound is unchanged.
Every golden geometry and journal-replay pin is BYTE-IDENTICAL to
`[0.39.0]`: the open-arch library and incisor lanes and the Phase 4 shoulder
lanes fit within 50 µm unrefined. This was verified by running the whole
golden suite and the server project at `0.39.0` with the new code: no pin
moved. The acceptance `*-qc` pins and the server traceability golden
advance only because the QcReport embeds `kernelVersion`.**

- **`fitCervicalRing` refines the template's cervical ring where needed**
  (ADR-025 Decision 2).
  - New input `maxResidualMm`: the profile's `CERVICAL_FIT_MAX_RESIDUAL_MM`,
    passed by the caller and never defaulted in the kernel. Absent, the ring
    is used as is, exactly as before.
  - New option `maxRingRefineLevels`, default 3.
  - Before the RBF, each ring edge is checked: its chord between the two
    outline targets, against the outline over the edge's azimuth span. The
    span is measured at the emergence-loop points inside it (a
    cross-product wedge test, with no azimuth seam) and at the outline point
    at the template edge midpoint's azimuth. An edge over the bound is split
    at the template edge's midpoint, and both of its triangles are split.
  - Every existing vertex keeps its position bit for bit, and each new one
    lies on its edge, so the template's shape before the fit is unchanged.
  - The result gains `cervicalRing` (the refined ring in the output mesh)
    and `ringRefineLevels`.
  - The residual's definition is unchanged. Its loop→ring part is at most
    the splitting criterion by construction.
- **Measured.**
  - A 10-lobe ±0.7 mm scallop: 62.1 µm with 72 ring vertices → 44.9 µm with
    88 (one level).
  - Real `arch-case-01` tooth 11's trace with a 72-vertex template along the
    real axis: 75.5 µm → 42.6 µm with 77 (one level, five splits).
- **Callers.**
  - The worker job passes the bound and returns the refined ring.
  - The crown engine uses the FITTED ring for the morph's fixed vertices,
    the shell's trim and the export.
  - It journals `templateRingVertexCount`, `ringVertexCount`,
    `ringRefineLevels` and `maxRingRefineLevels`.
  - The panel shows the ring size and how many vertices were added
    (EN/HU/DE/ES).
- **Tests.** Shape preservation (bit-identical old vertices, exact
  midpoints, watertight, `assertValidTopology`). A smooth margin refines
  nothing (byte-identical to no bound). The scallop meets the bound only
  refined. The level cap 0 keeps the refusal. Determinism. A coarse margin,
  where the midpoint sample decides. The real trace. A worker job
  round-trip. The engine passes the refined ring downstream.

## [0.39.0] — Phase 12 Task 1: the continuous emergence-outline height

**The cervical fit's outline height changes on non-planar margins. Every
golden geometry and journal-replay pin is BYTE-IDENTICAL to `[0.38.0]`,
because every golden margin is planar and both rules then give the same
bits. This was verified by running the whole golden suite and the server
project at `0.38.0` with the new code: no pin moved. The acceptance `*-qc`
pins and the server traceability golden advance only because the QcReport
embeds `kernelVersion`.**

- **The height is the margin's height at the same azimuth** (ADR-025
  Decision 1).
  - The outline point at azimuth θ takes the height where the ray at θ
    crosses the margin's projection, linear along the crossed segment.
  - The margin is star-shaped around the centroid, so this is a continuous
    function of θ. At each margin point's own azimuth it is that point's
    height: ADR-023's rule, now exact for every margin.
  - A ray through a vertex takes the segment it misses least, with the
    parameter clamped, so both neighbours give the vertex's height.
  - The horizontal outline (`R(θ)`) is unchanged.
- **Why.** ADR-024's nearest-point height stepped inside filled
  concavities, and exactly on a notch's bisector rounding picked the side.
  - On the tilted "plus" fixture the step was 78 µm.
  - On real `arch-case-01` tooth 11 the loop height stepped by up to
    163 µm between neighbouring samples. With the radial height the largest
    step is 98 µm, the hand-traced margin's own steepness.
  - The nearest-point height was also off each point's own height on any
    non-circular, non-planar margin: up to 65 µm on a scalloped ellipse.
  - Probe on tooth 11 with a 72-vertex ring at uniform azimuths: residual
    117 → 73 µm. ADR-025 Decision 2 (the adaptive ring, 0.40.0) closes the
    rest.
- **Tests.**
  - The tilted notched margin: each loop point at its own height, 720
    azimuths against an independent crossing, and continuity on the
    bisector.
  - A scalloped ellipse: own heights to 1e-12.
  - Property: the height stays within the margin's height range and is
    continuous at a 1e-9 rad step.
  - The tilted-circle fit's ring follows the crossing height.

## [0.38.0] — Phase 11 Task 2: the axis suggestion's tie-break

**One op's output changes, and only in a count. Verified by running the
whole golden suite and the server project at `0.37.0` with the new code: the
only pin that moves is the kernel-ops `suggestAxis` hash, by its
`rankedCount` (32 → 33). Its winner — direction, score 0.7336 mm³ and stats
— the pole, `coarseCount` and `refineCount` are bit-identical. The
acceptance `*-qc` pins and the server traceability golden advance only
because the QcReport embeds `kernelVersion`.**

- **The pole is a candidate, and ties resolve toward it** (ADR-024
  Decision 2).
  - The coarse sweep is now `[pole, ...fibonacciHemisphereDirections]`. The
    Fibonacci index 0 is only the sample NEAREST the pole (~12° off on the
    open-arch prep case). On a die that is a height field over its margin
    plane, every direction near the axis scores zero undercut, and the old
    first-generated tie-break kept that sample. The clinician had to correct
    the axis with the elevation slider (Phase 10 open item 3).
  - A candidate replaces the best on a strictly lower score, or on an equal
    score with a strictly larger `dot(direction, pole)`. `ranked` sorts by
    `(scoreMm3 ascending, dot descending)`, stably, so `ranked[0] === best`.
  - **The refine cap stays centred on the Fibonacci sweep's winner.** A first
    draft centred it on the overall winner. When the pole won the coarse
    stage, the cap then searched around the pole, and on real `arch-case-01`
    tooth 11 the final winner got WORSE: 1.66 mm³ instead of 0.73 mm³. That
    is the alarm the plan names (a moved winner must score ≤ the old one),
    and it was found by the golden proof. With the cap on the sweep's winner
    the candidate set is the pre-0.38.0 set plus the pole, so the winner
    never scores worse. A new golden (`test/golden/axis-tie-break.test.ts`)
    recomputes the old search independently on the real scan and asserts
    it.
  - Progress reports `coarseCount + 1 + refineCount` steps.
- **What moved.**
  - The open-arch prep die: the suggestion is +Z exactly (it was 11.7° off).
  - The synthetic cone frustum and the two-abutment bridge: the suggestion
    is the construction axis at score 0. Before, the default budget left
    28.8 mm³ and 25.8 mm³ per abutment at 9.6°. Their area-weighted ROI
    normal IS that axis, and it had never been evaluated.
  - The real scans: unchanged winners. No other golden moved.
- **Tests.** The sphere patch's winner is the pole, bit-exactly. The
  height-field die is within 0.5° of +Z at score 0. Ties in `ranked` are
  ordered toward the pole. For poles tilted 0–40° off a frustum's axis, the
  winner scores ≤ the old search's. On the real scan, the same holds.

## [0.37.0] — Phase 11 Task 1: the fold-free emergence outline

**A deliberate numeric change in one op, `fitCervicalRing` /
`emergenceLoop` (ADR-024 Decision 1). Verified by running the whole golden
suite and the server project at `0.36.0` with the new code: the only pins
that move are the open-arch library lane's (`crown-open-arch.json`
`libraryStages`) — the fitted template and everything downstream of it —
plus the version-only `*-qc` / traceability pins. Every other geometry and
journal-replay pin is BYTE-IDENTICAL.**

- **The emergence outline is the exact outer boundary of the margin's
  projection dilated by the emergence offset `d`.**
  - ADR-023's loop moved each margin point by `d` along the normal of its
    central difference: the pointwise offset of a curve. It folds wherever
    the projection is concave tighter than `d`, or where point-to-point noise
    swings the normal. On real `arch-case-01` tooth 11 (513 points, 36 µm
    apart) 50 of 450 azimuth steps reversed, and the fit refused the margin
    as `margin-not-star-shaped`, so the library template was never used on
    real data.
  - The dilation of a star-shaped region is star-shaped (the proof is in
    ADR-024), so the outline has one point per azimuth at
    `R(θ) = sup { t : dist(t·e(θ), P) ≤ d }`. `R(θ)` is computed in closed
    form: the largest exit of the ray from the segments' capsules (end-disk
    quadratics, offset lines clipped to the segment's slab). No sampling, no
    tolerance; `@errorBound` floating-point rounding only, asserted at
    1e-12 mm against `dist(·, P) = d`.
  - The height of an outline point is its nearest margin point's (linear
    along the generating segment). This is not the margin point at the same
    azimuth unless the margin is locally circular around the centroid, so
    on a non-circular, non-planar margin the heights move too (measured: up
    to 65 µm on a 7 × 5 mm ellipse with a ±0.5 mm scallop). In a filled
    concavity the height is discontinuous by design; exactly on the
    bisector, rounding (deterministically) picks the side.
  - `emergenceLoop` samples `R(θ)` at every margin point's azimuth. The fit's
    ring targets are `R(θ)` exactly at each ring vertex's azimuth, instead of
    a ray–polyline hit on the sampled loop.
  - The refusal `margin-not-star-shaped` now concerns only the margin
    itself. A non-star-shaped outline would be a kernel bug and throws a
    plain `Error`.
- **What moved, numerically.** At a margin vertex's azimuth on a convex
  polygon nothing changes (`r + d`). Between vertices the old target lay on
  the chord between two offset vertices; the new one lies on the offset edge
  or the vertex arc. On the Phase 10 192-gon the difference is at most
  `d(1 − cos(π/192))` ≈ 0.09 µm (zirconia, `d` = 0.651 mm) horizontally,
  and the heights are unchanged by symmetry. That moves the
  fitted ring's last bits, hence the library lane's hashes.
- **Tests.** Analytic: the regular 192-gon at 1000 azimuths against the
  closed form, the rounded square, a notched "plus" on which the old offset
  folds (the outline fills the notch at the offset edges' corner), a tilted
  notched margin (heights), a near-radial segment, the ±π seam. Property
  (fast-check): random star-shaped polygons (16–600 points, 40 % radius
  jitter) wind once, monotonically, with every point `d` from the
  projection; equivariance; repeated points ignored. The real-margin
  regression: tooth 11's committed reference trace, on which the old offset
  folds, gives a star-shaped, exact outline.

## [0.36.0] — Phase 10 Task 5: the morph holds a fitted cervical ring

**A new optional input; no existing output changed. Every geometry stage pin
and every journal-replay pin is BYTE-IDENTICAL to `[0.35.0]`. This was
verified by running the whole golden suite and the server traceability
golden at `0.35.0` with the new code. The acceptance `*-qc` pins and the
server traceability byte-golden advance only because the QcReport embeds
`kernelVersion`.**

- **`planAnatomyMorph` / `morphAnatomy`: `fixedVertexIndices` (new,
  optional).** These are vertices the morph must not move.
  - The default library template is fitted to the margin (`fitCervicalRing`,
    kernel 0.34.0), and its cervical ring then sits on the emergence loop.
    That is usually outside the 0.6 mm cervical seal band. The minimum-anchor
    fallback pinned only part of the ring, so the RBF moved the rest by about
    1 µm.
  - On the open-arch premolar this pushed the ring 1 µm into the die's
    shoulder: the seating gate measured 1.3·10⁻⁴ mm³ of interference.
  - Each fixed vertex is now a zero-displacement anchor. It is never
    subsampled and is never chosen as a contact vertex. Its output position
    is copied from the placed mesh, because an RBF anchor alone holds it only
    to the solve's rounding (about 10⁻¹⁶ mm).
  - Indices outside the mesh, or repeated, are refused with a `RangeError`.
  - Absent or empty, the plan is exactly the previous one.
- **`fitCervicalRing` / `emergenceLoop`: a margin with repeated points is
  cleaned first.** These functions now apply the same `dedupLoop` (weld
  epsilon) that every other margin consumer applies.
  - A margin resampled by the UI shares a point at each segment boundary.
    The repeated point read as a zero azimuth step, so the fit refused the
    margin as "not star-shaped". This was found on the Phase 4 e2e shoulder
    die, where the fit refused and the panel fell back to the built-in
    template with the kernel reason.
  - A margin without repeats is unchanged, bit for bit. A regression test
    shows that a margin with repeats fits byte-identically to the clean one.
- **Tests.** A ring the morph would otherwise move stays bit-identical when
  it is listed as fixed, and the contacts are still reached. An empty list
  gives a byte-identical result. Bad indices are refused. The worker job
  passes the input through.
- **Where it is used.** The crown engine passes the fitted ring to the morph
  (journaled as `fixedCervicalRingVertexCount` on `crown-morph`) and to the
  shell (`outerCervicalRing`). On the open-arch case (premolar 15, library
  template) every crown gate passes: seating interference is 6·10⁻²⁰ mm³,
  the wall is 643 µm, and the fit residual is 8 µm
  (`test/golden/crown-open-arch-acceptance.test.ts`, library lane).

## [0.35.0] — Cross-platform determinism: the transcendental functions

**A deliberate numeric change: kernel outputs are now bit-identical on every
platform. Before this version they were not. Linux x64 CI has failed the
same golden pins for as far back as its run history goes, while darwin-arm64
passed them.**

- **The cause.** ECMAScript leaves `Math.sin`, `cos`, `atan2`, `acos`,
  `exp`, `pow` (and the rest of the transcendentals) implementation-
  approximated. V8 computes them with a C++ libm that is compiled per target,
  and the compiler fuses multiply-adds on one target and not on the other.
  The same Node version therefore returns results that differ in the last
  bit on darwin-arm64 and on x64. This was measured on 200 000 random inputs
  per function: sin, cos, tan, atan, atan2, acos, asin, exp, log, pow, log10,
  expm1, log1p, sinh, cosh and tanh all differ. sqrt, hypot, cbrt, log2 and
  `x ** 2` did not. Every op downstream of a sine therefore hashed
  differently on CI: curvature, proposeMargin, the bridge and crown journal
  chains, the open-arch crown, and the client fixture assets. Determinism is
  hard invariant 2, and the server's dual validation runs on whatever
  architecture it is deployed on, so this was a correctness defect and not
  only a CI one.
- **`math/detMath.ts` (new).** A pure-TypeScript port of FreeBSD msun
  (fdlibm 5.3), providing `detSin`, `detCos`, `detAtan`, `detAtan2`,
  `detAsin`, `detAcos`, `detExp` and `detPow`. It uses only `+ - * /`,
  `Math.sqrt` and typed-array word views, all of which ECMAScript specifies
  exactly, so every conforming engine returns the same bits.
  - `@errorBound`: fdlibm's, below 1 ulp. Tested within 1 ulp of `Math.*`
    with 20 000 property-test runs per function, on darwin-arm64 and on x64.
    IEEE special values follow ECMAScript; `pow` differs from C99 in two
    cases, `NaN` exponents and `(±1)^±∞`.
  - `detSin` and `detCos` reduce arguments with fdlibm's three-step
    Cody–Waite reduction for |x| ≤ 2^20·π/2, and throw a `RangeError`
    beyond that instead of porting the Payne–Hanek path, which no kernel
    angle needs.
  - A pinned SHA-256 over a fixed input grid is identical under both
    architectures.
- **Callers.**
  - Every kernel op, kernel test fixture, the server crown fixture, the
    golden harness libraries (`scripts/*-lib.ts`) and the golden tests now
    call detMath.
  - So do the client engine modules whose geometry feeds kernel jobs: the
    axis direction, the connector outlines and the stand-in rings. The
    function is re-exported through `@dqcad/kernel-workers`.
  - A lint rule (`no-restricted-properties` / `no-restricted-syntax`)
    forbids `Math.<transcendental>` and `**` in that code.
  - The tooth-library starter-asset generators call detMath too. Every
    asset's mesh bytes (Float32) are unchanged at 1.1.0 and at 1.2.0. The
    Float64 metadata of the 14 posterior assets moved by ≤ 1 ulp, so their
    metadata checksums changed, and the recorded 1.1.0 checksums were
    re-recorded. Those values had never been platform-stable: under x64 the
    `Math.*` generators already produced other checksums.
  - A server data directory that had already seeded those versions must
    drop its tooth-library metadata cache. Its write-once guard refuses the
    changed bytes, as it should.
- **io (not kernel, same root cause).** `f32UlpAt` now reads the exponent
  from the double's bits instead of using `floor(Math.log2(x))`. The log
  rounded up just below a power of two: for the largest double below 1024 it
  reported the ULP of [1024, 2048), which is a conservative 2× bound, not
  the exact one. A regression test covers it.
- **What moved.**
  - **Numeric** (≤ 1 ulp per transcendental; the new values are the same
    on darwin-arm64 and on x64, verified by running the suite under both):
    - the `curvature` and `proposeMargin` kernel-op hashes (both now equal
      Linux CI's old values: there, `atan2` matched fdlibm);
    - the curvature golden;
    - the crown stand-in innerSurface, anatomyPlacement, morphing and qc
      pins (its fixture rings use sin/cos);
    - the bridge journal's abutmentSurfaces, ponticInterface, connectors,
      framework and qc pins;
    - the bridge-case abutment-surface and connector pins;
    - the open-arch crown's anatomyPlacement and morphState pins;
    - both client bridge fixture assets.
  - **Unchanged:** the shell and freeform stages (behind the voxel heal),
    the bridge assembly, and the die, inner surface and final mesh of the
    open-arch crown.
  - **Version-only:** the cavity `*-qc` pins and the server traceability
    byte-golden. This was verified by running at `0.34.0` with the new code.

## [0.34.0] — Phase 10 Task 4: the cervical fit

**New op; no existing output changed. Every geometry stage pin and every
journal-replay pin is BYTE-IDENTICAL to `[0.33.0]`. This was verified by
running the whole golden suite and the server traceability golden at
`0.33.0` with the new code. The acceptance `*-qc` pins and the server
traceability byte-golden advance only because the QcReport embeds
`kernelVersion`.**

- **`fitCervicalRing` (new, `anatomy/cervicalFit.ts`, ADR-023 Decision 2).**
  A placed library template's cervical ring is moved onto the emergence
  loop. That loop is the margin pushed outward, normal to the axis, by the
  emergence offset, with each point at its own height. The pairing is by
  azimuth around the margin centroid; the ring and the loop must both be
  star-shaped, or the fit refuses. A φ(r) = r RBF with its affine term
  interpolates the ring displacements, anchored at zero on the band just
  above the blend height (the ring plus `cervicalBlendMm`, default 2 mm).
  Vertices at or above the blend do not move, bit for bit. `@errorBound`:
  the symmetric distance between the fitted ring polyline and the emergence
  loop, which is dominated by the ring's own tessellation (11 µm for the
  premolar 15 template on the Phase 4 shoulder die). Proven analytically on
  an elliptic cylinder fitted to a circle and a circular template fitted to
  a tilted margin, with property tests for determinism, rigid-motion
  equivariance, and no motion above the blend.
- **`cervicalEmergenceOffsetMm` (new).** The offset is built from the
  profile's values, which are passed in: the larger of the marginal and
  cement gaps, plus the minimum wall, plus the minimum-wall gate's sampling
  margin (`DEFAULT_WALL_THICKNESS_SAMPLE_SPACING_MM`), plus a 1 µm design
  margin. The emergence wall therefore clears the gate's conservative bound
  strictly, and no gate is weakened.
- **`constructShell` trims along a fitted ring (`outerCervicalRing`, new
  `trimClosedOuterAlongRing`).** The closed outer is split exactly along
  the ring's edges, and the side holding the most occlusal vertex is kept.
  The outer rim is the fitted ring, so the seam follows the margin. Without
  the parameter, the plane trim is unchanged.
- **`mesh/edgeLoop.ts` (new).** `closedEdgeLoopProblem`, which the fit, the
  shell and the tooth-library loader share.

## [0.33.0] — Phase 10 Task 2: the crown designs on the extracted die

**No existing geometry output changed. Every geometry stage pin and every
journal-replay pin is BYTE-IDENTICAL to `[0.32.0]`. This was verified by
running the whole golden suite at `0.32.0` with the new code. The acceptance
`*-qc` pins and the server traceability byte-golden advance only because the
QcReport embeds `kernelVersion`.**

- **`extractPrepDie` passes a closed scan through.** A scan that is already
  closed within the skirts (a die scanned on its own, trimmed close below the
  margin; the Phase 4 dies) used to fail with "0 rim loops". Its kept surface
  is now the die, unchanged: no synthetic part, `floorHeightMm` `null`, the
  certificate `Infinity`. It is still validated, and a degenerate or
  self-intersecting closed scan is refused (ADR-023: "goes through the same
  op"). Inputs that extracted before extract identically.
- **`persistedMeshForm` (new, `intake/persistedForm.ts`).** The mesh the
  server rebuilds from a scan's stored binary STL: every coordinate rounded to
  float32, the triangles re-welded at the intake epsilon. It is idempotent,
  and equal to the client's save-and-reload jobs (proven in kernel-workers).
  The crown's die is cut from this form on the client and on the server, so
  the export can compare their hashes. `@errorBound`: half a float32 ULP per
  coordinate (0.6 nm at 10 mm); zero for a scan imported from STL.
- **`prepDieInnerSurfaceNeeds` / `assertPrepDieCoversInnerSurface` (new).**
  What an intaglio at a given gap and pitch needs of its die: a protected band
  at least its crop band (`innerSurfaceCropBandMm`, now shared with
  `innerSurfaceSolid.ts`; same arithmetic, byte-identical output), and a
  clearance of the larger gap plus four pitches. The `innerSurface` job
  refuses an intaglio the die does not cover (`PrepDieCoverageError`).

## [0.32.0] — Phase 10 Task 1: a closed prep die extracted from an open scan

**New op; no existing op changed. Every geometry stage pin and every
journal-replay pin is BYTE-IDENTICAL to `[0.31.0]`. This was verified by
running the whole golden suite at `0.31.0` with the new code. The acceptance
`*-qc` pins and the server traceability byte-golden advance only because the
QcReport embeds `kernelVersion`.**

`die/extractPrepDie.ts` (ADR-023 Decision 1) turns the case scan, usually an
open intraoral surface, into a closed die of the prep alone. The crown's
intaglio needs a closed die for its signed distance, and the seating gate
needs one for `crown ∩ die`.

- **The kept surface.** Whole scan triangles, copied verbatim. Their
  vertices project inside the margin polygon or within `radialSkirtMm`
  (1.5 mm) of it, and lie no more than `depthSkirtMm` (1.0 mm) below the
  lowest margin point. The op keeps the largest pinch-free component, which
  must be bounded by one loop and must carry the margin (within 0.1 µm).
- **The closure.** Vertical walls from every rim edge down to a floor plane
  `floorGapMm` (0.5 mm) below the lowest kept vertex, and an ear-clipped
  planar floor. The solid is validated: watertight, edge-manifold, one
  component, no degenerate triangle, the geometric self-intersection scan,
  positive volume, and a valid halfedge structure.
- **Rim fold repair.** Where the scan turns under itself at the cut
  (arch-case-01 tooth 12), the implicated kept rim triangles are dropped and
  the region is rebuilt, up to 64 rounds. The count is reported.
- **The clearance certificate.** A lower bound on the distance from every
  synthetic triangle to the protected prism. That prism is the margin polygon
  plus `protectBandMm` (0.5 mm), at and above the lowest margin point, and it
  contains every cell the intaglio reads. If the certificate is below the
  caller's required clearance, the op throws. On the closed-form open-arch
  fixture the certificate, the kept rings and the die volume equal their
  closed forms. On real arch-case-01 it is 0.73 mm (tooth 11), 0.51 mm
  (12) and 0.66 mm (21), each computed in under 0.5 s.
- **`@errorBound`.** The kept surface has zero positional error. The closure
  is synthetic, and is at least `clearanceMm` from the protected prism.

## [0.31.0] — Phase 9 Task 7: the triangle–triangle predicate judges near-coplanar pairs in their plane

**No geometry op changed: every geometry stage pin and every journal-replay
pin is BYTE-IDENTICAL to `[0.30.0]` (verified by running the whole golden
suite at `0.30.0` with the fix). The acceptance `*-qc` pins and the server
traceability byte-golden advance only because the QcReport embeds
`kernelVersion`. The bridge-case golden (`bridge-case-real-path.json`) was
re-recorded because that test now imports its scans through STL, as the app
does; it is not a kernel change.**

`intersect/triangleTriangle.ts` (the selfIntersection gate's predicate,
`[0.27.0]`) misjudged faces that are coplanar to within a few picometres.
The per-vertex 1 pm on-plane snap sorted some of their vertices onto the
other plane and some off it, which sent such a pair down the general
(Möller) path. There the two planes' intersection line has no usable
direction.

- **False positive.** Two faces of an offset surface, 0.06 mm apart on the
  same flat wall, were reported as intersecting. The inner surface of a
  crown or bridge abutment showed hundreds of such "pairs". Most were
  hidden after the shell's manifold clean-up, but some survived it. When the
  bridge built from the case went through the app's STL import (Float32
  vertices), 4 survived and the gate failed.
- **False negative.** A genuinely overlapping, picometre-jittered coplanar
  pair was reported as disjoint.
- **The fix.** When every vertex of each triangle lies within
  `TRIANGLE_COPLANAR_TOLERANCE_MM` = 1e-6 mm (1 nm, three orders below the
  1 µm clinical resolution) of the other's plane, the pair goes to the 2-D
  coplanar test. Every other configuration is unchanged.
- **`@errorBound`** gains the coplanarity tolerance: an out-of-plane
  separation under 1 nm is not resolved.
- **Tests first.** A regression test with the exact face pair found on the
  arch fixture's inner surface, and a property over a planar pair jittered
  ±3 pm off its plane (it failed before the fix in both directions).
  Together with the differential test against the exact-arithmetic
  reference, all 28 intersect tests pass.
- **Corrects `[0.30.0]`.** The "flat die top" self-overlap of the inner
  surface reported there was this false positive, not an inner-surface
  defect. The inner surface over the arch fixture's dies scans clean (0
  pairs).

## [0.30.0] — Phase 9 Task 6: `buildPonticUnit` and `placeConnectorBetweenUnits` — the bridge built from the case

**No existing kernel op changed: every geometry stage pin and every
journal-replay pin is BYTE-IDENTICAL to `[0.29.0]` (verified by running the
whole golden suite at `0.29.0` against the old pins). `kernel-ops.json` is
unchanged. The acceptance `*-qc` pins and the server traceability byte-golden
advance only because the QcReport embeds `kernelVersion`.**

ADR-022: a bridge built from the case needs a real, closed pontic unit and
connectors placed against the units it actually built. Phase 6 shaped the
pontic base as an open patch and the demonstration bridge carried a stand-in
pontic. Two new ops:

- **`bridge/ponticUnit.ts` `buildPonticUnit`.** In the crest frame (station,
  angle φ, radius r; style surface r = R + t(φ)):
  1. *Cut.* A "below" solid (the style surface over an extended footprint,
     closed down to an inner radius) is subtracted from the placed library
     body. The cut surface is lifted by its own measured chord inset (at
     least 10 µm, well clear of the boolean kernel's merge tolerance), so no
     body material remains inside the configured clearance.
  2. *Footprint.* The body's extent between the style surface and the plate
     top (`R + max(max t, seatOffset) + plateThickness`), widened by a flange,
     so the body never overhangs the plate rim inside the plate band.
  3. *Plate.* A closed plate over that footprint, from the style surface up
     to the plate top, is unioned with the cut body. Its bottom is the base
     mesh itself, so the pontic's underside is the configured base.
  The result is partitioned by construction provenance (each vertex's place
  in the crest frame) into underside (the thickness gate's inner surface),
  rim (the plate walls, excluded from both surfaces like a crown's seam band)
  and outer. `@errorBound`: the measured max distance from every primary base
  sample to the as-built underside (the base mesh's chord error, plus the
  Float32 boundary); the relief gate adds it to the design deviation.
- **`bridge/connector.ts` `placeConnectorBetweenUnits`.** The axis runs
  between the two units' vertex centroids (the cad-pipeline connectors
  stage's rule); the bar spans from `overlap` inside the surface where the
  axis leaves unit A to `overlap` inside where it enters unit B (BVH ray
  casts). Unlike the stage's fixed span fraction, an end never reaches deeper
  than `overlap` into a unit, so a connector cannot reach a crown's intaglio
  through its wall.
- `ponticInterface.ts` exports `ponticStyleTargetField` (the per-style target
  field `shapePonticBase` already used; unchanged).
- **Tests first:** a vertical cylinder body over the analytic ridge (the
  footprint's closed-form stations and angle; the underside on the style
  surface; nothing below it; the plate thickness as the measured wall, and
  ~0 without the rim partition); every style watertight with relief ≤ 20 µm
  on the as-built base; a property over body radius and height;
  determinism; refusals. Connector placement: two boxes (exact exit / entry),
  swap symmetry, a gap/overlap property, refusals.
- **Found while building the closed-form arch fixture:** at a fine voxel
  pitch (60 µm) the inner surface over a large flat die top appeared to
  contain coplanar overlapping triangles. **Corrected in `[0.31.0]`:** that
  was a false positive of the self-intersection predicate, not an
  inner-surface defect.

## [0.29.0] — Phase 9 Task 5: `fitRidgeCrestCylinder` — the ridge crest fitted from the gingiva scan

**No existing kernel op changed: every geometry stage pin and every
journal-replay pin is BYTE-IDENTICAL to `[0.28.0]`. `kernel-ops.json` is
unchanged (pure Float64, no WASM boundary). The acceptance `*-qc` pins and
the server traceability byte-golden advance only because the QcReport embeds
`kernelVersion`.**

ADR-022 Decision 4: the pontic base is shaped against the case's own
`gingiva` scan, so its crest must come from that scan instead of the bridge
fixture's analytic cylinder. New op `packages/kernel/src/bridge/ridgeCrest.ts`:

- **Window.** Triangles wholly inside a ball around the region centre whose
  unit normal faces the up hint (· up ≥ 0.2): the crest top, not the flanks,
  walls or base.
- **Axis (PCA over the crest normals).** On a cylinder every normal is ⟂ the
  axis, so the axis is the eigenvector of the smallest eigenvalue of
  Σ area · n nᵀ. This is exact whatever the window's shape (a point-cloud PCA
  would depend on the window's extent). No curvature across the ridge
  (λmid/λmax ≤ 1e-6) ⇒ `RidgeCrestDegenerateError`. The Jacobi solver from
  `register/kabsch.ts` is reused, now exported unchanged.
- **Cross-section.** Kåsa algebraic circle fit of the window's vertices in
  the plane ⟂ the axis, refined by Gauss–Newton on the geometric residual.
- **Frame.** up = the up hint ⟂ the axis (the crest must lie on its + side);
  buccal = up × axis, with the axis sign set by the buccal hint;
  mesialDistal × buccal = up (`ponticInterface.ts`'s convention). The axis
  point is the region centre's foot on the axis.
- **`@errorBound`.** Exact to Float64 rounding for vertices on a cylinder.
  For a scan, the MEASURED max / RMS radial residual of the window against
  the fitted cylinder, and the normals' spread about the axis
  (atan √(λmin/λmid)). The fit only shapes the base; the relief is measured
  against the gingiva mesh, so a fit error appears as relief deviation and is
  judged by the ponticRelief gate. That gate now prints the fit's bound when
  one is supplied (byte-identical otherwise; the server carries it through
  the dual validation).
- **Tests first:** an exact cylinder patch in an arbitrary pose (radius,
  axis line and frame < 1e-9; zero residual and spread); the bridge
  fixture's gingiva (walls and base excluded, the analytic crest recovered,
  and a hygienic pontic shaped on the FITTED crest still meets ±20 µm against
  the mesh); seeded radial noise (|ΔR| ≤ amplitude, residual on the order of
  the noise); translation equivariance; typed refusals.

## [0.28.0] — Phase 9 Task 3: `extractNeighbourRegion` — neighbour and antagonist capture from the case's own scans

**No existing kernel op changed: every geometry stage pin and every
journal-replay pin is BYTE-IDENTICAL to `[0.27.0]`. `kernel-ops.json` is
unchanged (the new op is pure Float64 with no WASM boundary, so it takes no
manifoldVersion-guarded op pin). The crown / cavity / bridge acceptance `*-qc`
pins and the server traceability byte-golden advance only because the
QcReport embeds `kernelVersion` (metadata-only churn).**

ADR-022 Decision 3: the proximal neighbours (and, after explicit confirmation,
the antagonist) come from the case's arch scans instead of synthetic boxes.
New op `packages/kernel/src/neighbour/extractNeighbourRegion.ts`:

- **The window.** With c = the margin-loop centroid, a = the insertion axis
  and s = the user's pick snapped onto the scan: approach direction
  n = (s − c) ⟂ a (the `occlusal` approach for the antagonist: n = ±a toward
  the pick); a separating plane ⟂ n at max(margin reach along n, ½ (s − c)·n).
  A source triangle is captured iff it lies wholly beyond the plane, not
  apical to the cervical cut (proximal only), inside a 6 mm ball around s,
  FACES the restoration (unit normal · −n ≥ 0.1), is VISIBLE from the
  restoration side (a centroid ray along −n hits no other window triangle),
  and belongs to the largest-area edge-connected component (pinched border
  vertices pruned). Never oriented by world axes.
- **The closure.** The captured surface is a height field over the plane, so
  it is closed into a watertight solid by projecting it along n onto a back
  plane 2 mm behind its deepest vertex (reversed back cap + wall quads). The
  contact measurements (`anatomy/morph.ts`, `cavity/proximalContact.ts`)
  require a watertight neighbour for the exact pseudonormal sign. The solid is
  validated (watertight, positive volume, no degenerate triangle, no
  self-intersection, halfedge-valid). The visibility rule tests centroids
  only, so a real scan can keep a small fold whose closure faces cross: every
  captured triangle implicated in such a face is dropped and the region
  rebuilt (≤ 64 rounds; `foldTrianglesDropped` reports how many), else the
  region is refused with `NeighbourRegionInvalidError`. To find every such
  face, `findSelfIntersections` gained an observe-only `onIntersectingPair`
  option (its result is unchanged — tested).
- **`@errorBound`.** Zero positional error on the captured surface (scan
  vertices copied verbatim, so a closest-point query answered on it is
  bit-identical to the full scan). The capture can miss true neighbour
  surface only outside the window (its parameters are returned) and along its
  border, by at most `windowBoundaryBandMm` = the longest edge of a source
  triangle dropped across a border edge (whole-triangle inclusion). The
  contact gate prints this band whenever a captured neighbour is present.
- **Tests first:** closed-form box arch (restoration / neighbour 1 mm away /
  a second tooth hidden behind it): exactly the facing face captured,
  bit-exact; 1 mm gap and a −20 µm inside sign measured exactly; the band =
  the dropped side cells' diagonal; a sphere pair (window contact ≡
  full-sphere contact, within the chord sagitta of the analytic 1 mm);
  translation equivariance (fast-check); an exhaustive seed grid over the
  neighbour's occlusal surface, plus the regression it found (a pick at the
  neighbour's far edge once selected the strip of the second tooth peeking
  past it, when the component was chosen by distance to the pick); the
  occlusal approach; typed errors. On the real `arch-case-01` upper arch the
  facing set splits into many small fragments (scan noise), so the component
  is chosen by AREA — choosing it by least depth across the plane captured
  1–2 noise triangles there (found by the env-gated acceptance run).
- **Real-scan acceptance** (env-gated `RUN_NEIGHBOUR_CAPTURE_REAL=1`,
  `test/golden/neighbour-capture-acceptance.test.ts`): crown on
  `arch-case-01` tooth 11 with 12 / 21 captured from the upper arch
  (2178 / 1449 triangles, 31.1 / 20.7 mm²) and the antagonist from the lower
  arch (5472 triangles); placement + morph run on the captured solids and
  the contact gate is measured on `case` geometry (both proximal contacts at
  the −20 µm target), disclosing a window-border band ≤ 692 µm.

## [0.27.0] — Feature #4: `selfIntersection` is now a true geometric gate — new `intersect/` (`triangleTriangleIntersect` + `findSelfIntersections`)

**No kernel GEOMETRY changed: every geometry stage pin and every journal-replay
pin is BYTE-IDENTICAL to `[0.26.0]` (verified). `kernel-ops.json` is unchanged
(the new ops are pure Float64 with no WASM boundary, so they take no
manifoldVersion-guarded op pin). The crown/cavity/bridge acceptance `*-qc` pins
advance because the QcReport embeds BOTH `kernelVersion` AND the
`selfIntersection` gate's message string — and this feature changes both.**

Feature #4 replaces the `selfIntersection` gate's manifold-topology PROXY with a
genuine geometric determination. Two new pure-Float64 kernel ops under
`packages/kernel/src/intersect/`:

- `triangleTriangleIntersect` — a Möller-1997 ("A Fast Triangle-Triangle
  Intersection Test") tri-tri intersection predicate, coplanar case included.
  `@errorBound`: exact for non-degenerate, non-coplanar Float64 face pairs (every
  accept/reject is an exactly-evaluated sign test); a single `1e-9` mm on-plane
  snap (`TRIANGLE_INTERSECTION_EPSILON`) resolves coplanar/near-coplanar configs
  — 6 orders of magnitude below the 1 µm clinical resolution. Degenerate
  (zero-area) input throws a typed `DegenerateTriangleError`, never a silent
  wrong answer.
- `findSelfIntersections` — a BVH-accelerated (`bvh/build.ts` broad phase +
  tri-tri narrow phase) whole-mesh self-intersection scan. It EXCLUDES
  topologically-adjacent pairs (faces sharing ≥1 vertex index meet at that
  feature by construction — not a self-intersection). Deterministic (fixed
  traversal-order-independent result: pair count + lexicographically-smallest
  first locus + degenerate-skipped count); `≈ O(n log n)` for a clean solid.
  `@errorBound`: inherits the predicate's bound; the broad phase is exact (node
  AABBs are exact min/max of exact vertices, so no intersecting pair is pruned).

The gate (`cad-pipeline/gates/selfIntersection.ts`) now passes iff
`manifoldValid` (manifold-3d still runs as a corroborating necessary condition)
**AND** the scan finds 0 self-intersecting face pairs — strictly STRONGER than
the proxy. The old blind spot (a topologically-2-manifold, watertight mesh whose
faces geometrically interpenetrate — e.g. two overlapping closed tetrahedra —
which manifold-3d ACCEPTS) now FAILS. A FAIL is still always a genuine defect;
a PASS now means provably free of triangle–triangle self-intersection up to the
`@errorBound`, not merely "manifold-3d accepts it". The gate message states the
real determination (no longer "PROXY … deferred"). The measurement also surfaces
the scan's honest cost metric (`candidatePairsTested` — the narrow-phase
predicate evaluations the BVH broad phase actually needed) alongside the pair
count, first locus, degenerate-skipped count, and triangle count.

No fixture's `selfIntersection` verdict FLIPPED `passed:true → false`: every clean
synthetic acceptance fixture (crown standin, cavity inlay/onlay, bridge
full-contour/framework) stays PASS — the scan finds 0 pairs — so the `*-qc` pin
moves are message-and-version-string only, with the geometry pins proving no
numeric drift.

## [0.26.0] — Phase 6 Task 6: whole-bridge assembly — `bridge/bridgeAssembly.ts` (`assembleBridge`, units + connectors → one watertight solid)

**`kernel-ops.json` gains ONE new pinned entry (`assembleBridge`) and its
`kernelVersion` field advances `0.13.0 → 0.26.0`; EVERY existing op hash is
byte-identical (verified via the regeneration diff).** No existing op's numerical
output changed.

Phase 6 Task 6 adds the whole-bridge ASSEMBLY op (`bridge/bridgeAssembly.ts`):
the abutment units + pontic + connectors — independent watertight solids up to
here — are fused into ONE watertight single-component solid via the manifold-3d
wrapper's `union` (fold-union across all solids). A boolean UNION, NOT a P5-style
shared-ring weld: the connectors GENUINELY OVERLAP the unit bodies (they loft into
the proximal walls; there is no shared boundary loop to weld along), and only a
union resolves the interior faces buried in the merged material. Repair-before-
boolean (every input checked watertight up front), output re-validated watertight

- manifold + single-component (a disjoint fuse → a typed `BridgeAssemblyError`,
  never a silent multi-body solid). `extractFitPatch` (a pure-Float64 helper) selects
  each abutment intaglio off the fused solid by its known cavity region, so the
  whole-bridge QC RE-MEASURES margin fit on the ASSEMBLED solid (survive-assembly:
  the WASM Float32 boundary touches the rim; the acceptance requires ≤ 10 µm — proven
  0.00016 µm on the fixture). `@errorBound`: the wrapper's shared Float64→Float32
  WASM-boundary bound (`boolean/manifold.ts`).

This op EXERCISES THE WASM BOUNDARY, so — exactly like `union`/`subtract`/
`intersect` and `constructShell` (`[0.13.0]`) — it gets a `kernel-ops.json` pinned
entry (inline synthetic three-box fold-union) under the manifoldVersion guard, with
a watertight + single-component self-check. The crown/cavity-acceptance QC pins
advance MECHANICALLY (the QcReport embeds `kernelVersion`; the three `*-qc` hashes
shift on the version string while EVERY geometry stage pin is byte-identical to
`[0.25.0]` — verified). `cad-pipeline` gains the whole-bridge QC assembler
`runBridgeQc` (`gates/bridgeReport.ts`) + the NEW `ponticRelief` gate (T3's ±20 µm
measurement → a pass/fail) — no `kernel/` numerics changed by those.

## [0.25.0] — Phase 6 Task 5: framework cutback — `bridge/frameworkCutback.ts` (reduced anatomy for veneering, fit + margin byte-preserved)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.24.0]`.** A brand-new op only; no existing
op's numerical output changed.

Phase 6 Task 5 adds the framework CUTBACK op (`bridge/frameworkCutback.ts`): in
framework mode a unit's OUTER anatomic surface is offset INWARD by the veneering
space, leaving room for hand-layered ceramic, while the FIT surfaces (abutment
intaglio / pontic base) and the marginal SEAL survive byte-exact. Deliberately
NOT an SDF/marching-cubes offset (the `offsetMesh` / `healOuterAnatomy`
precedent): marching cubes re-tessellates everything, so NO input vertex would
survive bit-for-bit — incompatible with the byte-exact fit-preservation invariant.
Instead the cutback is a TOPOLOGY-PRESERVING per-vertex normal displacement: the
connectivity is untouched, fit + margin vertices keep their exact Float64 coords
(weight 0), and only outer vertices move inward, along their own area-weighted
normal, by a smoothstep weight `w = t²(3−2t)`, `t = clamp(distToMargin/band,0,1)`
that TAPERS to 0 at the preserved-region boundary (the P4 feather precedent — the
seal cannot open). `@errorBound`: on planar regions the achieved surface offset is
EXACTLY `veneeringSpace·w`; on a faceted curved surface it is `veneeringSpace·w·cos φ`
(φ = vertex-normal ↔ face-normal angle) — the surface moves inward by at most the
intended amount, never more (the safe direction for the thickness gate). Pure
Float64; no manifold-3d boundary (the unit union is Task 6). Regression-pinned by
its closed-form fit-byte-identity / margin-preservation / cutback-accuracy /
determinism tests in `bridge/frameworkCutback.test.ts` (no `kernel-ops.json` pin
added — same "brand-new pure-Float64 op" precedent as `[0.9.0]`–`[0.24.0]`).

The crown/cavity-acceptance QC pins (`test/golden/crown-acceptance.test.ts`,
`test/golden/cavity-acceptance.test.ts`) advance MECHANICALLY: `hashQcReport`
= sha256 over the QcReport JSON, which embeds `kernelVersion`, so the version
string alone shifts the three `*-qc` hashes while EVERY geometry stage pin is
byte-identical to `[0.24.0]` (verified: `npm run test:golden` green, no geometry
pin moved). The mode-switched thickness gate (framework vs full-contour) is an
ADDITIVE branch on `minWallThickness.ts`; the full-contour path is byte-unchanged.

## [0.24.0] — Phase 6 Task 4: bridge connectors — `bridge/connector.ts` (editable profiles, ruled loft, minimum cross-section area)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.23.0]`.** A brand-new op only; no existing
op's numerical output changed.

Phase 6 Task 4 adds the bridge CONNECTOR op (`bridge/connector.ts`): editable
2D cross-section profiles (validated closed / simple / consistently-wound — the
`margin/validate.ts` precedent in 2D, with typed errors `NonClosedProfileError`
/ `DegenerateProfileError` / `SelfIntersectingProfileError` / `ProfileVertexCountMismatchError`
/ `ProfileWindingMismatchError`); a deterministic watertight ruled LOFT between
two index-paired profiles (`loftConnectorProfiles`, closed via
`orientNormalsConsistently`); and the fracture-strength gate value — the minimum
cross-section area of the connector. The ideal ruled-ring section area
`A(t)=a·t²+b·t+c` is EXACTLY a quadratic in the axial parameter, so its
continuous minimum is CLOSED-FORM (`analyticConnectorMinArea`, no station error);
a secondary mesh-sectioning instrument (`sampleConnectorCrossSectionAreas`, the
live-readout view) sections the real triangulated solid and carries a RIGOROUS
second-difference station margin — `max_k |A_{k−1}−2A_k+A_{k+1}|/8` — so its
`guaranteedLowerBoundMm2` provably never over-reports the actual solid's minimum
(the gate value). Pure Float64; no manifold-3d boundary (the unit+connector union
is Task 6). Regression-pinned by its own closed-form-instrument-validation /
station-margin-falsifiability / loft-watertight / determinism tests in
`bridge/connector.test.ts` (no `kernel-ops.json` pin added — same "brand-new
pure-Float64 op" precedent as `[0.9.0]`–`[0.23.0]`).

The crown/cavity-acceptance QC pins (`test/golden/crown-acceptance.test.ts`,
`test/golden/cavity-acceptance.test.ts`) advance MECHANICALLY: `hashQcReport`
= sha256 over the QcReport JSON, which embeds `kernelVersion`, so the version
string alone shifts the three `*-qc` hashes while EVERY geometry stage pin is
byte-identical to `[0.23.0]` (verified: `npm run test:golden` green, no geometry
pin moved). The gate ordering (`connectorCrossSection` between `seating` and
`contact`) is unchanged, and the single-crown connector gate is still the N/A
PASS path — byte-identical (Task 4 only fills in the never-run-for-a-crown bridge
branch).

## [0.23.0] — Phase 6 Task 3: pontic gingival interface — `bridge/ponticInterface.ts` (`shapePonticBase`, `measurePonticRelief`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.22.0]`.** A brand-new op only; no existing
op's algorithm or output changed. In `test/golden/crown-acceptance.test.ts` and
`test/golden/cavity-acceptance.test.ts` (byte-pinned stage hashes, not
`test-fixtures/` files), all geometry stage pins are verified byte-identical to
0.22.0; only the `crown-standin-qc` / `cavity-inlay-qc` / `cavity-onlay-qc` pins
changed, MECHANICALLY and metadata-only — the `QcReport` embeds `kernelVersion`
(cad-pipeline/gates/report.ts), so `hashQcReport` tracks every version bump even
with every measured value and geometry hash unchanged (the same mechanical churn
documented at 0.16.0-0.22.0; the unchanged geometry pins are the proof the qc
diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/bridge/ponticInterface.ts` — the PONTIC GINGIVAL
INTERFACE. A bridge pontic's base is shaped against the edentulous-ridge
(gingiva) mesh per clinical STYLE at the CONFIGURED relief, with the PLAN
acceptance that the MEASURED pontic-gingiva relation matches the configured value
within ±20 µm per style. Two independent halves (the P5 seam-dihedral lesson: the
instrument is validated before it judges):

- **`shapePonticBase(crest, style, params, footprint, resolution)`** — the
  deterministic CONSTRUCTION. Builds the base as an analytic OFFSET of the ridge
  crest cylinder (`base(x,φ) = crest(x,φ) + t(φ)·n(φ)`, radial signed distance to
  the cylinder is EXACTLY t(φ)) with a per-style target field + an honest patch
  partition: **hygienic** — uniform clearance over the WHOLE base; **modified
  ridge-lap** — relief over the BUCCAL contact patch, lingual RELIEVED region
  reported separately, central transition ramp; **ovate** — −depth penetration
  over the seat patch, outside ramps to emergence. Returns the base surface mesh
  (open patch) + a DENSE, mesh-resolution-independent sample set (each sample
  carrying its geometric patch + intended target) + the `errorBoundMm`.
- **`measurePonticRelief(gingivaMesh, bvh, pseudonormals, samples, crest?)`** —
  the blend-independent MEASUREMENT. Per sample: `signedClosestPoint` to the
  gingiva mesh (sign + outside/clearance, − inside/penetration); buckets by the
  sample's GEOMETRIC patch; reports the PRIMARY (acceptance) patch min/max/mean
  deviation-from-target strictly separate from the relieved/transition/outside
  patches (never diluted). Optional analytic-cylinder cross-check.

Pure Float64, no manifold-3d boundary, no new approximation beyond the surfaced
one-sided inscribed-chord sagitta (`errorBoundMm` = `max R·(1−cos(Δφ/2))` over
the sampled band; the mesh under-approximates the arc so a measured relief reads
`configured + [0, sagitta]`). The construction shapes the pontic BASE only — the
pontic body stays library-shaped (Task 4 connects it; Task 6 assembles the
watertight solid). Regression-pinned by its own tests
(bridge/ponticInterface.test.ts): closed-form instrument validation FIRST, then
per-style ±20 µm (hygienic 0.16 / ridge-lap 0.19 / ovate 0.06 µm measured maxAbs
deviation), relieved/non-patch regions reported separately, falsifiability
(mis-configured 1000 µm / raw-on-ridge 2000 µm ≫ 20), determinism, fc.pre
properties. Same "brand-new op, minor bump, existing goldens byte-identical"
precedent as 0.9.0-0.22.0's pure-Float64 ops; no `kernel-ops.json` pin added.
The pontic stage + worker (cad-pipeline/stages/bridgePontic.ts,
kernel-workers/jobs/bridgePontic.ts) journal the placement + style + configured
relief params; the ±20 µm gate itself is consumed by Task 6's whole-bridge QC.

## [0.22.0] — Phase 6 Task 2: bridge shared insertion axis — `bridge/sharedAxis.ts` (`assessSharedAxis`, `suggestSharedAxis`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.21.0]`.** A brand-new op only; no existing
op's algorithm or output changed. In `test/golden/crown-acceptance.test.ts` and
`test/golden/cavity-acceptance.test.ts` (byte-pinned stage hashes, not
`test-fixtures/` files), all geometry stage pins are verified byte-identical to
0.21.0; only the `crown-standin-qc` / `cavity-inlay-qc` / `cavity-onlay-qc` pins
changed, MECHANICALLY and metadata-only — the `QcReport` embeds `kernelVersion`
(cad-pipeline/gates/report.ts), so `hashQcReport` tracks every version bump even
with every measured value and geometry hash unchanged (the same mechanical churn
documented at 0.16.0-0.21.0; the unchanged geometry pins are the proof the qc
diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/bridge/sharedAxis.ts` — the bridge SHARED insertion
axis (a bridge seats as ONE rigid piece along ONE axis, undercut-acceptable
across BOTH abutment preps):

- **`assessSharedAxis(mesh, bvh, regions, directionUnit, options?)`** — the
  FALSIFIABLE given-axis verdict: the union-of-regions undercut + a per-abutment
  breakdown + a `sharedAxisAcceptable` boolean (`true` iff EVERY abutment has
  zero undercut at that axis). Pure aggregation over the P3 machinery
  (`undercutScanIndices` / `unionRegions` / `regionTriangleAreasMm2` — REUSED
  verbatim, occlusion always queried against the FULL bvh). New over
  `suggestInsertionAxisForRegions` (which only reports at the axis IT chose):
  this assesses an ARBITRARY candidate axis, so the parallel bridge's analytic
  `[0,0,1]` is verified EXACT-ZERO on both preps and a tilted bridge is shown to
  have NO acceptable shared axis (a whole-hemisphere sweep + the suggested axis
  both leave a residual on at least one abutment).
- **`suggestSharedAxis(mesh, bvh, regions, options?)`** — the bridge axis
  suggestion: `suggestInsertionAxisForRegions` (REUSED verbatim) + a uniform
  `assessSharedAxis` readout at the suggested common axis.

Per-abutment fit surfaces are built with the SAME P4 `buildInnerSurface` (a
bridge abutment intaglio IS a crown intaglio) against the SHARED axis — no new
kernel op there; the bridge-specific choice (the shared axis) lives in the stage
(`cad-pipeline/stages/bridgeAbutmentSurfaces.ts`) + worker
(`kernel-workers/jobs/bridgeAbutmentSurfaces.ts`). Pure Float64, no manifold-3d
boundary, no new approximation; regression-pinned by its own analytic exact-zero
/ tilt-residual / determinism tests (bridge/sharedAxis.test.ts) + the
shared-vs-own-axis + self-consistency + margin-fit tests
(bridge/abutmentInnerSurface.test.ts); no `kernel-ops.json` pin added — same
"brand-new op, minor bump, existing goldens byte-identical" precedent as
0.9.0-0.21.0's pure-Float64 ops.

## [0.21.0] — Phase 5 Task 7: onlay cusp coverage — `cavity/cuspCoverage.ts` (`identifyCuspRegions`, `extendOutlineOverCusp`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.20.0]`.** A brand-new op only; no existing
op's algorithm or output changed. In `test/golden/crown-acceptance.test.ts`
(byte-pinned stage hashes, not a `test-fixtures/` file), all FIVE geometry stage
pins are verified byte-identical to 0.20.0; only the `crown-standin-qc` pin
changed, MECHANICALLY and metadata-only — the `QcReport` embeds `kernelVersion`
(cad-pipeline/gates/report.ts), so `hashQcReport` tracks every version bump even
with every measured value and geometry hash unchanged (the same mechanical churn
documented at 0.16.0-0.20.0; the unchanged geometry pins are the proof the qc
diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/cavity/cuspCoverage.ts` (an ONLAY = an inlay on an
extended outline; the extended outline feeds the WHOLE T3–T6 cavity pipeline
UNCHANGED):

- **`identifyCuspRegions(mesh, insertionAxis, options?)`** — geometric cusp
  detection: local along-axis height (`pos·â`) maxima on the OCCLUSAL
  (axis-facing) surface, each grown into a cusp region by a descending flood,
  filtered by a documented prominence. Returns cusps sorted by tip height
  descending. On the MOD onlay fixture: exactly two — the intact LINGUAL cusp
  and the reduced BUCCAL crest (the coverage-margin ridge) — closed-form
  checkable. New error `NoCuspFoundError`.
- **`extendOutlineOverCusp(mesh, baseOutline, insertionAxis, coveredCuspTriangleIndices)`**
  — the outline extension: the extended cavosurface ring is the single BOUNDARY
  LOOP of `cavityRegion ∪ coveredCuspRegion` (the coverage SELECTION unions the
  covered cusp's occlusal surface into the restoration; the shared cavity/cusp
  edges become interior and vanish, splicing the cavity outline and the cusp
  crest into one ring). Deterministic (committed sha256 in cuspCoverage.test.ts);
  reproduces the fixture `onlayOutline` EXACTLY. New error `CoverageBoundaryError`.

Pure Float64, no manifold-3d boundary; same "brand-new op, minor bump, existing
goldens byte-identical" precedent as 0.9.0-0.20.0's pure-Float64 ops
(regression-pinned by its own analytic closed-form / determinism / committed-
sha256 tests in cavity/cuspCoverage.test.ts; no `kernel-ops.json` pin added).

New downstream plumbing (no numerical change to any existing op): the
`cuspCoverageThickness` cad-pipeline gate (the ONLAY covered-cusp REGION-SCOPED
`cuspCoverageMinThicknessMm` min-wall check — samples classified covered-cusp vs
body by a coverage-divider half-space, the wedge band excluded, the sampling
margin subtracted; wired into `runInlayQc` for onlays carrying coverage). The
end-to-end onlay acceptance (`test/golden/onlay-acceptance.test.ts`) is
genuinely coupled (the extend-over-cusp output IS the pipeline outline);
REVIEWER NOTE: it ACKNOWLEDGES the seating gate — the covered-cusp reduction
bevel meets the cavity wall at a SHARP CORNER on the deliberately un-filleted
analytic fixture, and the marching-cubes offset intaglio cuts inside the
gap-radius corner arc there (arc radius ≈ cement gap 0.08 mm, barely above the
0.06 mm cell) → a ~0.06 mm³ die-into-wall interference, journaled + reported,
never weakened. The acknowledgment is SCOPED in the committed suite: the
interference is asserted BOUNDED (< 0.1 mm³) and LOCALIZED at the junction band
(≥90% of intersection vertices; centroid pinned; any buccal off-band vertex must
lie ON the outline-crest marginal-seal locus) so a grown/spread interference — a
real defect — re-fails. Corner-sharpness CAUSATION is measured falsifiably (the
fixture's `junctionChamferMm` single-cut chamfer: sharp 6.165e-2 → c=0.2
3.237e-2 → c=0.4 3.093e-2 mm³, monotone, residual at the same locus); FULL
removal by a true large-radius fillet remains an OPEN GEOMETRY ITEM (untested —
the fixture's 0.66 mm buccal wall leaves no room for a large-radius fillet).

## [0.20.0] — Phase 5 Task 6: inlay/onlay shell — `cavity/inlayShell.ts` (`constructInlayShell`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.19.0]`.** A brand-new op only; no existing
op's algorithm or output changed. `constructInlayShell` is NOT added to
`kernel-ops.json` (like the crown `constructShell`, its output crosses the
manifold-3d Float32 WASM boundary via `cleanupMesh`, so its determinism is
pinned instead by a committed sha256 in `cavity/inlayShell.test.ts`, GUARDED by
the installed manifold-3d version — the same manifoldVersion-guard the
crown-acceptance qc pin uses; a manifold-3d build change is caught there, never
mistaken for a kernel regression). In `test/golden/crown-acceptance.test.ts`
(byte-pinned stage hashes, not a `test-fixtures/` file), all FIVE geometry stage
pins are verified byte-identical to 0.19.0; only the `crown-standin-qc` pin
changed, MECHANICALLY and metadata-only — the `QcReport` embeds `kernelVersion`
(cad-pipeline/gates/report.ts), so `hashQcReport` tracks every version bump even
with every measured value and geometry hash unchanged (the same mechanical churn
documented at 0.16.0-0.19.0; the unchanged geometry pins are the proof the qc
diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/cavity/inlayShell.ts`:

- **`constructInlayShell(fitMesh, patchMesh, hooks?)`** — assembles the inlay/
  onlay SOLID from the Task-3 fit surface (an open cup) and the Task-4/5 occlusal
  patch (an open cap), joined along their SHARED cavity-outline ring. Because
  both surfaces carry that ring as their single open boundary BIT-EXACT (engineered
  across Task 3/4/5), the stitch is a DIRECT DETERMINISTIC WELD (`weldVertices`,
  exact-coordinate dedup), NOT a boolean union — preferred for accuracy: a boolean
  would re-tessellate the margin through the manifold-3d Float32 boundary and
  perturb the ≤10 µm marginal seal, whereas the weld keeps every input vertex at
  its exact Float64 leader position, so the Task-3 margin fit and Task-4 seam
  dihedral survive assembly byte-for-byte. The shared-ring assumption is VERIFIED
  first (each surface exactly one boundary loop; the two loops' bit-exact
  coordinate sets equal) — a perturbed/mismatched ring throws
  `InlayShellRingMismatchError` BEFORE welding (falsifiable). The welded surface
  is consistently oriented, pinned outward, and re-validated + cleaned through the
  manifold-3d wrapper (`cleanupMesh` throws `NonManifoldInputError` on a non-2-
  manifold result); `analyzeMesh` then re-checks watertight + single-component,
  throwing `InlayShellNotWatertightError` otherwise — a non-watertight stitch can
  never masquerade as a shell. Deterministic (same inputs + manifold-3d version →
  byte-identical shell). New errors: `InlayShellOpenBoundaryError`,
  `InlayShellRingMismatchError`, `InlayShellNotWatertightError`.

## [0.19.0] — Phase 5 Task 5: Class II proximal box contact adaptation — `cavity/proximalContact.ts` (`adaptProximalContacts`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.18.0]`.** A brand-new op only; no
existing op's algorithm or output changed (`buildOcclusalPatch` gains the
ADDITIVE `proximalFaces` result field — pure extra output from already-computed
internals; its patch-mesh bytes and committed sha256 pin in
cavity/occlusalPatch.test.ts are unchanged, which that test proves). In
`test/golden/crown-acceptance.test.ts` (byte-pinned stage hashes, not a
`test-fixtures/` file), all FIVE geometry stage pins are verified
byte-identical to 0.18.0; only the `crown-standin-qc` pin changed,
MECHANICALLY and metadata-only — the `QcReport` embeds `kernelVersion`
(cad-pipeline/gates/report.ts), so `hashQcReport` tracks every version bump
even with every measured value and geometry hash unchanged (the same
mechanical churn documented at 0.16.0-0.18.0; the unchanged geometry pins are
the proof the qc diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/cavity/proximalContact.ts`:

- **`adaptProximalContacts(patchMesh, adaptations, options?)`** — the inlay's
  proximal faces (the Task-4 patch's break-through faces) adapt to the
  neighbouring teeth at the profile's target penetration
  (`proximalContactPenetrationMm`, passed in by the stage), one adaptation per
  box (mesial + distal). Mechanism: a dedicated per-box 1-D BUMP displacement
  of the proximal face's occlusal top rim (the patch's proximal cross-section
  column interior) — chosen over a region-scoped RBF because (1) the hard
  invariant is a BYTE-IDENTICAL outline ring and the bump pins by
  construction (the pinned set is never written) where an RBF pins only to
  solver precision; (2) the deformation space is one curve per box; (3) a
  `seamAnchorBandMm` zero-displacement band at both rim ends pins the entire
  seam-boundary-triangle support, so the re-measured seam dihedral is exactly
  the pre-adaptation value (proven, not assumed — the tests re-measure).
  The driven rim vertex's travel is a FIXED-iteration (4) Newton root-find on
  the neighbour's signed distance along a fixed approach direction, clamped
  to ±`maxTravelMm` (1.5 default, documented): an unreachable target clamps
  and reports `clampBound` + an honestly-large MEASURED residual. Achieved
  contact is GENUINE (closest-point of the adapted face vs the neighbour
  mesh, never a prescription re-read); `@errorBound` = max over boxes of
  max(contact residual, face-wide residual), conservative. One documented
  deviation from P4's `refineContactTarget`: the approach direction is
  negated for a pre-penetrating start so the Newton update converges in both
  regimes (P4 assumed an outside start).
- Closed-form residual on the synthetic planar-neighbour case: 0 nm (mesial +
  distal, gaps 0.05-0.4 mm swept) — fp-exact Newton on a planar face; the
  documented general bound is the measured residual itself, carried per box.

New downstream plumbing (no numerical change to any existing op): the
`cavityProximalContact` worker job (kernel-workers; seam-before → adapt →
seam-after, coarse progress + cancellation, byte-identical to direct kernel
calls) and the `runCavityProximalContactStage` cad-pipeline stage (ONE
journaled op `cavityProximalContact.adapt`; FDI neighbours pair to patch faces
geometrically; per-box residuals + seam before/after + clamp warning
journaled; `errorBoundMm` carried).

## [0.18.0] — Phase 5 Task 4: occlusal patch + G1 boundary blend — `cavity/occlusalPatch.ts` (`buildOcclusalPatch`) + `cavity/seamDihedral.ts` (`measureSeamDihedral`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.17.0]`.** Brand-new ops only; no existing
op's algorithm or output changed. In `test/golden/crown-acceptance.test.ts`
(byte-pinned stage hashes, not a `test-fixtures/` file), all FIVE geometry
stage pins are verified byte-identical to 0.17.0; only the `crown-standin-qc`
pin changed, MECHANICALLY and metadata-only — the `QcReport` embeds
`kernelVersion` (cad-pipeline/gates/report.ts), so `hashQcReport` tracks every
version bump even with every measured value and geometry hash unchanged (the
same mechanical churn documented at 0.16.0/0.17.0; the unchanged geometry pins
are the proof the qc diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/cavity/occlusalPatch.ts` + `cavity/seamDihedral.ts`:

- **`buildOcclusalPatch(mesh, cavityOutline, insertionAxis, options?)`** — the
  inlay/onlay OUTER surface: an occlusal anatomy patch over the cavity opening
  whose boundary loop is EXACTLY the dedup'd cavity outline (the same bit-exact
  ring the Task-3 fit surface skirts to, so Task 6 can stitch them into the
  shell), G1-blended into the surrounding intact tooth along the OCCLUSAL SEAM
  segments. **The seam/free partition** is resolved geometrically and matches
  the fixture's closed-form labels: for each outline edge the SURROUNDING
  (non-cavity, from `classifyCavityRegions`) tooth triangle's outward normal is
  projected on the axis — `≥ cos(SEAM_SURROUNDING_MAX_ANGLE_DEG=60°)` ⇒ an
  occlusal SEAM (the cusp inclines, ~0.9 on the fixture); otherwise a proximal
  FREE break-through edge (the cut faces, ~0). **The blend** is a per-station
  cubic-Hermite buccolingual cross-sweep: the two occlusal margin runs give
  paired buccal/lingual station points, and each cross-section is a cubic
  Hermite along the axis whose endpoint positions are the exact outline points
  and whose endpoint TANGENTS equal the surrounding tooth surface tangent
  (recovered from the surrounding facet normal) — so the patch is G1 with the
  tooth AT the seam analytically. The interior dips into a mesiodistally-running
  central groove (a MODEST PROCEDURAL placeholder, like the tooth library, NOT
  patient anatomy — provenance documented honestly). The proximal FREE
  boundaries are the proximal face zipped (monotone arc-length) from the
  occlusal marginal ridge down to the exact outline U — no G1 constraint (there
  is nothing to be continuous with), never in the G1 measurement.
- **`measureSeamDihedral(patchMesh, toothMesh, seamEdges, options?)`** — the
  blend-INDEPENDENT G1 measurable: for each seam edge, the angle between the
  patch boundary triangle's outward normal and the surrounding tooth triangle's
  outward normal across that edge; returns max + mean + per-segment breakdown.
  Validated on CLOSED-FORM inputs (a flat patch meeting a plane → 0° exactly;
  two flat strips at a known wedge β → β exactly; a flat disk cap meeting a
  UV-sphere zone → the colatitude, converging as the mesh refines) BEFORE it
  judges any blend, and FALSIFIABLE (a large angle reads large; the fixture flat
  lid reads ~24.8°). Consumed by cad-pipeline's `seamDihedralGate` (< 5° phase
  acceptance; seam ONLY — free segments never dilute the value; an empty seam
  set FAILS, never a silent pass).

`@errorBound`: SEAM G1 is EXACT in the continuous limit (the Hermite endpoint
tangent equals the sampled surrounding tooth tangent); the only residual in the
MEASURED seam dihedral is discretization O(‖ζ″‖·Δt) with Δt = 1/`crossSegments`
(computed a-priori as `seamDihedralBoundDeg` and measured — ~0.46° on the
default fixture at `crossSegments = 48`, driven → 0 by refinement). A curvature
term enters only for a doubly-curved surrounding surface (0 on the fixture's
ruled cusp inclines). The proximal free boundary adds no seam-fit error and its
rim vertices ARE the outline points (bit-exact).

Pure Float64, deterministic, no manifold-3d boundary. Same "brand-new op, minor
bump, existing goldens byte-identical" precedent as 0.9.0–0.17.0's pure-Float64
ops: **no `kernel-ops.json` pin added** — regression-pinned by their own analytic
closed-form / determinism / committed-sha256 tests in
`cavity/occlusalPatch.test.ts` (partition matches the closed-form labels, patch
boundary == outline bit-exact, MEASURED seam dihedral < 5° on the MOD fixture +
onlay variant, the FALSIFIABLE flat-lid failure, committed result-hash) +
`cavity/seamDihedral.test.ts` (the closed-form measurement validation). A worker
job (`kernel-workers/jobs/cavityOcclusalPatch.ts`, coarse progress + cancel)
mirrors the cavity inner-surface job.

## [0.17.0] — Phase 5 Task 3: inlay/onlay inner (fit) surface — `cavity/innerSurface.ts` (`buildCavityInnerSurface`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.16.0]`.** Brand-new op only; no existing
op's algorithm or output changed. In `test/golden/crown-acceptance.test.ts`
(byte-pinned stage hashes, not a `test-fixtures/` file), all FIVE geometry
stage pins are verified byte-identical to 0.16.0; only the `crown-standin-qc`
pin changed, MECHANICALLY and metadata-only — the `QcReport` embeds
`kernelVersion` (cad-pipeline/gates/report.ts), so `hashQcReport` tracks every
version bump even with every measured value and geometry hash unchanged (the
same mechanical churn documented at 0.16.0; the unchanged geometry pins are the
proof the qc diff is the version string alone, not numerical drift).

Adds `packages/kernel/src/cavity/innerSurface.ts`:

- **`buildCavityInnerSurface(mesh, params, hooks?)`** — the inlay/onlay inner
  (fit) surface: the two-zone cement-gap offset OFF THE CAVITY SURFACE
  (`marginalGapMm` near the outline ≤ `spacerStartMm`, `cementGapMm` above, C1
  smoothstep blend) + a **solid undercut blockout** (draft-close along the
  insertion axis, so re-scanning the result finds ZERO undercut by
  construction) + a **skirt** stitching the fit-surface boundary EXACTLY onto
  the cavity-outline polyline (the ≤10 µm margin-fit acceptance currency). The
  fit surface is the level set `F(x) = signedDistance(x) − gap(h(x)) = 0`, `gap`
  mm OUTSIDE the closed tooth-with-cavity solid on the void side — the SAME
  operation as the crown intaglio (`buildInnerSurface`), restricted to the
  cavity ROI.
- **Heavy reuse of the P4 crown machinery** (imported, not re-implemented):
  `twoZoneGapField` + the FOOTPOINT height field `distanceToClosedPolyline`
  (offset/innerSurfaceOffset.ts) and the axis-frame rotation + footprint mask +
  `skirtToMargin` zipper + `flipOutwardIfNeeded` (offset/innerSurfaceSolid.ts,
  whose shared helpers are now `export`ed for this reuse — a pure `export`
  addition, so every crown output stays byte-identical). The draft-close
  running-minimum direction is VERIFIED identical to the crown's (both withdraw
  along +Z), not assumed — pinned falsifiably (see below).
- **The ONE genuine difference from the crown, extended not forked: the CROP.**
  The crown crops with one horizontal plane just beyond a roughly-planar margin;
  a true MOD cavity outline is highly non-planar and BREAKS THROUGH the proximal
  faces (opening in +Z AND ±X), which a single plane cannot separate. Instead
  this op crops by the SAME footpoint height field the gap uses — a cell whose
  footpoint is within `SKIRT_BAND = maxGap + 3·pitch` of the outline is set to
  the `+Inf` no-data sentinel — cutting a thin, outline-shape-agnostic band
  around the entire 3-D outline at once and leaving a clean single-loop patch
  the skirt spans to the exact outline. Documented in the module doc + the
  reviewer notes.

`@errorBound`: offset MAGNITUDE bound inherited verbatim from the crown op —
flat marginal/cement zones `pitchMm/2 + eps_f32`, blend zone
`(1+Lgap)/(1−Lgap)·pitchMm/2 + eps_f32` (`Lgap = 1.5·(cementGap−marginalGap)/
blendWidth`); the footpoint height-field evaluation eliminates the
grid-vs-footpoint term; the blockout adds a pitch-scaled draft-fill POSITION
error; the skirt adds no margin-fit approximation (its rim vertices ARE the
outline points). Margin-fit + self-consistency residuals are MEASURED and
reported by the tests/gate.

Pure Float64, deterministic, no manifold-3d boundary. Same "brand-new op,
minor bump, existing goldens byte-identical" precedent as 0.9.0–0.16.0's
pure-Float64 ops: **no `kernel-ops.json` pin added** — the op is
regression-pinned by its own analytic tests in
`cavity/innerSurface.analytic.test.ts`: measured offset accuracy in the cement
and marginal zones within the documented bound, **margin fit ≤ 10 µm on the
cavity outline** (default + onlay variant), a committed sha256 result-hash
(determinism), and the FALSIFIABLE self-consistency pair — **whole-mesh ZERO
undercut on the drafted fixture AND the blockout demonstrably filling the
negative-taper variant's undercut** (whose un-blocked offset scans nonzero,
proving the blockout does real work). A worker job
(`kernel-workers/jobs/cavityInnerSurface.ts`, progress + cancel) mirrors the
crown inner-surface job.

## [0.16.0] — Phase 5 Task 2: cavity region analysis — the `cavity/` module (`classifyCavityRegions`, `scanCavityUndercut`)

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.15.0]`.** Brand-new ops only; no existing
op's algorithm or output changed. In `test/golden/crown-acceptance.test.ts`
(byte-pinned stage hashes, not a `test-fixtures/` file), all FIVE geometry
stage pins are verified byte-identical to 0.15.0; only the `crown-standin-qc`
pin changed, MECHANICALLY and metadata-only — the `QcReport` embeds
`kernelVersion` (cad-pipeline/gates/report.ts), so `hashQcReport` tracks every
version bump even with every measured value and geometry hash unchanged. The
unchanged geometry pins are the proof that qc diff is the version string
alone, not numerical drift.

Adds `packages/kernel/src/cavity/regions.ts`:

- **`classifyCavityRegions(mesh, cavityOutline, insertionAxisUnit, options?)`**
  — classifies the cavity surface ENCLOSED by the cavity outline (the margin
  currency: a dense, closed, on-mesh ring, run through the reused
  `marginLoopPolyline` for dedup/closure) into **floor / axial walls /
  proximal-box walls** relative to the insertion axis. Method (that module's
  doc has the full derivation): outline points snapped to mesh vertices
  (bit-exact key lookup, nearest-vertex fallback within `MESH_WELD_EPSILON_MM`);
  the resulting closed EDGE ring separates the closed 2-manifold into exactly
  two components (barrier flood fill); the CAVITY is the side whose
  area-weighted outward-normal sum (reused `regionAreaWeightedNormalSum`)
  opens along the axis. Floor = `normal·axis ≥ cos(floorMaxAngleDeg)`
  (default 45° — a documented ALGORITHM parameter, echoed in the result for
  journaling); proximal boxes = floor components stepping down ≥
  `floorStepMinMm` (default 0.5 mm) from the reference (highest) floor level
  with a well-defined axis-perpendicular proximal direction; box walls = the
  wall half-space at/beyond each box's pulpal step along that direction.
  Every region is returned in the `AxisRegion` currency (triangle-index
  subsets, sorted — Phase 5 Task 5 consumes the box regions directly).
- **`scanCavityUndercut(mesh, bvh, cavityRegion, axisUnit, options?)`** — the
  P3 `undercutScanIndices` primitive scoped to the cavity region (a cavity's
  undercut = its wall subset facing-away/occluded along the axis), plus the
  sorted mesh-triangle-id list of undercut triangles.

Pure Float64, deterministic, no manifold-3d boundary. Same "brand-new op,
minor bump, existing goldens byte-identical" precedent as 0.9.0–0.15.0's
pure-Float64 ops: **no `kernel-ops.json` pin added** — the op is
regression-pinned by its own closed-form analytic tests (per-region triangle
counts + zero misclassified triangles against the MOD-cavity fixture's
constructed answer, across property-varied parameters) and a committed
sha256 result-hash test in `cavity/regions.test.ts`. The undercut scan is
pinned BOTH ways (falsifiable zero: exactly 0 undercut triangles on the
drafted fixture AND exactly the 20m drafted-wall triangles detected on the
negative-taper variant). No worker job: measured sub-millisecond on the
fixture (see `.superpowers/sdd/p5-task-2-report.md`) — far under the >~10 ms
worker threshold; re-measure when a pipeline stage runs it on a large real
scan.

## [0.15.0] — Phase 4 Task 12b: morph→shell coupling robustness — `shell/healOuterAnatomy.ts` (`healOuterAnatomy`) + `shell/shell.ts` `constructShell` robust trim

**No `kernel-ops.json` / `*.golden.json` fixture hash changed — every pinned
fixture hash is byte-identical to `[0.14.0]`.** The DELIBERATE golden change is
the byte-pinned crown-acceptance STAGE hashes in
`test/golden/crown-acceptance.test.ts` (not a `test-fixtures/` file): the standin
now feeds the MORPHED outer through the heal into the shell — the genuine coupled
`die→inner→place→morph→HEAL→shell→sculpt→qc` lineage — so the anatomyPlacement,
morphing, shell, freeform and qc stage hashes all shifted (only innerSurface, the
same die/intaglio, is byte-identical). That change is guarded by the test's own
`EXPECTED_KERNEL_VERSION` (bumped here to `0.15.0`) + the manifold-3d-version
guard.

**Why this task:** Task 12's diagnostic proved a CLEAN, well-formed RBF-morphed
closed tooth was REJECTED by `constructShell` even though the byte-identical
un-morphed tooth built — a morph→shell coupling robustness gap independent of
scan quality, so NO input (clean or real) built a crown through the genuine
coupled path. 12b closes it.

- **NEW op — `healOuterAnatomy(outerMesh, { pitchMm })`** — a deterministic HEAL
  of the morphed OUTER anatomy between morph (T6) and shell (T7). It SDF-re-meshes
  the closed morphed outer at the zero level set (the exact `offset/offsetMesh.ts`
  pipeline at `distanceMm = 0`): a marching-cubes iso surface is ALWAYS a clean,
  oriented, watertight 2-manifold with no self-intersections and no degenerate
  triangles, so the RBF morph's folds/slivers (invisible to halfedge
  watertightness) are healed BY CONSTRUCTION. Heals only the OUTER; the intaglio
  (the ≤10 µm fit surface) is a separate mesh, never passed here, stitched to its
  EXACT margin as before. `@errorBound = pitchMm/2 + eps_f32` (inherited from
  `offsetMesh` at distance 0): every point of the healed outer — including the
  occlusal/proximal CONTACT loci — is within this of the morph's surface, so the
  morph's achieved contacts shift by at most this bound (surfaced to QC). Pure
  reuse of the offset pipeline ⇒ deterministic (same mesh + pitch + manifold-3d
  version ⇒ byte-identical); regression-pinned by `shell/healOuterAnatomy.test.ts`
  (a self-intersecting folded sphere → clean valid solid; determinism; fidelity),
  no `kernel-ops.json` pin (same additive-op precedent as 0.9.0–0.14.0).
  HONEST LIMIT: an EXTREME through-and-out fold can defeat the marching-cubes
  reconstruction itself (NonManifoldInputError) — the heal rescues clean/mild
  morphs, not arbitrarily-degraded ones (see the real tooth-11 outcome below).

- **CHANGED op — `constructShell`'s CLOSED-outer trim** (`trimClosedOuterToMargin`):
  replaced the fragile centroid-DISCARD (which assumed a clean cervical ring at
  the finish-line plane) with a robust plane-CLIP (Sutherland–Hodgman, splitting
  crossed triangles with sorted-vertex-index-keyed shared split vertices → a
  2-manifold cut, never a T-junction) at a plane a small `marginTrimOffsetMm`
  (new optional param, default `DEFAULT_MARGIN_TRIM_OFFSET_MM = 0.05 mm`) OCCLUSAL
  to the finish line. This was the DOMINANT proximate cause of the coupling gap:
  a real morphed outer's cervical surface WIGGLES across the exact margin plane
  (non-anchor cervical vertices move sub-margin), so a cut AT the finish line
  fragments into many boundary loops → a non-manifold stitch; a cut a hair above
  lands on the clean axial wall → exactly one cervical rim → a watertight stitch.
  Only the OUTER is cut, ABOVE the finish line; the intaglio's ≤10 µm marginal
  seal is untouched (measured: the confirmed margin points stay on the shell
  surface to ≤10 µm — 0.000 µm on the standin). `@errorBound`: the outer shape
  within `marginTrimOffsetMm` of the finish line is replaced by the ruled seam
  band (a marginal collar ≤ 50 µm tall) — above the finish line, outward of the
  intaglio, never perturbing the fit surface.
  **The `kernel-ops.json` `constructShell` golden is BYTE-IDENTICAL**: its fixture
  passes an already-OPEN dome, which skips the trim entirely — only the
  closed-outer path changed.

Result: the flipped diagnostic (`test/golden/morph-shell-coupling.test.ts`) — a
clean morph now BUILDS a watertight, single-component crown through
morph→heal→shell with margin-fit 0.000 µm — and the genuinely-coupled standin
acceptance (all gates pass on the morph-derived shell) prove the coupled
end-to-end crown on clean input. The REAL arch-case-01 tooth-11 STILL blocks
(coupled morph→heal→shell → NonManifoldInputError), now attributable to SCAN
QUALITY (a degraded ~1.64 mm-seal / clamped ~2.47 mm-contact morph beyond
healing), not the coupling — the same tracked-pending pattern as Phase 3.

## [0.14.0] — Phase 4 Task 8: freeform sculpting brushes — `sculpt/sculpt.ts` (`applySculptStroke` / `applySculptGesture` / `computeShellLock`)

**No golden hash changed — every existing `kernel-ops.json`/`*.golden.json`
hash is byte-identical to `[0.13.0]`.** One new kernel module, `sculpt/sculpt.ts`,
adding deterministic add/remove/smooth sculpting brushes for the crown shell
(Task 7), with the FIT SURFACE (inner intaglio + margin + margin-band seam)
LOCKED by default so Task 4's ≤10 µm marginal fit survives sculpting. The ops are
pure Float64 (no manifold-3d boundary), so — like 0.9.0–0.12.0's additive ops —
they add NO `kernel-ops.json` pin; they are regression-pinned by their own
determinism / committed-hash / analytic tests (`sculpt/sculpt.test.ts`). The
minor bump follows the standing "brand-new op ⇒ minor bump + changelog"
discipline even though no pinned hash moved.

- **`applySculptStroke`** — applies ONE stroke `{center, radiusMm, strength,
brush}` to a mesh, displacing only NON-locked (outer) vertices. The RADIAL
  FALLOFF is the C1-smooth bump `falloff(t) = (1 − t²)²` for `t = d/radius ∈
[0,1]` (value 1/slope 0 at the centre, value 0/slope 0 at the rim — no crease).
  With `n_v` the pre-stroke area-weighted UNIT vertex normal (snapshotted ONCE,
  so all displacements in a stroke are computed from the same state and are
  order-independent): **add** displaces `+n_v·strength·falloff`, **remove**
  `−n_v·strength·falloff`, **smooth** moves each vertex toward its one-ring
  centroid by `L_v·clamp01(strength)·falloff` (`L_v` = umbrella/Laplacian from
  the pre-stroke snapshot — REDUCES local curvature, Taubin λ-step). `strength`
  is the peak displacement (mm) at the centre for add/remove, a peak blend
  fraction [0,1] for smooth.
- **Fold guard / safe-displacement bound** — a brush only displaces existing
  vertices (no re-triangulation), so the shell's TOPOLOGICAL watertightness
  (manifold-edge / boundary-edge / component structure) is preserved BY
  CONSTRUCTION and re-validated with `analyzeMesh`. The tractable geometric
  failure — a triangle incident to a moved vertex folding to a sliver / flipping
  — is guarded: over the affected triangles, the largest global scale `s ∈ (0,1]`
  at which every affected triangle keeps ≥ `minAreaFraction` (default 0.1) of its
  original area projected on its original normal is found by deterministic
  bisection; the stroke is applied at that `s` (`s = 1` unclamped, `s < 1`
  reported as clamped). This guards LOCAL folds exactly; it does NOT prove the
  absence of a GLOBAL self-intersection between two distant moving patches (out
  of reach of a bounded local-normal displacement on a smooth shell — surfaced
  honestly, not claimed away). Displacement along the vertex normal on a convex
  surface only inflates (safe); the guard binds on tangential (smooth) and
  through-surface (strong remove) motion.
- **`computeShellLock`** — identifies the LOCKED fit surface on the ACTUAL shell
  (robust to the manifold-3d cleanup that reorders the shell's vertices, so the
  `constructShell` triangle-range breakdown is unusable post-cleanup): base lock
  = every shell vertex within `lockInnerEpsilonMm` (default 20 µm — far below the
  0.5 mm min wall, far above the < ~1 µm Float32 cleanup round-trip) of the inner
  intaglio surface (the whole intaglio incl. its exact margin rim); plus an
  optional margin-polyline band; then `seamRingGrowth` (default 2) topological
  one-ring growth steps — the outer cervical rim is stitched DIRECTLY to the
  inner margin rim by the seam, so growth reaches it, guaranteeing every seam
  triangle has all-locked corners and the seam ribbon never moves. Result: the
  ≤10 µm margin fit is preserved because the inner/margin/seam vertices are
  byte-identical before/after any stroke (proven in the tests: margin fit stays
  0.00 µm after a stroke centred on the margin).
- **`applySculptGesture`** — the coalesced, journaled, replayable unit: applies
  an ordered stroke sequence, each to the previous result, with the SAME lock
  frozen throughout (vertex topology is constant so the mask stays valid), and
  re-validates watertight ONCE at the end. Same `(mesh, strokes, locked,
options)` ⇒ byte-identical mesh, so replaying the journaled strokes reproduces
  the sculpt bit-for-bit (CLAUDE.md invariant 2). Overlapping strokes apply in
  journaled order (order-dependent, deterministically). Measured < 3 ms/stroke on
  a ~3.3 k-vertex shell (< 50 ms interactive budget). Consumed by
  `cad-pipeline`'s freeform stage (`stages/sculpt.ts`, journaled as
  `freeform.sculpt`) and the `applySculptStroke` worker job.

## [0.13.0] — Phase 4 Task 7: shell construction — `shell/shell.ts` (`constructShell` + `measureWallThickness` + `autoThickenOuter`)

**One NEW golden pin added (`constructShell`); every OTHER existing golden hash
is byte-identical to `[0.12.0]`** (verified via the regeneration diff — only the
new `constructShell` entry was added to `test-fixtures/golden/kernel-ops.json`,
op count 20 → 21). One new kernel module, `shell/shell.ts`:

- **`constructShell`** — joins the morphed OUTER anatomy (Task 6) and the
  intaglio INNER surface (Task 4) into a SINGLE WATERTIGHT crown shell. The
  Task-6 morphed tooth is a CLOSED watertight solid (it inherits the placed
  library tooth's topology), so `constructShell` first TRIMS it to an open-
  cervical dome at the margin (`trimClosedOuterToMargin`: discard triangles on
  the apical side of the margin-centroid plane ⟂ the insertion axis) — this is
  the pipeline connection (closed morphed tooth → watertight shell, unblocking
  Task 12). Only the OUTER is cut; the inner intaglio is stitched to its EXACT
  margin rim, so the ≤10 µm marginal seal is preserved untouched (measured: the
  confirmed margin lies 0.00 µm from the resulting shell). A pre-opened dome
  (one cervical rim already) skips the trim. Both surfaces then share the
  crown's finish-line edge: the outer dome open at its CERVICAL rim, the inner
  cup open at the MARGIN rim (== the confirmed margin polyline). The
  two rims are bridged by a **margin-band seam** — a ruled annulus stitched with
  the same deterministic azimuth-fraction zipper `offset/innerSurfaceSolid.ts`'s
  skirt uses (strictly monotone, robust to a jagged marching-cubes rim),
  generalizing `margin/band.ts`'s `marginLoopMesh` (a loop↔its-own-offset ribbon)
  to bridge the two DISTINCT rims a real crown has. The stitched closed 2-manifold
  is then passed through the **manifold-3d wrapper** (`boolean/manifold.ts`'s
  `cleanupMesh`), which validates the oriented-2-manifold invariant + collapses
  degenerate slivers, and the result is re-validated watertight + single-component
  (`analyzeMesh`), throwing `ShellNotWatertightError` otherwise — a non-watertight
  stitch can never masquerade as a shell.
- **`measureWallThickness`** — minimum wall thickness as the inner↔outer closest-
  surface distance. Every triangle of BOTH surfaces is GRID-SAMPLED at ≤
  `maxSampleSpacingMm` (default 0.1 mm — not just at vertices), so a thin spot
  BETWEEN vertices cannot be missed; the min is over both directions. Two error
  sources handled separately: the straight-line distance is a lower bound on the
  through-material thickness (that dimension over-reports thinness), and the
  discrete-sampling gap (the DANGEROUS direction) is bounded by the sample
  spacing and reported as `sampleSpacingMm`, which `minWallThicknessGate`
  SUBTRACTS from the measured minimum before comparing to the threshold — so a
  wall that could be thinner than the threshold within sampling error FAILS.
  Occlusal vs axial classification via the insertion axis.
- **`autoThickenOuter`** — user-invoked, bounded, deterministic outward
  displacement of OUTER vertices whose local wall is below the profile minimum
  (directly away from the nearest inner point; total displacement capped at
  `maxDisplacementMm`), with a small overshoot + fixed convergence passes to clear
  the discretization gap. Never thins anything; reports clamped (bound-limited)
  vertices rather than silently over-ballooning.

**Why `constructShell` IS a `kernel-ops.json` pin (unlike 0.9.0–0.12.0's
additive-only ops):** its output crosses the manifold-3d WASM boundary
(`cleanupMesh`), so its hash depends on the manifold-3d BUILD — exactly the
`union`/`subtract`/`intersect` situation. Pinning it in the manifoldVersion-
guarded `kernel-ops.json` snapshot means a manifold-3d upgrade that changes the
shell hash surfaces AS a manifold-version diff (caught by
`test/golden/kernel-ops.test.ts`'s dedicated version-match assertion), not a
spurious kernel regression. The two pure-Float64 ops (`measureWallThickness`,
`autoThickenOuter`) are regression-pinned by their own analytic + determinism
tests (`shell/shell.test.ts`), not a `kernel-ops.json` entry.

## [0.12.0] — Phase 4 Task 6: adaptation/morphing — `rbf/` (deterministic dense solver + RBF interpolant) + `anatomy/morph.ts` (contact-driven RBF morph)

**NEW ops, no existing golden hash changed.** Every committed golden
(`test-fixtures/golden/kernel-ops.json`, intake/curvature/offset/margins) is
byte-identical to `[0.11.0]` — this bump is purely additive. Two new kernel
modules:

- **`rbf/solve.ts`** — `solveDense`, a dense Float64 linear solver via Gaussian
  elimination with **partial pivoting and a deterministic tie-break** (largest
  |pivot| in the column, lowest row index on an exact tie — the same
  `>`-strict discipline as `bvh/closestPoint.ts`). A DIRECT factorization has a
  fixed arithmetic sequence with no convergence/tolerance loop, so the same
  input yields byte-identical output — the journal-reproducibility bar Task 6
  exists to hit (CLAUDE.md invariant 2). No prior linear-algebra solver existed
  in the kernel.
- **`rbf/rbf.ts`** — `fitRbf`/`evaluateRbf`/`applyRbfDisplacement`, a vector-
  valued RBF displacement interpolant: kernel **φ(r) = r** (the 3-D biharmonic
  polyharmonic spline — parameter-free, so nothing to tune could silently
  change the result) plus a **degree-1 polynomial term** (affine reproduction +
  conditional positive-definiteness). The (N+4)×(N+4) symmetric saddle system
  is solved by `solveDense`, three RHS (x/y/z) against one factorization.
- **`anatomy/morph.ts`** — `planAnatomyMorph`/`solveAnatomyMorph`/`morphAnatomy`,
  the adaptation/morphing stage: deform the placed library tooth (Task 5) so it
  makes correct **proximal** contacts (penetration = `proximalContactPenetration-
Mm`) and an **antagonist** contact (`occlusalContactMm`) — targets from the
  profile, never hardcoded — while pinning the cervical seal band as fixed
  zero-displacement anchors so Task 4's ≤10 µm marginal seal survives. Contact
  targets are driven to penetration by a FIXED-count root-find (no tolerance
  loop) against the other surface's signed-distance field; far-field anchors
  localize the deformation and make the control set unisolvent. The plan/solve
  split gives an interactive (< 500 ms) slider re-solve. The morph carries a
  MEASURED contact-residual `@errorBound` (achieved vs target penetration).

**No `kernel-ops.json` pin added.** As with 0.9.0–0.11.0, the new ops are
regression-pinned by their own analytic + determinism + committed-hash tests
(`rbf/solve.test.ts`, `rbf/rbf.test.ts`, `anatomy/morph.test.ts`) plus the
synthetic morph golden (`test/golden/anatomy-morph.test.ts`, a pinned
placed-mesh→morphed-mesh sha256 + byte determinism), not by a `kernel-ops.json`
entry. Every existing golden hash is unchanged — this bump follows the same
brand-new-op / minor-bump / existing-goldens-byte-identical precedent as
`[0.11.0]`.

## [0.11.0] — Phase 4 Task 5: anatomy placement — `anatomy/placement.ts` (deterministic transform solve + manual-override API)

**NEW op, no existing golden hash changed.** Every committed golden
(`test-fixtures/golden/kernel-ops.json`, intake/curvature/offset/margins) is
byte-identical to `[0.10.0]` — this bump is purely additive. `anatomy/placement.ts`
adds NO entry to `kernel-ops.json`: it is pure transform math (it reuses the
already-pinned `register/` primitives — `coarseAlignFromPointTriples`,
`multiplyMat4`, `composeRigid`, `applyMat4ToPoint` — and the already-pinned
`margin/band.ts` `computeMarginLoopFrame`), and is regression-pinned by its own
analytic + determinism (byte-identical transform/placed-mesh hash) tests
(`packages/kernel/src/anatomy/placement.test.ts`) rather than a golden-file
snapshot. Verified by a full `npm run test:golden` run against this bump.

### What the new op is

`solveAnatomyPlacement(input)` + `buildPlacementTransform(frame, canonical)` +
`placeMesh(mesh, transform)` place a library tooth into a case with a single
deterministic, closed-form transform solve — no iterative-tolerance
nondeterminism, no randomness/clock:

1. **Target frame from case geometry.** Occluso-gingival axis = the insertion
   axis (re-oriented toward the antagonist when present so a sign-flipped axis
   cannot place the tooth upside-down); mesial-distal axis = the mesial→distal
   neighbour-centroid line orthogonalised against it; bucco-lingual =
   `og × md` (right-handed, matching the canonical frame's `MD×BL=OG`
   convention, so buccal orientation is forced once M-D and O-G are correct).
   Origin = the confirmed margin loop's centroid (the cervical seat).
2. **Anisotropic scale.** `scaleMesialDistal` fills the proximal gap between
   the neighbours (centroid-separation fallback for crowded scans);
   `scaleOcclusoGingival` fills margin→nearest-antagonist-over-the-site
   (antagonist-absent fallback: reuse the M-D factor → undistorted uniform
   scale); `scaleBuccoLingual` reuses the M-D factor (no B-L case datum).
3. **Transform.** `M = R_target · diag(scale) · R_canonicalᵀ` — the rigid
   canonical→target rotation is recovered by the existing
   `coarseAlignFromPointTriples` (Kabsch) fed the two frames' axis-tip triples,
   the anisotropic scale composed about the origin via `multiplyMat4`. Applied
   to a COPY of the immutable library mesh (positive determinant → winding
   preserved).

Manual-override helpers (`translatePlacement`/`rotatePlacement`/
`rescalePlacement`/`solveLandmarkHandleTranslation`) return a new
`PlacementFrame` for deterministic position/rotation/scale + anatomical-handle
edits; a landmark handle re-solves to a pure origin translation that lands the
dragged landmark exactly on target.

`@errorBound` EXACT (Float64, ~1e-13 for the Kabsch frame rotation; every other
step direct arithmetic). Placement is a deterministic initial-pose heuristic,
not an approximation of a continuous quantity, so its `RestorationStageResult`
carries a `null` errorBound.

## [0.10.0] — Phase 4 Task 4: crown inner surface completed — `offset/innerSurfaceSolid.ts`'s `buildInnerSurface` (solid undercut blockout + skirt-to-margin)

**NEW op, no existing golden hash changed.** Every entry in
`test-fixtures/golden/kernel-ops.json` (and every other committed golden —
intake/curvature/offset/margins) is byte-identical to `[0.9.0]` — this bump is
purely additive: it adds one new op file (`offset/innerSurfaceSolid.ts`) and
does not touch any pinned kernel-op's inputs or code path. Verified by a full
`npm run test:golden` run against this bump.

### What the new op is

`buildInnerSurface(mesh, params)` completes the crown intaglio Task 3
(`innerSurfaceOffsetRoi`) started. It produces the FINISHED fit surface — an
open patch whose single boundary loop is exactly the confirmed margin — with
two new construction stages on top of Task 3's two-zone offset:

1. **Solid undercut blockout (draft-close).** In a frame rotated so the
   insertion axis is `+Z`, the cement-gap field `F(x) = signedDistance(x) −
gap(h(x))` is DENSELY sampled (not banded — a draft-fill wall leaves the
   thin offset band, so the running-minimum needs a correctly-signed field
   everywhere in the ROI; accuracy over speed) and draft-closed by a per-column
   running minimum `G[z] = min(F[z], G[z+1])`. The resulting `{G = 0}` surface
   is downward-closed along the axis, hence undercut-free BY CONSTRUCTION: a
   short proof (`G(x−s·d) ≤ G(x)`) shows the cavity is closed under stepping
   toward the margin, so its upper boundary is single-valued along every axis
   column (no overhang, no self-occlusion, `normal·axis ≥ 0` everywhere). The
   self-consistency test re-scans the WHOLE finished intaglio (patch + skirt +
   occlusion) with `undercutScan`: on any CLINICALLY VALID (in-taper) insertion
   axis — the die's `+Z` and an ~11.5° in-taper tilt — the ENTIRE mesh has ZERO
   undercut (measured), and the die genuinely has undercut before blockout (a
   control asserts that). This closes the P3 composite-interaction gap: the
   morphological field operation handles occlusion the display-only
   `blockoutPreview` could not. On an axis EXCEEDING the die taper (~15° — an
   UNSEATABLE axis, on which the confirmed margin itself cannot draw) the
   offset/blockout PATCH is STILL undercut-free (0 patch facing, 0 patch
   occlusion — measured); the only residual there is the marginal-seal SKIRT
   near the margin (NOT occlusal-cap self-occlusion — measured 0).

2. **Skirt-to-margin (the ≤10 µm marginal seal).** The blocked patch's open
   boundary loop is stitched onto the dense margin `resampledPoints` (CHORD-CAP,
   never anchor chords) by a deterministic index-fraction zipper; the skirt's
   bottom rim vertices ARE the margin points, so the finished boundary loop ==
   the margin polyline (measured margin fit ~0, `<<` the 10 µm gate). Winding is
   made consistent + outward by `orientNormalsConsistently` + a reference-triangle
   flip.

`@errorBound`: the offset magnitude keeps Task 3's chord bound; the blockout
adds a `pitchMm/2` position error on draft-fill walls; the skirt adds NO margin
error (boundary vertices are the margin points). Margin-fit and self-consistency
residuals are MEASURED (not bounded a priori) — see
`offset/innerSurfaceSolid.analytic.test.ts` and `cad-pipeline`'s
`gates/marginFit.ts`.

### Why no `kernel-ops.json` pin

Same precedent as `[0.8.0]`/`[0.9.0]`: the op is regression-pinned by its own
analytic determinism (byte-identical double-run hash) + acceptance tests, which
also assert margin fit ≤ 10 µm and zero facing/draft residual. Adding it to the
shared `kernel-ops.json` snapshot is deferred (its runtime is dominated by the
dense SDF field; the compact-die always-on run is already its regression pin).

## [0.9.0] — Phase 4 Task 3: crown inner surface — `offset/innerSurfaceOffset.ts`'s `innerSurfaceOffsetRoi` (two-zone cement-gap offset + C1 blend)

**NEW op, no existing golden hash changed.** Every entry in
`test-fixtures/golden/kernel-ops.json` (and every other committed golden —
intake/curvature/offset/margins) is byte-identical to `[0.8.0]` — verified
by a full `npm run test:golden` run against this bump. This is a genuinely
new piece of kernel surface, not a behavior change to anything existing.

**`offset/innerSurfaceOffset.ts`'s `innerSurfaceOffsetRoi`** — the crown
INNER-SURFACE (intaglio / cement-gap) geometry, PLAN.md §4 Phase 4 stage 1's
opening step. A spatially-VARYING outward offset of the prep with two zones
and a C1-smooth blend, extracted by the same SDF -> marching cubes machinery
`offsetMesh`/`offsetMeshRoi` use, restricted to the prep ROI:

- **Formulation.** Instead of a constant-iso offset, it extracts the level
  set `F(x) = signedDistance(x) - gap(h(x)) = 0`, where `gap(h)` is a C1
  ramp from `marginalGapMm` (near margin) to `cementGapMm` (above the spacer
  line) via a smoothstep across `blendWidthMm` centred on `spacerStartMm`. It
  builds the grid `G = signedDistance - gap(h)` and runs marching cubes at
  iso = 0 — the blend is built into the ramp, no MC-side special-casing.
- **Height field `h(x)` — the design decision.** `h` = EUCLIDEAN distance to
  the margin loop polyline, evaluated at the grid point's FOOTPOINT on the
  prep (`signedClosestPoint`'s `.point`, already computed for the SDF value —
  so it is free), NOT at the off-surface grid point (option C, documented
  against the geodesic and plane-projection alternatives in the module doc).
  Chosen because it is 0 EXACTLY on the margin for any loop shape (so the
  marginal band genuinely hugs the margin — closing the plane-proxy's
  non-planar degradation), it equals along-surface distance EXACTLY on a ruled
  axial wall (clean analytic golden on the cone die), it is a LOWER bound on
  true geodesic arc length in general (spacer line never lands lower than
  nominal — the clinically safe direction), and it needs no off-surface field
  extension. Evaluating at the footpoint makes `gap` a property of the surface
  location (constant along the normal through it), which REMOVES the
  grid-vs-footpoint displacement term (up to `|signedDistance| <= cementGapMm`,
  ~7.5µm of blend-zone gap error at the standard gaps) rather than merely
  bounding it.
- **`@errorBound`.** Offset chord bound is `pitchMm/2` in the flat
  (marginal/cement) zones and `(1+Lgap)/(1-Lgap) * pitchMm/2` inside the
  blend (`Lgap = 1.5*(cementGapMm-marginalGapMm)/blendWidthMm`); the result
  carries BOTH (`flatZoneErrorBoundMm` and the worst-case `errorBoundMm`),
  plus the reused Float32/mu-clamp term. Because `h` is evaluated at the
  footpoint, there is NO grid-vs-footpoint gap-displacement term; the only
  residual height-field effect is the intrinsic Euclidean-vs-geodesic
  arc-vs-chord under-estimate, a blend-POSITION bound (0 on the analytic cone
  die), reported separately.
- **Output.** An OPEN, welded patch (no manifold cleanup — `offsetMeshRoi`'s
  documented shape); a later Phase 4 stage skirts/stitches it into the closed
  shell.

MEASURED on the analytic shoulder-prep die (compact variant, clinical pitch
0.02mm): marginal-zone offset max deviation 3.28µm and cement-zone 0.82µm
(both against the tight `pitchMm/2 = 10µm` flat-zone bound; targets 20/50µm),
blend monotonic with max drop 0.37µm across the spacer line, margin boundary
reaching to within ~29µm of the margin — see
`packages/kernel/src/offset/innerSurfaceOffset.analytic.test.ts` for the full
reported numerals and `.superpowers/sdd/p4-task-3-report.md`.

**No `kernel-ops.json` pin added** — same decision as `[0.8.0]`'s
`offsetMeshRoi`/`margin/band.ts`: the op is regression-pinned by its own
analytic determinism (double-run byte-identical hash) and zone/blend
accuracy tests, which run every `npm test`; a `kernel-ops` snapshot would add
a heavy die-scale SDF/MC run to the golden lane for no coverage the analytic
test doesn't already give. The worker job (`innerSurfaceOffset`,
`kernel-workers/src/jobs/innerSurface.ts`) is pinned byte-identical to a
direct kernel call by `innerSurfaceJob.test.ts`.

## [0.8.0] — Phase 4 Task 1: cad-pipeline scaffold carry-ins — `offsetMeshRoi` (die-offset ROI-band perf fix) + `margin/band.ts` (margin-band primitive)

**NEW ops, no existing golden hash changed.** Every entry in
`test-fixtures/golden/kernel-ops.json` (and every other committed golden —
intake/curvature/offset/margins) is byte-identical to `[0.7.1]` — verified
by a full `npm run test:golden` run before this bump. This bump is for two
genuinely NEW pieces of kernel surface, not a behavior change to anything
existing:

1. **`offset/offsetMesh.ts`'s `offsetMeshRoi`** — the die-offset ROI-band
   perf fix (Phase 3 carry-in). Restricts the SDF grid's DOMAIN (bbox) to a
   caller-supplied ROI instead of the input mesh's own full bbox — every
   other stage (BVH, pseudonormals, the watertight gate) still runs over the
   FULL, unrestricted mesh, so every sampled SDF value is the exact correct
   value at its own world coordinate, and accuracy is preserved regardless of
   grid alignment (proven by construction — `computeSdfGridSlice`'s per-point
   value depends only on `mesh`/`bvh`/`pseudonormals`/the point's own world
   coordinates, never the grid's overall extent). Note this is an
   accuracy-per-sampled-point guarantee, not a cell-for-cell identity
   guarantee: the ROI grid's lattice coincides with the full-bbox grid's
   lattice only when the ROI bbox's min corner differs from the full bbox's
   min corner by an exact integer multiple of `pitchMm` on every axis — see
   `offsetMeshRoi`'s module doc for the full argument and
   `offsetMeshRoi.test.ts` for the byte-identity (aligned-lattice case) +
   interior-accuracy tests). MEASURED on
   `standin-prep-die.stl` at the clinical default pitch (0.02mm): the
   existing full-bbox `offsetMesh` golden's own die case took **117.9s**
   (reproducing P2 Task 7's original 117-126s measurement); the SAME offset
   restricted to a shoulder-collar ROI (`z in [-0.1, 0.7]`, full XY) took
   **6.1s** — a 19.3x speedup, comfortably under this task's <10s target
   (`test/golden/offset.test.ts`'s `RUN_OFFSET_ROI_PERF=1`-gated test).
   Result is deliberately an OPEN (uncleaned) patch, not a solid — documented
   in the function's own doc.
2. **`margin/band.ts`** — the margin-band primitive: `marginLoopPolyline`
   (dense on-surface loop, CHORD-CAP guarded — never derives geometry from
   anchor chords), `computeMarginLoopFrame` (Newell's-method plane
   normal/centroid/orthonormal tangent basis), `marginLoopMesh` (the loop as
   a thin open ribbon for future boolean stitching). Analytic-tested on a
   circular margin (`band.test.ts`) — exact centroid/normal/radius, and a
   halfedge-topology validity check on the ribbon mesh.

**Golden pinning deferred, honestly**: neither op has a `kernel-ops.json`
entry yet (unlike prior "NEW op" bumps — icpRegister/proposeMargin/
suggestAxis/blockoutPreview each gained one). Both are Phase 4 Task 1
SCAFFOLD primitives with no pipeline stage consuming them yet — pinning a
golden now would fix an interface shape (ROI bbox choice, ribbon
`halfThicknessMm` default) before Task 3/4 actually wires them into a real
stage with real fixtures. Each is instead covered by dedicated
analytic/property/determinism unit tests in this same commit; a golden pin
is the natural next step once a real stage consumes them.

## [0.7.1] — Final-review fix batch 2 (Important 13): drop non-reproducible `elapsedMs` from the `suggestAxis` golden meta

No kernel algorithm or output changed — every op's `hash` in
`test-fixtures/golden/kernel-ops.json` is byte-identical to `[0.7.0]`. The
ONLY change is that the `suggestAxis` entry's `meta` object no longer
carries `elapsedMs` (wall-clock timing of that op's real-fixture run,
`scripts/kernel-ops-lib.ts`'s "18. suggestAxis" block). `elapsedMs` was
never an input to that entry's `hash` (see the op's own `sha256Of(...)`
call — it hashes `best`/`rankedCount`/`poleUsed`/`coarseCount`/
`refineCount` only), so removing it changes NOTHING about what this golden
verifies; it only removes wall-clock noise from the COMMITTED file itself,
which previously made `npx tsx scripts/generate-kernel-goldens.ts` produce a
different `kernel-ops.json` on every single run (a fresh timing number, every
time) even with zero real kernel change — exactly the "small numeric diff
in golden files" CLAUDE.md's policy warns against investigating-not-
regenerating over, except this one was guaranteed to fire on every
regeneration, not a real signal. The measured timing itself is still
enforced (the existing <8s CI-safe bound check in `kernel-ops-lib.ts` is
unchanged) and still printed to the console during generation for a human
to read — only its presence in the diffed, committed golden file is
removed. This is a genuine golden-file CHANGE (the JSON file's bytes
differ), so it goes through the same bump+changelog discipline as any other
golden change, per this policy's own point 2 — a "more honest" file is
still a changed file the version-gate must see, not an exemption.

## [0.7.0] — Phase 3 Task 10: undercut blockout preview (`blockout/` module, "virtual wax")

**NEW op.** Adds `packages/kernel/src/blockout/` — `blockoutPreview(mesh, bvh,
region, directionUnit, thresholdMm, options?)`: a DISPLAY-ONLY preview of
where/how much material would need to be blocked out (wax-filled) to
eliminate undercut along a candidate insertion axis, for the insertion-axis
tool (Phase 3 Task 9) to show DURING axis selection. **Scope boundary,
repeated because it matters**: this is a preview PATCH mesh, never a
watertight solid, never unioned with the prep, never fed back into any other
kernel geometry op (branded `BlockoutPreviewMesh`, mirroring `decimate.ts`'s
`RenderOnlyMesh`) — the REAL blockout construction, unioned into the
inner-surface stage, is PLAN.md §5 Phase 4's job.

**Construction** (two granularities of `undercut/undercutScan.ts`'s
existing `depthMm` machinery, deliberately): (1) triangle SELECTION —
`undercutScanIndices` over `region.triangleIndices`, keeping triangles where
`undercut[t] === 1 AND depthMm[t] > thresholdMm`; (2) per-VERTEX
DISPLACEMENT — for every unique vertex of a selected triangle, a FRESH,
independent depth sample from that vertex's own position
(`sampleDepthAlongAxis`, undercut/undercutScan.ts's `depthFromSample` made
public), displacing it to `original + axis * depth` — the point where the
`+axis` ray first exits the solid, i.e. the visibility horizon "from above".
Output triangle winding is REVERSED relative to the source triangles — a
MEASURED necessity (not cosmetic): a smoothly-varying displacement field
does not itself flip a triangle's facing sense, but the physical role of the
surface flips (it now bounds the newly added WAX, not the original cavity)
— see blockoutPreview.ts's "Winding is REVERSED" doc for the measured
before/after numbers on the tilted-cylinder fixture.

**`@errorBound`**: two independent, documented approximation sources — (1)
selection error, inherited verbatim from `undercutScanIndices`'s own
sampling-policy bound; (2) NEW "displacement incoherence" — independent
per-vertex rays give no global smoothness guarantee, unbounded in the worst
case (see blockoutPreview.ts's doc, and the honest measured canopy-fixture
residual below). No fixed numeric bound is claimed, same character as
`undercutScan.ts`'s own sampling-policy doc.

**Measured self-consistency** (this task's report has the full numbers):
re-scanning the PREVIEW mesh (fresh BVH) along the SAME axis —

- Tilted-cylinder analytic fixture (a=90deg): displaced vertex positions
  match the derived closed-form horizon point to `~1.3e-15` mm.
- Cone-frustum "prep-die" fixture, tilts 15/20/25/30/45deg beyond its own
  ~9.46deg zero-undercut cone: **MEASURED EXACT ZERO** residual undercut at
  every tilt tested (a single connected solid).
- Canopy fixture (three DISCONNECTED undercut regions sharing one (x,y)
  footprint, an adversarial multi-region stress case, not a realistic prep
  shape): displacement pulls the three regions into mutual vertical
  alignment, creating NEW inter-region occlusion within the combined
  preview — **MEASURED 4 of 6 selected triangles residually undercut**
  (`maxDepthMm = 1`, exactly the canopy's own thickness) — a genuine,
  documented limitation, not a hidden failure.

**Golden impact**: ONE new pinned entry, `blockoutPreview` (arch-case-01
upperjaw, SAME ROI as the `suggestAxis` entry — tooth 11's reference margin,
radiusMm=2 — direction = the WORST-ranked candidate `suggestAxis` itself
evaluated, deliberately, so this real-fixture golden exercises a genuine
non-empty preview rather than the near-zero-undercut result the BEST
candidate would give; `thresholdMm = DEFAULT_UNDERCUT_BLOCKOUT_THRESHOLD_MM`
= 0). Every other op entry is UNCHANGED (verified — `sampleDepthAlongAxis`
is new, `depthFromSample`'s existing behavior and every other undercutScan
function is untouched). Note: the pinned direction is intentionally a
WORST-CASE, non-clinically-representative axis (chosen to guarantee a
non-empty golden) — its `maxDisplacementMm` (~20.6mm) is not a realistic
clinical blockout depth, see this task's report.

**Also adds** `packages/clinical-profiles/src/constants.ts`'s
`DEFAULT_UNDERCUT_BLOCKOUT_THRESHOLD_MM` (aliases
`STANDARD_ZIRCONIA_PROFILE.undercutBlockoutThresholdMm`, PLAN.md §3's "0 µm"
row — the profile field itself already existed, unwired, since Phase 3 Task
2).

## [0.6.0] addendum — Fix batch: HONESTY correction to the default-budget accuracy claim + `AXIS_SEARCH_PRESETS` (no version bump)

**Correction.** [0.6.0]'s original "Measured accuracy" prose (below) did not
itself repeat the false claim, but `.superpowers/sdd/p3-task-9-report.md`'s
"Analytic accuracies" section did: it stated `best.scoreMm3 = 0` ("zero
undercut achieved") on the cone-frustum and bridge analytic fixtures under
the DEFAULT 24+8 search budget. **That was false.** A reviewer reproduced
the real numbers and they have been re-verified directly here: at the
default `interactive` budget, the frustum fixture's best candidate has
**`scoreMm3 ≈ 28.82 mm³`** (4.7% of the ROI still undercut, `maxDepthMm ≈
8.11mm`) at **9.58°** angular error — a genuine, non-zero residual, not
zero. The bridge fixture is the same story (`scoreMm3 ≈ 25.8 mm³` per
abutment). The algorithm itself is NOT broken: at a higher search budget
(`refineCount: 200`, `refineCapAngleRad: 0.3` — now exposed as
`AXIS_SEARCH_PRESETS.precise`, see `suggestInsertionAxis.ts`), the SAME
fixtures converge to `scoreMm3 = 0` exactly at 9.20° (inside the fixture's
own ~9.46° zero-undercut cone). The default `interactive` budget is a
deliberate, documented interactivity/precision trade (tuned for <2s on the
real arch-case-01 upperjaw ROI) — the live µm-depth undercut heatmap plus
manual angle-slider adjustment is the designed clinical accuracy backstop,
not a missing feature this correction reveals.

**Golden impact: NONE.** No default parameter changed — `AXIS_SEARCH_PRESETS`
is a purely additive new export (`{ interactive: {24, 8}, precise: {refineCount:
200, refineCapAngleRad: 0.3} }`); `suggestInsertionAxis`'s own default options
are untouched. `test-fixtures/golden/kernel-ops.json`'s `suggestAxis` entry
(computed with default options) is verified byte-identical. Per this file's
own policy ("a bump with no corresponding hash diff would be exactly the
kind of unjustified version churn this policy exists to prevent" — see the
[0.1.0] addendum below for the same reasoning applied previously), no
`KERNEL_VERSION` bump.

**New test coverage**: `suggestInsertionAxis.analytic.test.ts` gained (a) a
documented residual-score upper bound on the existing default-budget frustum
and bridge tests (so a regression pushing the default search meaningfully
off-optimum now fails there, not just on angle), and (b) new HIGH-BUDGET
variant tests (frustum + bridge) asserting `scoreMm3 === 0` at the `precise`
preset — proving the search genuinely converges to the analytic optimum, not
just "gets close on angle". See
`.superpowers/sdd/p3-task-9-report.md`'s corrected "Analytic accuracies"
section for the full numbers.

## [0.6.0] — Phase 3 Task 9: insertion-axis auto-suggestion (`axis/` module)

**NEW op.** Adds `packages/kernel/src/axis/` — insertion-axis auto-
suggestion for the restoration workflow:

- `roi.ts`: `extractMarginRegion`/`marginRegionVertexBall` — the ROI (region
  of interest) around a margin loop, via a MULTI-SOURCE Dijkstra ball over
  the mesh's vertex adjacency graph (graph distance, a documented
  conservative upper bound on true geodesic distance — same method/
  rationale as `margin/marginRidge.ts`'s `boundedVertexRegion`, generalized
  to many seed points in one shared expansion). `unionRegions` (bridges: the
  common-axis search region is the union of every abutment's own ROI).
  `AXIS_DEFAULT_ROI_RADIUS_MM` (2mm) — measured to keep a full suggestion
  sweep under ~2s on the real arch-case-01 upperjaw (see below).
- `hemisphere.ts`: `fibonacciHemisphereDirections`/`fibonacciCapDirections`
  — deterministic, unseeded-random-free Fibonacci/golden-angle equal-area
  direction sampling (a full hemisphere for the coarse sweep, a small polar
  cap for the fine refinement sweep).
- `suggestInsertionAxis.ts`: `suggestInsertionAxis`/
  `suggestInsertionAxisForRegions` — deterministic coarse->fine search over
  the ROI, scored by a depth-weighted undercut-area objective
  (`undercutScanIndices`/`undercutScanBatchIndices`, see below, restricted
  to the ROI's own triangles). `deriveHemispherePole` seeds the search
  around the ROI's own area-weighted outward normal. Documented,
  tie-break-tested determinism (ties resolve to the pole-nearest, earliest-
  generated candidate — verified analytically on a sphere patch, "no
  undercut anywhere" case). Bridges: one COMMON axis over the union region +
  a per-abutment undercut report at that axis (`suggestInsertionAxisForRegions`).

**NEW primitives in `undercut/undercutScan.ts`**: `undercutScanIndices`/
`undercutScanBatchIndices` — the SAME per-triangle facing+occlusion rule as
`undercutScan`/`undercutScanBatch` (refactored into a shared private
`scanTriangle` helper; existing `undercutScan`/`undercutScanBatch`/
`undercutScanRange` behavior is UNCHANGED — verified: their own golden entry
and full test suite are byte-identical), but evaluated ONLY for an explicit,
arbitrary triangle-index SUBSET rather than the whole mesh. **Why this was
necessary, not just an optimization:** an earlier draft of `axis/` restricted
only the SCORING to the ROI and ran `undercutScanBatch` over the FULL mesh
for every candidate direction, reasoning (from an extrapolation) that a
~50-direction whole-mesh sweep would cost ~0.5-1s on the real 250k-triangle
arch-case-01 upperjaw. MEASURED reality: a 48-direction whole-mesh sweep
actually took ~45 SECONDS — `undercutScan`'s occlusion rule means almost
every strictly-facing triangle also gets a real BVH raycast, so whole-mesh
cost is `O(mesh triangleCount)` per direction, not "mostly cheap, raycasts
only for the interesting few". Restricting the SCAN itself (not just the
objective) to the ROI's triangles — while every raycast still queries the
FULL BVH, so occlusion by geometry outside the ROI is still detected
correctly — brought the real-fixture suggestion timing down to ~1.6-1.7s
in-process (~1.9s in-worker, incl. postMessage/transfer overhead), meeting
this task's <2s interactivity target. See `axis/suggestInsertionAxis.ts`'s
"Why the ROI restricts the SCAN's triangle set" doc for the full account.

**Golden impact:** every existing `kernel-ops.json` entry is UNCHANGED
(verified — the `undercutScanIndices` refactor is behavior-preserving for
the pre-existing functions, and no other op touches `axis/`). ONE new
pinned entry, `suggestAxis` (arch-case-01 upperjaw, ROI extracted from tooth
11's committed hand-traced reference margin at `roiRadiusMm=2`, default
`suggestInsertionAxis` params — a fixed margin -> fixed suggestion, with a
generation-time <8s CI-contention-safe runtime self-check; the real <2s
interactivity target is measured/reported separately, in isolation).

**Measured accuracy** (this task's report has the full numbers): a
synthetic tapered-frustum fixture (analytic construction axis `[0,0,1]`)
recovers the true axis within ~9.6 degrees (coarse+refine defaults: 24 + 8 =
32 directions); a sphere-patch region with no undercut at any sampled
direction ties at score 0 everywhere, resolving deterministically to the
region's own derived pole (tested directly, not just asserted).

## [0.5.0] — Phase 3 Task 8 tuning: `findRidgeStart` ignores isolated curvature-noise components

Adds `packages/kernel/src/margin/marginRidge.ts`'s
`MARGIN_MIN_RIDGE_COMPONENT_SIZE` (default 20) and a new
`computeQualifyingComponentSizes` helper; `findRidgeStart`'s
"nearest-qualifying-vertex-to-seed" search now requires the candidate's own
`k2`-qualifying connected component (within the LOCATE-step bounded region)
to have at least this many vertices, before it is eligible to be picked as
the seed for the "refine to strongest within that component" step.

**Why:** building Task 8's real-fixture acceptance harness
(`scripts/margin-acceptance.ts`), seeds derived deterministically from a
reference margin's own point centroid (rather than hand-picked precisely ON
a ridge vertex, as Task 4's pinned golden seed is) could land closer to an
ISOLATED single-vertex curvature-noise blip than to the real, hundreds-of-
vertices ridge component a fraction of a millimeter further away. Without
this guard, `findRidgeStart`'s component-refinement step is a no-op on a
size-1 component (the noise vertex is trivially its own strongest vertex),
so the walk starts from a spurious, unrepresentative locus. MEASURED on
arch-case-01 "tooth 21": a reference-centroid seed ~0.78mm from the true
ridge found nearest-qualifying vertex 74246 in an isolated size-1
component, producing `NoClosureError` (closest approach 1.311mm after 468
steps) — where the SAME tooth's finish line, found from the FIX (or from
Task 4's own on-ridge golden seed, unaffected either way) closes cleanly to
261 anchors / 29.7mm, matching Task 4's pinned result exactly.

**Golden impact:** VERIFIED a no-op — `scripts/generate-kernel-goldens.ts`'s
regeneration diff against the previously-committed
`test-fixtures/golden/kernel-ops.json` is EMPTY (byte-identical). Task 4's
pinned `proposeMargin` seed already sits exactly ON its ridge vertex
(nearest-qualifying distance 0.000mm, in the 1211-vertex tooth-21 component,
comfortably above the new 20-vertex floor), so this change is invisible to
every currently-pinned real-fixture and analytic-fixture golden. Bumped
anyway (rather than leaving `KERNEL_VERSION` at 0.4.1) per this repo's
discipline that a real kernel algorithm change goes through the same
bump+changelog workflow regardless of whether it happens to be a no-op for
every currently-pinned case — see `MARGIN_MIN_RIDGE_COMPONENT_SIZE`'s own
TSDoc for the full evidence, and `.superpowers/sdd/p3-task-8-report.md` for
this task's full acceptance-measurement report (including why, even with
this fix, the phase's ≥90%-length/≤100µm acceptance criterion is NOT met on
this real case — a genuine curvature-signal limitation, not a further
tuning target; see that report).

## [0.4.1] — Phase 3 Task 7: dentist hand-traced reference margins committed (acceptance inputs, no kernel change)

- `test-fixtures/margins/arch-case-01/{12,11,21,22}.reference.json`: four
  human-traced reference margin lines (FDI 12, 11, 21, 22, shoulder preps)
  exported from the margin editor by the project owner (a practicing
  dentist) on 2026-07-15. These are Task 8's acceptance ground truth.
- Clinical context recorded by the tracer: this is a REAL case, not an
  idealized specimen — the margin line is partially obscured by collapsed
  gingiva in several regions, and the traces reflect clinical judgment in
  those regions (exactly the realism the acceptance test should measure
  against).
- No kernel algorithm changed; hashes of all kernel-op goldens are
  byte-identical. This bump exists because reference files are
  version-gate-protected acceptance inputs (see
  test-fixtures/margins/README.md).

## [0.4.0] — Phase 3 Task 4: margin ridge detection (proposeMarginLoop)

Adds `packages/kernel/src/margin/` — `proposeMarginLoop(mesh, hm, curvature,
seed, opts)`: the margin auto-proposal core. From a seed roughly inside a
crown prep, locates the nearest curvature-ridge locus (the SIGNED, most-
negative principal curvature `k2` — chosen over `|k2|`/curvedness because it
uniquely, and MEASURABLY on the real arch-case-01 upperjaw fixture,
distinguishes a shoulder margin's CONCAVE crease from an equally sharp but
CONVEX feature elsewhere on the same arch — see marginRidge.ts's module doc
for the full probe-line evidence), then walks it bidirectionally on the
halfedge graph (a bounded k-hop BFS at every step, geodesic-step-regularized
via an EMA-smoothed heading to resist zigzag on noisy real-scan curvature,
preferring the STRONGEST ridge point within the search window over the
nearest — see `findNextStep`'s doc for why, and the measured real-fixture
evidence this design choice is based on) until the walk closes into a loop
(GRAPH-based closure — the two directions' paths literally sharing a
vertex — checked before a distance-based fallback), then simplifies the
walked vertex path into curvature-adaptive `SurfacePoint[]` anchors (angle-
budget marching) ready for `fitSurfaceSpline`, with a per-segment confidence
score (ridge strength vs. local background, normalized).

Two independently-bounded regions, by design (see `MARGIN_SEARCH_RADIUS_MM`/
`MARGIN_WALK_RADIUS_MM`'s docs): a tight one (10mm, from the seed) locates
the ridge; a looser one (30mm, from the ridge start) bounds the walk itself
— the primary defense against the walk crossing to a NEIGHBORING tooth's own
margin (measured as close as ~0.27mm away on the real 4-adjacent-prep
fixture) is ridge CONNECTIVITY (a real gap of non-qualifying, background-
curvature vertices always separates two different teeth's margins at the
`k2 < -3` floor — verified on the real fixture, not merely assumed), not
either radius alone.

Typed errors: `NoRidgeFoundError` (no ridge locus within the bounded search
region — a degenerate/flat seed) and `NoClosureError` (a ridge was found but
the walk never closed into a loop — an open margin is invalid by
definition, per PLAN.md: a prep finish line is always closed).

No existing op's algorithm or output changed — the kernel-ops golden file
changed only by GAINING one new pinned entry, `"proposeMargin"` (same "pure
addition, still needs the bump" precedent as [0.3.0]'s `icpRegister` entry
above), on the real arch-case-01 upperjaw fixture at a fixed seed (default
params) — measured perimeter ~29.7mm, inside the 15-35mm anatomical range
this task's brief cites for an incisor, self-checked at generation time
(`kernel-ops-lib.ts` throws rather than pin an out-of-range loop). Worker
job `proposeMargin` (`kernel-workers/src/jobs/margin.ts`) wires this through
with per-worker halfedge+curvature caches (mirrors jobs/geodesic.ts's/
jobs/curvature.ts's own caches) — measured < 5s (typically ~0.5s) on the
real 250k-triangle fixture, well under this task's brief's budget.

**Known real-data limitation (reported, not swept under the rug):** of the
4 real anterior shoulder preps (FDI 12/11/21/22) on arch-case-01, 3 close
cleanly with DEFAULT parameters (~28-30mm loops); the 4th (one of the two
central-incisor candidates) does not close within the default
`closureToleranceMm` on this specific real, noisy scan region — flagged for
Task 6 (validation)/Task 8 (dentist-hand-traced accuracy benchmarking) to
investigate further with more real fixtures to generalize from. The
analytic acceptance suite (sharp AND filleted shoulder, on a fixture with an
EXACTLY known margin circle) is unaffected and passes with sub-micron
(sharp) / sub-fillet-radius (filleted) measured deviation.

## [0.3.0] — Phase 3 Task 3: rigid registration (coarseAlignFromPointTriples + icpRefine)

Adds `packages/kernel/src/register/` — `coarseAlignFromPointTriples` (closed-form
Kabsch/Horn rigid alignment from exactly 3 point correspondences, via
eigen-decomposition of the 3x3 cross-covariance's `H^T H` rather than a
general SVD routine — see that file's module doc for why this is provably
equivalent to the reflection-corrected Kabsch solution for the N=3 minimal
case) and `icpRefine`/`icpRefineIteration` (point-to-plane ICP, per-triangle
dst normals, seeded deterministic sampling, distance-percentile outlier
rejection, a direct 6x6 dense solve per iteration, exact-Rodrigues delta
composition — see icpRefine.ts's module doc for the full algorithm and its
local-minimum `@errorBound` caveat). No existing op's algorithm or output
changed — the kernel-ops golden file changed only by GAINING one new pinned
entry, `"icpRegister"` (same "pure addition, still needs the bump" precedent
as [0.1.0]'s `undercutScan` entry below — `scripts/check-golden-version-gate.ts`
has no addition-only exemption).

**Real-fixture golden**: arch-case-01 `bite0` (src, 108665 post-intake
triangles — a bite-registration scan) vs. `upperjaw` (dst, 250128 post-intake
triangles), `IDENTITY_MAT4` as the initial transform (verified, not assumed:
both scans' bounding boxes already substantially overlap at identity — they
come from the same acquisition session and share the scanner's own
coordinate frame; a cross-session/cross-modality pair would need
`coarseAlignFromPointTriples` first, which is exercised separately, on
synthetic data with a known ground truth, by
`packages/kernel/src/register/kabsch.analytic.test.ts`).

Measured, not assumed: with this repo's DEFAULT `outlierRejectionFraction`
(0.1, keep the closest 90%), this real pair does NOT converge — RMS
plateaus/drifts around 2.4mm over 30 iterations. Investigated (not papered
over): a bite-registration scan's surface only genuinely CORRESPONDS to the
upper arch at the occlusal CONTACT points (this task's brief: "they overlap
in the tooth surfaces") — most of `bite0`'s own surface (non-contact facets,
and any lower-arch geometry a bite scan also captures) has no real match on
`upperjaw` at all, so the "inlier" 90% is dominated by structurally
non-corresponding points that the linearized solve cannot satisfy
simultaneously with the genuine contact points. Raising
`outlierRejectionFraction` to 0.85 (keep only the closest 15%) — the
parameter pinned in this golden entry — converges cleanly to **RMS 8.3
microns**, `inlierFraction: 0.15`, in 10 iterations. This is reported as a
measured fact about this real fixture, not asserted against a pre-conceived
target; see `scripts/kernel-ops-lib.ts`'s `icpRegister` op entry for the
full derivation and `.superpowers/sdd/p3-task-3-report.md` for the
before/after trace.

Every OTHER kernel-ops golden entry (intake, curvature, geodesicPath,
fitSurfaceSpline, sampleSdfGrid, offsetMesh [+ pre-cleanup soup],
union/subtract/intersect, sectionMesh, every repair op, undercutScan) is
BYTE-IDENTICAL across this bump — verified via `npx tsx
scripts/generate-kernel-goldens.ts`'s regeneration diff, which touched only
the `kernelVersion` field, the `notes` array, and the new `"icpRegister"`
entry.

## [0.2.2] — Phase 3 Task 1 housekeeping: kernelVersion/manifoldVersion metadata on the standalone intake/curvature/offset goldens (metadata only, no hash change)

Extends the 0.2.1 precedent (below) — that bump added `kernelVersion`/
`manifoldVersion` to `test-fixtures/golden/kernel-ops.json` only; this one
closes the gap for the THREE other, standalone golden files that never
carried this metadata at all:

1. `test-fixtures/intake/arch-case-01-upperjaw.intake.golden.json` gained a
   `kernelVersion` field (`scripts/generate-intake-golden.ts` now stamps
   `KERNEL_VERSION` into the written snapshot; `test/golden/intake.test.ts`
   gained a well-formedness check for it, mirroring
   `test/golden/kernel-ops.test.ts`'s own). No `manifoldVersion` — plain
   `intake()` never touches manifold-3d.
2. `test-fixtures/curvature/arch-case-01-upperjaw.curvature.golden.json`
   gained a `kernelVersion` field, same treatment
   (`scripts/generate-curvature-golden.ts` / `test/golden/curvature.test.ts`).
   No `manifoldVersion` — `computeCurvature` is pure kernel math.
3. `test-fixtures/offset/standin-prep-die.offset.golden.json` gained BOTH
   `kernelVersion` AND `manifoldVersion` fields (offset's manifold-cleanup
   stage IS WASM-derived) — regenerated via
   `UPDATE_OFFSET_GOLDEN=1 RUN_CLINICAL_GOLDEN=1 npx vitest run --project golden test/golden/offset.test.ts`
   and diffed against the pre-bump file: `stats`, `errorBoundMm`,
   `resultSha256`, `distanceMm`, `pitchMm` are all BYTE-IDENTICAL; only the
   two new metadata fields were added. `test/golden/offset.test.ts` gained
   the same well-formedness checks.

Same "why this needed a `KERNEL_VERSION` bump at all" reasoning as 0.2.1
below: this repo's golden-version gate
(`scripts/check-golden-version-gate.ts`) triggers on ANY diff to a
golden-pinned path, metadata-only or not — a real, if patch-level, bump
through the normal mechanism is simpler and more honest than teaching the
gate a second "metadata-only, exempt" special case. `test-fixtures/golden/
kernel-ops.json` itself was NOT touched by this change (unrelated —
already had this metadata since 0.2.1) and was NOT regenerated.

## [0.2.1] — Fix batch (post-Task-12): pin manifold-3d + record its version in goldens (metadata only, no hash change)

Two related, purely-mechanical changes, ZERO numerical difference in any
kernel-ops golden entry:

1. **`packages/kernel/package.json`: `manifold-3d` dependency pinned to an
   EXACT version, `3.5.1`** (was `^3.5.1`). This repo's booleans/repairs go
   through the `manifold-3d` WASM wrapper
   (`packages/kernel/src/boolean/manifold.ts`) — unlike this kernel's own
   code, a `manifold-3d` upgrade is an external numerics change this repo
   doesn't control, and a caret range meant `npm install` could silently
   pull a newer `manifold-3d` patch/minor release (with its own WASM
   binary, its own numerics) without that being visible anywhere as a
   deliberate, reviewed decision. Pinning exactly makes any future
   `manifold-3d` bump an explicit, single-line diff instead of an ambient
   `npm install` side effect.
2. **`scripts/kernel-ops-lib.ts`'s `KernelOpsSnapshot` gained a
   `manifoldVersion` field** (`getInstalledManifoldVersion()`, reading the
   ACTUALLY INSTALLED `manifold-3d/package.json`'s version at generation/
   test time — not just trusting the pinned string above, so a
   `package.json`/`node_modules` drift is caught as a real mismatch), so
   `test-fixtures/golden/kernel-ops.json` now records WHICH `manifold-3d`
   build produced its committed hashes, alongside `kernelVersion`.
   `test/golden/kernel-ops.test.ts` gained a dedicated assertion that the
   live installed `manifold-3d` version matches the committed golden's
   recorded `manifoldVersion`, with a clear "you're testing against a
   different manifold-3d build than this golden file was generated with"
   message on mismatch — distinct from (and in addition to) the existing
   per-op hash-vs-`kernelVersion` enforcement
   (`test/golden/goldenEnforcement.ts`), since a `manifoldVersion` mismatch
   is diagnosable BEFORE looking at any individual op's hash.

**Why this needed a `KERNEL_VERSION` bump at all** (adding a metadata field
with every hash unchanged still counts, per this repo's golden-version
gate — `scripts/check-golden-version-gate.ts` triggers on ANY diff to
`test-fixtures/golden/kernel-ops.json`, not just a hash diff): the simpler
alternative (teaching the gate script to special-case "only
manifoldVersion/metadata changed, all hashes identical" as exempt) was
considered and rejected — it would add a second, narrower exemption path to
a mechanism whose entire value is "one rule, no exceptions to remember",
for a bump this cheap to do properly. Doing a real, if patch-level, version
bump instead is simpler, more honest (the committed golden file's own
`kernelVersion` field genuinely changed, so recording that fact via the
normal mechanism is just... correct), and exercises the bump+regenerate+
changelog workflow end to end for a third time (after 0.1.0's undercut fix
and 0.2.0's Task 11 repair upgrades), which is itself useful confidence
that the workflow holds up for a "boring" change, not just algorithmic
ones.

Regenerated via `npx tsx scripts/generate-kernel-goldens.ts` and diffed
against the pre-bump file: every op's `hash` and `meta` field is
BYTE-IDENTICAL; only `kernelVersion` (`0.2.0` -> `0.2.1`), the new
`manifoldVersion` field, and the notes array (documenting this bump, see
above) changed.

## [0.2.0] — Phase 2 Task 11: repair upgrades — curvature-continuous hole fill + bowtie split

Two changes, one real golden diff:

1. **`fillSmallHoles` — curvature-continuous hole fill (golden CHANGED).**
   After ear-clip refinement, the patch's new interior (centroid /
   chord-midpoint) vertices are now solved via a discrete thin-plate
   (cotan-weighted graph bi-Laplacian) fairing energy against the
   surrounding mesh's one-ring context, with the boundary ring fixed —
   replacing Phase 1's fixed-lambda Jacobi Laplacian relax as the DEFAULT
   path (that relax survives only as a rare, documented fallback for a
   pathologically non-manifold local neighborhood — see
   `packages/kernel/src/repair/curvatureFill.ts`'s module doc for the exact
   discretization and `packages/kernel/src/repair/fillSmallHoles.ts`'s
   `@approximation` doc). This retires the Phase 1 plan-deviation note
   (`docs/plans/phase-1-import-viewer.md`'s "Deviations (Phase 1)" section).
   **Measured, not assumed**: `fillSmallHoles.test.ts`'s seam-dihedral-angle
   test measures the max angular jump between an untouched outside triangle
   and its adjacent new patch triangle across every seam edge, on an
   icosphere-with-a-hole fixture (subdivision 4 — see that file for why
   subdivision 3's own natural faceting, ~5.75 deg max / ~5.0 deg mean,
   already saturates a naive < 5 deg target) — measured max **2.828 deg**
   against a **< 5 deg** documented threshold (PLAN Phase 5's blend
   language), essentially matching that finer mesh's own natural
   inter-facet faceting (~2.879 deg), i.e. the fill is no longer
   distinguishable from ordinary mesh discretization noise. Volume
   preservation on the same fixture also tightened from Phase 1's 0.5%
   acceptance budget to **0.3%** (still comfortably passing — the solve is
   a quality improvement, not a regression risk). The kernel-ops golden's
   `"repairFillSmallHoles"` entry (small hand-built cube-minus-triangle
   fixture, unchanged params) therefore CHANGED — its output mesh is
   numerically different (better continuity), not merely re-hashed for no
   reason. `FillSmallHolesReport` gained one new field,
   `curvatureFallbackLoopCount` (0 for both the kernel-ops fixture and the
   sphere-with-hole test fixture — the fallback path is exercised only by a
   pathological, out-of-scope neighborhood, not by this repo's fixtures).

2. **`splitNonManifoldVertices` — bowtie-vertex split (golden GAINED one new
   entry, `"repairSplitNonManifoldVertices"`).** New repair op: duplicates a
   bowtie vertex's one-ring fans (every fan but the lowest-triangle-index
   one, which keeps the original vertex id — the same "keep first,
   disconnect the rest" convention `splitNonManifoldEdges` already uses) so
   `buildHalfedge` sees a proper single fan per vertex afterward. No
   existing op's algorithm or output changed by this addition — see
   `packages/kernel/src/repair/splitNonManifoldVertices.ts`'s module doc for
   the fan-partition algorithm and its determinism guarantees.

**Every other kernel-ops golden entry (intake, curvature, geodesicPath,
fitSurfaceSpline, sampleSdfGrid, offsetMesh [+ pre-cleanup soup],
union/subtract/intersect, sectionMesh, repairRemoveComponents,
repairSplitNonManifoldEdges, undercutScan) is BYTE-IDENTICAL across this
bump** — verified via `npx tsx scripts/generate-kernel-goldens.ts`'s
regeneration diff (a scripted before/after JSON comparison, not just "the
test suite is green"), which touched only the two entries described above.

Repair UI: a new "Split bowtie vertices" card appears (`RepairPanel.tsx`)
when `previewSplitNonManifoldVertices` detects at least one bowtie vertex
(a per-card async detection call, deliberately NOT folded into `MeshStats`
— doing so would have rippled into every OTHER golden entry that hashes
`JSON.stringify(stats)`, e.g. `intake`/`offsetMesh`, far outside this
change's scope). The "Fill small holes" card's description string was
updated (all 4 locales) to note the improved (curvature-continuous, not
just smooth) fill quality.

## [0.1.0] addendum — Fix batch: occlusion detection + boundary epsilon (no version bump)

A follow-up fix batch extended `undercutScan`'s undercut rule from
FACING-ONLY (`normal · d < 0`) to "facing-away OR occluded": a
facing-correct triangle (`normal · d >= 0`) sitting under a genuine,
separate overhang/canopy is now ALSO undercut, with `depthMm` = distance to
the occluder (see `packages/kernel/src/undercut/undercutScan.ts`'s
"Occlusion as an INDEPENDENT undercut detector" doc for the full derivation,
including a documented, deliberate deviation from that task's brief's
literal "cast along `-d`" prose — provably wrong for this module's `d`
convention, see that doc). It also replaced the bare `nd >= 0` facing test
with a principled `UNDERCUT_BOUNDARY_EPSILON` (`1e-12`) band, and excluded
that same band from the new occlusion rule too (a `+d` ray is geometrically
degenerate — tangent to the triangle's own plane — right at `nd ~ 0`,
producing a spurious same-plane-seam hit otherwise; see that constant's doc
and undercutScan.ts's "Near-perpendicular triangles" section).

**This is a real algorithm change, but it did NOT change the pinned
`"undercutScan"` kernel-ops golden entry (added in [0.1.0] below).**
Verified, not assumed: `test/golden/kernel-ops.test.ts` passes unmodified
against the ALREADY-committed golden file, and
`npx tsx scripts/generate-kernel-goldens.ts` (double-run, determinism-
checked) regenerates a BYTE-IDENTICAL `test-fixtures/golden/kernel-ops.json`
— confirmed with a raw `diff` against the pre-fix committed file, not just
"the test suite is green". The reason: the pinned fixture
(`standin-prep-die.stl`, a fairly convex prep-die shape) has ZERO
facing-correct-but-occluded triangles at ANY of several directions tested
(including the pinned `(0.2, -0.4, 0.9)`) — a prep die simply doesn't have
a canopy/overhang feature this specific extension detects; the existing
facing-away undercuts it does have are computed by the UNCHANGED code path
and are therefore bit-identical.
Per this file's own policy above ("a 'small numeric diff'... is a red
flag — investigate, don't regenerate"), the honest, policy-consistent
action for a VERIFIED-unchanged golden output is to NOT bump
`KERNEL_VERSION` — a bump with no corresponding hash diff would be exactly
the kind of unjustified version churn this policy exists to prevent. New
behavioral coverage for the occlusion branch is instead provided by a
dedicated fixture/test (`undercut.test-fixtures.ts`'s `canopyMesh`,
`undercutScan.overhang.test.ts`'s "canopy" describe block — two disjoint
boxes with a genuine air gap, hand-computed exact depth), not by touching
the pinned kernel-ops snapshot. See `.superpowers/sdd/p2-task-9-report.md`'s
"Fix: occlusion detection + boundary epsilon" section for the full
before/after test run and the `diff`-verified no-op golden regeneration.

## [0.1.0] — Phase 2 Task 9: insertion-axis undercut scan

Adds `undercutScan`/`undercutScanBatch`/`undercutScanRange`
(`packages/kernel/src/undercut/`) — no existing op's algorithm or output
changed. The kernel-ops golden file changed only by GAINING one new pinned
entry, `"undercutScan"` (standin-prep-die, one fixed non-axis-aligned
direction `(0.2, -0.4, 0.9)` normalized, `'corners'` sampling — see
`scripts/kernel-ops-lib.ts`'s "14. undercutScan" block). Every pre-existing
op's hash in `test-fixtures/golden/kernel-ops.json` is UNCHANGED by this
bump (verified: `scripts/generate-kernel-goldens.ts`'s regeneration diff
touches only the new `"undercutScan"` array entry, nothing else — see this
task's report for the exact diff).

Note on the golden-version-gate's treatment of an added-vs-changed entry:
this task's own brief assumed the gate has a dedicated "op-added path" that
skips the version-bump requirement for a pure addition. Verified against the
actual gate logic (`scripts/check-golden-version-gate.ts`'s
`checkGoldenVersionGate` — `goldenFilesChanged.length > 0` alone triggers
the bump+changelog requirement, with no special case for "only additions")
and confirmed empirically (`test/golden/kernel-ops.test.ts` fails
immediately with `op "undercutScan" is computed but has no entry in the
committed golden file` the moment the op is added, before any version bump)
— there is NO such exemption. This entry follows the one real, documented
workflow: bump `KERNEL_VERSION`, add this changelog entry, then regenerate
and commit the refreshed golden file, exactly as CLAUDE.md's policy states
for every golden-pinned change, additions included.

## [0.0.0] — Phase 0–2 (initial)

Baseline. Every golden fixture currently committed (`test-fixtures/intake/`,
`test-fixtures/curvature/`, `test-fixtures/offset/`,
`test-fixtures/golden/kernel-ops.json`) was generated against
`KERNEL_VERSION = '0.0.0'`. No prior version to diff against — this is the
starting point the policy above governs from here on.
