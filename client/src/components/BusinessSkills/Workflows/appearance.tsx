import {
  Blocks,
  BookOpen,
  Bot,
  Cable,
  Check,
  Code2,
  Database,
  Flag,
  FlagTriangleRight,
  LogIn,
  GitBranch,
  MessageSquare,
  Repeat2,
  Workflow,
} from 'lucide-react';
import type { WorkflowNode, WorkflowToolReference } from '@lorehelm/data-provider';

const appearances = {
  entry: { Icon: Flag, title: 'com_ui_workflow_node_entry' },
  start: { Icon: LogIn, title: 'com_ui_workflow_node_start' },
  input: { Icon: LogIn, title: 'com_ui_workflow_node_start' },
  end: { Icon: FlagTriangleRight, title: 'com_ui_workflow_node_end' },
  output: { Icon: Check, title: 'com_ui_workflow_node_output' },
  llm: { Icon: MessageSquare, title: 'com_ui_workflow_node_llm' },
  mcp: { Icon: Cable, title: 'com_ui_workflow_mcp_service' },
  builtin: { Icon: Blocks, title: 'com_ui_workflow_skill_plugin' },
  python: { Icon: Code2, title: 'com_ui_workflow_node_python' },
  condition: { Icon: GitBranch, title: 'com_ui_workflow_node_condition' },
  loop: { Icon: Repeat2, title: 'com_ui_workflow_node_loop' },
  subworkflow: { Icon: Workflow, title: 'com_ui_workflow_node_subworkflow' },
  agent: { Icon: Bot, title: 'com_ui_workflow_node_agent' },
  data: { Icon: Database, title: 'com_ui_workflow_node_data' },
  domain: { Icon: BookOpen, title: 'com_ui_workflow_node_domain' },
} as const;

export function nodeAppearance(
  type: WorkflowNode['type'] | 'loop',
  source?: WorkflowToolReference['source'],
) {
  if (type !== 'tool') return { ...appearances[type], tone: type };
  const tone = !source || source === 'mcp' ? 'mcp' : 'builtin';
  return { ...appearances[tone], tone };
}

export function NodeIcon({
  type,
  source,
}: {
  type: WorkflowNode['type'] | 'loop';
  source?: WorkflowToolReference['source'];
}) {
  const { Icon, tone } = nodeAppearance(type, source);
  return (
    <span className={`rateweave-node-icon rateweave-icon-${tone}`} aria-hidden="true">
      <Icon />
    </span>
  );
}
