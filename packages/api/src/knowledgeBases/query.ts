export type KnowledgeRetrievalTurn = {
  text?: string | null;
  isCreatedByUser?: boolean;
};

export type KnowledgeRetrievalQuery = {
  originalQuery: string;
  retrievalQuery: string;
  mode: 'DIRECT' | 'CONTEXTUAL_FOLLOW_UP';
  contextualUserTurnCount: number;
};

export type ExplicitKnowledgeEntity = {
  /** Stable standard/document code without an edition suffix, for example GB3095. */
  key: string;
  /** Compact display label derived from the user's query. */
  label: string;
};

export type ExplicitKnowledgeEntityCoverage = ExplicitKnowledgeEntity & {
  status: 'PRESENT' | 'MISSING';
};

const MAX_CONTEXTUAL_USER_TURNS = 2;
const MAX_CONTEXTUAL_TURN_CHARACTERS = 500;
const STANDALONE_QUESTION =
  /是什么(?:呢)?|指什么|如何|怎么(?:做|使用|配置|实现)|有没有|是否|能否|请(?:介绍|解释|说明|列出|总结|比较)/i;
const FOLLOW_UP_ENDING = /(?:呢|之后|以后|然后)(?:[？?！!。.]*)$/i;
const FOLLOW_UP_EXPRESSION =
  /^(?:那|这个|那个|这些|那些|然后|之后|以后|还有|同样|类似|前者|后者|为什么)(?:呢|又如何|怎么样|怎么回事|还有其他的吗)?[？?！!。.]*$/i;
const OTHER_FOLLOW_UP = /^(?:还有其他的吗|那又如何|这个怎么样|那个怎么样)[？?！!。.]*$/i;
const TABLE_FACT_QUERY =
  /多少|几(?:个|项|种)?|数值|限值|阈值|参数|比例|比率|百分比|日期|期限|平均|分别|对比|比较|是多少|how many|value|limit|threshold|rate|ratio|percent|date/i;
const TECHNICAL_ENTITY = /[a-z]{1,10}[\d.]+/gi;

function normalizeQuery(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function compactKnowledgeIdentity(value: string): string {
  return value
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Extracts explicitly named standard/document codes without a model call. The
 * numeric portion must contain at least three digits so pollutant names such as
 * PM2.5 are not mistaken for document identities.
 */
export function extractExplicitKnowledgeEntities(query: string): ExplicitKnowledgeEntity[] {
  const entities = new Map<string, ExplicitKnowledgeEntity>();
  const pattern =
    /(?:^|[^A-Za-z0-9])([A-Za-z]{1,8})[\s_-]*([0-9]{3,8})(?:[\s_\u2013\u2014-]+([0-9]{4}))?/g;
  for (const match of query.normalize('NFKC').matchAll(pattern)) {
    const key = `${match[1].toUpperCase()}${match[2]}`;
    entities.set(key, {
      key,
      label: match[3] ? `${key}-${match[3]}` : key,
    });
  }
  return [...entities.values()];
}

/** Matches an explicit code against an authorized document title or filename. */
export function explicitKnowledgeEntityMatchesText(
  entity: ExplicitKnowledgeEntity,
  value: string,
): boolean {
  return compactKnowledgeIdentity(value).includes(entity.key);
}

/** Builds prompt-safe coverage metadata from the evidence that survived final budgeting. */
export function resolveExplicitKnowledgeEntityCoverage(
  query: string,
  sourceLabels: readonly string[],
): ExplicitKnowledgeEntityCoverage[] {
  return extractExplicitKnowledgeEntities(query).map((entity) => ({
    ...entity,
    status: sourceLabels.some((label) => explicitKnowledgeEntityMatchesText(entity, label))
      ? 'PRESENT'
      : 'MISSING',
  }));
}

function hasIndependentLatinTopic(query: string, priorQueries: readonly string[]): boolean {
  const terms = (query.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) ?? []).filter(
    (term) => !/\d/.test(term),
  );
  if (terms.length < 2) return false;
  const prior = priorQueries.join(' ').toLowerCase();
  return terms.every((term) => !prior.includes(term.toLowerCase()));
}

function knowledgeTerms(value: string): Set<string> {
  const normalized = value
    .normalize('NFKC')
    .replace(/[₀₁₂₃₄₅₆₇₈₉]/g, (digit) => String('₀₁₂₃₄₅₆₇₈₉'.indexOf(digit)))
    .toLowerCase();
  const terms = new Set(normalized.match(/[a-z]{1,10}(?:[\d.]+)?|\d{2,}(?:\.\d+)?/g) ?? []);
  for (const sequence of normalized.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
    for (let index = 0; index < sequence.length - 1; index++) {
      terms.add(sequence.slice(index, index + 2));
    }
  }
  return terms;
}

export function deterministicKnowledgeOverlapScore(seed: string, candidate: string): number {
  const seedTerms = knowledgeTerms(seed);
  const termScore = [...knowledgeTerms(candidate)].reduce((score, term) => {
    if (!seedTerms.has(term)) return score;
    return score + (/[a-z\d]/i.test(term) ? 3 : 1);
  }, 0);
  const compactSeed = seed.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const compactCandidate = candidate.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const domainPhraseScore = ['1小时平均', '一小时平均', '年平均', '日平均'].reduce(
    (score, phrase) =>
      score + (compactSeed.includes(phrase) && compactCandidate.includes(phrase) ? 6 : 0),
    0,
  );
  return termScore + domainPhraseScore;
}

/**
 * Scores a table's own searchable representation for a fact-oriented query.
 * Exact alphanumeric entities (for example a product code or measurement
 * identifier) are intentionally stronger than generic prose overlap. When the
 * query contains such an entity, a table that does not contain any of them is
 * not a direct match even if it shares generic words such as "average" or
 * "limit" through a nearby section.
 */
export function deterministicDirectTableRelevanceScore(
  query: string,
  tableSearchableText: string,
): number {
  if (!TABLE_FACT_QUERY.test(query)) return 0;
  const normalizedQuery = query.normalize('NFKC').toLowerCase();
  const normalizedTable = tableSearchableText.normalize('NFKC').toLowerCase();
  const entities = [...new Set(normalizedQuery.match(TECHNICAL_ENTITY) ?? [])];
  const matchedEntities = entities.filter((entity) => normalizedTable.includes(entity));
  if (entities.length > 0 && matchedEntities.length === 0) return 0;
  const overlap = deterministicKnowledgeOverlapScore(query, tableSearchableText);
  const entityBonus = matchedEntities.length * 12;
  const score = overlap + entityBonus;
  return score >= 12 ? score : 0;
}

function queryWithoutExplicitKnowledgeEntities(query: string): string {
  let normalized = query.normalize('NFKC');
  for (const entity of extractExplicitKnowledgeEntities(normalized)) {
    const match = /^([A-Z]+)(\d+)$/.exec(entity.key);
    if (!match) continue;
    const [letters, digits] = match.slice(1);
    normalized = normalized.replace(
      new RegExp(`${letters}[\\s_-]*${digits}(?:[\\s_\\u2013\\u2014-]+\\d{4})?`, 'gi'),
      ' ',
    );
  }
  return normalized;
}

/**
 * Distinguishes evidence that directly addresses an explicitly named entity
 * from routing-only material that merely contains its document code/title.
 */
export function isDirectExplicitKnowledgeEvidence(input: {
  query: string;
  text: string;
  mode?: 'CHUNK' | 'SECTION' | 'TABLE' | 'FULL_DOCUMENT';
  directTableRelevanceScore?: number;
}): boolean {
  if (input.mode === 'FULL_DOCUMENT') return false;
  if (input.mode === 'TABLE') {
    return (
      (input.directTableRelevanceScore ??
        deterministicDirectTableRelevanceScore(input.query, input.text)) > 0
    );
  }
  return (
    deterministicKnowledgeOverlapScore(
      queryWithoutExplicitKnowledgeEntities(input.query),
      input.text,
    ) >= 8
  );
}

/** Conservative lexical relation check; never invokes an embedding or language model. */
export function hasDeterministicKnowledgeOverlap(seed: string, candidate: string): boolean {
  return deterministicKnowledgeOverlapScore(seed, candidate) >= 2;
}

export function isContextualKnowledgeFollowUp(
  query: string,
  priorUserQueries: readonly string[],
): boolean {
  const normalized = normalizeQuery(query);
  if (!normalized || priorUserQueries.length === 0) return false;
  if (STANDALONE_QUESTION.test(normalized)) return false;
  if (hasIndependentLatinTopic(normalized, priorUserQueries)) return false;
  const length = Array.from(normalized).length;
  if (OTHER_FOLLOW_UP.test(normalized)) return true;
  if (FOLLOW_UP_EXPRESSION.test(normalized) && length <= 24) return true;
  return FOLLOW_UP_ENDING.test(normalized) && length <= 32;
}

/** Builds a retrieval-only query; the original user message remains unchanged. */
export function buildKnowledgeRetrievalQuery(input: {
  originalQuery: string;
  recentTurns?: readonly KnowledgeRetrievalTurn[];
}): KnowledgeRetrievalQuery {
  const originalQuery = normalizeQuery(input.originalQuery);
  const recentUserQueries: string[] = [];
  const turns = input.recentTurns ?? [];
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn?.isCreatedByUser !== true || typeof turn.text !== 'string') continue;
    const normalized = normalizeQuery(turn.text);
    if (!normalized) continue;
    recentUserQueries.unshift(
      Array.from(normalized).slice(0, MAX_CONTEXTUAL_TURN_CHARACTERS).join(''),
    );
    if (recentUserQueries.length === MAX_CONTEXTUAL_USER_TURNS) break;
  }
  if (!isContextualKnowledgeFollowUp(originalQuery, recentUserQueries)) {
    return {
      originalQuery,
      retrievalQuery: originalQuery,
      mode: 'DIRECT',
      contextualUserTurnCount: 0,
    };
  }
  return {
    originalQuery,
    retrievalQuery: [...recentUserQueries, originalQuery].join('\n'),
    mode: 'CONTEXTUAL_FOLLOW_UP',
    contextualUserTurnCount: recentUserQueries.length,
  };
}
