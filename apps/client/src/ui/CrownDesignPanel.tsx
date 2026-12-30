// apps/client/src/ui/CrownDesignPanel.tsx
//
// Phase 4 Task 10 — the staged crown-design panel. Pure React/DOM shell: it
// subscribes to state/crownStore.ts (the ephemeral workflow snapshot) and
// state/caseStore.ts (the committed stages/QcReport in the case document) and
// calls back into `crownDesignEngine` (engine/crownDesign.ts) — ZERO geometry
// math, ZERO Three.js here (CLAUDE.md layer rule; the engine owns all of it).
// Renders the seven stage sub-panels in fixed order, each enabled/blocked by the
// pure state machine's gate (crownStore.gates), plus an HONEST failure banner
// that surfaces a stage error (e.g. the shell's NonManifoldInputError on the
// real distorted tooth-11 morph — T9) and never hides it.
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Restoration } from '@dqcad/shared-types';
import { CEMENT_GAP_GATE_NAME, crownDesignEngine } from '../engine/crownDesign';
import { isQcStale } from '../engine/crownWorkflow';
import { errorHintKey } from '../engine/errorHint';
import { insertionAxisIsPlaceholder } from '../engine/restorations';
import { useCaseStore } from '../state/caseStore';
import { GateProvenanceNote, StandInDisclosure } from './StandInDisclosure';
import { NeighbourCapture } from './NeighbourCapture';
import { AnatomySourceNote } from './AnatomySourceNote';
import { REASON_KEY } from './crownReasons';
import { ManufacturingSection, ToolAccessResult, useManufacturingChoice } from './ManufacturingSection';
import { ToolAccessNotChecked } from './ToolAccessNotChecked';
import {
  useCrownStore,
  type CrownStageName,
  type MorphStrengthsUi,
  type SculptBrushType,
} from '../state/crownStore';

const STAGE_TITLE_KEY: Record<CrownStageName, string> = {
  prepDie: 'crown.prepDieTitle',
  innerSurface: 'crown.innerTitle',
  anatomy: 'crown.anatomyTitle',
  morph: 'crown.morphTitle',
  shell: 'crown.shellTitle',
  freeform: 'crown.freeformTitle',
  qc: 'crown.qcTitle',
};

/** Fire-and-forget an async engine action — the engine surfaces its own
 * failures into crownStore.error (rendered by the banner), so a rejected
 * promise here only needs swallowing to avoid an unhandled rejection. */
function run(action: () => Promise<void>): void {
  void action().catch(() => {
    /* surfaced via crownStore.error */
  });
}

function um(mm: number): string {
  return (mm * 1000).toFixed(0);
}

export function CrownDesignPanel() {
  const { t } = useTranslation();
  const document = useCaseStore((state) => state.document);
  const active = useCrownStore((state) => state.active);
  const restorationId = useCrownStore((state) => state.restorationId);
  const [pendingId, setPendingId] = useState('');
  const [startError, setStartError] = useState<string | null>(null);

  const restorations = document.restorations;

  function handleStart(): void {
    if (!pendingId) return;
    setStartError(null);
    try {
      crownDesignEngine.start(pendingId);
      // Phase 9 Task 4: look up (and verify) this tooth's library asset so
      // the anatomy stage can show it; never throws.
      void crownDesignEngine.refreshLibraryAnatomy();
    } catch (error) {
      // Translated frame around the raw engine message — see CavityDesignPanel
      // (sibling-panel `startErrorOther` pattern); never show bare English.
      setStartError(
        t('crown.startErrorOther', { message: error instanceof Error ? error.message : String(error) }),
      );
    }
  }

  if (!active || restorationId === null) {
    return (
      <section className="crown-panel" data-testid="crown-panel">
        <h2 className="crown-panel__title">{t('crown.panelTitle')}</h2>
        {restorations.length === 0 ? (
          <p className="crown-panel__empty">{t('crown.needsRestoration')}</p>
        ) : (
          <div className="crown-panel__start">
            <label className="crown-panel__field">
              {t('crown.restorationLabel')}
              <select
                value={pendingId}
                onChange={(event) => setPendingId(event.target.value)}
                data-testid="crown-restoration-select"
              >
                <option value="">{t('crown.selectPlaceholder')}</option>
                {restorations.map((r) => (
                  <option key={r.id} value={r.id}>
                    {t(`restoration.type.${r.type}`)} ({r.teeth.join(', ')})
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={handleStart}
              disabled={!pendingId}
              data-testid="crown-start-button"
              className="crown-panel__start-button"
            >
              {t('crown.startButton')}
            </button>
            {startError && (
              <p className="crown-panel__error" data-testid="crown-start-error">
                {startError}
              </p>
            )}
          </div>
        )}
      </section>
    );
  }

  return <CrownWorkflow restorationId={restorationId} />;
}

function CrownWorkflow({ restorationId }: { restorationId: string }) {
  const { t } = useTranslation();
  const document = useCaseStore((state) => state.document);
  const error = useCrownStore((state) => state.error);
  const errorStage = useCrownStore((state) => state.errorStage);
  const errorReason = useCrownStore((state) => state.errorReason);
  const hintKey = error ? errorHintKey(error) : null;
  const busyStage = useCrownStore((state) => state.busyStage);

  const restoration = document.restorations.find((r) => r.id === restorationId);

  return (
    <section className="crown-panel crown-panel--active" data-testid="crown-panel">
      <div className="crown-panel__header">
        <h2 className="crown-panel__title">{t('crown.panelTitle')}</h2>
        <button type="button" onClick={() => crownDesignEngine.clear()} data-testid="crown-close-button">
          {t('crown.cancelButton')}
        </button>
      </div>

      {restoration && insertionAxisIsPlaceholder(restoration) && (
        <div className="crown-panel__warning-banner" role="status" data-testid="crown-axis-warning">
          {t('crown.axisPlaceholderWarning')}
        </div>
      )}

      {error && (
        <div className="crown-panel__error-banner" role="alert" data-testid="crown-error">
          <span>
            {t('crown.errorBanner', {
              stage: errorStage ? t(STAGE_TITLE_KEY[errorStage]) : '',
              message: errorReason ? t(REASON_KEY[errorReason]) : error,
            })}
          </span>
          {hintKey && (
            <span className="crown-panel__error-hint" data-testid="crown-error-hint">
              {t(hintKey)}
            </span>
          )}
          <button type="button" onClick={() => crownDesignEngine.clearError()} data-testid="crown-error-clear">
            {t('crown.clearError')}
          </button>
        </div>
      )}

      <PrepDieStage busy={busyStage === 'prepDie'} />
      <InnerSurfaceStage busy={busyStage === 'innerSurface'} restoration={restoration ?? null} />
      <CaptureSection busy={busyStage !== null} />
      <AnatomyStage busy={busyStage === 'anatomy'} />
      <MorphStage busy={busyStage === 'morph'} />
      <ShellStage busy={busyStage === 'shell'} />
      <FreeformStage busy={busyStage === 'freeform'} />
      <QcStage busy={busyStage === 'qc'} restoration={restoration ?? null} />
    </section>
  );
}

function useGate(stage: CrownStageName) {
  return useCrownStore((state) => state.gates.find((g) => g.stage === stage) ?? null);
}

/** How far the running stage is; nothing before it reports it. */
function StageProgress({ stage }: { stage: CrownStageName }) {
  const percent = useCrownStore((state) => Math.round(state.progress * 100));
  if (percent <= 0) return null;
  return <span className="crown-stage__busy" data-testid={`crown-${stage}-progress`}> {percent}%</span>;
}

function StageShell({
  stage,
  title,
  busy,
  lead,
  children,
  showDone,
}: {
  stage: CrownStageName;
  title: string;
  busy: boolean;
  /** Shown whether the stage is blocked or not. */
  lead?: ReactNode;
  children: ReactNode;
  /** Overrides the ✓ "done" indicator (default: the gate's `complete` flag).
   * QC passes `qc?.passed === true && !stale` so a FAILED or STALE report
   * never shows a "done" checkmark (Important 3). */
  showDone?: boolean;
}) {
  const { t } = useTranslation();
  const gate = useGate(stage);
  const blocked = gate !== null && !gate.allowed;
  const done = showDone ?? gate?.complete ?? false;
  return (
    <div className={`crown-stage crown-stage--${stage}`} data-testid={`crown-stage-${stage}`} data-complete={done ? 'true' : 'false'}>
      <h3 className="crown-stage__title">
        {title}
        {done && <span className="crown-stage__done" data-testid={`crown-${stage}-done`}> ✓</span>}
        {busy && <span className="crown-stage__busy" data-testid={`crown-${stage}-busy`}> {t('crown.statusRunning')}</span>}
        {busy && <StageProgress stage={stage} />}
      </h3>
      {lead}
      {blocked && gate?.reason ? (
        <p className="crown-stage__blocked" data-testid={`crown-${stage}-blocked`}>
          {t('crown.blocked', { reason: t(REASON_KEY[gate.reason]) })}
        </p>
      ) : (
        children
      )}
    </div>
  );
}

/** The prepared die (Phase 10 Task 2, ADR-023): the closed prep cut from the
 * target scan, with what was kept, what was synthesised and its clearance
 * certificate — all from the journaled op. */
function PrepDieStage({ busy }: { busy: boolean }) {
  const { t } = useTranslation();
  const gate = useGate('prepDie');
  const die = useCrownStore((state) => state.prepDie);
  return (
    <StageShell stage="prepDie" title={t('crown.prepDieTitle')} busy={busy}>
      <p className="crown-stage__note">{t('crown.prepDieNote')}</p>
      <button
        type="button"
        disabled={busy || !gate?.allowed}
        onClick={() => run(() => crownDesignEngine.runPrepDie())}
        data-testid="crown-prepdie-run"
      >
        {t('crown.prepDieRun')}
      </button>
      {die && (
        <>
          <p className="crown-stage__readout" data-testid="crown-prepdie-readout">
            {t('crown.prepDieReadout', {
              kept: die.keptTriangleCount,
              synthetic: die.syntheticTriangleCount,
              radial: die.radialSkirtMm.toFixed(1),
              depth: die.depthSkirtMm.toFixed(1),
            })}
          </p>
          <p className="crown-stage__readout" data-testid="crown-prepdie-certificate">
            {die.clearanceMm === null
              ? t('crown.prepDieClosedByScan')
              : t('crown.prepDieCertificate', { clearance: um(die.clearanceMm), required: um(die.requiredClearanceMm) })}
          </p>
          {die.foldTrianglesDropped > 0 && (
            <p className="crown-stage__note" data-testid="crown-prepdie-fold">
              {t('crown.prepDieFoldRepair', { count: die.foldTrianglesDropped })}
            </p>
          )}
        </>
      )}
    </StageShell>
  );
}

function InnerSurfaceStage({ busy, restoration }: { busy: boolean; restoration: Restoration | null }) {
  const { t } = useTranslation();
  const gate = useGate('innerSurface');
  const inner = useCrownStore((state) => state.inner);
  const ghost = useCrownStore((state) => state.innerGhostVisible);
  const [pitchUm, setPitchUm] = useState(20);
  const choice = useManufacturingChoice(restoration);
  return (
    <StageShell
      stage="innerSurface"
      title={t('crown.innerTitle')}
      busy={busy}
      lead={
        restoration && (
          <ManufacturingSection
            choice={choice}
            restoration={restoration}
            pitchMm={pitchUm / 1000}
            blockedReason={gate?.reason ?? null}
          />
        )
      }
    >
      <label className="crown-stage__field">
        {t('crown.innerPitchLabel')}
        <input
          type="number"
          min={5}
          step={5}
          value={pitchUm}
          onChange={(event) => setPitchUm(Number(event.target.value))}
          data-testid="crown-inner-pitch"
        />
        <span>µm</span>
      </label>
      <button
        type="button"
        disabled={busy || !gate?.allowed || choice.pending}
        onClick={() => run(() => crownDesignEngine.runInnerSurface({ pitchMm: pitchUm / 1000 }))}
        data-testid="crown-inner-run"
      >
        {t('crown.innerRun')}
      </button>
      {inner && (
        <p className="crown-stage__readout" data-testid="crown-inner-readout">
          {t('crown.innerReadout', { error: um(inner.errorBoundMm), tris: inner.patchTriangleCount, verts: inner.marginVertexCount })}
        </p>
      )}
      {restoration && <ToolAccessResult restoration={restoration} />}
      <label className="crown-stage__checkbox">
        <input type="checkbox" checked={ghost} onChange={(e) => crownDesignEngine.setInnerGhostVisible(e.target.checked)} data-testid="crown-inner-ghost" />
        {t('crown.innerGhostToggle')}
      </label>
    </StageShell>
  );
}

/** The neighbour / antagonist capture (Phase 9 Task 3). It reads only the
 * margin, the insertion axis and the arch scan, so it is offered as soon as a
 * session runs — not gated behind the intaglio, which an open scan cannot
 * have yet. The anatomy stage consumes what was captured. */
function CaptureSection({ busy }: { busy: boolean }) {
  const capture = useCrownStore((state) => state.capture);
  return (
    <NeighbourCapture
      workflow="crown"
      capture={capture}
      disabled={busy}
      onConfirmOppositeArch={() => run(() => crownDesignEngine.confirmOppositeArchAntagonist())}
    />
  );
}

function AnatomyStage({ busy }: { busy: boolean }) {
  const { t } = useTranslation();
  const gate = useGate('anatomy');
  const anatomy = useCrownStore((state) => state.anatomy);
  const capture = useCrownStore((state) => state.capture);
  const libraryAnatomy = useCrownStore((state) => state.libraryAnatomy);
  const useLibraryAnatomy = useCrownStore((state) => state.useLibraryAnatomy);
  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const [tz, setTz] = useState(0);
  return (
    <StageShell stage="anatomy" title={t('crown.anatomyTitle')} busy={busy}>
      <p className="crown-stage__note">{t('crown.anatomyLibraryNote')}</p>
      {libraryAnatomy?.origin === 'library' && (
        <>
          <p className="crown-stage__note" data-testid="crown-anatomy-library-available">
            {t('anatomySource.libraryAvailable', {
              fdi: libraryAnatomy.fdi,
              version: libraryAnatomy.version,
              kind: t(`anatomySource.kind.${libraryAnatomy.assetKind}`),
            })}
          </p>
          <label className="crown-stage__field">
            <input
              type="checkbox"
              checked={useLibraryAnatomy}
              disabled={busy}
              onChange={(e) => crownDesignEngine.setUseLibraryAnatomy(e.target.checked)}
              data-testid="crown-anatomy-use-library"
            />
            {t('anatomySource.useLibrary')}
          </label>
        </>
      )}
      {libraryAnatomy?.origin === 'builtin' && (
        <p className="crown-stage__note" data-testid="crown-anatomy-library-unavailable">
          {t('anatomySource.libraryUnavailable', {
            reason: t(`anatomySource.reason.${libraryAnatomy.reason}`, { detail: libraryAnatomy.detail ?? '' }),
          })}
        </p>
      )}
      <button type="button" disabled={busy || !gate?.allowed} onClick={() => run(() => crownDesignEngine.placeAnatomyAuto())} data-testid="crown-anatomy-autoplace">
        {t('crown.anatomyAutoPlace')}
      </button>
      {anatomy && (
        <>
          <p className="crown-stage__readout" data-testid="crown-anatomy-readout">
            {t('crown.anatomyReadout', {
              md: anatomy.scaleMesialDistal.toFixed(2),
              bl: anatomy.scaleBuccoLingual.toFixed(2),
              og: anatomy.scaleOcclusoGingival.toFixed(2),
            })}
            {anatomy.usedProximalGap && ` · ${t('crown.anatomyProximalGap')}`}
            {anatomy.antagonistUsed && ` · ${t('crown.anatomyAntagonist')}`}
          </p>
          {anatomy.cervicalFit && (
            <p className="crown-stage__readout" data-testid="crown-anatomy-cervical-fit">
              {t('crown.anatomyCervicalFit', {
                residual: Math.round(anatomy.cervicalFit.errorBoundMm * 1000),
                bound: Math.round(anatomy.cervicalFit.maxResidualMm * 1000),
                offset: Math.round(anatomy.cervicalFit.emergenceOffsetMm * 1000),
                moved: Math.round(anatomy.cervicalFit.maxRingDisplacementMm * 1000),
                ring: anatomy.cervicalFit.ringVertexCount,
                added: anatomy.cervicalFit.ringVertexCountAdded,
              })}
            </p>
          )}
          {anatomy.heightDatum && (
            <p className="crown-stage__readout" data-testid="crown-anatomy-height-datum">
              {anatomy.heightDatum.source === 'neighbours'
                ? t('crown.anatomyHeightDatum.neighbours', { level: (anatomy.heightDatum.neighbourLevelMm ?? 0).toFixed(2) })
                : anatomy.heightDatum.source === 'antagonist'
                  ? t('crown.anatomyHeightDatum.antagonist')
                  : t('crown.anatomyHeightDatum.uniform', {
                      reason: t(`crown.anatomyHeightDatum.reason.${anatomy.heightDatum.reason ?? 'none'}`),
                    })}
            </p>
          )}
          {anatomy.heightDatum && anatomy.heightDatum.occlusalReductionShortfallMm > 0 && (
            <p className="crown-stage__warning" role="alert" data-testid="crown-anatomy-occlusal-shortfall">
              {t('crown.occlusalShortfall', { shortfall: anatomy.heightDatum.occlusalReductionShortfallMm.toFixed(2) })}
            </p>
          )}
          {anatomy.anatomySource && <AnatomySourceNote source={anatomy.anatomySource} manual={anatomy.manual} />}
          {anatomy.neighbourProvenance !== null && anatomy.neighbourProvenance !== 'case' && (
            <StandInDisclosure
              messageKey={capture.archScanAvailable ? 'provenance.crownNeighbours' : 'provenance.noNeighbourGeometry'}
              testId="crown-neighbours-placeholder"
            />
          )}
          <fieldset className="crown-stage__manual">
            <legend>{t('crown.anatomyManualTitle')}</legend>
            <label className="crown-stage__field">
              {t('crown.anatomyTranslateX')}
              <input type="number" step={0.1} value={tx} onChange={(e) => setTx(Number(e.target.value))} data-testid="crown-anatomy-tx" />
            </label>
            <label className="crown-stage__field">
              {t('crown.anatomyTranslateY')}
              <input type="number" step={0.1} value={ty} onChange={(e) => setTy(Number(e.target.value))} data-testid="crown-anatomy-ty" />
            </label>
            <label className="crown-stage__field">
              {t('crown.anatomyTranslateZ')}
              <input type="number" step={0.1} value={tz} onChange={(e) => setTz(Number(e.target.value))} data-testid="crown-anatomy-tz" />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => run(() => crownDesignEngine.commitAnatomyTransform({ translationMm: [tx, ty, tz] }))}
              data-testid="crown-anatomy-commit"
            >
              {t('crown.anatomyCommit')}
            </button>
          </fieldset>
        </>
      )}
    </StageShell>
  );
}

function MorphStage({ busy }: { busy: boolean }) {
  const { t } = useTranslation();
  const gate = useGate('morph');
  const morph = useCrownStore((state) => state.morph);
  const strengths = useCrownStore((state) => state.strengths);
  const morphBusy = useCrownStore((state) => state.morphBusy);
  const contactHeatmap = useCrownStore((state) => state.contactHeatmapVisible);

  function onSlide(kind: keyof MorphStrengthsUi, value: number): void {
    const next = { ...strengths, [kind]: value };
    crownDesignEngine.setStrength(kind, value);
    // Live re-solve (resolveMorph) once the plan exists — fire-and-forget.
    if (morph) run(() => crownDesignEngine.previewMorphStrengths(next));
  }

  return (
    <StageShell stage="morph" title={t('crown.morphTitle')} busy={busy}>
      <button type="button" disabled={busy || !gate?.allowed} onClick={() => run(() => crownDesignEngine.runMorph())} data-testid="crown-morph-run">
        {t('crown.morphRun')}
      </button>
      {morph && (
        <>
          <StrengthSlider label={t('crown.morphStrengthMesial')} testid="crown-morph-mesial" value={strengths.proximalMesial} onChange={(v) => onSlide('proximalMesial', v)} />
          <StrengthSlider label={t('crown.morphStrengthDistal')} testid="crown-morph-distal" value={strengths.proximalDistal} onChange={(v) => onSlide('proximalDistal', v)} />
          <StrengthSlider label={t('crown.morphStrengthAntagonist')} testid="crown-morph-antagonist" value={strengths.antagonist} onChange={(v) => onSlide('antagonist', v)} />
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => crownDesignEngine.commitMorphStrengths(strengths))}
            data-testid="crown-morph-commit"
          >
            {t('crown.morphCommit')}
            {morphBusy && <span data-testid="crown-morph-updating"> {t('crown.morphUpdating')}</span>}
          </button>
          <p className="crown-stage__readout" data-testid="crown-morph-readout">
            {t('crown.morphReadout', {
              residual: morph.maxContactResidualMm !== null ? um(morph.maxContactResidualMm) : '—',
              seal: um(morph.marginSealMaxDeviationMm),
            })}
          </p>
          {morph.contacts.some((c) => c.targetOnSyntheticSurface) && (
            <p className="crown-stage__warning" role="alert" data-testid="crown-morph-contact-synthetic">
              {t('crown.morphContactOnSynthetic', {
                contacts: morph.contacts
                  .filter((c) => c.targetOnSyntheticSurface)
                  .map((c) => t(CONTACT_LABEL_KEYS[c.kind]))
                  .join(', '),
              })}
            </p>
          )}
          <label className="crown-stage__checkbox">
            <input type="checkbox" checked={contactHeatmap} onChange={(e) => crownDesignEngine.setContactHeatmapVisible(e.target.checked)} data-testid="crown-morph-contact-toggle" />
            {t('crown.morphContactHeatmapToggle')}
          </label>
        </>
      )}
    </StageShell>
  );
}

/** The contact kinds' display labels (the strength sliders' labels). */
const CONTACT_LABEL_KEYS = {
  proximalMesial: 'crown.morphStrengthMesial',
  proximalDistal: 'crown.morphStrengthDistal',
  antagonist: 'crown.morphStrengthAntagonist',
} as const;

function StrengthSlider({ label, testid, value, onChange }: { label: string; testid: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="crown-stage__field">
      {label}
      <input type="range" min={0} max={1} step={0.05} value={value} onChange={(e) => onChange(Number(e.target.value))} data-testid={testid} />
      <span className="crown-stage__field-value">{value.toFixed(2)}</span>
    </label>
  );
}

function ShellStage({ busy }: { busy: boolean }) {
  const { t } = useTranslation();
  const gate = useGate('shell');
  const shell = useCrownStore((state) => state.shell);
  const thickness = useCrownStore((state) => state.thicknessHeatmapVisible);
  const [autoThicken, setAutoThicken] = useState(false);
  return (
    <StageShell stage="shell" title={t('crown.shellTitle')} busy={busy}>
      <label className="crown-stage__checkbox">
        <input type="checkbox" checked={autoThicken} onChange={(e) => setAutoThicken(e.target.checked)} data-testid="crown-shell-autothicken" />
        {t('crown.shellAutoThicken')}
      </label>
      <button type="button" disabled={busy || !gate?.allowed} onClick={() => run(() => crownDesignEngine.constructShell({ autoThicken }))} data-testid="crown-shell-construct">
        {t('crown.shellConstruct')}
      </button>
      {shell && (
        <>
          <p className="crown-stage__readout" data-testid="crown-shell-readout">
            {shell.watertight ? t('crown.shellWatertightYes') : t('crown.shellWatertightNo')} ·{' '}
            {t('crown.shellReadout', { wall: shell.minWallThicknessMm.toFixed(2), volume: shell.volumeMm3.toFixed(1) })}
          </p>
          <label className="crown-stage__checkbox">
            <input type="checkbox" checked={thickness} onChange={(e) => crownDesignEngine.setThicknessHeatmapVisible(e.target.checked)} data-testid="crown-shell-thickness-toggle" />
            {t('crown.shellThicknessToggle')}
          </label>
        </>
      )}
    </StageShell>
  );
}

function FreeformStage({ busy }: { busy: boolean }) {
  const { t } = useTranslation();
  const gate = useGate('freeform');
  const brush = useCrownStore((state) => state.brush);
  const radius = useCrownStore((state) => state.brushRadiusMm);
  const strength = useCrownStore((state) => state.brushStrength);
  const outerLock = useCrownStore((state) => state.outerLock);
  const sculpt = useCrownStore((state) => state.sculpt);

  const brushes: SculptBrushType[] = ['add', 'remove', 'smooth'];
  const brushLabel: Record<SculptBrushType, string> = {
    add: 'crown.freeformBrushAdd',
    remove: 'crown.freeformBrushRemove',
    smooth: 'crown.freeformBrushSmooth',
  };

  return (
    <StageShell stage="freeform" title={t('crown.freeformTitle')} busy={busy}>
      <div className="crown-stage__brushes">
        {brushes.map((b) => (
          <button key={b} type="button" className={brush === b ? 'is-active' : ''} onClick={() => crownDesignEngine.setBrush(b)} data-testid={`crown-freeform-brush-${b}`}>
            {t(brushLabel[b])}
          </button>
        ))}
      </div>
      <label className="crown-stage__field">
        {t('crown.freeformRadiusLabel')}
        <input type="range" min={0.1} max={2} step={0.05} value={radius} onChange={(e) => crownDesignEngine.setBrushRadius(Number(e.target.value))} data-testid="crown-freeform-radius" />
        <span>{radius.toFixed(2)}</span>
      </label>
      <label className="crown-stage__field">
        {t('crown.freeformStrengthLabel')}
        <input type="range" min={0.01} max={0.5} step={0.01} value={strength} onChange={(e) => crownDesignEngine.setBrushStrength(Number(e.target.value))} data-testid="crown-freeform-strength" />
        <span>{strength.toFixed(2)}</span>
      </label>
      <label className="crown-stage__checkbox" data-testid="crown-freeform-lock">
        <input type="checkbox" checked={outerLock} onChange={(e) => crownDesignEngine.setOuterLock(e.target.checked)} data-testid="crown-freeform-lock-toggle" />
        {outerLock ? t('crown.freeformOuterLockOn') : t('crown.freeformOuterLockOff')}
      </label>
      <button
        type="button"
        disabled={busy || !gate?.allowed}
        onClick={() => run(() => crownDesignEngine.applySculptStroke({ center: [0, 0, 0], radiusMm: radius, strength, brush }))}
        data-testid="crown-freeform-apply"
      >
        {t('crown.freeformApply')}
      </button>
      {sculpt && (
        <p className="crown-stage__readout" data-testid="crown-freeform-readout">
          {t('crown.freeformReadout', { moved: sculpt.movedVertexCount, peak: um(sculpt.peakDisplacementMm) })}
        </p>
      )}
    </StageShell>
  );
}

function QcStage({ busy, restoration }: { busy: boolean; restoration: Restoration | null }) {
  const { t } = useTranslation();
  const gate = useGate('qc');
  const qc = restoration?.qc ?? null;
  // Defense-in-depth (the invalidation cascade normally nulls qc on any edit):
  // if a report somehow survives a geometry change, its journalHash won't match
  // the current finalMesh — render an explicit "stale" state, never a bare
  // green banner for geometry that was never re-checked.
  const stale = restoration !== null && isQcStale(restoration);
  return (
    <StageShell stage="qc" title={t('crown.qcTitle')} busy={busy} showDone={qc?.passed === true && !stale}>
      <button type="button" disabled={busy || !gate?.allowed} onClick={() => run(() => crownDesignEngine.runQc())} data-testid="crown-qc-run">
        {qc ? t('crown.qcRerun') : t('crown.qcRun')}
      </button>
      {qc === null ? (
        <p className="crown-stage__note" data-testid="crown-qc-notrun">
          {t('crown.qcNotRun')}
        </p>
      ) : stale ? (
        <p className="crown-qc__stale" data-testid="crown-qc-stale">
          {t('crown.qcStale')}
        </p>
      ) : (
        <>
          <p className={qc.passed ? 'crown-qc__passed' : 'crown-qc__failed'} data-testid={qc.passed ? 'crown-qc-passed' : 'crown-qc-failed'}>
            {qc.passed ? t('crown.qcPassed') : t('crown.qcFailed')}
          </p>
          <table className="crown-qc__table" data-testid="crown-qc-table">
            <tbody>
              {qc.gates.map((g) => (
                <tr key={g.gate} data-testid={`crown-qc-gate-${g.gate}`} data-passed={g.passed ? 'true' : 'false'}>
                  <td>{g.gate}</td>
                  <td>
                    {g.passed ? t('crown.qcGatePass') : g.acknowledged ? t('crown.qcAcknowledged') : t('crown.qcGateFail')}
                    {g.value !== null && g.unit ? ` (${g.value.toFixed(3)} ${g.unit})` : ''}
                    <GateProvenanceNote gate={g} testId={`crown-qc-provenance-${g.gate}`} />
                    {g.gate === CEMENT_GAP_GATE_NAME && !g.passed && !g.acknowledged && (
                      <p className="crown-stage__note" data-testid="crown-qc-cementgap-hint">
                        {t(g.value === null ? 'crown.cementGap.notMeasured' : 'crown.cementGap.failed')}
                      </p>
                    )}
                  </td>
                  <td>
                    {!g.passed && !g.acknowledged && (
                      <button type="button" disabled={busy} onClick={() => run(() => crownDesignEngine.acknowledgeGate(g.gate))} data-testid={`crown-qc-ack-${g.gate}`}>
                        {t('crown.qcAcknowledge')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              <ToolAccessNotChecked gates={qc.gates} testId="crown-qc-toolaccess-notchecked" />
            </tbody>
          </table>
        </>
      )}
    </StageShell>
  );
}
