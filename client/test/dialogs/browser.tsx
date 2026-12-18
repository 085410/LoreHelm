// Real shared controls, synthetic choices only. No credentials, APIs or business writes.
import { useState } from 'react';
import * as OG from '../../../packages/client/src/components/OriginalDialog';
import * as Legacy from '../../../packages/client/src/components/Dialog';
import * as Select from '../../../packages/client/src/components/Select';
import * as Menu from '../../../packages/client/src/components/DropdownMenu';
import ControlCombobox from '../../../packages/client/src/components/ControlCombobox';
import Dropdown from '../../../packages/client/src/components/Dropdown';
import MultiSelect from '../../../packages/client/src/components/MultiSelect';

const choices = Array.from({ length: 40 }, (_, index) => ({
  value: `workflow-${index}`,
  label: `工作流 ${index + 1} · ${index % 2 ? '噪声报告' : '空气质量分析'}`,
}));

function Controls() {
  const [value, setValue] = useState(choices[0].value);
  const [values, setValues] = useState<string[]>([]);
  return (
    <div className="space-y-4">
      <label className="block space-y-2 text-sm">
        <span>入口工作流（40 项，验证翻转与滚动）</span>
        <Select.Select value={value} onValueChange={setValue}>
          <Select.SelectTrigger aria-label="回归工作流">
            <Select.SelectValue />
          </Select.SelectTrigger>
          <Select.SelectContent>
            {choices.map((c) => (
              <Select.SelectItem key={c.value} value={c.value}>
                {c.label}
              </Select.SelectItem>
            ))}
          </Select.SelectContent>
        </Select.Select>
      </label>
      <ControlCombobox
        selectedValue={value}
        displayValue={choices.find((c) => c.value === value)?.label}
        setValue={setValue}
        items={choices}
        ariaLabel="回归模型搜索"
        searchPlaceholder="搜索模型"
        isCollapsed={false}
      />
      <Dropdown
        value={value}
        onChange={setValue}
        options={choices}
        ariaLabel="回归搜索下拉框"
        searchable
        searchPlaceholder="搜索条目"
      />
      <MultiSelect
        label="可用资源（多选）"
        placeholder="选择资源"
        items={choices}
        selectedValues={values}
        setSelectedValues={setValues}
      />
      <Menu.DropdownMenu>
        <Menu.DropdownMenuTrigger className="rounded-lg border border-border-light px-3 py-2">
          更多操作
        </Menu.DropdownMenuTrigger>
        <Menu.DropdownMenuContent>
          <Menu.DropdownMenuItem>查看版本</Menu.DropdownMenuItem>
          <Menu.DropdownMenuItem>复制草稿</Menu.DropdownMenuItem>
        </Menu.DropdownMenuContent>
      </Menu.DropdownMenu>
      <p role="status">
        当前选择：{choices.find((c) => c.value === value)?.label}；多选 {values.length} 项
      </p>
    </div>
  );
}

export default function OverlayChecks() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6 text-text-primary">
      <h1 className="text-xl font-semibold">共享控件回归 · 真实组件 / 受控选项</h1>
      <button
        className="rounded-lg border border-border-light px-3 py-2"
        onClick={() => {
          document.documentElement.classList.toggle('dark');
          document.documentElement.classList.toggle(
            'light',
            !document.documentElement.classList.contains('dark'),
          );
        }}
      >
        切换测试主题
      </button>
      <OG.OGDialog>
        <OG.OGDialogTrigger className="rounded-lg border border-border-light px-4 py-2">
          打开标准弹窗
        </OG.OGDialogTrigger>
        <OG.OGDialogContent className="max-w-2xl" aria-describedby={undefined}>
          <OG.OGDialogTitle>标准弹窗控件验证</OG.OGDialogTitle>
          <div style={{ height: 340, overflowY: 'auto' }}>
            <Controls />
          </div>
          <Legacy.Dialog>
            <Legacy.DialogTrigger className="rounded-lg border border-border-light px-3 py-2">
              打开嵌套弹窗
            </Legacy.DialogTrigger>
            <Legacy.DialogContent className="max-w-xl p-6" aria-describedby={undefined}>
              <Legacy.DialogTitle>嵌套弹窗控件验证</Legacy.DialogTitle>
              <Controls />
            </Legacy.DialogContent>
          </Legacy.Dialog>
        </OG.OGDialogContent>
      </OG.OGDialog>
      <Controls />
    </main>
  );
}
