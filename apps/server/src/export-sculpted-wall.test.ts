// apps/server/src/export-sculpted-wall.test.ts
//
// Phase 15 final review, C1: the server's `minWallThickness` measures the
// delivered crown. Until kernel 0.48.0 it measured a riding outer surface from
// before the sculpting, so a crown ground down to 0.05 mm was released.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { runCrownQc, type RunCrownQcInput } from '@dqcad/cad-pipeline';
import { applySculptGesture, computeShellLock, type SculptStroke } from '@dqcad/kernel';
import { CROWN_SHELL_OP, type Operation, type QcReport } from '@dqcad/shared-types';
import { STANDARD_ZIRCONIA_PROFILE } from '@dqcad/clinical-profiles';
import { buildApp } from './app.js';
import { buildCrownQcInput, toValidateQcBody, TOOTH } from './crown-qc-fixture.testutil.js';
import { buildExportHarness, toExportQcContext } from './export-request.testutil.js';
import { hashMesh } from './journal-replay.js';
import { declareStandIns } from './stand-in-provenance.testutil.js';

describe('POST /api/restorations/:id/export — the wall of a sculpted crown', () => {
  let app: FastifyInstance;
  let unsculpted: RunCrownQcInput;
  const dirs: string[] = [];
  const dir = (name: string): string => {
    const path = mkdtempSync(join(tmpdir(), `dqcad-sw-${name}-`));
    dirs.push(path);
    return path;
  };

  beforeAll(async () => {
    app = await buildApp({
      prisma: new PrismaClient(),
      meshDataDir: dir('mesh'),
      toothLibraryDataDir: dir('tooth'),
      exportsDataDir: dir('store'),
      finalMeshDataDir: dir('final'),
    });
    const base = await buildCrownQcInput('standin');
    unsculpted = declareStandIns({
      ...base,
      journalHash: hashMesh(base.crownSolid),
      profileVersion: STANDARD_ZIRCONIA_PROFILE.version,
    });
  }, 300_000);

  afterAll(async () => {
    await app.close();
    for (const path of dirs) rmSync(path, { recursive: true, force: true });
  });

  /** One brush stroke on the middle of the occlusal surface (z = 3). */
  const sculpted = (brush: SculptStroke['brush'], strength: number): RunCrownQcInput => {
    const { crownSolid, innerSurfaceMesh, marginResampledPoints } = unsculpted;
    const { locked } = computeShellLock(crownSolid, { innerMesh: innerSurfaceMesh, marginLoop: marginResampledPoints });
    const mesh = applySculptGesture(crownSolid, [{ center: [0, 0, 3], radiusMm: 1, strength, brush }], locked).mesh;
    return { ...unsculpted, crownSolid: mesh, journalHash: hashMesh(mesh) };
  };

  const exportCrown = async (input: RunCrownQcInput, clientReport: QcReport, format: 'stl' | 'ply', mutateHistory?: (history: Operation[]) => Operation[]) => {
    const { body, restorationId } = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [TOOTH],
      finalMesh: input.crownSolid,
      clientReport,
      qcContext: toExportQcContext(toValidateQcBody(input), 'crownSolid'),
      format,
      ...(mutateHistory ? { mutateHistory } : {}),
    });
    return app.inject({ method: 'POST', url: `/api/restorations/${restorationId}/export`, payload: body });
  };

  it('refuses a crown ground down to 0.05 mm that comes with the passing report from before the stroke', async () => {
    const thin = sculpted('remove', 0.9);
    const stale = { ...(await runCrownQc(unsculpted)), journalHash: thin.journalHash };
    expect(stale.passed).toBe(true);
    const response = await exportCrown(thin, stale, 'stl');
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'export-qc-mismatch' });
    expect(response.body).toContain('minWallThickness');
  }, 300_000);

  // Float64 vertices in the client, Float32 in the STL: the two reports must still
  // be equal, else the code would be `export-qc-mismatch`.
  it.each(['stl', 'ply'] as const)('refuses it with an honest report too: the gate fails on both sides (%s)', async (format) => {
    const thin = sculpted('remove', 0.9);
    const report = await runCrownQc(thin);
    const wall = report.gates.find((g) => g.gate === 'minWallThickness')!;
    expect(wall.passed).toBe(false);
    expect(wall.value!).toBeLessThan(0.06);
    const response = await exportCrown(thin, report, format);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'export-gates-failing' });
  }, 300_000);

  it.each(['stl', 'ply'] as const)('releases a sculpted crown whose wall is still thick enough (%s)', async (format) => {
    const sound = sculpted('remove', 0.1);
    const report = await runCrownQc(sound);
    expect(report.passed).toBe(true);
    const response = await exportCrown(sound, report, format);
    expect(response.statusCode, response.body).toBe(200);
  }, 300_000);

  it('refuses a crown said to be cut along a fitted ring when its shell op does not say so', async () => {
    const report = await runCrownQc(unsculpted);
    const response = await exportCrown(unsculpted, report, 'stl', (history) => history.filter((op) => op.name !== CROWN_SHELL_OP));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: 'export-cervical-trim-mismatch' });
  }, 300_000);
});
