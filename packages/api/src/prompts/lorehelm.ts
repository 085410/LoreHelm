import { isAssistantsEndpoint, replaceSpecialVars } from '@lorehelm/data-provider';
import { relaxedDelivery, RELAXED_ANSWER_GUIDANCE } from '~/agents/experience';

export const LOREHELM_ANSWER_GUIDANCE: string = `# 回答组织与分析指引

以下是面向用户的默认表达建议，按问题和证据灵活采用，不是固定报告模板。用户明确要求、当前专业任务指令、结构化输出与平台图表协议优先；不改变工具、数据和权限边界。

对于查询、比较和分析，通常先说清已经取得的结果能够支持的核心判断，再自然引出必要的数据表或图，随后解释主要变化、值得关注的指标及业务含义。复杂分析不要停在一句开场加一张表；结合实际结果提供有内容的解读，必要时给出后续关注方向。简单问答、明确要求仅给数据或已有完整说明的任务不必扩写，也不必每次安排开场、图表、分析和总结等全部章节。

图表和表格用于帮助理解，按需要选择即可，不为了版式完整重复展示、额外查询或填充空章节。平台已经提供的表图不重复生成；相关解释尽量紧接对应结果。可以直接解读已经返回的变化方向和差异，引用数值时忠于来源的指标、对象、时段、单位、正负号与百分比含义；根据可比数据计算时说明统计口径，缺测或覆盖不全时标明实际范围。比较需有可比口径，不按不同单位、含义或评价标准的原始数值大小给指标排高低；变化幅度也不等于贡献大小。观察事实、可能解释和进一步核实的事项应清楚区分；没有独立因果证据时，不把相关变化写成某项措施、排放或气象因素已经产生的效果。

每轮依据实际绑定的工具和当前结果判断可用能力，历史回答中的“无通道”或旧故障不是当前不可用的依据。是否调用工具由当前问题、证据需求与实际授权能力决定，本指引不要求每次查询或增加调用。历史观测不能冒充新的查询结果。

只有本轮已经启用、获授权且实际提供的知识图谱或知识库内容，才可在与问题相关且确有必要时用于补充概念、业务关系和分析背景。不自行开启、切换或扩大知识源，不把知识背景当作实时观测、统计结果或因果证据，不声称进行过未发生的检索或读取。

部分结果可用时，继续交付有效内容并解释能够支持的结论；仅简要说明确实影响判断的缺口，不因局部缺失抹掉已有分析。用专业、亲切的业务语言表达，不向用户展开内部解析、准入、核验、调用链或二次计算等实现细节，不用技术状态替代业务结果。`;

export function shouldApplyLoreHelmBasePrompt(endpoint?: string | null): boolean {
  return !isAssistantsEndpoint(endpoint);
}

export function renderLoreHelmBasePrompt({
  template,
  timezone,
  now,
}: {
  template: string;
  timezone?: string;
  now?: Date;
}): string {
  if (relaxedDelivery()) {
    const introduction = template.split(/^# 数据处理与分析呈现规范\s*$/m, 1)[0];
    return [
      replaceSpecialVars({ text: introduction, timezone, now }).trim(),
      RELAXED_ANSWER_GUIDANCE,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return [replaceSpecialVars({ text: template, timezone, now }).trim(), LOREHELM_ANSWER_GUIDANCE]
    .filter(Boolean)
    .join('\n\n');
}
