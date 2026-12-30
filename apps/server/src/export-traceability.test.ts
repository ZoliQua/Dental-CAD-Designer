// apps/server/src/export-traceability.test.ts
//
// Phase 7 Task 5 — the QC traceability document, server side:
//  - generated AT RELEASE TIME from the SERVER's re-validation results (the
//    authoritative report — nothing client-supplied the server didn't
//    verify), schema-validated at generation, stored on the Export ledger
//    row as canonical JSON;
//  - served verbatim on GET /api/exports/:id/traceability.json (byte-exact)
//    and rendered on GET /api/exports/:id/traceability.html (i18n ×4, the
//    releasedAt record envelope);
//  - REGENERABLE: rebuilding the document from the stored release record
//    (ledger row + stored bytes) reproduces the stored canonical JSON
//    byte-identically (the determinism requirement);
//  - byte-pinned golden on the P4 crown fixture export (kernel-guarded).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { KERNEL_VERSION } from '@dqcad/kernel';
import { runCrownQc, type RunCrownQcInput } from '@dqcad/cad-pipeline';
import { STANDARD_ZIRCONIA_PROFILE } from '@dqcad/clinical-profiles';
import { exportStlBinary } from '@dqcad/io';
import type { QcReport, QcTraceabilityDocument } from '@dqcad/shared-types';
import {
  buildReleaseTraceabilityDocument,
  serializeTraceabilityDocument,
} from '@dqcad/traceability';
import {
  assertValidTraceabilityDocument,
  validateTraceabilityDocument,
} from '@dqcad/traceability/validate';
import { buildApp } from './app.js';
import { buildCrownQcInput, toValidateQcBody } from './crown-qc-fixture.testutil.js';
import {
  buildExportHarness,
  cloneBody,
  toExportQcContext,
  type ExportHarness,
} from './export-request.testutil.js';
import { installedManifoldVersion } from './manifold-version.js';
import { regenerateReleaseTraceability, rowToTraceabilityRecord } from './export-traceability.js';
import { hashMesh } from './journal-replay.js';
import { readMeshBytes } from './mesh-storage.js';
import { declareStandIns } from './stand-in-provenance.testutil.js';

interface ExportOkBody {
  exportId: string;
  bytesSha256: string;
  byteLength: number;
  meshContentHash: string;
  reimportMeshHash: string;
  qcReport: QcReport;
  traceabilityJsonPath: string;
  traceabilityHtmlPath: string;
  clientAttestedGates: string[];
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('QC traceability document — server generation, storage, routes', () => {
  let app: FastifyInstance;
  let prisma: PrismaClient;
  let meshDataDir: string;
  let toothLibraryDataDir: string;
  let exportsDataDir: string;
  let finalMeshDataDir: string;

  let standinInput: RunCrownQcInput;
  let standinReport: QcReport;
  let standinContext: Record<string, unknown>;
  let thinInput: RunCrownQcInput;

  let stlHarness: ExportHarness;
  let stlRelease: ExportOkBody;

  beforeAll(async () => {
    meshDataDir = mkdtempSync(join(tmpdir(), 'dqcad-trace-mesh-'));
    toothLibraryDataDir = mkdtempSync(join(tmpdir(), 'dqcad-trace-tooth-'));
    exportsDataDir = mkdtempSync(join(tmpdir(), 'dqcad-trace-store-'));
    finalMeshDataDir = mkdtempSync(join(tmpdir(), 'dqcad-trace-final-'));
    prisma = new PrismaClient();
    app = await buildApp({
      prisma,
      meshDataDir,
      toothLibraryDataDir,
      exportsDataDir,
      finalMeshDataDir,
    });

    const base = await buildCrownQcInput('standin');
    standinInput = declareStandIns({
      ...base,
      journalHash: hashMesh(base.crownSolid),
      profileVersion: STANDARD_ZIRCONIA_PROFILE.version,
    });
    standinReport = await runCrownQc(standinInput);
    standinContext = toExportQcContext(toValidateQcBody(standinInput), 'crownSolid');
    const thinBase = await buildCrownQcInput('thin');
    thinInput = declareStandIns({
      ...thinBase,
      journalHash: hashMesh(thinBase.crownSolid),
      profileVersion: STANDARD_ZIRCONIA_PROFILE.version,
    });

    stlHarness = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [16],
      finalMesh: standinInput.crownSolid,
      clientReport: standinReport,
      qcContext: standinContext,
      format: 'stl',
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/restorations/${stlHarness.restorationId}/export`,
      payload: stlHarness.body,
    });
    expect(response.statusCode).toBe(200);
    stlRelease = response.json() as ExportOkBody;
  }, 300_000);

  afterAll(async () => {
    await app.close();
    rmSync(meshDataDir, { recursive: true, force: true });
    rmSync(toothLibraryDataDir, { recursive: true, force: true });
    rmSync(exportsDataDir, { recursive: true, force: true });
    rmSync(finalMeshDataDir, { recursive: true, force: true });
  });

  async function storedRow(exportId: string) {
    const row = await prisma.export.findUnique({ where: { id: exportId } });
    expect(row).not.toBeNull();
    return row!;
  }

  it('generates + stores a schema-valid RELEASE document from the SERVER report at release time', async () => {
    const row = await storedRow(stlRelease.exportId);
    expect(row.traceabilityJson).not.toBeNull();
    const document = JSON.parse(row.traceabilityJson!) as QcTraceabilityDocument;

    // Schema-validated (the phase acceptance) — via the shared validator.
    expect(validateTraceabilityDocument(document)).toEqual({ valid: true });

    // The trustworthy copy: the SERVER-recomputed report, verbatim.
    expect(document.documentKind).toBe('release');
    expect(document.qc.gates).toEqual(stlRelease.qcReport.gates);
    expect(document.qc.passed).toBe(true);
    expect(document.qc.finalMeshContentHash).toBe(stlRelease.meshContentHash);

    // Identity + release evidence bound to the ledger row.
    expect(document.identity.caseId).toBe(stlHarness.caseId);
    expect(document.identity.restorationId).toBe(stlHarness.restorationId);
    expect(document.identity.teeth).toEqual([16]);
    expect(document.exportFile).toMatchObject({
      format: 'stl',
      bytesSha256: stlRelease.bytesSha256,
      byteLength: stlRelease.byteLength,
      meshContentHash: stlRelease.meshContentHash,
      headerText: stlHarness.exportOp.params['headerText'],
    });
    expect(document.journal).toEqual({
      caseJournalHash: stlHarness.request.caseJournalHash,
      journalOperationCount: stlHarness.request.journalOperationCount,
      exportOperationId: stlHarness.exportOp.id,
    });
    expect(document.reimportVerification).toEqual({
      reimportMeshHash: stlRelease.reimportMeshHash,
      meshHashRelation: 'stl-canonical-reindex-f32-narrowing',
      gateResultIdentity: true,
    });

    // Server-verified profile identity + versions (installed manifold-3d).
    expect(document.materialProfile).toEqual({
      id: STANDARD_ZIRCONIA_PROFILE.id,
      version: STANDARD_ZIRCONIA_PROFILE.version,
      checksum: STANDARD_ZIRCONIA_PROFILE.checksum,
    });
    expect(document.versions).toEqual({
      kernelVersion: KERNEL_VERSION,
      manifoldVersion: installedManifoldVersion(),
    });

    // STL error bounds: analytic half-ULP at the measured max |coordinate|.
    expect(document.errorBounds?.f32Narrowing?.basis).toBe('analytic-half-ulp-at-max-coordinate');
    expect(document.errorBounds?.f32Narrowing?.maxAbsCoordinateMm).toBeGreaterThan(0);
    expect(document.errorBounds?.f32Narrowing?.halfUlpBoundMm).toBeGreaterThan(0);
    // ~5 orders below the 1 µm display resolution (the T2 measurement class).
    expect(document.errorBounds?.f32Narrowing?.halfUlpBoundMm).toBeLessThan(1e-3);

    // schemaVersion 2 (T4-F2 closure): the release CERTIFIES the outer
    // envelope (mandatory finalMesh persistence + the step-10.5 assertion), so
    // it no longer carries the outer-envelope-not-certified disclosure.
    expect(document.schemaVersion).toBe(2);
    expect(document.certification.outerEnvelopeCertified).toBe(true);
    // H1 disclosure: a crown release consumes the client-attested `contact`
    // measurement (the server cannot recompute it from the mill bytes), so the
    // document carries the `gates-client-attested` limitation naming it — and
    // NOTHING else (the outer envelope IS certified).
    expect(stlRelease.clientAttestedGates).toEqual(['contact']);
    expect(document.certification.limitations.map((l) => l.code)).toEqual([
      'gates-client-attested',
    ]);
    for (const gate of stlRelease.clientAttestedGates) {
      expect(document.certification.limitations[0]?.statement).toContain(gate);
    }

    // The stored string IS the canonical serialization (byte-stable core).
    expect(row.traceabilityJson).toBe(serializeTraceabilityDocument(document));
    // ZERO timestamps anywhere in the deterministic core.
    expect(row.traceabilityJson).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);

    // The response advertises both GET routes.
    expect(stlRelease.traceabilityJsonPath).toBe(
      `/api/exports/${stlRelease.exportId}/traceability.json`,
    );
    expect(stlRelease.traceabilityHtmlPath).toBe(
      `/api/exports/${stlRelease.exportId}/traceability.html`,
    );
  });

  it('GET traceability.json serves the stored canonical bytes VERBATIM', async () => {
    const row = await storedRow(stlRelease.exportId);
    const response = await app.inject({ method: 'GET', url: stlRelease.traceabilityJsonPath });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.body).toBe(row.traceabilityJson);
  });

  it('GET traceability.json → 404 for an unknown export id', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/exports/no-such-id/traceability.json',
    });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: string }).error).toBe('export-not-found');
  });

  it('GET traceability routes → 404 typed for a legacy row without a stored document', async () => {
    // Simulate a pre-Task-5 release: null document column.
    const row = await storedRow(stlRelease.exportId);
    const legacy = await prisma.export.create({
      data: {
        caseId: row.caseId,
        restorationId: row.restorationId,
        restorationType: row.restorationType,
        teethJson: row.teethJson,
        format: row.format,
        bytesSha256: row.bytesSha256,
        byteLength: row.byteLength,
        meshContentHash: row.meshContentHash,
        reimportMeshHash: row.reimportMeshHash,
        exportOperationId: row.exportOperationId,
        caseJournalHash: row.caseJournalHash,
        kernelVersion: row.kernelVersion,
        profileId: row.profileId,
        profileVersion: row.profileVersion,
        profileChecksum: row.profileChecksum,
        qcReportJson: row.qcReportJson,
        acknowledgmentsJson: row.acknowledgmentsJson,
      },
    });
    for (const suffix of ['traceability.json', 'traceability.html']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/exports/${legacy.id}/${suffix}`,
      });
      expect(response.statusCode).toBe(404);
      expect((response.json() as { error: string }).error).toBe('export-traceability-missing');
    }
  });

  it('GET traceability.html renders the release document with the releasedAt record envelope', async () => {
    const row = await storedRow(stlRelease.exportId);
    const response = await app.inject({ method: 'GET', url: stlRelease.traceabilityHtmlPath });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    const html = response.body;
    expect(html).toContain('lang="en"');
    expect(html).toContain(stlHarness.caseId);
    expect(html).toContain(stlRelease.bytesSha256);
    expect(html).not.toContain('PREVIEW');
    // The row's releasedAt appears ONLY as the labeled non-hashed envelope.
    expect(html).toContain(row.releasedAt.toISOString());
    expect(html).toMatch(/not part of the hashed document/i);
    // H1 disclosure is rendered prominently in the certification section: the
    // translated notice + the record text naming the client-attested gate.
    expect(html).toMatch(/client-attested/i);
    expect(html).toContain('re-verified by the server: contact');
  });

  it('GET traceability.html?lang renders all four locales; an unknown lang is a 400', async () => {
    for (const [lang, marker] of [
      ['en', 'QC Traceability Document'],
      ['hu', 'Minőségellenőrzés'],
      ['de', 'Rückverfolgbarkeitsdokument'],
      ['es', 'trazabilidad'],
    ] as const) {
      const response = await app.inject({
        method: 'GET',
        url: `${stlRelease.traceabilityHtmlPath}?lang=${lang}`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(`lang="${lang}"`);
      expect(response.body).toContain(marker);
    }
    const bad = await app.inject({
      method: 'GET',
      url: `${stlRelease.traceabilityHtmlPath}?lang=fr`,
    });
    expect(bad.statusCode).toBe(400);
  });

  it('REGENERATION is deterministic: rebuilding from the stored release record reproduces the stored bytes', async () => {
    const row = await storedRow(stlRelease.exportId);
    const bytes = await readMeshBytes(exportsDataDir, row.bytesSha256);
    expect(bytes).not.toBeNull();
    const regenerated = regenerateReleaseTraceability(rowToTraceabilityRecord(row), bytes!);
    expect(regenerated.json).toBe(row.traceabilityJson);
  });

  it('regeneration REFUSES a record whose stored bytes re-import to different geometry (integrity)', async () => {
    const row = await storedRow(stlRelease.exportId);
    const bytes = await readMeshBytes(exportsDataDir, row.bytesSha256);
    const record = rowToTraceabilityRecord(row);
    const tampered = { ...record, reimportMeshHash: 'ab'.repeat(32) };
    expect(() => regenerateReleaseTraceability(tampered, bytes!)).toThrow(/refusing to regenerate/);
  });

  it('rowToTraceabilityRecord refuses a legacy row with no journalOperationCount (typed 404 code)', async () => {
    const row = await storedRow(stlRelease.exportId);
    expect(() => rowToTraceabilityRecord({ ...row, journalOperationCount: null })).toThrow(
      /predates the traceability record/,
    );
  });

  it('idempotent re-release generates BIT-IDENTICAL document content (same release record ⇒ same bytes)', async () => {
    const again = await app.inject({
      method: 'POST',
      url: `/api/restorations/${stlHarness.restorationId}/export`,
      payload: stlHarness.body,
    });
    expect(again.statusCode).toBe(200);
    const secondId = (again.json() as ExportOkBody).exportId;
    expect(secondId).not.toBe(stlRelease.exportId);
    const first = await storedRow(stlRelease.exportId);
    const second = await storedRow(secondId);
    expect(second.traceabilityJson).toBe(first.traceabilityJson);
  });

  it('PLY release: lossless relation, null narrowing bound, null headerText', async () => {
    const plyHarness = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [16],
      finalMesh: standinInput.crownSolid,
      clientReport: standinReport,
      qcContext: standinContext,
      format: 'ply',
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/restorations/${plyHarness.restorationId}/export`,
      payload: plyHarness.body,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as ExportOkBody;
    const row = await storedRow(body.exportId);
    const document = JSON.parse(row.traceabilityJson!) as QcTraceabilityDocument;
    expect(validateTraceabilityDocument(document)).toEqual({ valid: true });
    expect(document.exportFile?.format).toBe('ply');
    expect(document.exportFile?.headerText).toBeNull();
    expect(document.errorBounds?.f32Narrowing).toBeNull();
    expect(document.reimportVerification?.meshHashRelation).toBe('ply-lossless-identity');
    // PLY re-import is lossless: the two hashes are IDENTICAL (asserted so
    // the relation string in the record is demonstrably true).
    expect(document.reimportVerification?.reimportMeshHash).toBe(
      document.exportFile?.meshContentHash,
    );
  });

  it('an acknowledged-gate release carries the acknowledgments with journal refs; the HTML flags them', async () => {
    const failing = (await runCrownQc(thinInput)).gates.filter((g) => !g.passed).map((g) => g.gate);
    expect(failing.length).toBeGreaterThan(0);
    const ackedReport = await runCrownQc({ ...thinInput, acknowledgedGates: failing });
    expect(ackedReport.passed).toBe(true);
    const harness = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [16],
      finalMesh: thinInput.crownSolid,
      clientReport: ackedReport,
      qcContext: toExportQcContext(toValidateQcBody(thinInput), 'crownSolid'),
      format: 'stl',
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/restorations/${harness.restorationId}/export`,
      payload: harness.body,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as ExportOkBody;
    const row = await storedRow(body.exportId);
    const document = JSON.parse(row.traceabilityJson!) as QcTraceabilityDocument;
    expect(validateTraceabilityDocument(document)).toEqual({ valid: true });
    expect(document.acknowledgments.map((a) => a.gate).sort()).toEqual([...failing].sort());
    for (const ack of document.acknowledgments) {
      expect(ack.operationId).toBeTruthy(); // journal-verified refs, never null on a release
    }
    const html = await app.inject({
      method: 'GET',
      url: `/api/exports/${body.exportId}/traceability.html`,
    });
    expect(html.statusCode).toBe(200);
    expect(html.body).toMatch(/class="[^"]*ack-section/);
    expect(html.body).toContain(document.acknowledgments[0]!.operationId!);
  });

  // --- Review B1 (BLOCKER, red pre-fix): identity.teeth must be SERVER-
  // verified. Pre-fix, a request whose teeth disagreed with the saved
  // restoration (or with the journaled export op) RELEASED with the wrong
  // FDI numbers in the certified identity block — a wrong-site labeling
  // defect on the record a lab matches against the physical order. ---

  it('B1: a request with WRONG teeth (all other bookkeeping consistent) is refused 409, nothing released', async () => {
    const harness = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [16],
      finalMesh: standinInput.crownSolid,
      clientReport: standinReport,
      qcContext: standinContext,
      format: 'stl',
    });
    const body = cloneBody(harness.body);
    // The attack: only request.teeth moves (16 → 26). No hash, journal, op
    // or byte bookkeeping depends on it — pre-fix this released 200 with
    // tooth 26 in the ledger + traceability identity block.
    (body.request as unknown as { teeth: number[] }).teeth = [26];
    const response = await app.inject({
      method: 'POST',
      url: `/api/restorations/${harness.restorationId}/export`,
      payload: body,
    });
    expect(response.statusCode).toBe(409);
    const rejection = response.json() as { error: string; details?: { reason?: string } };
    expect(rejection.error).toBe('export-journal-verification-failed');
    expect(rejection.details?.reason).toBe('restoration-teeth-mismatch');
    expect(await prisma.export.count({ where: { restorationId: harness.restorationId } })).toBe(0);
  });

  it('B1: a CONSISTENT-adversary journaled export op with wrong teeth (journal hash recomputed) is refused 409', async () => {
    const harness = await buildExportHarness({
      app,
      restorationType: 'crown',
      teeth: [16],
      finalMesh: standinInput.crownSolid,
      clientReport: standinReport,
      qcContext: standinContext,
      format: 'stl',
      // The journaled op claims tooth 26 while request + saved restoration
      // agree on 16; the harness recomputes caseJournalHash over the MUTATED
      // history, so the hash gate passes and only the op-binding check
      // stands between the tamper and a release.
      mutateHistory: (history) =>
        history.map((op) =>
          op.name === 'restoration-export' ? { ...op, params: { ...op.params, teeth: [26] } } : op,
        ),
    });
    const response = await app.inject({
      method: 'POST',
      url: `/api/restorations/${harness.restorationId}/export`,
      payload: harness.body,
    });
    expect(response.statusCode).toBe(409);
    const rejection = response.json() as { error: string; details?: { reason?: string } };
    expect(rejection.error).toBe('export-journal-verification-failed');
    expect(rejection.details?.reason).toBe('export-operation-teeth-mismatch');
    expect(await prisma.export.count({ where: { restorationId: harness.restorationId } })).toBe(0);
  });

  it('B1 three-way closure: the released identity.teeth equals the SAVED restoration teeth', async () => {
    const row = await storedRow(stlRelease.exportId);
    const document = JSON.parse(row.traceabilityJson!) as QcTraceabilityDocument;
    expect(document.identity.teeth).toEqual([16]);
    expect(JSON.parse(row.teethJson)).toEqual([16]);
    const savedRestoration = stlHarness.persistedDocument.restorations.find(
      (r) => r.id === stlHarness.restorationId,
    );
    expect(savedRestoration?.teeth).toEqual([16]);
  });

  // --- Review S1 (red pre-fix): the read path re-validates the stored
  // document against the schema on EVERY read — a corrupted/tampered row is
  // a typed 500, never served to a regulator (download-route symmetry). ---

  it('S1: a row-tampered (schema-invalid) stored document is NEVER served — typed 500 on both routes', async () => {
    const row = await storedRow(stlRelease.exportId);
    const corrupt = await prisma.export.create({
      data: {
        caseId: row.caseId,
        restorationId: row.restorationId,
        restorationType: row.restorationType,
        teethJson: row.teethJson,
        format: row.format,
        bytesSha256: row.bytesSha256,
        byteLength: row.byteLength,
        meshContentHash: row.meshContentHash,
        headerText: row.headerText,
        reimportMeshHash: row.reimportMeshHash,
        exportOperationId: row.exportOperationId,
        caseJournalHash: row.caseJournalHash,
        journalOperationCount: row.journalOperationCount,
        kernelVersion: row.kernelVersion,
        profileId: row.profileId,
        profileVersion: row.profileVersion,
        profileChecksum: row.profileChecksum,
        qcReportJson: row.qcReportJson,
        acknowledgmentsJson: row.acknowledgmentsJson,
        // Schema-invalid tamper: a release document whose evidence was ripped out.
        traceabilityJson: JSON.stringify({ schemaVersion: 1, documentKind: 'release' }),
      },
    });
    for (const suffix of ['traceability.json', 'traceability.html']) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/exports/${corrupt.id}/${suffix}`,
      });
      expect(response.statusCode, suffix).toBe(500);
      expect((response.json() as { error: string }).error).toBe('export-storage-integrity');
    }
    // Unparseable JSON is equally refused.
    await prisma.export.update({
      where: { id: corrupt.id },
      data: { traceabilityJson: 'not-json{' },
    });
    const unparseable = await app.inject({
      method: 'GET',
      url: `/api/exports/${corrupt.id}/traceability.json`,
    });
    expect(unparseable.statusCode).toBe(500);
    expect((unparseable.json() as { error: string }).error).toBe('export-storage-integrity');
  });

  it('byte-pinned golden: the crown-fixture release document (fixed identity) pins byte-identically', async () => {
    // Pin preconditions — the pinned values are kernel-derived; a bump moves
    // them ONLY with a deliberate KERNEL_VERSION change + changelog entry
    // (the golden discipline).
    expect(KERNEL_VERSION).toBe('0.48.0');
    expect(installedManifoldVersion()).toBe('3.5.1');

    // Fixed identity/journal constants isolate the pin to the DETERMINISTIC
    // content: the fixture's gate results, mesh/bytes hashes, narrowing
    // bound, profile identity, versions. Everything else below comes from
    // the REAL release above (test-run-specific uuids drop out).
    const row = stlRelease;
    const storedDocument = JSON.parse(
      (await storedRow(stlRelease.exportId)).traceabilityJson!,
    ) as QcTraceabilityDocument;
    const documentWith = (headerText: string, bytesSha256: string) =>
      buildReleaseTraceabilityDocument({
        identity: {
          caseId: 'golden-case',
          restorationId: 'golden-crown',
          restorationType: 'crown',
          teeth: [16],
        },
        serverReport: {
          gates: storedDocument.qc.gates,
          passed: storedDocument.qc.passed,
          kernelVersion: storedDocument.qc.kernelVersion,
          profileVersion: storedDocument.qc.profileVersion,
          journalHash: storedDocument.qc.finalMeshContentHash,
        },
        acknowledgments: [],
        materialProfile: {
          id: STANDARD_ZIRCONIA_PROFILE.id,
          version: STANDARD_ZIRCONIA_PROFILE.version,
          checksum: STANDARD_ZIRCONIA_PROFILE.checksum,
        },
        manifoldVersion: installedManifoldVersion(),
        exportFile: {
          format: 'stl',
          bytesSha256,
          byteLength: row.byteLength,
          meshContentHash: row.meshContentHash,
          headerText,
        },
        journal: {
          caseJournalHash: 'f'.repeat(64),
          journalOperationCount: 1,
          exportOperationId: 'golden-export-op',
        },
        reimportMeshHash: row.reimportMeshHash,
        // Fixed EMPTY attested set — like the synthetic identity/journal constants
        // above, this isolates the determinism pin from the client-attested-gates
        // disclosure (whose falsifiable coverage lives in the content tests + the
        // acceptance suite). Empty ⇒ no `gates-client-attested` limitation, so the
        // pinned bytes are unaffected by the H1 disclosure.
        clientAttestedGates: [],
        f32Narrowing: storedDocument.errorBounds!.f32Narrowing!,
      });
    const pinned = documentWith('DenCAD; units=mm; crown 16', row.bytesSha256);
    assertValidTraceabilityDocument(pinned);
    const json = serializeTraceabilityDocument(pinned);
    // Moves only with a deliberate kernel/manifold/schema bump.
    //
    // MOVED at TRACEABILITY_SCHEMA_VERSION 1 → 2 (Phase 7 Task 8, the SOLE
    // sanctioned traceability golden re-pin): the release document now carries
    // `schemaVersion: 2` + `certification.outerEnvelopeCertified: true` with
    // empty `limitations` (the T4-F2 outer-envelope certification flip —
    // mandatory finalMesh persistence + the step-10.5 byte-provenance
    // assertion). Kernel/manifold pins unchanged (0.26.0 / 3.5.1) — the gate
    // results + hashes are byte-identical; only the schema/certification
    // fields moved. Documented schema evolution, not numerical drift.
    // Previous (v1): 13f5262f68fa1c2995e6dfef47a879f228d15262bde81e287193e898cdb363e8.
    //
    // MOVED at KERNEL_VERSION 0.26.0 → 0.27.0 (Feature #4): the pinned document
    // embeds the crown fixture's REAL gate results — the selfIntersection gate is
    // now a TRUE geometric tri-tri determination with a new message, and the
    // document embeds the bumped kernelVersion. NOT a verdict flip: every gate
    // still passes (the crown-acceptance golden proves the verdicts/values are
    // unchanged and the geometry pins byte-identical — message+version-only).
    // Previous (0.26.0): 4e8afb2aabc44202e5a0154b1648b148ab38c9180f645bdd6b4c6278f6ecc6dc.
    // See CHANGELOG-kernel.md [0.27.0].
    //
    // MOVED at ADR-022 (Phase 9 Task 1 — design inputs come from the case):
    // the export harness's saved case has no scans, so the fixture's neighbour
    // / antagonist contacts are now DECLARED `placeholder` (an untraceable
    // `case` claim is refused, 409 export-untraceable-provenance) and the
    // contact gate fails closed and is acknowledged. The ONLY change in the
    // pinned document is the `contact` row: passed false, acknowledged true,
    // the NON-CASE INPUT message prefix, `inputProvenance: 'placeholder'`.
    // Every other gate, value, hash and version is byte-identical; kernel /
    // manifold pins unchanged (0.27.0 / 3.5.1). No numerical drift.
    // Previous (pre-ADR-022): 3c5853fac713891f37388b1a13d5a75abc9f58f58d6aab1bfbd861126a362808.
    //
    // MOVED at KERNEL_VERSION 0.27.0 → 0.28.0 (Phase 9 Task 3): VERSION-ONLY.
    // Proof (run when re-pinning): replacing the document's two "0.28.0"
    // strings with "0.27.0" reproduces the previous hash exactly. The new
    // neighbour-capture op does not touch this fixture (its contacts stay
    // declared `placeholder` — the saved case has no scans).
    // Previous (0.27.0): d0fe109c92d05e2a15cf3b4ed000f833747d328f2ddc837851fd345bcfb57606.
    // See CHANGELOG-kernel.md [0.28.0].
    //
    // MOVED at KERNEL_VERSION 0.28.0 → 0.29.0 (Phase 9 Task 5): VERSION-ONLY
    // (same proof: the "0.29.0" strings replaced by "0.28.0" reproduce the
    // previous hash). Previous (0.28.0):
    // 7920d6a51c314d28a04cd9b8c1a53284aff91599d9894e6e3d6e7c69c436649b.
    //
    // MOVED at KERNEL_VERSION 0.29.0 → 0.30.0 (Phase 9 Task 6): VERSION-ONLY
    // (same proof: the two "0.30.0" strings replaced by "0.29.0" reproduce the
    // previous hash). Previous (0.29.0):
    // dda031c80b235fe1e6d121364313aa90899b9e3a6876deef627b53763ab704e4.
    //
    // MOVED at KERNEL_VERSION 0.30.0 → 0.31.0 (Phase 9 Task 7): VERSION-ONLY
    // (same proof: the "0.31.0" strings replaced by "0.30.0" reproduce the
    // previous hash). Previous (0.30.0):
    // 369e362f90f9d6cd6418573e5c06a721589bb74958527790d2936dfaaf3f5b2b.
    //
    // MOVED at KERNEL_VERSION 0.31.0 → 0.32.0 (Phase 10 Task 1): VERSION-ONLY
    // (same proof: the "0.32.0" strings replaced by "0.31.0" reproduce the
    // previous hash). Previous (0.31.0):
    // 992123808d4cc21e5b8194dff30c7527d2d7f1e8b8814a09155c1fa010ac68ae.
    //
    // MOVED at KERNEL_VERSION 0.32.0 → 0.33.0 (Phase 10 Task 2): VERSION-ONLY
    // (same proof: the "0.33.0" strings replaced by "0.32.0" reproduce the
    // previous hash). The crown fixture's riding die is now the prepared die
    // (the frustum scan passes through whole), and the seating gate's empty
    // intersection is unchanged. Previous (0.32.0):
    // d78b17c9ec8436e8879fd6448a1a0792fb5de1c11aa0334a728442d18018ac6c.
    //
    // MOVED at KERNEL_VERSION 0.33.0 → 0.34.0 (Phase 10 Task 4): VERSION-ONLY
    // (same proof: the "0.34.0" strings replaced by "0.33.0" reproduce the
    // previous hash). The cervical fit and the ring trim are not in this
    // export. Previous (0.33.0):
    // 13249366f7d89bbb5ff551293eb7fefb0a4780908bc13150abee4c8998a388f0.
    //
    // MOVED at KERNEL_VERSION 0.34.0 → 0.35.0 (cross-platform determinism):
    // VERSION-ONLY (verified: the whole server lane passes at 0.34.0 with the
    // new code — the fixture's rings now use detMath, and its frustum, margin
    // and QC numbers come out byte-identical). Previous (0.34.0):
    // 02d5d32620b0fb6a04d2fb0a4be90a0f0e7c220624b35e00296b951284fe7ad3.
    //
    // MOVED at KERNEL_VERSION 0.35.0 → 0.36.0 (Phase 10 Task 5): VERSION-ONLY
    // (verified: the server lane passes at 0.35.0 with the new code; the
    // morph's fixed vertices are not in this export). Previous (0.35.0):
    // 9a9e33c48b5019828d83c8766cbabdeac5bae0b9fb68a3aaa4249f7095df39ed.
    //
    // MOVED at KERNEL_VERSION 0.36.0 → 0.37.0 (Phase 11 Task 1): VERSION-ONLY
    // (verified: the server lane passes at 0.36.0 with the new code; the
    // cervical fit is not in this export). Previous (0.36.0):
    // 83f3c2c5a8b73a3f1a8219b6de6b6338eb5593d0021f5d500296b2ff861962d7.
    //
    // MOVED at KERNEL_VERSION 0.37.0 → 0.38.0 (Phase 11 Task 2): VERSION-ONLY
    // (verified: the server lane passes at 0.37.0 with the new code; no
    // suggested axis winner changed). Previous (0.37.0):
    // 372f55d960e8a444e8202951ae3c9f6ffe43fc2057b9a9bcf25959491b0858fe.
    //
    // MOVED at KERNEL_VERSION 0.38.0 → 0.39.0 (Phase 12 Task 1): VERSION-ONLY
    // (verified: the server lane passes at 0.38.0 with the new code).
    // Previous (0.38.0):
    // 392c62c3dfb7eb25c8b4921666d89ea96664919035847aa3f3336858d86b541d.
    //
    // MOVED at KERNEL_VERSION 0.39.0 → 0.40.0 (Phase 12 Task 2): VERSION-ONLY
    // (verified: the server lane passes at 0.39.0 with the new code).
    // Previous (0.39.0):
    // af23440c492bd7fe29ab9f5e2b8cdacab783ccb22cdf7e00cb8912260815ead8.
    //
    // MOVED at KERNEL_VERSION 0.40.0 → 0.41.0 (Phase 13 Task 1): VERSION-ONLY
    // (verified: the server lane passes at 0.40.0 with the new code).
    // Previous (0.40.0):
    // 3a881ed9b6fb61fa84573dd5fb1e38c3fc0d5e0b6518e0a57b91b02d55a26fa5.
    //
    // MOVED at KERNEL_VERSION 0.41.0 → 0.42.0 (Phase 13 Task 2): VERSION-ONLY
    // (verified: the server lane passes at 0.41.0 with the new code).
    // Previous (0.41.0):
    // 13da1f5d5e33d7499ce5bc4c1aa6dd8a7607d61f3cb848399b23be412514bd9b.
    //
    // MOVED at KERNEL_VERSION 0.42.0 → 0.43.0 (Phase 13 Task 3): the crown
    // fixture's shell moved (azimuth-paired margin seam), and the document
    // embeds kernelVersion. Previous (0.42.0):
    // b2fd228ed646c2cd8f0afe4e8647388b595dded37c1e8a2649526241a787e3b8.
    //
    // MOVED at KERNEL_VERSION 0.43.0 → 0.44.0 (Phase 14 Task 1): VERSION-ONLY
    // (verified: the server lane passes at 0.43.0 with the new code).
    // Previous (0.43.0):
    // ce9b9bde4c3d5bfe612d8c72193bc0455b81356d94c6476f0d26c293a856ce94.
    //
    // MOVED at KERNEL_VERSION 0.44.0 → 0.45.0 (Phase 14 Task 2): VERSION-ONLY
    // (verified: the server lane passes at 0.44.0 with the new code).
    // Previous (0.44.0):
    // 0080cd6896e2da11b57404ef4ae98cce3243f7e8ff6f0b3f2ddfff43df698fb3.
    //
    // MOVED at KERNEL_VERSION 0.45.0 → 0.46.0 (Phase 15 Task 3): VERSION-ONLY
    // (verified: the server lane passes at 0.45.0 with the new code).
    // Previous (0.45.0):
    // 0e12775a3d79c6c961266fc92137387f6e899fd134aeb814a577dcb10d1007ac.
    //
    // MOVED at standard-zirconia 1.4.0 → 1.5.0 (Phase 15 Task 5): PROFILE
    // IDENTITY ONLY (proof: the document with its two "1.5.0" strings and the
    // profile checksum replaced by those of 1.4.0 hashes to the previous pin).
    // Previous (1.4.0):
    // 782d069b19d7fe87ed341dd086bc5df985eb26f5d8ead24c2f9b6395b56b7eaa.
    //
    // MOVED at KERNEL_VERSION 0.46.0 → 0.47.0 (Phase 15 Task 10, ADR-029):
    // GEOMETRY — the fixture crown's intaglio is cut along the margin, so the
    // document's mesh, bytes and journal hashes and its measured values moved.
    // Previous (0.46.0):
    // 7a4d8a8b6683a1cc41d594e93fb804a367abc575361cffe1fbbc0db33e512084.
    //
    // MOVED within 0.47.0 (Phase 15 Task 11, ADR-029), for two reasons: the
    // report has the new gate cementGap, and the FIXTURE builds its intaglio at
    // 50 instead of 80 µm (crown-qc-fixture.testutil.ts: the new gate rejects the
    // coarse one), so its mesh, bytes and journal hashes moved. The kernel's
    // geometry did not change: the golden stage hashes are byte-identical.
    // Previous: c4c197f04819d65e8927858fbdda2aa15c002f624faa2149614227257766cae4.
    //
    // MOVED at KERNEL_VERSION 0.47.0 → 0.48.0 (Phase 15 final review, C1):
    // VERSION-ONLY (proof: the document with its two "0.48.0" strings replaced by
    // "0.47.0" hashes to the previous pin). Previous (0.47.0):
    // 6ae8f6f3d867d2e161871af9b04b4c5b57745dd19a2ee333ebd976150983a5ca.
    //
    // MOVED by the rename to DenCAD: HEADER ONLY. The STL header text and, with
    // it, the hash of the exported bytes. Proven here: the same crown exported
    // with the old header gives the previous document.
    const formerHeader = 'DQ-Dental-CAD; units=mm; crown 16';
    const formerBytes = exportStlBinary(standinInput.crownSolid, { headerText: formerHeader });
    const former = documentWith(formerHeader, createHash('sha256').update(formerBytes).digest('hex'));
    expect(sha256Hex(serializeTraceabilityDocument(former))).toBe(
      '20ea7590503a0ec8215c6f0c6351043d630dcf75239b59fec33ab0f510d273da',
    );
    expect(sha256Hex(json)).toBe(
      'b46e1b27aad31307bfd7cef1f6393aad58ca993682f6be9ff88447034420791a',
    );
  });
});
