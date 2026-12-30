// apps/client/src/ui/ManufacturingSection.tsx
//
// How the crown is made, with which tool, and what that means for the inner
// surface: the extra gap and the tool access result (ADR-028 section 6). Part of
// the inner-surface stage of CrownDesignPanel.tsx. Nothing is preselected.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Restoration } from '@dqcad/shared-types';
import { crownDesignEngine } from '../engine/crownDesign';
import { isQcStale, type CrownPrerequisiteCode } from '../engine/crownWorkflow';
import {
  findMillingProfile,
  finishedToolDiameterMm,
  KNOWN_MILLING_PROFILES,
  ManufacturingInvalidError,
  setManufacturing,
  TOOL_ACCESS_GATE_NAME,
  TOOL_ACCESS_GATE_THRESHOLD_MM,
  toolAccessGateCauses,
} from '../engine/manufacturing';
import { resolveFullMaterialProfile } from '../engine/materialProfile';
import { useCaseStore } from '../state/caseStore';
import { useCrownStore } from '../state/crownStore';
import { REASON_KEY } from './crownReasons';

/** A milling choice as entered. It is stored only once it is complete, since
 * storing it drops everything built for the previous one. */
interface MilledDraft {
  toolId: string;
  factor: string;
}

/** The factor as a number; a comma is a decimal point, too. NaN if it is none. */
function parseFactor(text: string): number {
  return text.trim() === '' ? NaN : Number(text.trim().replace(',', '.'));
}

export function useManufacturingChoice(restoration: Restoration | null) {
  const [draft, setDraft] = useState<MilledDraft | null>(null);
  const [problem, setProblem] = useState<CrownPrerequisiteCode | null>(null);
  const material = resolveFullMaterialProfile(useCaseStore((state) => state.document));
  const stored = restoration?.manufacturing;

  const shown: MilledDraft =
    draft ??
    (stored?.method === 'milled'
      ? { toolId: findMillingProfile(stored.millingProfile)?.id ?? '', factor: String(stored.enlargementFactor) }
      : { toolId: '', factor: '' });
  const profile = KNOWN_MILLING_PROFILES.find((p) => p.id === shown.toolId);
  const factor = material.milledPresintered ? parseFactor(shown.factor) : 1;

  const missing = draft === null ? null : !profile ? 'tool' : material.milledPresintered && shown.factor.trim() === '' ? 'factor' : null;
  /** The material changed to one without a factor, which completed the entered
   * choice. Storing it drops what is built, so the user does that. */
  const completedByMaterial = draft !== null && missing === null && !material.milledPresintered;

  function store(value: Parameters<typeof setManufacturing>[1]): void {
    if (!restoration) return;
    try {
      setManufacturing(restoration.id, value);
      setDraft(null);
      setProblem(null);
    } catch (error) {
      if (!(error instanceof ManufacturingInvalidError)) throw error;
      setProblem(error.code);
    }
  }

  return {
    stored,
    material,
    shown,
    profile,
    factor,
    missing,
    completedByMaterial,
    // A factor was refused; without a factor there is nothing to refuse.
    problem: completedByMaterial ? null : problem,
    method: draft ? 'milled' : (stored?.method ?? null),
    /** Entered, but not stored yet: nothing may be built meanwhile. */
    pending: draft !== null,
    edit(next: MilledDraft): void {
      setDraft(next);
      setProblem(null);
    },
    chooseNotMilled: () => store({ method: 'notMilled' }),
    /** Stores the entered choice if nothing is missing. */
    commit(next: MilledDraft = shown): void {
      const tool = KNOWN_MILLING_PROFILES.find((p) => p.id === next.toolId);
      const enlargementFactor = material.milledPresintered ? parseFactor(next.factor) : 1;
      setDraft(next);
      if (!tool || (material.milledPresintered && next.factor.trim() === '')) return;
      const { id, version, checksum } = tool;
      store({ method: 'milled', millingProfile: { id, version, checksum }, enlargementFactor });
    },
  };
}

export function ManufacturingSection({
  choice,
  restoration,
  pitchMm,
  blockedReason,
}: {
  choice: ReturnType<typeof useManufacturingChoice>;
  restoration: Restoration;
  /** The voxel pitch entered for the next build. */
  pitchMm: number;
  /** Why the stage is blocked, as it already says itself. */
  blockedReason: CrownPrerequisiteCode | null;
}) {
  const { t } = useTranslation();
  const busy = useCrownStore((state) => state.busyStage !== null);
  const { stored, material, shown, profile, factor, problem, method, pending, missing, completedByMaterial } = choice;
  const { min, max } = material.enlargementFactorRange;
  const isOldCase = !stored && restoration.stages.innerSurface !== undefined;
  const reliefBoundMm = crownDesignEngine.toolReliefBoundAt(pitchMm);
  const factorFits = !material.milledPresintered || (factor >= min && factor <= max);
  const storedChoice =
    stored?.method === 'milled'
      ? t('crown.milling.storedMilled', {
          tool: findMillingProfile(stored.millingProfile)?.label ?? stored.millingProfile.id,
          factor: stored.enlargementFactor,
        })
      : t('crown.milling.notMilled');

  return (
    <>
      <fieldset className="crown-stage__manual" disabled={busy} data-testid="crown-manufacturing">
        <legend>{t('crown.milling.methodLabel')}</legend>
        <label className="crown-stage__checkbox">
          <input
            type="radio"
            name="crown-manufacturing"
            checked={method === 'milled'}
            onChange={() => choice.edit({ toolId: '', factor: '' })}
            data-testid="crown-manufacturing-milled"
          />
          {t('crown.milling.milled')}
        </label>
        <label className="crown-stage__checkbox">
          <input
            type="radio"
            name="crown-manufacturing"
            checked={method === 'notMilled'}
            onChange={() => choice.chooseNotMilled()}
            data-testid="crown-manufacturing-notMilled"
          />
          {t('crown.milling.notMilled')}
        </label>
        {method === 'milled' && (
          <>
            <label className="crown-stage__field">
              {t('crown.milling.toolLabel')}
              <select
                value={shown.toolId}
                onChange={(event) => choice.commit({ ...shown, toolId: event.target.value })}
                data-testid="crown-milling-tool"
              >
                <option value="" disabled>
                  {t('crown.milling.toolPlaceholder')}
                </option>
                {KNOWN_MILLING_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {material.milledPresintered && (
              <label className="crown-stage__field">
                {t('crown.milling.factorLabel', { min: min.toFixed(2), max: max.toFixed(2) })}
                <input
                  type="text"
                  inputMode="decimal"
                  value={shown.factor}
                  onChange={(event) => choice.edit({ ...shown, factor: event.target.value })}
                  onBlur={() => pending && choice.commit()}
                  onKeyDown={(event) => event.key === 'Enter' && choice.commit()}
                  data-testid="crown-milling-factor"
                />
              </label>
            )}
            {!material.milledPresintered && stored?.method === 'milled' && stored.enlargementFactor !== 1 && !pending && (
              <p className="crown-stage__warning" data-testid="crown-milling-stored-factor">
                {t('crown.milling.finalSize', { factor: stored.enlargementFactor })}{' '}
                <button type="button" disabled={!profile} onClick={() => choice.commit()} data-testid="crown-milling-final-size">
                  {t('crown.milling.useFinalSize')}
                </button>
              </p>
            )}
            {completedByMaterial && (
              <p className="crown-stage__warning" data-testid="crown-milling-completed">
                {t('crown.milling.noFactorNeeded')}{' '}
                <button type="button" onClick={() => choice.commit()} data-testid="crown-milling-use-choice">
                  {t('crown.milling.useChoice')}
                </button>
              </p>
            )}
            {profile && factorFits && (
              <p className="crown-stage__readout" data-testid="crown-milling-finished-size">
                {t('crown.milling.finishedSize', { size: finishedToolDiameterMm(profile, factor).toFixed(2) })}
              </p>
            )}
          </>
        )}
      </fieldset>
      {method === null && !isOldCase && blockedReason !== 'manufacturingNotChosen' && (
        <p className="crown-stage__warning" data-testid="crown-manufacturing-choose">
          {t('crown.milling.choose')}
        </p>
      )}
      {method === null && isOldCase && (
        <p className="crown-stage__note" data-testid="crown-milling-notchecked">
          {t('crown.milling.oldCase')}
        </p>
      )}
      {missing && (
        <p className="crown-stage__warning" data-testid="crown-manufacturing-missing">
          {missing === 'factor' ? t('crown.milling.factorMissing') : t('crown.milling.toolMissing')}
        </p>
      )}
      {problem && (
        <p className="crown-stage__blocked" data-testid="crown-manufacturing-problem">
          {t('crown.blocked', { reason: t(REASON_KEY[problem]) })}
        </p>
      )}
      {pending && stored && (
        <p className="crown-stage__note" data-testid="crown-manufacturing-stored">
          {t('crown.milling.storedApplies', { choice: storedChoice })}
        </p>
      )}
      {!pending && reliefBoundMm !== null && reliefBoundMm > TOOL_ACCESS_GATE_THRESHOLD_MM && (
        <p className="crown-stage__warning" data-testid="crown-milling-pitch-hint">
          {t('crown.milling.pitchHint', {
            bound: Math.ceil(reliefBoundMm * 1000),
            limit: Math.round(TOOL_ACCESS_GATE_THRESHOLD_MM * 1000),
          })}
        </p>
      )}
    </>
  );
}

/** What the built inner surface means for the tool: the extra gap, and the
 * result of the tool access check. */
export function ToolAccessResult({ restoration }: { restoration: Restoration }) {
  const { t } = useTranslation();
  const relief = useCrownStore((state) => state.inner?.toolRelief ?? null);
  const heatmap = useCrownStore((state) => state.overcutHeatmapVisible);
  if (restoration.manufacturing?.method !== 'milled' || restoration.stages.innerSurface === undefined) return null;

  const report = isQcStale(restoration) ? null : restoration.qc;
  const gate = report?.gates.find((g) => g.gate === TOOL_ACCESS_GATE_NAME);
  const status = !gate ? 'pending' : gate.passed ? 'passed' : gate.acknowledged ? 'acknowledged' : 'failed';
  const causes = gate && toolAccessGateCauses(gate);
  const reasons: string[] = [];
  if (relief?.marginReliefClipped || causes?.reliefClipped) reasons.push(t('crown.milling.clipped'));
  if (causes?.shankBlocked) reasons.push(t('crown.milling.shankBlocked'));
  if (status === 'failed' && reasons.length === 0) reasons.push(t('crown.milling.tooMuchLeft'));

  return (
    <>
      {relief && (
        <>
          <p className="crown-stage__readout" data-testid="crown-milling-overcut">
            {t('crown.milling.overcut', { gap: relief.maxOvercutMm.toFixed(2) })}
          </p>
          {relief.maxOvercutMm > 0 && (
            <label className="crown-stage__checkbox">
              <input
                type="checkbox"
                checked={heatmap}
                onChange={(event) => crownDesignEngine.setOvercutHeatmapVisible(event.target.checked)}
                data-testid="crown-milling-overcut-toggle"
              />
              {t('crown.milling.overcutToggle', { gap: relief.maxOvercutMm.toFixed(2) })}
            </label>
          )}
        </>
      )}
      <p className="crown-stage__readout" data-testid="crown-milling-access" data-status={status}>
        {t('crown.milling.access', { status: t(`crown.milling.status.${status}`) })}
      </p>
      {reasons.length > 0 && status !== 'acknowledged' && (
        <p className="crown-stage__warning" data-testid="crown-milling-access-hint">
          {[...reasons, t('crown.milling.waysOut')].join(' ')}
        </p>
      )}
    </>
  );
}
