import { pluginReasonKey, pluginStageKey } from '~/components/Plugins/copy';
import type { ExecutionEvent } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import type useLocalize from '~/hooks/useLocalize';

type AuditCopy = Pick<ExecutionEvent, 'type' | 'title' | 'shortSummary'> &
  Pick<Partial<ExecutionEvent>, 'plugin' | 'facts'>;

const businessLabels: Readonly<Record<string, TranslationKeys>> = {
  技能匹配: 'com_ui_audit_pack_matching',
  编排方案匹配: 'com_ui_audit_pack_matching',
  'Skill 路由': 'com_ui_audit_pack_routing',
  编排方案路由: 'com_ui_audit_pack_routing',
  '已收到请求，正在选择适用的技能': 'com_ui_audit_pack_selecting',
  '已收到请求，正在选择适用的编排方案': 'com_ui_audit_pack_selecting',
  '未命中 Skill，使用默认执行流程': 'com_ui_audit_pack_no_match',
  '本轮未选择业务编排方案，使用默认回答流程': 'com_ui_audit_pack_no_match',
  'Skill 指令装配': 'com_ui_audit_pack_assembly',
  编排方案指令装配: 'com_ui_audit_pack_assembly',
  '已将匹配 Skill 与场景指令装配到本轮助手配置': 'com_ui_audit_pack_assembled',
  已将匹配编排方案与场景指令装配到本轮助手配置: 'com_ui_audit_pack_assembled',
  '本轮没有装配 Skill 指令': 'com_ui_audit_pack_not_assembled',
  本轮没有装配业务编排方案指令: 'com_ui_audit_pack_not_assembled',
  '场景 / Resource 命中': 'com_ui_audit_scenario_matching',
  场景与工具准备: 'com_ui_audit_scenario_preparation',
  '正在匹配场景，并准备本次可用的数据能力与工具': 'com_ui_audit_scenario_preparing',
  '场景与工具准备阶段已结束，以实际候选集合与调用记录为准': 'com_ui_audit_scenario_prepared',
  '场景准备失败；未进入具体场景执行': 'com_ui_audit_scenario_failed',
  '通用场景执行（没有命中具体 Resource）': 'com_ui_audit_scenario_general',
};

/** Only translate recorded product messages; names, tool payloads and native Skill copy stay intact. */
export function auditProductText(
  event: AuditCopy,
  field: 'title' | 'shortSummary',
  localize: ReturnType<typeof useLocalize>,
): string {
  const text = event[field];
  if (event.type === 'PLUGIN' && field === 'shortSummary') {
    if (event.plugin?.stage && text === event.plugin.stage)
      return localize(pluginStageKey(event.plugin.stage));
    return localize(pluginReasonKey(event.plugin?.reason ?? text));
  }
  if (event.type === 'TOOL' && field === 'shortSummary') {
    const reason = event.facts?.find((fact) => fact.key === 'reason')?.value;
    if (reason === 'NO_ACTIVE_ORCHESTRATION') return localize('com_ui_audit_no_active_plan');
    if (reason === 'OUTSIDE_CURRENT_SCOPE' || reason === 'OUTSIDE_SKILL')
      return localize('com_ui_audit_tool_outside_scope');
  }
  if (!['SKILL', 'SCENE', 'CANDIDATES'].includes(event.type)) return text;
  if (event.title === '模型选择 Skill') return text;
  const key = businessLabels[text];
  if (key) return localize(key);
  const matched = /^命中 (\d+) 个\s*(?:Skill|编排方案)；主辅顺序来自后端路由结果$/.exec(text);
  return matched ? localize('com_ui_audit_pack_matched', { count: Number(matched[1]) }) : text;
}

export function isNativeSkillRoute(skillId: string, events: ExecutionEvent[]): boolean {
  return events.some(
    (event) =>
      event.type === 'SKILL' &&
      (event.title === '模型选择 Skill' ||
        event.facts.some(
          (fact) => fact.key === 'selectionSource' && fact.value === 'MODEL_SKILL_TOOL',
        )) &&
      event.entities.some((entity) => entity.kind === 'SKILL' && entity.id === skillId),
  );
}
