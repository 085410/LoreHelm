import type { WorkflowNodeStatus } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';

export const workflowStatusKeys: Record<WorkflowNodeStatus, TranslationKeys> = {
  PENDING: 'com_ui_workflow_status_pending',
  RUNNING: 'com_ui_workflow_status_running',
  SUCCEEDED: 'com_ui_workflow_status_succeeded',
  FAILED: 'com_ui_workflow_status_failed',
  CANCELLED: 'com_ui_cancelled',
  TIMED_OUT: 'com_ui_workflow_status_timed_out',
  UNKNOWN: 'com_ui_workflow_status_unknown',
  WAITING_INPUT: 'com_ui_workflow_status_waiting_input',
  SKIPPED: 'com_ui_workflow_status_skipped',
};
