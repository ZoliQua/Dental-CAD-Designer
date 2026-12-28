// apps/client/src/ui/ToolAccessNotChecked.tsx
//
// The last row of a QC table whose report has no tool access gate (ADR-028): the
// case is from before the check, or this restoration is not checked. The report
// itself is not changed.
import { useTranslation } from 'react-i18next';
import type { QcGateResult } from '@dqcad/shared-types';
import { TOOL_ACCESS_GATE_NAME } from '../engine/manufacturing';

export function ToolAccessNotChecked({ gates, testId }: { gates: readonly QcGateResult[]; testId: string }) {
  const { t } = useTranslation();
  if (gates.some((gate) => gate.gate === TOOL_ACCESS_GATE_NAME)) return null;
  return (
    <tr data-testid={testId}>
      <td>{t('toolAccess.label')}</td>
      <td>{t('toolAccess.notChecked')}</td>
    </tr>
  );
}
