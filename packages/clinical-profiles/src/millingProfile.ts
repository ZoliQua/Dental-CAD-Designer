// packages/clinical-profiles/src/millingProfile.ts
//
// The tool that finishes the intaglio, and how it approaches (ADR-028
// sections 1 and 5): one versioned JSON file per tool, checked like a material
// profile. The checksum finds corruption; it is not a security measure (see
// materialProfile.ts's module doc).
import { canonicalStringify } from './canonicalJson.ts';
import { sha256HexOfString } from './sha256.ts';

/** A single versioned, checksum-verified milling tool. */
export interface MillingProfile {
  id: string;
  /** Semver-shaped; bump on ANY value change, together with the checksum. */
  version: string;
  /** Shown in the tool list. English, not translated, like
   * `MaterialProfile.label`. */
  label: string;
  /** Diameter of the SMALLEST tool that finishes the intaglio, mm. */
  toolDiameterMm: number;
  /** Only a ball is modelled. A flat or bull-nose tool leaves a different
   * corner, so it is refused, not approximated. */
  tipShape: 'ball';
  /** Added to the diameter, for wear and run-out, mm. */
  allowanceMm: number;
  /** `tilting`: 5-axis, the tool can lean away from the wall. `axisParallel`:
   * 3-axis, and 4-axis until proven otherwise; the shank follows the ball down
   * the wall. The same union as the kernel's `ToolApproach`, which this package
   * may not import (layer rule). */
  approach: 'tilting' | 'axisParallel';
  /** SHA-256 hex of `canonicalStringify` over every other field. */
  checksum: string;
}

/** Limits against a corrupt value or a wrong unit, not clinical limits, mm. */
const TOOL_DIAMETER_RANGE_MM = { min: 0.3, max: 3 } as const;
const ALLOWANCE_RANGE_MM = { min: 0, max: 0.5 } as const;

const FIELDS: ReadonlySet<string> = new Set<keyof MillingProfile>([
  'id',
  'version',
  'label',
  'toolDiameterMm',
  'tipShape',
  'allowanceMm',
  'approach',
  'checksum',
]);

/** Thrown by `loadMillingProfile` for any wrong field or checksum. */
export class MillingProfileValidationError extends Error {
  constructor(message: string) {
    super(`MillingProfileValidationError: ${message}`);
    this.name = 'MillingProfileValidationError';
  }
}

function fail(message: string): never {
  throw new MillingProfileValidationError(message);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    fail(`${field} must be a non-empty string, got ${JSON.stringify(value)}`);
  }
  return value;
}

function requireLengthMm(value: unknown, field: string, range: { min: number; max: number }): number {
  // NaN fails both comparisons, so the condition is written as "not inside".
  if (typeof value !== 'number' || !(value >= range.min && value <= range.max)) {
    fail(`${field} must be a number within [${range.min}, ${range.max}] mm, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** The checksum a profile with these values should carry. */
export function computeMillingProfileChecksum(profile: Omit<MillingProfile, 'checksum'>): string {
  return sha256HexOfString(canonicalStringify(profile));
}

/**
 * Checks every field and the checksum, and returns a frozen profile.
 *
 * @throws {MillingProfileValidationError} on any failure; never a fallback tool.
 */
export function loadMillingProfile(raw: unknown): MillingProfile {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(`a profile must be an object, got ${JSON.stringify(raw)}`);
  }
  const root = raw as Record<string, unknown>;
  for (const key of Object.keys(root)) {
    if (!FIELDS.has(key)) fail(`unrecognized field ${JSON.stringify(key)}`);
  }
  const { tipShape, approach } = root;
  if (tipShape !== 'ball') fail(`tipShape must be "ball", got ${JSON.stringify(tipShape)}`);
  if (approach !== 'tilting' && approach !== 'axisParallel') {
    fail(`approach must be "tilting" or "axisParallel", got ${JSON.stringify(approach)}`);
  }
  const profile = {
    id: requireString(root['id'], 'id'),
    version: requireString(root['version'], 'version'),
    label: requireString(root['label'], 'label'),
    toolDiameterMm: requireLengthMm(root['toolDiameterMm'], 'toolDiameterMm', TOOL_DIAMETER_RANGE_MM),
    tipShape,
    allowanceMm: requireLengthMm(root['allowanceMm'], 'allowanceMm', ALLOWANCE_RANGE_MM),
    approach,
  } as const;
  const checksum = requireString(root['checksum'], 'checksum');
  const expected = computeMillingProfileChecksum(profile);
  if (checksum !== expected) {
    fail(
      `"${profile.id}" failed the checksum test (recorded ${checksum}, recomputed ${expected}): ` +
        'the JSON was corrupted, or edited without deriving its checksum again',
    );
  }
  return Object.freeze({ ...profile, checksum });
}
