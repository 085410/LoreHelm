import type { KnowledgeManifest, KnowledgeSection } from './manifest';
import { buildKnowledgeSections } from './manifest';

const compact = (value: string) => value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function dateIdentity(value: string): { year?: number; month: number; day: number } | undefined {
  const match = value
    .replace(/\s/g, '')
    .match(/(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})(?:日|号)?/);
  return match
    ? {
        ...(match[1] && { year: Number(match[1]) }),
        month: Number(match[2]),
        day: Number(match[3]),
      }
    : undefined;
}

function chapterIdentity(value: string): string | undefined {
  const numbered = value.match(/\b\d+(?:\.\d+)+\b/);
  if (numbered) return numbered[0];
  const chapter = value.match(/第([一二三四五六七八九十百零〇两\d]+)章/);
  if (!chapter) return undefined;
  const digits: { [digit: string]: number } = {
    一: 1,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    两: 2,
    零: 0,
    〇: 0,
  };
  if (/^\d+$/.test(chapter[1])) return String(Number(chapter[1]));
  let valueNumber = 0;
  let digit = 0;
  for (const char of chapter[1]) {
    if (char === '十' || char === '百') {
      valueNumber += (digit || 1) * (char === '十' ? 10 : 100);
      digit = 0;
    } else digit = digits[char] ?? 0;
  }
  return String(valueNumber + digit);
}

function headingMatch(query: string, heading: string): number {
  const queryDate = dateIdentity(query);
  if (queryDate) {
    const headingDate = dateIdentity(heading);
    return headingDate &&
      queryDate.month === headingDate.month &&
      queryDate.day === headingDate.day &&
      (queryDate.year == null || queryDate.year === headingDate.year)
      ? 100
      : 0;
  }
  const queryChapter = chapterIdentity(query);
  if (queryChapter) return queryChapter === chapterIdentity(heading) ? 100 : 0;
  const normalizedHeading = compact(heading);
  return normalizedHeading.length >= 3 && compact(query).includes(normalizedHeading)
    ? 20 + normalizedHeading.length
    : 0;
}

/** Original headings identify a broad request; ranked body hits supply semantic recall. */
export function findRequestedSubtree(
  manifest: KnowledgeManifest,
  query: string,
): { section: KnowledgeSection; sectionIds: Set<string> } | undefined {
  if (
    !/总结|综述|概述|整体|进展|完成了什么|主要|有哪些|什么要求|如何|overview|summari[sz]e|requirements/i.test(
      query,
    ) ||
    /区别|对比|比较|difference|compare/i.test(query)
  )
    return undefined;
  const sections = manifest.sections?.every((section) => section.ancestorSectionIds != null)
    ? manifest.sections
    : buildKnowledgeSections(manifest.blocks);
  const parents = new Set(sections.flatMap((section) => section.parentSectionId ?? []));
  let target: KnowledgeSection | undefined;
  let targetScore = 0;
  for (const section of sections) {
    if (!parents.has(section.id)) continue;
    const score = headingMatch(query, section.headingPath.at(-1) ?? '');
    if (!score || score < targetScore) continue;
    if (score === targetScore && target && section.headingPath.length <= target.headingPath.length)
      continue;
    target = section;
    targetScore = score;
  }
  if (!target) return undefined;
  const requestedTarget = target;
  const normalizedQuery = compact(query);
  const namedChild = sections.find((section) => {
    const heading = compact(section.headingPath.at(-1) ?? '');
    return (
      section.ancestorSectionIds?.includes(requestedTarget.id) &&
      heading.length >= 3 &&
      normalizedQuery.includes(heading)
    );
  });
  if (namedChild && !parents.has(namedChild.id)) return undefined;
  const selected = namedChild ?? requestedTarget;
  return {
    section: selected,
    sectionIds: new Set(
      sections
        .filter(
          (section) =>
            section.id === selected.id || section.ancestorSectionIds?.includes(selected.id),
        )
        .map((section) => section.id),
    ),
  };
}
