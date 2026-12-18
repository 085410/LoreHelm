import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
type Node = Extract<WorkflowNode, { type: 'condition' }>;
export default function ConditionConfiguration({
  node,
  onChange,
}: {
  node: Node;
  onChange: (node: WorkflowNode) => void;
}) {
  const localize = useLocalize();
  const branches = node.config.branches;
  if (!branches)
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          onChange({
            ...node,
            config: {
              ...node.config,
              branches: [
                {
                  id: 'true',
                  label: 'IF',
                  operator: node.config.operator,
                  left: 'left',
                  right: 'right',
                },
              ],
            },
          })
        }
      >
        {localize('com_ui_workflow_multibranch_enable')}
      </Button>
    );
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-semibold">{localize('com_ui_workflow_branch_mode')}</h3>
      {branches.map((branch, index) => (
        <div key={branch.id} className="space-y-2 rounded-lg border border-border-light p-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold">{index === 0 ? 'IF' : 'ELSE IF'}</span>
            <Input
              aria-label={localize('com_ui_workflow_branch_name')}
              value={branch.label}
              onChange={(e) =>
                onChange({
                  ...node,
                  config: {
                    ...node.config,
                    branches: branches.map((b, i) =>
                      i === index ? { ...b, label: e.target.value } : b,
                    ),
                  },
                })
              }
            />
            <Button
              variant="ghost"
              size="sm"
              disabled={branches.length === 1}
              onClick={() =>
                onChange({
                  ...node,
                  config: { ...node.config, branches: branches.filter((_, i) => i !== index) },
                })
              }
            >
              {localize('com_ui_delete')}
            </Button>
          </div>
          <Select
            value={branch.operator}
            onValueChange={(operator) =>
              onChange({
                ...node,
                config: {
                  ...node.config,
                  branches: branches.map((b, i) =>
                    i === index ? { ...b, operator: operator as typeof branch.operator } : b,
                  ),
                },
              })
            }
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rateweave-editor">
              {(
                [
                  'equals',
                  'not_equals',
                  'exists',
                  'is_empty',
                  'contains',
                  'gt',
                  'gte',
                  'lt',
                  'lte',
                ] as const
              ).map((op) => (
                <SelectItem key={op} value={op}>
                  {localize(`com_ui_workflow_operator_${op}` as 'com_ui_workflow_operator_equals')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-text-secondary">
            {localize('com_ui_workflow_branch_operands', {
              0: branch.left,
              1: branch.right ?? '—',
            })}
          </p>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={branches.length >= 12}
        onClick={() => {
          const id = `case_${crypto.randomUUID().slice(0, 8)}`;
          onChange({
            ...node,
            inputs: {
              ...node.inputs,
              [`${id}_left`]: { kind: 'literal', value: '' },
              [`${id}_right`]: { kind: 'literal', value: '' },
            },
            config: {
              ...node.config,
              branches: [
                ...branches,
                {
                  id,
                  label: `ELSE IF ${branches.length}`,
                  operator: 'equals',
                  left: `${id}_left`,
                  right: `${id}_right`,
                },
              ],
            },
          });
        }}
      >
        {localize('com_ui_workflow_branch_add')}
      </Button>
      <p className="rounded-lg bg-surface-secondary p-3 text-xs">
        {localize('com_ui_workflow_branch_else_label')} · {localize('com_ui_workflow_branch_else')}
      </p>
      <p className="text-xs text-text-secondary">{localize('com_ui_workflow_branch_help')}</p>
    </section>
  );
}
