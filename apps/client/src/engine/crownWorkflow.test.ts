// apps/client/src/engine/crownWorkflow.test.ts
//
// Node-lane unit tests for the PURE crown-design state machine (no worker, no
// store) — the order-enforcement heart of Phase 4 Task 10. Exhaustive over
// the stage-prerequisite matrix.
import { describe, expect, it } from 'vitest';
import type { MarginLine, QcReport, Restoration, RestorationParams, Vec3 } from '@dqcad/shared-types';
import { EMAX_LITHIUM_DISILICATE_PROFILE, KNOWN_MILLING_PROFILES, STANDARD_ZIRCONIA_PROFILE } from '@dqcad/clinical-profiles';
import * as workflow from './crownWorkflow';
import {
  CROWN_STAGES,
  downstreamInvalidations,
  firstMarginLoop,
  isQcStale,
  isStageComplete,
  type CrownStage,
} from './crownWorkflow';

// The material matters only for the milling choice, tested at the end.
const canRunStage = (stage: CrownStage, r: Restoration) => workflow.canRunStage(stage, r, STANDARD_ZIRCONIA_PROFILE);
const stageGate = (stage: CrownStage, r: Restoration, material = STANDARD_ZIRCONIA_PROFILE) => workflow.stageGate(stage, r, material);
const workflowGates = (r: Restoration) => workflow.workflowGates(r, STANDARD_ZIRCONIA_PROFILE);
const nextRunnableStage = (r: Restoration) => workflow.nextRunnableStage(r, STANDARD_ZIRCONIA_PROFILE);

const PARAMS: RestorationParams = {
  cementGapMm: 0.05,
  marginalGapMm: 0.02,
  spacerStartMm: 0.8,
  minWallThicknessMm: 0.5,
  proximalContactPenetrationMm: 0.02,
  occlusalContactMm: 0,
};

function ring(n: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    out.push([Math.cos(t), Math.sin(t), 0]);
  }
  return out;
}

function marginWithResampled(): MarginLine {
  return { anchors: [], closed: true, resampledPoints: ring(64) };
}

function marginAnchorsOnly(): MarginLine {
  return {
    anchors: ring(5).map((position) => ({ position, triangleIndex: 0, barycentric: [1, 0, 0] as const })),
    closed: true,
  };
}

const EMPTY_QC: QcReport = {
  gates: [],
  passed: true,
  kernelVersion: '0.0.0',
  profileVersion: 'test',
  journalHash: 'jh',
};

function restoration(overrides: Partial<Restoration> = {}): Restoration {
  return {
    id: 'r1',
    type: 'crown',
    teeth: [11],
    pontics: [],
    targetNodeId: 'node-1',
    marginLines: { 11: marginWithResampled() },
    insertionAxis: [0, 0, 1],
    params: PARAMS,
    stages: {},
    qc: null,
    manufacturing: { method: 'notMilled' },
    ...overrides,
  };
}

describe('firstMarginLoop', () => {
  it('returns null when there are no margin lines', () => {
    expect(firstMarginLoop(restoration({ marginLines: {} }))).toBeNull();
  });

  it('prefers resampledPoints when present', () => {
    const loop = firstMarginLoop(restoration());
    expect(loop).not.toBeNull();
    expect(loop?.tooth).toBe(11);
    expect(loop?.points.length).toBe(64);
  });

  it('falls back to anchors when resampledPoints absent', () => {
    const loop = firstMarginLoop(restoration({ marginLines: { 11: marginAnchorsOnly() } }));
    expect(loop?.points.length).toBe(5);
  });

  it('rejects a degenerate (<3 point) margin', () => {
    const degenerate: MarginLine = { anchors: [], closed: true, resampledPoints: [[0, 0, 0]] };
    expect(firstMarginLoop(restoration({ marginLines: { 11: degenerate } }))).toBeNull();
  });
});

describe('isStageComplete', () => {
  it('reads the matching stages hash / qc', () => {
    expect(isStageComplete('innerSurface', restoration())).toBe(false);
    expect(isStageComplete('innerSurface', restoration({ stages: { innerSurface: 'h' } }))).toBe(true);
    expect(isStageComplete('anatomy', restoration({ stages: { anatomyPlacement: 'h' } }))).toBe(true);
    expect(isStageComplete('morph', restoration({ stages: { morphState: 'h' } }))).toBe(true);
    expect(isStageComplete('shell', restoration({ stages: { finalMesh: 'h' } }))).toBe(true);
    expect(isStageComplete('qc', restoration({ qc: EMPTY_QC }))).toBe(true);
  });

  it('freeform is never "complete" (it re-writes finalMesh, has no own hash)', () => {
    expect(isStageComplete('freeform', restoration({ stages: { finalMesh: 'h' } }))).toBe(false);
  });
});

describe('order enforcement', () => {
  it('preparing the die is blocked without a target scan', () => {
    const gate = stageGate('prepDie', restoration({ targetNodeId: null }));
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toBe('noTargetScan');
  });

  it('preparing the die is blocked without a margin line', () => {
    const gate = stageGate('prepDie', restoration({ marginLines: {} }));
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toBe('noMarginLine');
  });

  it('preparing the die is allowed with target + margin (axis is never gated)', () => {
    expect(canRunStage('prepDie', restoration())).toBe(true);
  });

  it('cannot build the inner surface before the die is prepared (ADR-023)', () => {
    expect(canRunStage('innerSurface', restoration())).toBe(false);
    expect(stageGate('innerSurface', restoration()).reason).toBe('prepDieIncomplete');
    expect(canRunStage('innerSurface', restoration({ stages: { prepDie: 'd' } }))).toBe(true);
    expect(isStageComplete('prepDie', restoration({ stages: { prepDie: 'd' } }))).toBe(true);
  });

  it('cannot place anatomy before the inner surface exists', () => {
    expect(canRunStage('anatomy', restoration())).toBe(false);
    expect(stageGate('anatomy', restoration()).reason).toBe('innerSurfaceIncomplete');
    expect(canRunStage('anatomy', restoration({ stages: { innerSurface: 'h' } }))).toBe(true);
  });

  it('cannot morph before anatomy', () => {
    const withInner = restoration({ stages: { innerSurface: 'h' } });
    expect(canRunStage('morph', withInner)).toBe(false);
    expect(stageGate('morph', withInner).reason).toBe('anatomyIncomplete');
    expect(canRunStage('morph', restoration({ stages: { innerSurface: 'h', anatomyPlacement: 'h' } }))).toBe(true);
  });

  it('cannot construct the shell before morph', () => {
    const withAnatomy = restoration({ stages: { innerSurface: 'h', anatomyPlacement: 'h' } });
    expect(canRunStage('shell', withAnatomy)).toBe(false);
    expect(stageGate('shell', withAnatomy).reason).toBe('morphIncomplete');
    expect(canRunStage('shell', restoration({ stages: { innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h' } }))).toBe(true);
  });

  it('cannot QC or sculpt before the shell', () => {
    const withMorph = restoration({ stages: { innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h' } });
    expect(canRunStage('qc', withMorph)).toBe(false);
    expect(stageGate('qc', withMorph).reason).toBe('shellIncomplete');
    expect(canRunStage('freeform', withMorph)).toBe(false);
    const withShell = restoration({ stages: { innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h', finalMesh: 'h' } });
    expect(canRunStage('qc', withShell)).toBe(true);
    expect(canRunStage('freeform', withShell)).toBe(true);
  });
});

describe('workflowGates + nextRunnableStage', () => {
  it('returns all seven gates in fixed order, the die first', () => {
    const gates = workflowGates(restoration());
    expect(gates.map((g) => g.stage)).toEqual([...CROWN_STAGES]);
    expect(CROWN_STAGES[0]).toBe('prepDie');
  });

  it('advances through the pipeline one stage at a time', () => {
    expect(nextRunnableStage(restoration())).toBe('prepDie');
    expect(nextRunnableStage(restoration({ stages: { prepDie: 'd' } }))).toBe('innerSurface');
    expect(nextRunnableStage(restoration({ stages: { prepDie: 'd', innerSurface: 'h' } }))).toBe('anatomy');
    expect(nextRunnableStage(restoration({ stages: { prepDie: 'd', innerSurface: 'h', anatomyPlacement: 'h' } }))).toBe('morph');
    expect(
      nextRunnableStage(restoration({ stages: { prepDie: 'd', innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h' } })),
    ).toBe('shell');
    // Shell done, QC not yet run -> next is qc (freeform, never "complete", is skipped).
    expect(
      nextRunnableStage(restoration({ stages: { prepDie: 'd', innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h', finalMesh: 'h' } })),
    ).toBe('qc');
    // Everything done.
    expect(
      nextRunnableStage(
        restoration({ stages: { prepDie: 'd', innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h', finalMesh: 'h' }, qc: EMPTY_QC }),
      ),
    ).toBeNull();
  });

  it('is null when fully blocked (no margin)', () => {
    expect(nextRunnableStage(restoration({ marginLines: {} }))).toBeNull();
  });
});

describe('downstreamInvalidations (invalidation cascade)', () => {
  it('a new die invalidates the intaglio and everything after it', () => {
    expect(downstreamInvalidations('prepDie')).toEqual({
      stageFields: ['innerSurface', 'anatomyPlacement', 'morphState', 'finalMesh'],
      clearQc: true,
    });
  });

  it('an upstream commit invalidates every later stage hash + qc', () => {
    expect(downstreamInvalidations('innerSurface')).toEqual({ stageFields: ['anatomyPlacement', 'morphState', 'finalMesh'], clearQc: true });
    expect(downstreamInvalidations('anatomy')).toEqual({ stageFields: ['morphState', 'finalMesh'], clearQc: true });
    expect(downstreamInvalidations('morph')).toEqual({ stageFields: ['finalMesh'], clearQc: true });
  });

  it('shell + freeform (re)write finalMesh themselves → only qc is invalidated', () => {
    expect(downstreamInvalidations('shell')).toEqual({ stageFields: [], clearQc: true });
    expect(downstreamInvalidations('freeform')).toEqual({ stageFields: [], clearQc: true });
  });

  it('qc invalidates nothing downstream', () => {
    expect(downstreamInvalidations('qc')).toEqual({ stageFields: [], clearQc: false });
  });
});

describe('isQcStale', () => {
  it('is false when there is no report', () => {
    expect(isQcStale(restoration())).toBe(false);
  });

  it('is false when qc.journalHash matches the current finalMesh', () => {
    const r = restoration({ stages: { finalMesh: 'h9' }, qc: { ...EMPTY_QC, journalHash: 'h9' } });
    expect(isQcStale(r)).toBe(false);
  });

  it('is true when the design changed under the report (hash mismatch / absent finalMesh)', () => {
    expect(isQcStale(restoration({ stages: { finalMesh: 'hNEW' }, qc: { ...EMPTY_QC, journalHash: 'hOLD' } }))).toBe(true);
    expect(isQcStale(restoration({ stages: {}, qc: { ...EMPTY_QC, journalHash: 'hOLD' } }))).toBe(true);
  });
});

describe('the milling choice (ADR-028)', () => {
  const [tool] = KNOWN_MILLING_PROFILES;
  const { id, version, checksum } = tool!;
  const milled = { method: 'milled', millingProfile: { id, version, checksum }, enlargementFactor: 1.25 } as const;
  const DIE = { prepDie: 'd' };
  const DONE = { prepDie: 'd', innerSurface: 'h', anatomyPlacement: 'h', morphState: 'h', finalMesh: 'h' };

  it('a new crown without a choice cannot build its inner surface; the die comes first', () => {
    const without = { manufacturing: undefined };
    expect(stageGate('innerSurface', restoration(without)).reason).toBe('prepDieIncomplete');
    expect(stageGate('innerSurface', restoration({ ...without, stages: DIE }))).toMatchObject({
      allowed: false,
      reason: 'manufacturingNotChosen',
    });
    expect(nextRunnableStage(restoration({ ...without, stages: DIE }))).toBeNull();
  });

  it('an old crown that has its inner surface is not blocked anywhere', () => {
    const gates = workflowGates(restoration({ manufacturing: undefined, stages: DONE }));
    expect(gates.every((g) => g.allowed)).toBe(true);
  });

  it('a factor outside the range of the material blocks the inner surface, and QC once the material was changed', () => {
    expect(stageGate('innerSurface', restoration({ manufacturing: milled, stages: DIE })).allowed).toBe(true);
    for (const stage of ['innerSurface', 'qc'] as const) {
      expect(stageGate(stage, restoration({ manufacturing: milled, stages: DONE }), EMAX_LITHIUM_DISILICATE_PROFILE)).toMatchObject({
        allowed: false,
        reason: 'enlargementFactorOutOfRange',
      });
    }
  });

  it('a tool that is no longer in the registry blocks: the choice must be made again', () => {
    const manufacturing = { ...milled, millingProfile: { id, version: '0.9.0', checksum } };
    expect(stageGate('innerSurface', restoration({ manufacturing, stages: DIE })).reason).toBe('millingProfileUnknown');
  });
});
