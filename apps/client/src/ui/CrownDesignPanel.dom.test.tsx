// apps/client/src/ui/CrownDesignPanel.dom.test.tsx
//
// Phase 4 Task 10 — browser-lane (`client-dom`, real Chromium + real
// kernel-workers Web Worker pool) CRITICAL PATH for the crown-design
// workflow. Drives the SEVEN pipeline stages (the prepared die first) through the actual UI on a SMALL
// SYNTHETIC CLEAN fixture (a cone-frustum prep die — NOT the real
// arch-case-01 tooth-11, which is unbuildable at the shell stage per the
// Task 9 finding), asserting the store + journal update at each stage and
// that the final QcReport renders. Same no-mock philosophy + fixture-per-file
// convention as ui/AxisPanel.dom.test.tsx.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Manufacturing, Restoration } from '@dqcad/shared-types';
import '../i18n';
import { caseStore } from '../engine/caseStore';
import { crownDesignEngine } from '../engine/crownDesign';
import { buildFrustum, boxMesh, marginCircleVecs } from '../engine/crownGeometry';
import { KNOWN_MILLING_PROFILES, setManufacturing } from '../engine/manufacturing';
import { KNOWN_PROFILES } from '../engine/materialProfile';
import { createRestoration } from '../engine/restorations';
import { type MeshStats } from '../engine/repair';
import { useCrownStore } from '../state/crownStore';
import { CrownDesignPanel } from './CrownDesignPanel';

const STATS: MeshStats = {
  watertight: true,
  manifoldEdges: true,
  componentCount: 1,
  bbox: { min: [-1.2, -1.2, 0.5], max: [1.2, 1.2, 2] },
  surfaceAreaMm2: 1,
  signedVolumeMm3: 1,
  degenerateCount: 0,
  boundaryEdgeCount: 0,
};
const REPORT = { weldEpsilonMm: 1e-6, steps: [] };

const MARGIN_R = 1.2;
const MARGIN_Z = 0.5;

/** The margin is the die's 96 bottom-ring vertices — ON the faceted surface,
 * as the margin editor's snapped points are (an analytic circle would sit up
 * to 0.6 µm inside the chords, and the die step requires the margin on the
 * kept scan surface to 0.1 µm). */
function setupCrownCase(marginLiftMm = 0): string {
  // Closed cone-frustum prep die (margin ring wider than the occlusal) — the
  // frustum family that reliably stitches into a watertight shell.
  const die = buildFrustum(MARGIN_R, 0.8, MARGIN_Z, 2.0, 96, true, true);
  caseStore.registerImportedMesh({
    contentHash: 'crown-die',
    name: 'die.stl',
    format: 'stl',
    positions: die.positions,
    indices: die.indices,
    stats: STATS,
    report: REPORT,
    operations: [],
  });
  const dieNode = caseStore.addSceneNode('crown-die', 'prepDie');

  // A synthetic antagonist just above the crown apex (occlusal contact).
  const antag = boxMesh([-1, -1, 3.0], [1, 1, 3.6]);
  caseStore.registerImportedMesh({
    contentHash: 'crown-antag',
    name: 'antag.stl',
    format: 'stl',
    positions: antag.positions,
    indices: antag.indices,
    stats: STATS,
    report: REPORT,
    operations: [],
  });
  caseStore.addSceneNode('crown-antag', 'antagonist');

  const restoration = createRestoration({ type: 'crown', teeth: [11], targetNodeId: dieNode.id });
  caseStore.updateRestoration(
    { ...restoration, marginLines: { 11: { anchors: [], closed: true, resampledPoints: marginCircleVecs(0, 0, MARGIN_R, MARGIN_Z + marginLiftMm, 96) } } },
    { id: 'op-margin', name: 'margin-edit', params: { tooth: 11 }, inputHashes: [], outputHashes: [], kernelVersion: '0.0.0-test', timestamp: new Date().toISOString() },
  );
  setManufacturing(restoration.id, { method: 'notMilled' });
  return restoration.id;
}

function historyNames(): string[] {
  return caseStore.getDocument().history.map((o) => o.name);
}
function restoration(id: string) {
  return caseStore.getDocument().restorations.find((r) => r.id === id)!;
}

beforeEach(() => {
  caseStore.resetForTests();
  crownDesignEngine.resetForTests();
});
afterEach(() => {
  cleanup();
  crownDesignEngine.resetForTests();
  caseStore.resetForTests();
});

describe('CrownDesignPanel — browser-lane critical path (real WorkerPool, synthetic frustum crown)', () => {
  it('drives die → inner → anatomy → morph → shell → QC through the UI, journaling each stage and rendering the QcReport', async () => {
    const user = userEvent.setup();
    const id = setupCrownCase();

    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));

    // Stage 1 — the prepared die. The frustum is closed below its margin,
    // so the scan closes the die itself: nothing synthetic to certify.
    expect(screen.getByTestId('crown-innerSurface-blocked')).toBeTruthy();
    await user.click(screen.getByTestId('crown-prepdie-run'));
    await waitFor(() => expect(screen.getByTestId('crown-prepdie-readout')).toBeTruthy(), { timeout: 30_000 });
    expect(screen.getByTestId('crown-prepdie-readout').textContent).toContain('0 synthetic');
    expect(screen.getByTestId('crown-prepdie-certificate').textContent).toContain('closes the die itself');
    expect(restoration(id).stages.prepDie).toBeTypeOf('string');
    expect(historyNames()).toContain('crown-die-extract');

    // Stage 1 — inner surface (coarse pitch for browser-lane speed).
    fireEvent.change(screen.getByTestId('crown-inner-pitch'), { target: { value: '100' } });
    await user.click(screen.getByTestId('crown-inner-run'));
    await waitFor(() => expect(screen.getByTestId('crown-inner-readout')).toBeTruthy(), { timeout: 40_000 });
    expect(restoration(id).stages.innerSurface).toBeTypeOf('string');
    expect(historyNames()).toContain('crown-inner-surface');

    // Stage 2 — anatomy placement (auto).
    await user.click(screen.getByTestId('crown-anatomy-autoplace'));
    await waitFor(() => expect(screen.getByTestId('crown-anatomy-readout')).toBeTruthy(), { timeout: 30_000 });
    expect(restoration(id).stages.anatomyPlacement).toBeTypeOf('string');
    expect(historyNames()).toContain('crown-anatomy');
    // ADR-022: the auto-place neighbours are synthetic boxes — disclosed.
    expect(screen.getByTestId('crown-neighbours-placeholder')).toBeTruthy();
    // ADR-027: this case's antagonist is not over the site and its neighbours
    // are stand-ins, so there is no height datum, and the panel says why.
    expect(screen.getByTestId('crown-anatomy-height-datum').textContent).toContain('the antagonist has no surface over the site');
    expect(screen.queryByTestId('crown-anatomy-occlusal-shortfall')).toBeNull();

    // Stage 3 — morph.
    await user.click(screen.getByTestId('crown-morph-run'));
    await waitFor(() => expect(screen.getByTestId('crown-morph-readout')).toBeTruthy(), { timeout: 30_000 });
    expect(restoration(id).stages.morphState).toBeTypeOf('string');
    expect(historyNames()).toContain('crown-morph');

    // Stage 4 — shell (must be watertight to proceed — the honest gate).
    await user.click(screen.getByTestId('crown-shell-construct'));
    await waitFor(
      () => {
        const readout = screen.queryByTestId('crown-shell-readout');
        const error = screen.queryByTestId('crown-error');
        expect(readout || error).toBeTruthy();
      },
      { timeout: 40_000 },
    );
    // On the CLEAN synthetic fixture the shell must succeed.
    expect(screen.queryByTestId('crown-error')).toBeNull();
    expect(screen.getByTestId('crown-shell-readout').textContent).toContain('✓');
    expect(restoration(id).stages.finalMesh).toBeTypeOf('string');
    expect(historyNames()).toContain('crown-shell');

    // Stage 6 — QC (freeform stage 5 is optional; skip straight to QC).
    await user.click(screen.getByTestId('crown-qc-run'));
    await waitFor(() => expect(screen.getByTestId('crown-qc-table')).toBeTruthy(), { timeout: 40_000 });
    expect(restoration(id).qc).not.toBeNull();
    expect(historyNames()).toContain('crown-qc');
    // The QcReport renders per-gate rows.
    expect(screen.getByTestId('crown-qc-gate-watertight')).toBeTruthy();
    // ADR-022: the contact gate ran on placeholder neighbours — it fails
    // closed and its row says why.
    expect(screen.getByTestId('crown-qc-gate-contact').getAttribute('data-passed')).toBe('false');
    expect(screen.getByTestId('crown-qc-provenance-contact')).toBeTruthy();
    expect(screen.queryByTestId('crown-qc-provenance-watertight')).toBeNull();

    // CRITICAL fix: a downstream edit (freeform sculpt) after QC invalidates
    // the report — the panel must NOT keep showing the old pass/fail banner.
    await user.click(screen.getByTestId('crown-freeform-apply'));
    await waitFor(() => expect(screen.getByTestId('crown-qc-notrun')).toBeTruthy(), { timeout: 40_000 });
    expect(screen.queryByTestId('crown-qc-passed')).toBeNull();
    expect(screen.queryByTestId('crown-qc-failed')).toBeNull();
    expect(screen.queryByTestId('crown-qc-stale')).toBeNull();
    expect(restoration(id).qc).toBeNull();
  }, 180_000);

  it('contact-strength slider re-runs the morph (resolveMorph) and updates the store', async () => {
    const user = userEvent.setup();
    const id = setupCrownCase();

    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));

    await user.click(screen.getByTestId('crown-prepdie-run'));
    await waitFor(() => expect(screen.getByTestId('crown-prepdie-readout')).toBeTruthy(), { timeout: 30_000 });
    fireEvent.change(screen.getByTestId('crown-inner-pitch'), { target: { value: '120' } });
    await user.click(screen.getByTestId('crown-inner-run'));
    await waitFor(() => expect(screen.getByTestId('crown-inner-readout')).toBeTruthy(), { timeout: 40_000 });
    await user.click(screen.getByTestId('crown-anatomy-autoplace'));
    await waitFor(() => expect(screen.getByTestId('crown-anatomy-readout')).toBeTruthy(), { timeout: 30_000 });
    await user.click(screen.getByTestId('crown-morph-run'));
    await waitFor(() => expect(screen.getByTestId('crown-morph-readout')).toBeTruthy(), { timeout: 30_000 });

    const beforeContacts = useCrownStore.getState().morph?.contacts ?? [];
    const antStrengthBefore = beforeContacts.find((c) => c.kind === 'antagonist')?.strength ?? 1;

    // Drag the antagonist strength down — fires a live resolveMorph re-solve.
    fireEvent.change(screen.getByTestId('crown-morph-antagonist'), { target: { value: '0.3' } });

    await waitFor(
      () => {
        const contacts = useCrownStore.getState().morph?.contacts ?? [];
        const ant = contacts.find((c) => c.kind === 'antagonist');
        expect(ant?.strength).toBeLessThan(antStrengthBefore);
      },
      { timeout: 30_000 },
    );
    // No journal op for a live preview (the initial morph is the only crown-morph op so far).
    expect(historyNames().filter((n) => n === 'crown-morph').length).toBe(1);
  }, 180_000);

  it('a template refused after the user moved the anatomy: the panel names the move as a possible cause', async () => {
    const user = userEvent.setup();
    const id = setupCrownCase();
    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));
    await user.click(screen.getByTestId('crown-prepdie-run'));
    await waitFor(() => expect(screen.getByTestId('crown-prepdie-readout')).toBeTruthy(), { timeout: 30_000 });
    fireEvent.change(screen.getByTestId('crown-inner-pitch'), { target: { value: '120' } });
    await user.click(screen.getByTestId('crown-inner-run'));
    await waitFor(() => expect(screen.getByTestId('crown-inner-readout')).toBeTruthy(), { timeout: 40_000 });
    await user.click(screen.getByTestId('crown-anatomy-autoplace'));
    await waitFor(() => expect(screen.getByTestId('crown-anatomy-readout')).toBeTruthy(), { timeout: 30_000 });
    // What the engine publishes for this refusal (engine/crownDesign.test.ts).
    const refused = (manual: boolean) => {
      const anatomy = useCrownStore.getState().anatomy!;
      act(() => useCrownStore.setState({ anatomy: { ...anatomy, manual, anatomySource: { origin: 'builtin', reason: 'intaglioNotCovered', detail: '3; 1.00 mm' } } }));
    };
    refused(false);
    expect(screen.queryByTestId('crown-anatomy-own-move')).toBeNull();
    refused(true);
    expect(screen.getByTestId('crown-anatomy-own-move').textContent).toContain('still applies to the built-in template');
  }, 180_000);

  it('a QC refusal for a hand-changed fit surface is explained in the user\'s language', async () => {
    const user = userEvent.setup();
    const id = setupCrownCase();
    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));
    // What the engine publishes when runQc rejects (engine/crownDesign.test.ts).
    act(() => useCrownStore.setState({ error: 'IntaglioBindingError: off the crown', errorStage: 'qc' }));
    expect(screen.getByTestId('crown-error-hint').textContent).toContain('The fit surface was changed by hand');
    act(() => useCrownStore.setState({ error: 'MarginCutError: marginCut: the surface ends 1.570 mm from the margin (notAtTheCut) at [1.000, 2.000, 3.000] mm', errorStage: 'innerSurface' }));
    expect(screen.getByTestId('crown-error').textContent).toContain('at [1.000, 2.000, 3.000] mm');
    expect(screen.getByTestId('crown-error-hint').textContent).toContain('bulges out over the margin');
  });

  it('a die the scan cannot give is refused on the die step, with the cause explained in the user\'s language', async () => {
    const user = userEvent.setup();
    // The margin floats 2 mm above the scan: it does not lie on it.
    const id = setupCrownCase(2);

    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));
    await user.click(screen.getByTestId('crown-prepdie-run'));
    await waitFor(() => expect(screen.getByTestId('crown-error')).toBeTruthy(), { timeout: 30_000 });
    expect(screen.getByTestId('crown-error').textContent).toContain('PrepDieRegionError');
    expect(screen.getByTestId('crown-error-hint').textContent).toContain('check that the margin lies on this scan');
    expect(restoration(id).stages.prepDie).toBeUndefined();
    expect(screen.getByTestId('crown-innerSurface-blocked')).toBeTruthy();
  }, 60_000);

  it('the inner surface button follows the material (ADR-028, r1 I2)', async () => {
    const user = userEvent.setup();
    const id = setupCrownCase();
    const { id: profileId, version, checksum } = KNOWN_MILLING_PROFILES[0]!;
    setManufacturing(id, { method: 'milled', millingProfile: { id: profileId, version, checksum }, enlargementFactor: 1.25 });
    caseStore.setMaterialProfile(KNOWN_PROFILES[1]!.id);
    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));
    await user.click(screen.getByTestId('crown-prepdie-run'));
    await waitFor(() => expect(screen.getByTestId('crown-prepdie-readout')).toBeTruthy(), { timeout: 30_000 });
    expect(screen.getByTestId('crown-innerSurface-blocked').textContent).toContain('does not fit the material');
    act(() => caseStore.setMaterialProfile(KNOWN_PROFILES[0]!.id));
    expect(screen.queryByTestId('crown-innerSurface-blocked')).toBeNull();
    expect((screen.getByTestId('crown-inner-run') as HTMLButtonElement).disabled).toBe(false);
  }, 60_000);

  it('names the missing milling choice as the reason the inner surface is blocked (ADR-028)', async () => {
    const user = userEvent.setup();
    const id = setupCrownCase();
    const without = { ...restoration(id) };
    delete without.manufacturing;
    caseStore.updateRestoration(without, { ...caseStore.getDocument().history.at(-1)!, id: 'drop' });
    render(<CrownDesignPanel />);
    await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
    await user.click(screen.getByTestId('crown-start-button'));
    await user.click(screen.getByTestId('crown-prepdie-run'));
    await waitFor(() => expect(screen.getByTestId('crown-prepdie-readout')).toBeTruthy(), { timeout: 30_000 });
    expect(screen.getByTestId('crown-innerSurface-blocked').textContent).toContain('choose first how the crown is made');
  }, 60_000);

  describe('the milling choice (ADR-028 section 6)', () => {
    const TILTING = 'milling-ball-1.0-tilting';
    const historyOf = () => historyNames().filter((name) => name === 'crown-manufacturing').length;

    /** A crown without a choice, opened in the panel; `change` edits it first. */
    async function open(change: (r: Restoration) => Restoration = (r) => r) {
      const user = userEvent.setup();
      const id = setupCrownCase();
      const { manufacturing, ...without } = restoration(id);
      void manufacturing;
      caseStore.updateRestoration(change(without), { ...caseStore.getDocument().history.at(-1)!, id: 'drop' });
      render(<CrownDesignPanel />);
      await user.selectOptions(screen.getByTestId('crown-restoration-select'), id);
      await user.click(screen.getByTestId('crown-start-button'));
      return { user, id, before: historyOf() };
    }
    const milled = (enlargementFactor: number): Manufacturing => {
      const { id, version, checksum } = KNOWN_MILLING_PROFILES[0]!;
      return { method: 'milled', millingProfile: { id, version, checksum }, enlargementFactor };
    };

    it('starts empty, says so, and stores the choice once it is complete', async () => {
      const { user, id, before } = await open();
      expect((screen.getByTestId('crown-manufacturing-milled') as HTMLInputElement).checked).toBe(false);
      expect((screen.getByTestId('crown-manufacturing-notMilled') as HTMLInputElement).checked).toBe(false);
      expect(screen.getByTestId('crown-manufacturing-choose')).toBeTruthy();
      expect(screen.queryByTestId('crown-milling-notchecked')).toBeNull();

      await user.click(screen.getByTestId('crown-manufacturing-milled'));
      await user.selectOptions(screen.getByTestId('crown-milling-tool'), TILTING);
      await user.type(screen.getByTestId('crown-milling-factor'), '1,25');
      expect(restoration(id).manufacturing).toBeUndefined();
      await user.tab();
      expect(restoration(id).manufacturing).toEqual(milled(1.25));
      expect(historyOf()).toBe(before + 1);
      expect(screen.getByTestId('crown-milling-finished-size').textContent).toContain('0.80 mm');
    });

    it('a factor below 1 is refused with the reason, and the choice stays unstored', async () => {
      const { user, id } = await open();
      await user.click(screen.getByTestId('crown-manufacturing-milled'));
      await user.selectOptions(screen.getByTestId('crown-milling-tool'), TILTING);
      await user.type(screen.getByTestId('crown-milling-factor'), '0.8{Enter}');
      expect(screen.getByTestId('crown-manufacturing-problem').textContent).toContain('does not fit the material');
      expect(restoration(id).manufacturing).toBeUndefined();
    });

    it('says which choice still applies while another is entered, and shows no tool size for a factor that does not fit', async () => {
      const { user, id } = await open((r) => ({ ...r, manufacturing: milled(1.25) }));
      expect(screen.queryByTestId('crown-manufacturing-stored')).toBeNull();
      const factor = screen.getByTestId('crown-milling-factor');
      await user.clear(factor);
      await user.type(factor, '0.8{Enter}');
      expect(screen.getByTestId('crown-manufacturing-problem')).toBeTruthy();
      expect(screen.queryByTestId('crown-milling-finished-size')).toBeNull();
      const note = screen.getByTestId('crown-manufacturing-stored').textContent;
      expect(note).toContain(KNOWN_MILLING_PROFILES[0]!.label);
      expect(note).toContain('1.25');
      expect(restoration(id).manufacturing).toEqual(milled(1.25));

      // Above the material's range: stored, since the material can change, but it blocks the build.
      await user.clear(factor);
      await user.type(factor, '1.5');
      expect(screen.queryByTestId('crown-milling-finished-size')).toBeNull();
      expect(screen.getByTestId('crown-manufacturing-stored').textContent).toContain('1.25');
      await user.tab();
      expect(restoration(id).manufacturing).toEqual(milled(1.5));
      expect(screen.queryByTestId('crown-manufacturing-stored')).toBeNull();
      expect(screen.queryByTestId('crown-milling-finished-size')).toBeNull();

      await user.clear(factor);
      await user.type(factor, '1.3{Enter}');
      expect(screen.queryByTestId('crown-manufacturing-stored')).toBeNull();
      expect(screen.getByTestId('crown-milling-finished-size').textContent).toContain('0.77 mm');
    });

    it('while a new choice is incomplete, nothing can be built for the old one', async () => {
      const { user, id } = await open((r) => ({ ...r, manufacturing: { method: 'notMilled' }, stages: { prepDie: 'die' } }));
      expect((screen.getByTestId('crown-inner-run') as HTMLButtonElement).disabled).toBe(false);
      await user.click(screen.getByTestId('crown-manufacturing-milled'));
      expect((screen.getByTestId('crown-inner-run') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('crown-manufacturing-missing').textContent).toContain('Choose the milling tool');
      expect(restoration(id).manufacturing).toEqual({ method: 'notMilled' });
      await user.click(screen.getByTestId('crown-manufacturing-notMilled'));
      expect((screen.getByTestId('crown-inner-run') as HTMLButtonElement).disabled).toBe(false);
    });

    it('a material milled at final size asks for no factor, and offers to correct a stored one', async () => {
      const { user, id } = await open((r) => ({ ...r, manufacturing: milled(1.25), stages: { prepDie: 'die' } }));
      act(() => caseStore.setMaterialProfile(KNOWN_PROFILES[1]!.id));
      expect(screen.queryByTestId('crown-milling-factor')).toBeNull();
      expect(screen.getByTestId('crown-innerSurface-blocked')).toBeTruthy();
      await user.click(screen.getByTestId('crown-milling-final-size'));
      expect(restoration(id).manufacturing).toEqual(milled(1));
      expect(screen.queryByTestId('crown-innerSurface-blocked')).toBeNull();
      expect(screen.queryByTestId('crown-milling-final-size')).toBeNull();
      expect(screen.getByTestId('crown-milling-finished-size').textContent).toContain('1.00 mm');
    });

    describe('the material changes while a choice is being entered', () => {
      const [ZIRCONIA, EMAX] = [KNOWN_PROFILES[0]!.id, KNOWN_PROFILES[1]!.id];
      const useMaterial = (id: string) => act(() => caseStore.setMaterialProfile(id));
      const canBuild = () => !(screen.getByTestId('crown-inner-run') as HTMLButtonElement).disabled;

      it('to one without a factor: the entered tool is offered as it is, and stored with one click', async () => {
        const { user, id } = await open((r) => ({ ...r, manufacturing: { method: 'notMilled' }, stages: { prepDie: 'die' } }));
        await user.click(screen.getByTestId('crown-manufacturing-milled'));
        await user.selectOptions(screen.getByTestId('crown-milling-tool'), TILTING);
        expect(screen.getByTestId('crown-manufacturing-missing').textContent).toContain('factor');

        useMaterial(EMAX);
        expect(screen.queryByTestId('crown-milling-factor')).toBeNull();
        expect(screen.queryByTestId('crown-manufacturing-missing')).toBeNull();
        expect(restoration(id).manufacturing).toEqual({ method: 'notMilled' });
        await user.click(screen.getByTestId('crown-milling-use-choice'));
        expect(restoration(id).manufacturing).toEqual(milled(1));
        expect(screen.queryByTestId('crown-milling-use-choice')).toBeNull();
        expect(canBuild()).toBe(true);
      });

      it('a refused factor is no problem for a material without one', async () => {
        const { user, id } = await open();
        await user.click(screen.getByTestId('crown-manufacturing-milled'));
        await user.selectOptions(screen.getByTestId('crown-milling-tool'), TILTING);
        await user.type(screen.getByTestId('crown-milling-factor'), '0.8{Enter}');
        useMaterial(EMAX);
        expect(screen.queryByTestId('crown-manufacturing-problem')).toBeNull();
        await user.click(screen.getByTestId('crown-milling-use-choice'));
        expect(restoration(id).manufacturing).toEqual(milled(1));
      });

      it('to one with a factor: the factor is asked for, and completes the choice', async () => {
        const { user, id } = await open((r) => ({ ...r, stages: { prepDie: 'die' } }));
        await user.click(screen.getByTestId('crown-manufacturing-milled'));
        await user.selectOptions(screen.getByTestId('crown-milling-tool'), TILTING);
        useMaterial(EMAX);
        useMaterial(ZIRCONIA);
        expect(screen.queryByTestId('crown-milling-use-choice')).toBeNull();
        expect(screen.getByTestId('crown-manufacturing-missing').textContent).toContain('factor');
        await user.type(screen.getByTestId('crown-milling-factor'), '1.25{Enter}');
        expect(restoration(id).manufacturing).toEqual(milled(1.25));
        expect(canBuild()).toBe(true);
      });

      it('to one with a factor, before a tool is chosen: both are asked for', async () => {
        useMaterial(EMAX);
        const { user, id } = await open((r) => ({ ...r, stages: { prepDie: 'die' } }));
        await user.click(screen.getByTestId('crown-manufacturing-milled'));
        useMaterial(ZIRCONIA);
        await user.selectOptions(screen.getByTestId('crown-milling-tool'), TILTING);
        expect(restoration(id).manufacturing).toBeUndefined();
        expect(screen.getByTestId('crown-manufacturing-missing').textContent).toContain('factor');
      });
    });

    it.each([
      [0, false],
      [0.1, true],
    ])('with a largest extra gap of %s mm the heatmap is offered: %s', async (maxOvercutMm, offered) => {
      await open((r) => ({ ...r, manufacturing: milled(1.25), stages: { prepDie: 'die', innerSurface: 'i' } }));
      const toolRelief = { maxOvercutMm, marginReliefClipped: false };
      act(() =>
        useCrownStore.setState({ inner: { errorBoundMm: 0.01, patchTriangleCount: 4, marginVertexCount: 3, pitchMm: 0.02, toolRelief } }),
      );
      expect(screen.getByTestId('crown-milling-overcut').textContent).toContain(`${maxOvercutMm.toFixed(2)} mm`);
      expect(screen.queryByTestId('crown-milling-overcut-toggle') !== null).toBe(offered);
    });

    it('warns of a too coarse pitch by the relief bound at that pitch', async () => {
      await open((r) => ({ ...r, manufacturing: milled(1.25), stages: { prepDie: 'die' } }));
      expect(screen.queryByTestId('crown-milling-pitch-hint')).toBeNull(); // 20 µm
      fireEvent.change(screen.getByTestId('crown-inner-pitch'), { target: { value: '50' } });
      expect(screen.getByTestId('crown-milling-pitch-hint').textContent).toContain('limit is 25 µm');
      fireEvent.change(screen.getByTestId('crown-inner-pitch'), { target: { value: '' } });
      expect(screen.queryByTestId('crown-milling-pitch-hint')).toBeNull();
    });

    it.each([
      ['a ledge blocks the shank of an axis-parallel tool', "tool's shank", 'close to the margin'],
      ['the relief for the tool was clipped at the margin zone', 'close to the margin', "tool's shank"],
      ['the tool leaves up to 40.0 µm of material', 'cannot reach the whole inner surface', "tool's shank"],
    ])('a failed check (%s) says why and names the ways out', async (message, expected, other) => {
      const gate = { gate: 'toolAccess', passed: false, acknowledged: false, value: 0.04, threshold: 0.025, unit: 'mm', message };
      const report = { gates: [gate], passed: false, kernelVersion: 'k', profileVersion: 'p', journalHash: 'shell' };
      const { id } = await open((r) => ({
        ...r,
        manufacturing: milled(1.25),
        stages: { prepDie: 'die', innerSurface: 'i', anatomyPlacement: 'a', morphState: 'm', finalMesh: 'shell' },
        qc: report,
      }));
      expect(screen.getByTestId('crown-milling-access').getAttribute('data-status')).toBe('failed');
      const hint = screen.getByTestId('crown-milling-access-hint').textContent;
      expect(hint).toContain(expected);
      expect(hint).not.toContain(other);
      expect(hint).toContain('use a smaller tool, or acknowledge');
      expect(screen.queryByTestId('crown-qc-toolaccess-notchecked')).toBeNull();

      const acknowledged = { ...report, gates: [{ ...gate, acknowledged: true }], passed: true };
      act(() =>
        caseStore.updateRestoration({ ...restoration(id), qc: acknowledged }, { ...caseStore.getDocument().history.at(-1)!, id: 'ack' }),
      );
      expect(screen.getByTestId('crown-milling-access').getAttribute('data-status')).toBe('acknowledged');
      expect(screen.queryByTestId('crown-milling-access-hint')).toBeNull();
    });

    it('shows how far a running stage is, once it reports it', async () => {
      await open((r) => ({ ...r, stages: { prepDie: 'die', innerSurface: 'i', anatomyPlacement: 'a', morphState: 'm', finalMesh: 'shell' } }));
      const show = (partial: Parameters<ReturnType<typeof useCrownStore.getState>['apply']>[0]) => act(() => useCrownStore.getState().apply(partial));
      show({ busyStage: 'qc', progress: 0 });
      expect(screen.getByTestId('crown-qc-busy')).toBeTruthy();
      expect(screen.queryByTestId('crown-qc-progress')).toBeNull();
      show({ progress: 0.42 });
      expect(screen.getByTestId('crown-qc-progress').textContent).toBe(' 42%');
      expect(screen.queryByTestId('crown-shell-progress')).toBeNull();
      show({ busyStage: null, progress: 1 });
      expect(screen.queryByTestId('crown-qc-progress')).toBeNull();
    });

    it.each([
      [0.29, 'a finer one helps'],
      [null, 'could not be checked'],
    ])('a failed cementGap gate (%s) says what to do, until it is acknowledged', async (value, expected) => {
      const gate = { gate: 'cementGap', passed: false, acknowledged: false, value, threshold: 0.025, unit: 'mm', message: '' };
      const report = { gates: [gate], passed: false, kernelVersion: 'k', profileVersion: 'p', journalHash: 'shell' };
      const { id } = await open((r) => ({
        ...r,
        stages: { prepDie: 'die', innerSurface: 'i', anatomyPlacement: 'a', morphState: 'm', finalMesh: 'shell' },
        qc: report,
      }));
      expect(screen.getByTestId('crown-qc-cementgap-hint').textContent).toContain(expected);
      expect(screen.getByTestId('crown-qc-ack-cementGap')).toBeTruthy();
      const setGate = (change: object, opId: string) =>
        act(() =>
          caseStore.updateRestoration(
            { ...restoration(id), qc: { ...report, gates: [{ ...gate, ...change }], passed: true } },
            { ...caseStore.getDocument().history.at(-1)!, id: opId },
          ),
        );
      setGate({ acknowledged: true }, 'ack');
      expect(screen.queryByTestId('crown-qc-cementgap-hint')).toBeNull();
      setGate({ passed: true }, 'pass');
      expect(screen.queryByTestId('crown-qc-cementgap-hint')).toBeNull();
    });

    it('an old case is not blocked and says "not checked", in its report table too', async () => {
      const gate = { gate: 'watertight', passed: true, acknowledged: false, value: 0, threshold: 0, unit: 'edges', message: '' };
      await open((r) => ({
        ...r,
        stages: { prepDie: 'die', innerSurface: 'i', anatomyPlacement: 'a', morphState: 'm', finalMesh: 'shell' },
        qc: { gates: [gate], passed: true, kernelVersion: 'k', profileVersion: 'p', journalHash: 'shell' },
      }));
      expect(screen.getByTestId('crown-milling-notchecked').textContent).toContain('Tool access not checked');
      expect(screen.queryByTestId('crown-manufacturing-choose')).toBeNull();
      expect(screen.queryByTestId('crown-innerSurface-blocked')).toBeNull();
      expect(screen.getByTestId('crown-qc-toolaccess-notchecked').textContent).toContain('not checked');
    });

    it('a step that could not start shows the translated reason, not the code', async () => {
      await open((r) => ({ ...r, stages: { prepDie: 'die' } }));
      await act(() => crownDesignEngine.runInnerSurface().catch(() => undefined));
      const banner = screen.getByTestId('crown-error').textContent;
      expect(banner).toContain('choose first how the crown is made');
      expect(banner).not.toContain('manufacturingNotChosen');
      expect(banner).not.toContain('CrownStageOrderError');
    });
  });
});
