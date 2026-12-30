// apps/server/src/rename-compat.test.ts
//
// The app was called "DQ-Dental-CAD" before it became DenCAD, and that name is
// in the header of every STL and PLY exported until then. Such a file, the case
// that journaled it, its archive and its traceability document must keep
// working. The old texts are written out here on purpose: they are what is on
// disk, so they must not follow the constants.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { runCrownQc, type RunCrownQcInput } from '@dqcad/cad-pipeline';
import { STANDARD_ZIRCONIA_PROFILE } from '@dqcad/clinical-profiles';
import { exportPlyBinary, writeStlBinary } from '@dqcad/io';
import { hashCaseJournal } from '@dqcad/kernel-workers/journal-hash';
import type { CaseDocument, QcReport, QcTraceabilityDocument } from '@dqcad/shared-types';
import { validateTraceabilityDocument } from '@dqcad/traceability/validate';
import { buildApp } from './app.js';
import { buildCrownQcInput, toValidateQcBody, TOOTH } from './crown-qc-fixture.testutil.js';
import {
  buildExportHarness,
  toExportQcContext,
  type ExportHarness,
  type ExportHarnessOptions,
} from './export-request.testutil.js';
import { regenerateReleaseTraceability, rowToTraceabilityRecord } from './export-traceability.js';
import { hashMesh } from './journal-replay.js';
import { declareStandIns } from './stand-in-provenance.testutil.js';

const OLD_HEADER = `DQ-Dental-CAD; units=mm; crown ${TOOTH}`;
const OLD_DEFAULT_HEADER = 'DQ-Dental-CAD binary STL; units=mm';
const OLD_PLY_COMMENT = 'DQ-Dental-CAD binary PLY; units=mm';

/** Replaces the 80-byte STL header region with the writer's rendering of `text`. */
function withStlHeader(bytes: Uint8Array, text: string): Uint8Array {
  const out = bytes.slice();
  const empty = { positions: new Float64Array(0), normals: null, triangleCount: 0 };
  out.set(writeStlBinary(empty, { headerText: text }).subarray(0, 80), 0);
  return out;
}

describe('data from before the rename keeps working', () => {
  const dirs: string[] = [];
  let app: FastifyInstance;
  let prisma: PrismaClient;
  let input: RunCrownQcInput;
  let report: QcReport;
  let context: Record<string, unknown>;

  beforeAll(async () => {
    for (const name of ['mesh', 'tooth', 'store', 'final']) {
      dirs.push(mkdtempSync(join(tmpdir(), `dqcad-rename-${name}-`)));
    }
    prisma = new PrismaClient();
    app = await buildApp({
      prisma,
      meshDataDir: dirs[0],
      toothLibraryDataDir: dirs[1],
      exportsDataDir: dirs[2],
      finalMeshDataDir: dirs[3],
    });
    const base = await buildCrownQcInput('standin');
    input = declareStandIns({
      ...base,
      journalHash: hashMesh(base.crownSolid),
      profileVersion: STANDARD_ZIRCONIA_PROFILE.version,
    });
    report = await runCrownQc(input);
    context = toExportQcContext(toValidateQcBody(input), 'crownSolid');
  }, 300_000);

  afterAll(async () => {
    await app.close();
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  async function release(
    options: Pick<ExportHarnessOptions, 'format' | 'headerText' | 'mutateBytes'>,
  ): Promise<{ harness: ExportHarness; statusCode: number; body: { exportId: string; error?: string } }> {
    const harness = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [TOOTH],
      finalMesh: input.crownSolid,
      clientReport: report,
      qcContext: context,
      ...options,
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/restorations/${harness.restorationId}/export`,
      payload: harness.body,
    });
    return { harness, statusCode: response.statusCode, body: response.json() };
  }

  it('a journaled STL export, its case, its document and its archive', async () => {
    const { harness, statusCode, body } = await release({ format: 'stl', headerText: OLD_HEADER });
    expect(statusCode).toBe(200);
    expect(Buffer.from(harness.bytes.subarray(0, OLD_HEADER.length)).toString('ascii')).toBe(OLD_HEADER);

    // The saved case opens with its journal as it was.
    const opened = await app.inject({ method: 'GET', url: `/api/cases/${harness.caseId}` });
    expect(opened.statusCode).toBe(200);
    const document = opened.json() as CaseDocument;
    expect(document).toEqual(harness.persistedDocument);
    expect(await hashCaseJournal(document.history)).toBe(harness.request.caseJournalHash);

    // The traceability document is served, valid, and rebuilt byte for byte.
    const served = await app.inject({ method: 'GET', url: `/api/exports/${body.exportId}/traceability.json` });
    expect(served.statusCode).toBe(200);
    const trace = served.json() as QcTraceabilityDocument;
    expect(validateTraceabilityDocument(trace)).toEqual({ valid: true });
    expect(trace.exportFile?.headerText).toBe(OLD_HEADER);
    const row = await prisma.export.findUniqueOrThrow({ where: { id: body.exportId } });
    expect(regenerateReleaseTraceability(rowToTraceabilityRecord(row), harness.bytes).json).toBe(served.body);

    // The archive imports, and the old file downloads unchanged.
    const archive = await app.inject({ method: 'POST', url: `/api/cases/${harness.caseId}/archive` });
    expect(archive.statusCode).toBe(200);
    const imported = await app.inject({
      method: 'POST',
      url: '/api/archives/import?overwrite=true',
      headers: { 'content-type': 'application/octet-stream' },
      payload: archive.rawPayload,
    });
    expect(imported.statusCode, imported.body).toBe(200);
    const reopened = await app.inject({ method: 'GET', url: `/api/cases/${harness.caseId}` });
    expect(reopened.json()).toEqual(document);
    const download = await app.inject({ method: 'GET', url: `/api/exports/${row.bytesSha256}/download` });
    expect(Buffer.from(download.rawPayload).equals(Buffer.from(harness.bytes))).toBe(true);
  }, 120_000);

  it('an STL without a journaled header: the old default is accepted and recorded as delivered', async () => {
    const { statusCode, body } = await release({
      format: 'stl',
      headerText: null,
      mutateBytes: (bytes) => withStlHeader(bytes, OLD_DEFAULT_HEADER),
    });
    expect(statusCode, JSON.stringify(body)).toBe(200);
    const row = await prisma.export.findUniqueOrThrow({ where: { id: body.exportId } });
    expect(row.headerText).toBe(OLD_DEFAULT_HEADER);
  }, 120_000);

  it('the old default is not accepted in place of a journaled header', async () => {
    const { statusCode, body } = await release({
      format: 'stl',
      mutateBytes: (bytes) => withStlHeader(bytes, OLD_DEFAULT_HEADER),
    });
    expect(statusCode).toBe(400);
    expect(body.error).toBe('export-header-mismatch');
  }, 120_000);

  it('a PLY with the old comment', async () => {
    const { statusCode, body } = await release({
      format: 'ply',
      mutateBytes: () => exportPlyBinary(input.crownSolid, { comments: [OLD_PLY_COMMENT] }),
    });
    expect(statusCode, JSON.stringify(body)).toBe(200);
  }, 120_000);
});
