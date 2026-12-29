// packages/kernel/src/offset — SDF-based offset surfaces (Phase 2 Task 7):
// marching cubes over the sdf/ module's banded distance grid at iso =
// offset distance, welded and manifold-cleaned. See offsetMesh.ts for the
// pipeline, sign convention, and `@errorBound`; mcTables.ts for the cited
// marching-cubes table source and the variant's documented limitations.
export {
  marchingCubes,
  marchingCubesSlab,
  muClampEpsilon,
  MIN_PITCH_MM,
  PitchTooSmallError,
  type ScalarGrid,
  type MarchingCubesSoup,
} from './marchingCubes.ts';
export { CORNER_OFFSETS, EDGE_CORNERS, EDGE_TABLE, TRI_TABLE } from './mcTables.ts';
export {
  offsetMesh,
  offsetMeshRoi,
  offsetGridSpec,
  offsetErrorBoundMm,
  maxAbsCoordOf,
  OFFSET_BAND_MARGIN_PITCHES,
  EmptyOffsetResultError,
  type OffsetMeshOptions,
  type OffsetMeshResult,
  type OffsetMeshRoiOptions,
  type OffsetMeshRoiResult,
} from './offsetMesh.ts';
export {
  innerSurfaceOffsetRoi,
  computeTwoZoneSdfGridSlice,
  twoZoneGapField,
  smoothstep,
  distanceToClosedPolyline,
  blendZoneLipschitz,
  INNER_SURFACE_DEFAULT_BLEND_WIDTH_MM,
  BlendWidthTooNarrowError,
  type InnerSurfaceGapParams,
  type InnerSurfaceOffsetParams,
  type InnerSurfaceOffsetResult,
} from './innerSurfaceOffset.ts';
export {
  buildInnerSurface,
  INNER_SURFACE_ROI_RADIUS_FACTOR,
  NoBoundaryLoopError,
  type InnerSurfaceSolidParams,
  type InnerSurfaceSolidResult,
  type InnerSurfaceSolidHooks,
  type InnerSurfaceToolRelief,
} from './innerSurfaceSolid.ts';
export {
  applyToolRelief,
  effectiveToolRadiusMm,
  toolReliefErrorBoundMm,
  InconsistentCavityFieldError,
  ToolCannotEnterError,
  ToolReliefTooLargeError,
  type MillingToolParams,
  type ToolReliefInput,
  type ToolReliefResult,
} from './toolRelief.ts';
export { MarginCutError, type MarginCutErrorReason, type MarginOutline } from './marginCut.ts';
export type { ToolApproach } from './toolApproach.ts';
export {
  measureToolAccess,
  measureToolAccessCooperatively,
  TOOL_ACCESS_WORK_LIMIT,
  ToolAccessInputError,
  TOOL_ACCESS_RESOLUTION_MM,
  type ToolAccessMeasurement,
  type ToolAccessParams,
} from './toolAccess.ts';
export {
  measureCementGapDeviation,
  CEMENT_GAP_RESOLUTION_MM,
  CEMENT_GAP_WORK_LIMIT,
  CementGapInputError,
  type CementGapDeviation,
  type CementGapDeviationParams,
} from './cementGapDeviation.ts';
export type { StepHooks } from './steps.ts';
