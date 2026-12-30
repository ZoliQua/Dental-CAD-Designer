// packages/traceability/src/document.test.ts
//
// Phase 7 Task 5 — the traceability document BUILDERS: pure functions from
// release/preview inputs to `QcTraceabilityDocument`, and the canonical
// byte-stable serialization (the determinism/timestamp policy of
// shared-types/src/traceability.ts's module doc, tested falsifiably).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_ATTESTED_GATES_LIMITATION_CODE,
  OUTER_ENVELOPE_LIMITATION,
  ReleaseTraceabilityInputError,
  buildPreviewTraceabilityDocument,
  buildReleaseTraceabilityDocument,
  clientAttestedGatesLimitation,
  serializeTraceabilityDocument,
} from './document.ts';
import { fakeHash, previewInputFixture, releaseInputFixture } from './fixtures.testutil.ts';
import { validateTraceabilityDocument } from './validate.ts';

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('buildReleaseTraceabilityDocument', () => {
  it('assembles the release document from the server-side inputs', () => {
    const doc = buildReleaseTraceabilityDocument(releaseInputFixture());
    expect(doc.schemaVersion).toBe(2);
    expect(doc.documentKind).toBe('release');
    expect(doc.identity).toEqual({
      caseId: 'case-fixture-1',
      restorationId: 'resto-fixture-1',
      restorationType: 'crown',
      teeth: [16],
    });
    // The QC block is the SERVER report, gate results verbatim.
    expect(doc.qc.passed).toBe(true);
    expect(doc.qc.kernelVersion).toBe('0.26.0');
    expect(doc.qc.profileVersion).toBe('1.4.0');
    expect(doc.qc.finalMeshContentHash).toBe(fakeHash('aa'));
    expect(doc.qc.gates).toEqual(releaseInputFixture().serverReport.gates);
    expect(doc.acknowledgments).toHaveLength(1);
    expect(doc.acknowledgments[0]?.operationId).toBe('ack-op-7');
    expect(doc.materialProfile.checksum).toBe(fakeHash('cc'));
    expect(doc.versions).toEqual({ kernelVersion: '0.26.0', manifoldVersion: '3.5.1' });
    expect(doc.exportFile).toEqual({
      format: 'stl',
      bytesSha256: fakeHash('bb'),
      byteLength: 684,
      meshContentHash: fakeHash('aa'),
      headerText: 'DenCAD; units=mm; crown 16',
    });
    expect(doc.journal).toEqual({
      caseJournalHash: fakeHash('dd'),
      journalOperationCount: 12,
      exportOperationId: 'export-op-1',
    });
    expect(doc.reimportVerification).toEqual({
      reimportMeshHash: fakeHash('ee'),
      meshHashRelation: 'stl-canonical-reindex-f32-narrowing',
      gateResultIdentity: true,
    });
    expect(doc.errorBounds).toEqual({
      f32Narrowing: {
        basis: 'analytic-half-ulp-at-max-coordinate',
        maxAbsCoordinateMm: 12.5,
        halfUlpBoundMm: 4.76837158203125e-7,
      },
      gateBoundsCarriedInGateResults: true,
    });
    // schemaVersion 2 (T4-F2 closure): a release CERTIFIES the outer envelope
    // (mandatory finalMesh persistence + the step-10.5 assertion), so it no
    // longer carries the outer-envelope-not-certified disclosure.
    expect(doc.certification.outerEnvelopeCertified).toBe(true);
    // The synthetic crown fixture attests no gate (no contact gate) → no
    // limitation (this is what keeps the byte pin unmoved).
    expect(doc.certification.limitations).toEqual([]);
  });

  it('discloses the client-attested gates as the release\'s SOLE limitation (H1 fix)', () => {
    const base = releaseInputFixture();
    // Empty attested set ⇒ NO limitation (the pre-disclosure, byte-pinned shape).
    expect(buildReleaseTraceabilityDocument(base).certification.limitations).toEqual([]);

    // A bridge-style non-empty set ⇒ exactly one `gates-client-attested`
    // limitation whose record text NAMES each attested gate, in order. The
    // outer envelope is still certified (this is a release).
    const doc = buildReleaseTraceabilityDocument({
      ...base,
      clientAttestedGates: ['connectorCrossSection', 'ponticRelief'],
    });
    expect(doc.certification.outerEnvelopeCertified).toBe(true);
    expect(doc.certification.limitations).toEqual([
      clientAttestedGatesLimitation(['connectorCrossSection', 'ponticRelief']),
    ]);
    expect(doc.certification.limitations[0]?.code).toBe(CLIENT_ATTESTED_GATES_LIMITATION_CODE);
    expect(doc.certification.limitations[0]?.statement).toContain(
      'connectorCrossSection, ponticRelief',
    );
    // The disclosure survives the deterministic serialization (JSON legible).
    const json = serializeTraceabilityDocument(doc);
    expect(json).toContain('connectorCrossSection');
    expect(json).toContain('ponticRelief');
  });

  it('derives the PLY lossless relation and requires null narrowing/headerText for PLY', () => {
    const input = releaseInputFixture();
    const doc = buildReleaseTraceabilityDocument({
      ...input,
      exportFile: { ...input.exportFile, format: 'ply', headerText: null },
      f32Narrowing: null,
    });
    expect(doc.reimportVerification?.meshHashRelation).toBe('ply-lossless-identity');
    expect(doc.errorBounds?.f32Narrowing).toBeNull();
  });

  it('refuses inconsistent format/narrowing/header combinations (typed error)', () => {
    const input = releaseInputFixture();
    // STL without a narrowing bound: the format narrows — omitting the bound
    // would silently drop the documented precision floor.
    expect(() => buildReleaseTraceabilityDocument({ ...input, f32Narrowing: null })).toThrow(
      ReleaseTraceabilityInputError,
    );
    // STL without headerText (the journaled header is part of the record).
    expect(() =>
      buildReleaseTraceabilityDocument({
        ...input,
        exportFile: { ...input.exportFile, headerText: null },
      }),
    ).toThrow(ReleaseTraceabilityInputError);
    // PLY with a narrowing bound (the format is lossless — a bound would be a lie).
    expect(() =>
      buildReleaseTraceabilityDocument({
        ...input,
        exportFile: { ...input.exportFile, format: 'ply', headerText: null },
      }),
    ).toThrow(ReleaseTraceabilityInputError);
    // PLY with headerText (PLY has none).
    expect(() =>
      buildReleaseTraceabilityDocument({
        ...input,
        exportFile: { ...input.exportFile, format: 'ply' },
        f32Narrowing: null,
      }),
    ).toThrow(ReleaseTraceabilityInputError);
  });
});

describe('buildPreviewTraceabilityDocument', () => {
  it('assembles a preview with ALL release-evidence sections null', () => {
    const doc = buildPreviewTraceabilityDocument(previewInputFixture());
    expect(doc.documentKind).toBe('preview');
    expect(doc.exportFile).toBeNull();
    expect(doc.journal).toBeNull();
    expect(doc.reimportVerification).toBeNull();
    expect(doc.errorBounds).toBeNull();
    expect(doc.versions.manifoldVersion).toBeNull();
    expect(doc.qc.gates).toEqual(previewInputFixture().report.gates);
    // A preview certifies nothing (nothing was released) — it keeps the
    // outer-envelope disclosure even at schemaVersion 2.
    expect(doc.schemaVersion).toBe(2);
    expect(doc.certification.outerEnvelopeCertified).toBe(false);
    expect(doc.certification.limitations).toEqual([OUTER_ENVELOPE_LIMITATION]);
  });
});

describe('serializeTraceabilityDocument — the deterministic core', () => {
  it('same release ⇒ bit-identical JSON (two independent builds)', () => {
    const a = serializeTraceabilityDocument(
      buildReleaseTraceabilityDocument(releaseInputFixture()),
    );
    const b = serializeTraceabilityDocument(
      buildReleaseTraceabilityDocument(releaseInputFixture()),
    );
    expect(a).toBe(b);
  });

  it('is key-order independent (canonical JSON)', () => {
    const doc = buildReleaseTraceabilityDocument(releaseInputFixture());
    // Rebuild the document with reversed key insertion order — the
    // serialization must not care.
    const reversed = Object.fromEntries(Object.entries(doc).reverse()) as typeof doc;
    expect(serializeTraceabilityDocument(reversed)).toBe(serializeTraceabilityDocument(doc));
  });

  it('carries ZERO timestamps — no ISO-8601 value anywhere in the serialized document', () => {
    // The falsifiable form of the timestamp policy: no field value looks
    // like a date/time. (A field NAMED like a timestamp would also be a
    // schema violation — additionalProperties: false — but this catches a
    // timestamp smuggled into any string field too.)
    const json = serializeTraceabilityDocument(
      buildReleaseTraceabilityDocument(releaseInputFixture()),
    );
    expect(json).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(json).not.toMatch(/releasedAt|createdAt|timestamp/i);
  });

  it('byte pin: the synthetic release document serializes to pinned bytes', () => {
    // The package-level determinism pin (kernel-independent: every input is
    // analytic). Moves ONLY with a deliberate TRACEABILITY_SCHEMA_VERSION
    // bump / documented builder change.
    //
    // MOVED at TRACEABILITY_SCHEMA_VERSION 1 → 2 (Phase 7 Task 8, the SOLE
    // sanctioned traceability golden re-pin): the release document now carries
    // `schemaVersion: 2` and `certification: { outerEnvelopeCertified: true,
    // limitations: [] }` instead of v1's `{ false, [outer-envelope-not-
    // certified] }` — the deliberate T4-F2 outer-envelope certification flip
    // (mandatory finalMesh persistence + the step-10.5 byte-provenance
    // assertion). This is a documented schema evolution, not numerical drift.
    // Previous (v1): 7140f6d70a92821fcb0490e65d3ce5cdfc0ad1e511f08fe4d91a16d94d800d24.
    //
    // MOVED by the rename to DenCAD: the fixture's STL header text only. The
    // document with the old text still serializes to the old bytes.
    const input = releaseInputFixture();
    const former = buildReleaseTraceabilityDocument({
      ...input,
      exportFile: { ...input.exportFile, headerText: 'DQ-Dental-CAD; units=mm; crown 16' },
    });
    expect(validateTraceabilityDocument(former)).toEqual({ valid: true });
    expect(sha256Hex(serializeTraceabilityDocument(former))).toBe(
      'a200d10ecaee7c6e95dc39baa16abaed704497d6876a980c90bfeca21e0b9fcc',
    );
    const json = serializeTraceabilityDocument(buildReleaseTraceabilityDocument(input));
    expect(sha256Hex(json)).toBe(
      '22160489f52c0aee59b2859e6e94fafada52f77931969b523093ba28900afda1',
    );
  });
});
