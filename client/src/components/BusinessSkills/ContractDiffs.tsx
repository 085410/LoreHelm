import type { ContractDiff } from './contracts';
import { useLocalize } from '~/hooks';

export function ContractDiffDescription({ diff }: { diff: ContractDiff }) {
  const localize = useLocalize();
  const labels = {
    DOCUMENTATION: localize('com_ui_tool_contract_documentation', {
      defaultValue: '工具说明已更新',
      fallbackLng: [],
    }),
    OPTIONAL_INPUT_ADDED: localize('com_ui_tool_contract_optional_added', {
      defaultValue: '新增可选参数',
      fallbackLng: [],
    }),
    OUTPUT_FIELD_ADDED: localize('com_ui_tool_contract_output_added', {
      defaultValue: '新增输出字段',
      fallbackLng: [],
    }),
    REQUIRED_INPUT_ADDED: localize('com_ui_tool_contract_required_added', {
      defaultValue: '新增必填参数',
      fallbackLng: [],
    }),
    INPUT_FIELD_REMOVED: localize('com_ui_tool_contract_input_removed', {
      defaultValue: '输入字段已删除',
      fallbackLng: [],
    }),
    OUTPUT_FIELD_REMOVED: localize('com_ui_tool_contract_output_removed', {
      defaultValue: '输出字段已删除',
      fallbackLng: [],
    }),
    TYPE_CHANGED: localize('com_ui_tool_contract_type_changed', {
      defaultValue: '字段类型已变化',
      fallbackLng: [],
    }),
    REQUIRED_TIGHTENED: localize('com_ui_tool_contract_required_tightened', {
      defaultValue: '参数已改为必填',
      fallbackLng: [],
    }),
    TOOL_MISSING: localize('com_ui_tool_contract_missing', {
      defaultValue: '当前目录中未找到该工具，请管理员刷新 MCP 目录并核对工具是否启用。',
      fallbackLng: [],
    }),
    UNKNOWN: localize('com_ui_tool_contract_structure_changed', {
      defaultValue: '接口约束已变化',
      fallbackLng: [],
    }),
  };
  return (
    <div className="min-w-0 space-y-1">
      <p>
        {labels[diff.kind] ?? labels.UNKNOWN}
        {diff.path && diff.path !== 'tool' ? (
          <code className="ml-1 break-all text-xs">{diff.path}</code>
        ) : null}
      </p>
      {diff.before != null || diff.after != null ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs text-text-secondary">
          <dt>
            {localize('com_ui_tool_contract_before', {
              defaultValue: '原声明',
              fallbackLng: [],
            })}
          </dt>
          <dd className="whitespace-pre-wrap break-all font-mono">{diff.before ?? '—'}</dd>
          <dt>
            {localize('com_ui_tool_contract_after', {
              defaultValue: '当前声明',
              fallbackLng: [],
            })}
          </dt>
          <dd className="whitespace-pre-wrap break-all font-mono">{diff.after ?? '—'}</dd>
        </dl>
      ) : null}
    </div>
  );
}

export default function ContractDiffs({ diffs }: { diffs: ContractDiff[] }) {
  return (
    <ul className="list-disc space-y-2 pl-4 text-sm">
      {diffs.map((diff, index) => (
        <li key={`${diff.kind}:${diff.path}:${index}`}>
          <ContractDiffDescription diff={diff} />
        </li>
      ))}
    </ul>
  );
}
