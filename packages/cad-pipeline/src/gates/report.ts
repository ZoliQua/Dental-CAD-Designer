// packages/cad-pipeline/src/gates/report.ts
//
// Phase 4 Task 9: the full §6 crown QC-REPORT assembly — `runCrownQc` gathers
// every gate input (some via async manifold-3d booleans), runs the whole ordered
// gate set through the deterministic `runQcGates` runner, and returns one
// `QcReport` (shared-types) ready to store on the restoration's `qc` field.
//
// ## The gate set + order (runner.ts's documented Task-9 order)
//
//   watertight → manifold → selfIntersection → minWallThickness → marginFit →
//   cementGap → seating → connectorCrossSection → contact (→ toolAccess, for a milled crown)
//
// ## Async measure, sync gates (determinism preserved)
//
// Two gates rest on manifold-3d booleans (WASM, async): `seating`
// (intersect+volume) and `selfIntersection` (construct-probe). Their MEASUREMENTS
// are taken ONCE here, up front (`measureSeating`, `measureSelfIntersection`), and
// `analyzeMesh` is run ONCE for the watertight+manifold gates. The gates
// themselves are then pure synchronous `(input) => QcGateResult` functions the
// runner executes in deterministic array order — so the runner stays synchronous
// and every acknowledgment/dedup rule in `runner.ts` applies unchanged.
//
// ## The wall is measured on the delivered crown
//
// `minWallThickness` measures from the intaglio to the outer surface of
// `crownSolid` (`extractCrownOuterSurface`), so it sees every sculpt stroke, the
// heal and the auto-thicken. The caller has no outer surface to pass in: until
// kernel 0.48.0 it passed the one from before the sculpting, and a crown ground
// down to 0.05 mm passed.
// `cervicalRingTrim` says whether the margin-band seam is part of that surface.
//
// ## Determinism (CLAUDE.md invariant 2)
//
// The report is a pure function of its inputs + params + kernel/manifold-3d
// version: no `Date.now`, no `Math.random`, no worker-scheduling dependence. The
// `QcReport` carries NO timestamp (see shared-types' `QcReport` — it is
// `journalHash`/version-addressed), so the report is hash-stable across runs; the
// caller may stamp a display timestamp on the surrounding journal `Operation`
// (never inside the report or any gate computation).
//
// ## Thresholds come from the caller's resolved profile (invariant 7)
//
// Every clinical threshold (`minWallThicknessMm`, `occlusalMinWallThicknessMm`,
// `connectorAreaTargetMm2`, the contact target penetrations carried on the
// residuals) is passed IN by the caller from the resolved profile — never
// hardcoded here. Gate TOLERANCES that are QC-gate constants (margin-fit 10 µm,
// seating 1e-6 mm³ interference — a derived measurement-noise floor, not zero,
// contact 50 µm) live in their own gate modules and are
// overridable via the optional fields below.
//
// DOM/Three-free (invariant 6) — callable identically from the client worker
// (`kernel-workers` runQc job) and the Node server's export re-validation.
import { analyzeMesh, extractCrownOuterSurface, IntaglioBindingError, measureIntaglioBinding, type IndexedMesh, type ToolApproach, type Vec3 } from '@dqcad/kernel';
import type { QcReport } from '@dqcad/shared-types';
import { runQcGates, type QcGate } from './runner.ts';
import { watertightGate, manifoldGate } from './watertight.ts';
import { measureSelfIntersection, selfIntersectionGate, type SelfIntersectionMeasurement } from './selfIntersection.ts';
import { minWallThicknessGate } from './minWallThickness.ts';
import { marginFitGate } from './marginFit.ts';
import { measureSeating, seatingGate, type SeatingMeasurement } from './seating.ts';
import { connectorCrossSectionGate, type ConnectorCrossSection } from './connectorCrossSection.ts';
import { contactGate, type ContactResidualInput } from './contact.ts';
import { cementGapGate, measureCementGapForGate, type CementGapTarget } from './cementGap.ts';
import { measureToolAccessForGate, toolAccessGate, type ToolAccessInput } from './toolAccess.ts';

export interface RunCrownQcInput {
  /** The finished watertight crown solid (T7 shell / T8 sculpt output). */
  readonly crownSolid: IndexedMesh;
  /** The crown INNER (intaglio) surface — for margin-fit + min-wall. Must be
   * the one inside `crownSolid` (see `runCrownQc`'s `@throws`). */
  readonly innerSurfaceMesh: IndexedMesh;
  /** `true` if the outer surface was cut along a FITTED template's cervical ring
   * (ADR-023): then `minWallThickness` leaves out the margin-band seam, which is the
   * planned underside of the wall. Absent or `false`: the seam counts as outer
   * surface — see `extractCrownOuterSurface`. */
  readonly cervicalRingTrim?: boolean;
  /** The prep die (watertight) — for the seating simulation. */
  readonly dieSolid: IndexedMesh;
  /** Confirmed margin dense on-surface polyline (`resampledPoints`). */
  readonly marginResampledPoints: readonly Vec3[];
  /** Insertion axis (unit vector). */
  readonly insertionAxis: Vec3;

  // --- profile-resolved clinical thresholds (from context.materialProfile) ---
  readonly minWallThicknessMm: number;
  readonly occlusalMinWallThicknessMm: number;
  readonly connectorAreaTargetMm2: number;

  // --- T6 morph contact residuals ---
  readonly contacts: readonly ContactResidualInput[];
  readonly contactClampWarning: boolean;
  /** The morph→shell HEAL error bound (mm) — the shell stage's
   * `healOuterErrorBoundMm` (`healOuterAnatomy`'s `pitchMm/2`), or omitted/0 when
   * the outer was not healed. SUMMED onto each contact's residual by the contact
   * gate (the consumer summation the kernel doc requires — see `contact.ts`'s
   * `outerShiftBoundMm`). Omit ⇒ 0 ⇒ byte-identical to the pre-heal report. */
  readonly healErrorBoundMm?: number;
  /** The gap the intaglio was built for, and the overcut its relief for the milling
   * tool reported (0 when not milled): what the cementGap gate measures against
   * (ADR-029). Required: no crown report without that gate. */
  readonly cementGap: CementGapTarget;
  /** The milling tool the intaglio was built for (ADR-028) — adds the toolAccess
   * gate, last. Absent (not milled, or a case from before Phase 15) ⇒ no such
   * gate, and a report byte-identical to before. */
  readonly toolAccess?: {
    /** Effective tool radius in the finished crown, mm. */
    readonly radiusMm: number;
    readonly approach: ToolApproach;
    readonly marginReliefClipped: boolean;
  };

  // --- optional gate-tolerance / measurement overrides ---
  readonly marginExclusionMm?: number;
  readonly marginFitThresholdMm?: number;
  readonly seatingInterferenceVolumeToleranceMm3?: number;
  readonly contactToleranceMm?: number;
  /** Phase 6 bridge connectors (absent/empty → single-crown N/A stub). */
  readonly connectors?: readonly ConnectorCrossSection[];

  // --- report metadata ---
  readonly kernelVersion: string;
  readonly profileVersion: string;
  readonly journalHash: string;
  /** Gate names the user has explicitly (journaled) acknowledged. */
  readonly acknowledgedGates?: ReadonlySet<string> | readonly string[];
}

/** Everything the (sync) gate thunks read — pre-computed once (analyzeMesh +
 * the two async manifold-3d measurements). */
interface CrownQcContext {
  readonly input: RunCrownQcInput;
  readonly stats: ReturnType<typeof analyzeMesh>;
  readonly seating: SeatingMeasurement;
  readonly selfIntersection: SelfIntersectionMeasurement;
  /** The outer surface of `crownSolid` itself, for min-wall. */
  readonly outerSurface: IndexedMesh;
}

/**
 * Runs the full §6 crown QC gate set and assembles the `QcReport`. Async only
 * because two gates use manifold-3d booleans (measured once up front); the
 * report itself is a deterministic, hash-stable pure function of the inputs +
 * kernel/manifold-3d version — `onProgress` (if given) is fire-and-forget
 * progress reporting that affects NO computed value. See this file's module doc.
 *
 * @param onProgress optional [0..1] progress callback — emitted at the two WASM
 * measurement phases and once per gate (for the worker job's progress UI).
 * @param checkCancel awaited now and then during the cementGap and toolAccess
 * measurements, which can take many seconds; throws to cancel.
 *
 * @throws {IntaglioBindingError} before any gate runs, if `innerSurfaceMesh` is
 * not the intaglio inside `crownSolid`: the gates that measure it would then
 * describe another crown.
 * @throws {CementGapInputError} if `cementGap` or the margin loop is unusable.
 * @throws {ToolAccessInputError} if `toolAccess` or the margin loop is unusable.
 */
export async function runCrownQc(
  input: RunCrownQcInput,
  onProgress?: (fraction: number) => void,
  checkCancel?: () => Promise<void>,
): Promise<QcReport> {
  onProgress?.(0);
  const binding = measureIntaglioBinding(input.crownSolid, input.innerSurfaceMesh);
  if (!binding.bound) throw new IntaglioBindingError(binding);
  const stats = analyzeMesh(input.crownSolid);
  onProgress?.(0.1);
  // Async measurements (WASM) taken once, up front.
  const seating = await measureSeating(input.crownSolid, input.dieSolid);
  onProgress?.(0.4);
  const selfIntersection = await measureSelfIntersection(input.crownSolid);
  onProgress?.(0.6);

  // The two long measurements, then the gates, share the rest of the progress.
  const { cementGap, toolAccess } = input;
  const toolFrom = toolAccess ? 0.75 : 0.9;
  const gatesFrom = 0.9;
  const progressing = (from: number, to: number) => ({
    onProgress: (fraction: number): void => onProgress?.(from + (to - from) * fraction),
    checkCancel,
  });
  const gapMeasurement = await measureCementGapForGate(
    {
      innerSurfaceMesh: input.innerSurfaceMesh,
      dieSolid: input.dieSolid,
      marginResampledPoints: input.marginResampledPoints,
      insertionAxis: input.insertionAxis,
      // Named one by one, as for the tool below.
      marginalGapMm: cementGap.marginalGapMm,
      cementGapMm: cementGap.cementGapMm,
      spacerStartMm: cementGap.spacerStartMm,
      blendWidthMm: cementGap.blendWidthMm,
      overcutMm: cementGap.overcutMm,
    },
    progressing(0.6, toolFrom),
  );
  const toolInput: ToolAccessInput | null = toolAccess
    ? {
        innerSurfaceMesh: input.innerSurfaceMesh,
        marginResampledPoints: input.marginResampledPoints,
        insertionAxis: input.insertionAxis,
        marginExclusionMm: input.marginExclusionMm,
        // Named one by one: the payload may come from outside and must not
        // replace the fields above.
        radiusMm: toolAccess.radiusMm,
        approach: toolAccess.approach,
        marginReliefClipped: toolAccess.marginReliefClipped,
      }
    : null;
  const toolMeasurement =
    toolInput &&
    (await measureToolAccessForGate(toolInput, progressing(toolFrom, gatesFrom)));

  const baseGates: readonly QcGate<CrownQcContext>[] = [
    (c) => watertightGate({ stats: c.stats }),
    (c) => manifoldGate({ stats: c.stats }),
    (c) => selfIntersectionGate({ measurement: c.selfIntersection }),
    (c) =>
      minWallThicknessGate({
        innerSurfaceMesh: c.input.innerSurfaceMesh,
        outerSurfaceMesh: c.outerSurface,
        minWallThicknessMm: c.input.minWallThicknessMm,
        occlusalMinWallThicknessMm: c.input.occlusalMinWallThicknessMm,
        insertionAxis: c.input.insertionAxis,
        marginResampledPoints: c.input.marginResampledPoints,
        marginExclusionMm: c.input.marginExclusionMm,
      }),
    (c) =>
      marginFitGate({
        innerSurfaceMesh: c.input.innerSurfaceMesh,
        marginResampledPoints: c.input.marginResampledPoints,
        thresholdMm: c.input.marginFitThresholdMm,
      }),
    () => cementGapGate({ measurement: gapMeasurement, overcutMm: cementGap.overcutMm }),
    (c) => seatingGate({ measurement: c.seating, interferenceVolumeToleranceMm3: c.input.seatingInterferenceVolumeToleranceMm3 }),
    (c) => connectorCrossSectionGate({ connectorAreaTargetMm2: c.input.connectorAreaTargetMm2, connectors: c.input.connectors }),
    (c) =>
      contactGate({
        contacts: c.input.contacts,
        contactClampWarning: c.input.contactClampWarning,
        toleranceMm: c.input.contactToleranceMm,
        outerShiftBoundMm: c.input.healErrorBoundMm,
      }),
    ...(toolInput && toolMeasurement ? [() => toolAccessGate({ ...toolInput, measurement: toolMeasurement })] : []),
  ];

  // Per-gate progress over the [gatesFrom..1.0] band — pure wrapping, no effect on the
  // computed result (each wrapped gate delegates to the real gate).
  const total = baseGates.length;
  const gates: readonly QcGate<CrownQcContext>[] = baseGates.map((gate, i) => (c: CrownQcContext) => {
    const result = gate(c);
    onProgress?.(gatesFrom + ((1 - gatesFrom) * (i + 1)) / total);
    return result;
  });

  const context: CrownQcContext = {
    input,
    stats,
    seating,
    selfIntersection,
    outerSurface: extractCrownOuterSurface(input.crownSolid, input.innerSurfaceMesh, input.cervicalRingTrim === true ? 'omitted' : 'included'),
  };
  const report = runQcGates(context, gates, {
    kernelVersion: input.kernelVersion,
    profileVersion: input.profileVersion,
    journalHash: input.journalHash,
    acknowledgedGates: input.acknowledgedGates,
  });
  onProgress?.(1);
  return report;
}
