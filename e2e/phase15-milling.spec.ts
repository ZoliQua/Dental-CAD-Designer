import { expect, test, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { intake, type IndexedMesh, type Vec3 } from '@dqcad/kernel';
import { openArchPrepCase } from '@dqcad/kernel/die-fixtures';
import { parseStl, writeStlBinary, type RawTriangleSoup } from '@dqcad/io';
import { chooseNotMilled, skipOnboardingTour } from './support';

// Phase 15 Task 7 (ADR-028 section 6): the user says how the crown is made, sees
// where the milling tool needs extra room, and reads whether it reaches all of
// the inner surface. Through the real UI, on the closed-form open-arch
// preparation of e2e/phase10.spec.ts, but with a sharp edge around its top.
//
// Only the margin is seeded, as there. The old case of the second test is a case
// saved by this very run, with the milling choice taken out of what the server
// returns: that is what a case from before Phase 15 looks like.

const CROWN_TOOTH = '15';
/** Coarse, so that the build is quick. The relief's worst-case bound is then
 * above the limit of the tool access check, and the panel must say so. */
const COARSE_PITCH_UM = '60';
const FINE_PITCH_UM = '20';
const TILTING = 'milling-ball-1.0-tilting';
const AXIS_PARALLEL = 'milling-ball-1.0-axis-parallel';

/** An almost flat top, so the ball cannot reach the edge around it. */
const arch = openArchPrepCase({ topZMm: 4.9, domeMm: 0.1, neighbours: { centreMm: 8.4, radiusMm: 3.5, heightMm: 9.0 } });

function toTriangleSoup(mesh: IndexedMesh): RawTriangleSoup {
  const positions = Float64Array.from(
    Array.from(mesh.indices).flatMap((v) => Array.from(mesh.positions.subarray(v * 3, v * 3 + 3))),
  );
  return { positions, normals: null, triangleCount: mesh.indices.length / 3 };
}

/** The margin ring as vertices of the scan the app holds. */
function marginOn(stlPath: string): Vec3[] {
  const { soup } = parseStl(new Uint8Array(readFileSync(stlPath)));
  const { positions } = intake({ kind: 'soup', soup }).mesh;
  return arch.marginLoop.map(([x, y, z]) => {
    let best = Infinity;
    let nearest: Vec3 = [x, y, z];
    for (let i = 0; i < positions.length; i += 3) {
      const p: Vec3 = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
      const d = Math.hypot(p[0] - x, p[1] - y, p[2] - z);
      if (d < best) [best, nearest] = [d, p];
    }
    return nearest;
  });
}

async function hook<T>(page: Page, name: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ({ name, args }) => {
      const hooks = (window as unknown as { __dqcadTestHooks__?: Record<string, (...a: unknown[]) => unknown> }).__dqcadTestHooks__;
      if (!hooks) throw new Error('__dqcadTestHooks__ missing');
      return hooks[name]!(...args) as T;
    },
    { name, args },
  );
}

test.describe('Phase 15 — the milling choice of a crown', () => {
  test.setTimeout(600_000);

  let tmpDir: string;
  let scanPath: string;

  test.beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'dqcad-e2e-phase15-'));
    scanPath = join(tmpDir, 'milling-prep-15.stl');
    writeFileSync(scanPath, writeStlBinary(toTriangleSoup(arch.scan)));
  });

  test.afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

  /** A new case with a crown on 15 whose die is prepared. */
  async function openNewCrown(page: Page, caseName: string): Promise<void> {
    await skipOnboardingTour(page);
    await page.goto('/');
    await page.getByTestId('open-case-picker-button').click();
    await page.getByTestId('case-picker-new-case-name').fill(caseName);
    await page.getByTestId('case-picker-new-case-name').press('Enter');
    await expect(page.getByTestId('active-case-name')).toHaveText(caseName);
    await page.getByTestId('import-file-input').setInputFiles(scanPath);
    const row = page.getByTestId('import-file-row').filter({ hasText: 'milling-prep-15.stl' });
    await expect(row.getByTestId('import-role-select')).toBeVisible({ timeout: 60_000 });
    await row.getByTestId('import-role-select').selectOption('upperJaw');
    await page.getByTestId('restoration-type-crown').click();
    await page.getByTestId(`fdi-tooth-${CROWN_TOOTH}`).click();
    await page.getByTestId('restoration-target-select').selectOption({ index: 1 });
    await page.getByTestId('restoration-submit-button').click();
    await expect(page.getByTestId(`restoration-chip-${CROWN_TOOTH}`)).toBeVisible();
    const id = await page.locator('[data-testid="crown-restoration-select"] option').nth(1).getAttribute('value');
    await hook(page, 'seedConfirmedMargin', id, Number(CROWN_TOOTH), {
      anchors: [],
      closed: true,
      resampledPoints: marginOn(scanPath),
    });
    await startCrown(page);
    await page.getByTestId('crown-prepdie-run').click();
    await expect(page.getByTestId('crown-prepdie-readout')).toBeVisible({ timeout: 120_000 });
  }

  async function startCrown(page: Page): Promise<void> {
    await page.getByTestId('crown-restoration-select').selectOption({ index: 1 });
    await page.getByTestId('crown-start-button').click();
  }

  async function buildInner(page: Page): Promise<void> {
    await page.getByTestId('crown-inner-pitch').fill(COARSE_PITCH_UM);
    await page.getByTestId('crown-inner-run').click();
    await expect(page.getByTestId('crown-inner-readout')).toBeVisible({ timeout: 300_000 });
    await expect(page.getByTestId('crown-error')).toHaveCount(0);
  }

  test('a new crown asks for the choice; the extra gap and the tool access are shown; another tool makes the stage stale', async ({ page }) => {
    await openNewCrown(page, `Phase15 milled ${Date.now()}`);

    // Nothing is preselected, and the panel says what is missing.
    await expect(page.getByTestId('crown-manufacturing-milled')).not.toBeChecked();
    await expect(page.getByTestId('crown-manufacturing-notMilled')).not.toBeChecked();
    await expect(page.getByTestId('crown-innerSurface-blocked')).toContainText('choose first how the crown is made');
    await expect(page.getByTestId('crown-inner-run')).toHaveCount(0);

    await page.getByTestId('crown-manufacturing-milled').check();
    await expect(page.getByTestId('crown-milling-tool')).toHaveValue('');
    await page.getByTestId('crown-milling-tool').selectOption(TILTING);
    await expect(page.getByTestId('crown-milling-factor')).toHaveValue('');
    await expect(page.getByTestId('crown-manufacturing-missing')).toBeVisible();
    await expect(page.getByTestId('crown-inner-run')).toHaveCount(0);
    await page.getByTestId('crown-milling-factor').fill('1.25');
    await page.getByTestId('crown-milling-factor').press('Enter');
    await expect(page.getByTestId('crown-milling-finished-size')).toContainText('0.80 mm');
    await expect(page.getByTestId('crown-innerSurface-blocked')).toHaveCount(0);

    await page.getByTestId('crown-inner-pitch').fill(FINE_PITCH_UM);
    await expect(page.getByTestId('crown-milling-pitch-hint')).toHaveCount(0);
    await page.getByTestId('crown-inner-pitch').fill(COARSE_PITCH_UM);
    await expect(page.getByTestId('crown-milling-pitch-hint')).toBeVisible();

    await buildInner(page);
    const op = await hook<{ params: Record<string, unknown> }>(page, 'getLatestOperation', 'crown-inner-surface');
    expect(op.params['maxOvercutMm']).toBeGreaterThan(0);
    await expect(page.getByTestId('crown-milling-overcut')).toContainText(`${(op.params['maxOvercutMm'] as number).toFixed(2)} mm`);
    await expect(page.getByTestId('crown-milling-access')).toHaveAttribute('data-status', 'pending');

    expect(await hook(page, 'getCrownOvercutOverlay')).toBeNull();
    await page.getByTestId('crown-milling-overcut-toggle').check();
    expect(await hook(page, 'getCrownOvercutOverlay')).toMatchObject({ hasVariation: true });
    await page.getByTestId('crown-milling-overcut-toggle').uncheck();
    expect(await hook(page, 'getCrownOvercutOverlay')).toBeNull();

    // On to QC: the tool access gate's result appears in the section.
    for (const [button, readout] of [
      ['crown-anatomy-autoplace', 'crown-anatomy-readout'],
      ['crown-morph-run', 'crown-morph-readout'],
      ['crown-shell-construct', 'crown-shell-readout'],
      ['crown-qc-run', 'crown-qc-table'],
    ] as const) {
      await page.getByTestId(button).click();
      await expect(page.getByTestId(readout)).toBeVisible({ timeout: 300_000 });
      await expect(page.getByTestId('crown-error')).toHaveCount(0);
    }
    // It passes, although the hint said that it may fail at this pitch.
    await expect(page.getByTestId('crown-qc-gate-toolAccess')).toHaveAttribute('data-passed', 'true');
    // The inner surface follows the die, but for the overcut.
    await expect(page.getByTestId('crown-qc-gate-cementGap')).toHaveAttribute('data-passed', 'true');
    await expect(page.getByTestId('crown-milling-access')).toHaveAttribute('data-status', 'passed');
    await expect(page.getByTestId('crown-milling-access-hint')).toHaveCount(0);

    // Another tool: what was built for the old one is gone.
    await expect(page.getByTestId('crown-innerSurface-done')).toBeVisible();
    await page.getByTestId('crown-milling-tool').selectOption(AXIS_PARALLEL);
    await expect(page.getByTestId('crown-innerSurface-done')).toHaveCount(0);
    await expect(page.getByTestId('crown-inner-readout')).toHaveCount(0);
    await expect(page.getByTestId('crown-milling-overcut')).toHaveCount(0);
    await expect(page.getByTestId('crown-anatomy-blocked')).toBeVisible();
    await expect(page.getByTestId('crown-inner-run')).toBeEnabled();
  });

  test('a case from before the choice existed says "not checked" and is not blocked', async ({ page }) => {
    const caseName = `Phase15 old ${Date.now()}`;
    await openNewCrown(page, caseName);
    await chooseNotMilled(page);
    await buildInner(page);
    await expect(page.getByTestId('crown-milling-notchecked')).toHaveCount(0);
    await page.getByTestId('save-button').click();
    await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 30_000 });

    let stripped = 0;
    await page.route(/\/api\/cases\/[^/]+$/, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const body = JSON.stringify(await response.json(), (key, value: unknown) => {
        if (key === 'manufacturing') {
          stripped++;
          return undefined;
        }
        if (key !== 'history' || !Array.isArray(value)) return value;
        return value.filter((op: { name?: string }) => op.name !== 'crown-manufacturing');
      });
      return route.fulfill({ response, body });
    });
    await page.reload();
    await page.getByTestId('open-case-picker-button').click();
    await page.getByTestId('case-picker-row').filter({ hasText: caseName }).getByRole('button', { name: 'Open' }).click();
    await expect(page.getByTestId('active-case-name')).toHaveText(caseName);
    expect(stripped).toBeGreaterThan(0);
    await startCrown(page);

    await expect(page.getByTestId('crown-milling-notchecked')).toContainText('Tool access not checked');
    await expect(page.getByTestId('crown-manufacturing-milled')).not.toBeChecked();
    await expect(page.getByTestId('crown-manufacturing-notMilled')).not.toBeChecked();
    await expect(page.getByTestId('crown-innerSurface-blocked')).toHaveCount(0);
    await expect(page.getByTestId('crown-innerSurface-done')).toBeVisible();
    await expect(page.getByTestId('crown-inner-run')).toBeEnabled();
    await expect(page.getByTestId('crown-anatomy-autoplace')).toBeEnabled();
  });
});
