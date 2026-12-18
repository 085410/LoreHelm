import type { KnowledgeChunk, KnowledgeManifest, KnowledgeSourceType } from './manifest';
import type { TableSelectionDiagnostics } from './table';
import { serializeKnowledgeTable } from './manifest';
import { resolveTableEvidence, tableSelectionContext } from './table';
import { findRequestedSubtree } from './hierarchy';
import {
  deterministicDirectTableRelevanceScore,
  deterministicKnowledgeOverlapScore,
  explicitKnowledgeEntityMatchesText,
  extractExplicitKnowledgeEntities,
  hasDeterministicKnowledgeOverlap,
  isDirectExplicitKnowledgeEvidence,
} from './query';

export type KnowledgeEvidence = {
  chunkId: string;
  documentId: string;
  retrievalRevision: string;
  sectionId: string;
  text: string;
  sourceType: KnowledgeSourceType;
  sectionPath: string[];
  page?: number;
  pageStart?: number;
  pageEnd?: number;
  tableId?: string;
  tableCaption?: string;
  mode: 'CHUNK' | 'SECTION' | 'TABLE' | 'FULL_DOCUMENT';
  methods: Array<'KEYWORD' | 'SEMANTIC'>;
  score: number;
  directTableRelevanceScore?: number;
  sameSectionRuleCount?: number;
  crossPageRuleCount?: number;
  adjacentRuleCount?: number;
  /** Added only to cover an explicitly named document missing from final evidence. */
  entityCoverage?: boolean;
  explicitEntityKey?: string;
  tableSelection?: TableSelectionDiagnostics;
};

const TABLE_RULE_BLOCK_WINDOW = 16;
const TABLE_RULE_LIMIT = 3;

export function fuseKnowledgeRanks(
  keyword: string[],
  semantic: string[],
): Array<{ id: string; score: number; methods: KnowledgeEvidence['methods'] }> {
  const scores = new Map<
    string,
    { id: string; score: number; methods: KnowledgeEvidence['methods'] }
  >();
  for (const [method, ids] of [
    ['KEYWORD', keyword],
    ['SEMANTIC', semantic],
  ] as const) {
    const unique = [...new Set(ids)];
    unique.forEach((id, index) => {
      const record = scores.get(id) ?? { id, score: 0, methods: [] };
      record.score += 1 / (60 + index + 1);
      record.methods.push(method);
      scores.set(id, record);
    });
  }
  return [...scores.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

export function remainingKnowledgeBudget(input: {
  modelContext: number;
  system: number;
  history: number;
  query: number;
  attachments: number;
  tools: number;
  toolReserve: number;
  outputReserve: number;
  safetyMargin: number;
  knowledgeLimit?: number;
}): number {
  const limit = input.knowledgeLimit;
  return limit != null && Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : Infinity;
}

function nearbySectionText(manifest: KnowledgeManifest, hit: KnowledgeChunk): string {
  const sectionChunks = manifest.chunks
    .filter((chunk) => chunk.sectionId === hit.sectionId && (chunk.sourceType ?? 'TEXT') === 'TEXT')
    .sort((a, b) => a.chunkIndex - b.chunkIndex);
  const index = sectionChunks.findIndex((chunk) => chunk.id === hit.id);
  if (index < 0) return hit.rawText;
  return sectionChunks
    .slice(Math.max(0, index - 1), index + 2)
    .map((chunk) => chunk.rawText)
    .join('\n\n');
}

function tableWithRuleContext(
  manifest: KnowledgeManifest,
  tableId: string,
  query: string,
): {
  expanded: string;
  table: string;
  sameSectionRuleCount: number;
  crossPageRuleCount: number;
  adjacentRuleCount: number;
  rules: KnowledgeManifest['blocks'];
} | null {
  const orderedBlocks = manifest.blocks
    .map((block, index) => ({ block, index }))
    .sort(
      (left, right) =>
        (left.block.order ?? left.index) - (right.block.order ?? right.index) ||
        left.index - right.index,
    )
    .map(({ block }) => block);
  const tableIndex = orderedBlocks.findIndex(
    (block) => block.kind === 'table' && (block.tableId ?? block.id) === tableId,
  );
  if (tableIndex < 0) return null;
  const table = orderedBlocks[tableIndex];
  const ruleBlock = (block: KnowledgeManifest['blocks'][number]) =>
    block.kind === 'paragraph' || block.kind === 'list';
  const sections = manifest.sections ?? [];
  const tableSection = sections.find((section) => section.id === table.sectionId);
  const siblings = tableSection
    ? sections
        .filter(
          (section) =>
            section.id !== tableSection.id &&
            section.parentSectionId === tableSection.parentSectionId &&
            (section.startOrder ?? Number.POSITIVE_INFINITY) <
              (tableSection.startOrder ?? Number.POSITIVE_INFINITY),
        )
        .sort(
          (left, right) =>
            (left.startOrder ?? Number.NEGATIVE_INFINITY) -
            (right.startOrder ?? Number.NEGATIVE_INFINITY),
        )
    : [];
  const previousSibling = siblings.at(-1);

  const blockOrder = (block: KnowledgeManifest['blocks'][number]) =>
    block.order ?? orderedBlocks.indexOf(block);
  const relevantAdjacentRule = (block: KnowledgeManifest['blocks'][number]) =>
    hasDeterministicKnowledgeOverlap(query, block.text);
  const headings = orderedBlocks
    .slice(0, tableIndex)
    .filter((block) => block.kind === 'heading' && table.sectionPath.includes(block.text))
    .slice(-2);
  // Docling commonly keeps numbered clauses such as 4.2.3/4.2.4 as LIST or
  // PARAGRAPH blocks under one 4.2 section. Scan a bounded canonical-order
  // window (not a page window), then retain only the strongest query-related
  // rules. This allows page 5 rules to frame a page 6 table without copying the
  // whole section.
  const sameSectionRules = orderedBlocks
    .slice(Math.max(0, tableIndex - TABLE_RULE_BLOCK_WINDOW), tableIndex)
    .filter((block) => block.sectionId === table.sectionId && ruleBlock(block))
    .map((block) => ({ block, score: deterministicKnowledgeOverlapScore(query, block.text) }))
    .filter(({ score }) => score >= 2)
    .sort(
      (left, right) => right.score - left.score || blockOrder(right.block) - blockOrder(left.block),
    )
    .slice(0, TABLE_RULE_LIMIT)
    .map(({ block }) => block)
    .sort((left, right) => blockOrder(left) - blockOrder(right));
  const adjacentRuleLimit = Math.max(0, 2 - sameSectionRules.length);
  const adjacentRules =
    previousSibling && adjacentRuleLimit > 0
      ? orderedBlocks
          .filter((block) => block.sectionId === previousSibling.id && ruleBlock(block))
          .filter(relevantAdjacentRule)
          .slice(-adjacentRuleLimit)
      : [];
  const following = orderedBlocks
    .slice(tableIndex + 1, tableIndex + TABLE_RULE_BLOCK_WINDOW + 1)
    .filter(
      (block) =>
        block.sectionId === table.sectionId &&
        ruleBlock(block) &&
        block.text.trim() !== table.caption?.trim() &&
        deterministicKnowledgeOverlapScore(query, block.text) >= 2,
    )
    .sort(
      (left, right) =>
        deterministicKnowledgeOverlapScore(query, right.text) -
        deterministicKnowledgeOverlapScore(query, left.text),
    )
    .slice(0, Math.max(0, TABLE_RULE_LIMIT - sameSectionRules.length));
  const selectedRules = [...adjacentRules, ...sameSectionRules, ...following].sort(
    (left, right) => blockOrder(left) - blockOrder(right),
  );
  const tablePageStart = table.pageStart ?? table.page;
  const tablePageEnd = table.pageEnd ?? table.page;
  const crossPageRuleCount = selectedRules.filter((block) => {
    const rulePageStart = block.pageStart ?? block.page;
    const rulePageEnd = block.pageEnd ?? block.page;
    return (
      tablePageStart != null &&
      tablePageEnd != null &&
      rulePageStart != null &&
      rulePageEnd != null &&
      (rulePageEnd < tablePageStart || rulePageStart > tablePageEnd)
    );
  }).length;
  const serializedTable = serializeKnowledgeTable(table);
  return {
    table: serializedTable,
    expanded: [...headings, ...selectedRules, table].map(serializeKnowledgeTable).join('\n\n'),
    sameSectionRuleCount: sameSectionRules.length + following.length,
    crossPageRuleCount,
    adjacentRuleCount: adjacentRules.length,
    rules: selectedRules,
  };
}

/** Count framing as well as text; selections are whole semantic units when budget permits. */
export function selectKnowledgeEvidence(input: {
  manifests: KnowledgeManifest[];
  ranks: ReturnType<typeof fuseKnowledgeRanks>;
  query: string;
  relevanceQuery?: string;
  tokenBudget: number;
  countTokens: (text: string) => number;
  topK?: number;
  navigationDocumentIds?: string[];
}): {
  evidence: KnowledgeEvidence[];
  tokens: number;
  diagnostics: {
    tableCandidateCount: number;
    directTableCandidateCount: number;
    protectedDirectTableChunkId?: string;
    protectedDirectTableOriginalRank?: number;
    protectedDirectTableSelected: boolean;
  };
} {
  const byChunk = new Map<string, { manifest: KnowledgeManifest; chunk: KnowledgeChunk }>();
  for (const manifest of input.manifests) {
    for (const chunk of manifest.chunks) byChunk.set(chunk.id, { manifest, chunk });
  }
  const resolvedTables = new Map(
    input.ranks.flatMap(({ id }) => {
      const hit = byChunk.get(id);
      const block = hit?.manifest.blocks.find(
        (candidate) =>
          candidate.kind === 'table' &&
          (candidate.tableId ?? candidate.id) === (hit.chunk.tableId ?? hit.chunk.blockIds[0]),
      );
      const resolved =
        block &&
        hit &&
        resolveTableEvidence(
          block,
          input.relevanceQuery ?? input.query,
          tableSelectionContext(hit.manifest, block),
        );
      return resolved ? [[id, resolved] as const] : [];
    }),
  );
  const evidence: KnowledgeEvidence[] = [];
  const evidenceCosts = new Map<KnowledgeEvidence, number>();
  const used = new Set<string>();
  const explicitEntities = extractExplicitKnowledgeEntities(input.query);
  const navigationRanks: typeof input.ranks = [];
  const subtrees = new Map(
    input.manifests.flatMap((manifest) => {
      const subtree = findRequestedSubtree(manifest, input.query);
      return subtree ? [[manifest, subtree] as const] : [];
    }),
  );
  let tokens = 0;
  const addEvidence = (item: KnowledgeEvidence, cost: number) => {
    evidence.push(item);
    evidenceCosts.set(item, cost);
    tokens += cost;
  };
  const overview = /总结|综述|整体|全文|审阅|overview|summari[sz]e|review the (whole|entire)/i.test(
    input.query,
  );
  if (overview)
    for (const manifest of input.manifests) {
      if (
        subtrees.has(manifest) ||
        !input.navigationDocumentIds?.includes(manifest.documentId) ||
        !input.query.includes(manifest.title)
      )
        continue;
      const cost = input.countTokens(`${manifest.title}\n${manifest.text}`) + 128;
      if (!Number.isFinite(cost) || cost < 0 || tokens + cost > input.tokenBudget) continue;
      addEvidence(
        {
          chunkId: manifest.chunks[0].id,
          documentId: manifest.documentId,
          retrievalRevision: manifest.retrievalRevision,
          sectionId: manifest.chunks[0].sectionId,
          text: manifest.text,
          sourceType: 'TEXT',
          sectionPath: [],
          mode: 'FULL_DOCUMENT',
          methods: [],
          score: 0,
        },
        cost,
      );
      used.add(manifest.documentId + ':' + manifest.retrievalRevision);
      if (evidence.length >= (input.topK ?? 6)) break;
    }
  if (evidence.length < (input.topK ?? 6))
    for (const [manifest, subtree] of subtrees) {
      const docKey = manifest.documentId + ':' + manifest.retrievalRevision;
      if (used.has(docKey)) continue;
      const blocks = manifest.blocks.filter((block) => subtree.sectionIds.has(block.sectionId));
      const chunk = manifest.chunks.find((candidate) =>
        subtree.sectionIds.has(candidate.sectionId),
      );
      if (!chunk) continue;
      if (
        manifest.chunks.some(
          (candidate) =>
            subtree.sectionIds.has(candidate.sectionId) && resolvedTables.has(candidate.id),
        )
      )
        continue;
      const rank = input.ranks.find((candidate) => {
        const hit = byChunk.get(candidate.id);
        return hit?.manifest === manifest && subtree.sectionIds.has(hit.chunk.sectionId);
      });
      const framing = `${manifest.title}\n${subtree.section.headingPath.join(' / ')}\n`;
      const fullText = blocks.map(serializeKnowledgeTable).join('\n\n');
      const fullCost = input.countTokens(framing + fullText) + 64;
      if (!Number.isFinite(fullCost) || fullCost < 0) continue;
      if (tokens + fullCost > input.tokenBudget) {
        const navigatedSections = new Set<string>();
        for (const candidate of manifest.chunks) {
          if (
            !subtree.sectionIds.has(candidate.sectionId) ||
            navigatedSections.has(candidate.sectionId)
          )
            continue;
          navigatedSections.add(candidate.sectionId);
          navigationRanks.push({ id: candidate.id, score: 0, methods: [] });
        }
        continue;
      }
      addEvidence(
        {
          chunkId: chunk.id,
          documentId: manifest.documentId,
          retrievalRevision: manifest.retrievalRevision,
          sectionId: chunk.sectionId,
          text: fullText,
          sourceType: 'TEXT',
          sectionPath: subtree.section.headingPath,
          ...(subtree.section.pageStart != null && {
            page: subtree.section.pageStart,
            pageStart: subtree.section.pageStart,
          }),
          ...(subtree.section.pageEnd != null && { pageEnd: subtree.section.pageEnd }),
          mode: 'SECTION',
          methods: rank?.methods ?? [],
          score: rank?.score ?? 0,
        },
        fullCost,
      );
      for (const id of subtree.sectionIds) used.add(docKey + ':' + id);
      if (evidence.length >= (input.topK ?? 6)) break;
    }
  const ranks = [...navigationRanks, ...input.ranks];
  const rankedDocumentIds = new Set(
    ranks.flatMap((rank) => {
      const hit = byChunk.get(rank.id);
      return hit ? [hit.manifest.documentId] : [];
    }),
  );
  for (const documentId of input.navigationDocumentIds ?? []) {
    if (rankedDocumentIds.has(documentId)) continue;
    const manifest = input.manifests.find((candidate) => candidate.documentId === documentId);
    const firstOriginalChunk = manifest?.chunks.find(
      (chunk) => (chunk.sourceType ?? 'TEXT') === 'TEXT',
    );
    if (firstOriginalChunk)
      ranks.push({ id: firstOriginalChunk.id, score: 0, methods: ['KEYWORD'] });
  }
  if (/有哪些|表中|上传要求|字段|频次|table|frequency/i.test(input.query))
    ranks.sort(
      (left, right) =>
        Number(byChunk.get(right.id)?.chunk.sourceType === 'TABLE') -
        Number(byChunk.get(left.id)?.chunk.sourceType === 'TABLE'),
    );
  const tableCandidates = ranks.flatMap((rank, orderedRank) => {
    const hit = byChunk.get(rank.id);
    if (!hit || (hit.chunk.sourceType ?? 'TEXT') !== 'TABLE') return [];
    const searchableText = [hit.chunk.tableCaption, hit.chunk.rawText].filter(Boolean).join('\n');
    const fusedRank = input.ranks.findIndex((candidate) => candidate.id === rank.id);
    return [
      {
        rank,
        originalRank: fusedRank >= 0 ? fusedRank : orderedRank,
        score:
          resolvedTables.get(rank.id)?.score ??
          deterministicDirectTableRelevanceScore(
            input.relevanceQuery ?? input.query,
            searchableText,
          ),
      },
    ];
  });
  const directTableCandidates = tableCandidates
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score || left.originalRank - right.originalRank);
  const protectedDirectTable = directTableCandidates[0];
  const ruleChunks = new Map<
    string,
    {
      blocks: KnowledgeManifest['blocks'];
      sameSection: Set<string>;
      crossPage: Set<string>;
      adjacent: Set<string>;
    }
  >();
  for (const { rank } of directTableCandidates) {
    if (!resolvedTables.has(rank.id)) continue;
    const { manifest, chunk } = byChunk.get(rank.id)!;
    const context = tableWithRuleContext(
      manifest,
      chunk.tableId ?? chunk.blockIds[0],
      input.relevanceQuery ?? input.query,
    );
    for (const rule of context?.rules ?? []) {
      if (rule.text.trim() === chunk.tableCaption?.trim()) continue;
      const source = manifest.chunks.find(
        (candidate) => candidate.sourceType !== 'TABLE' && candidate.blockIds.includes(rule.id),
      );
      if (!source) continue;
      const selection = ruleChunks.get(source.id) ?? {
        blocks: [],
        sameSection: new Set<string>(),
        crossPage: new Set<string>(),
        adjacent: new Set<string>(),
      };
      if (!selection.blocks.some(({ id }) => id === rule.id)) selection.blocks.push(rule);
      (rule.sectionId === chunk.sectionId ? selection.sameSection : selection.adjacent).add(
        rule.id,
      );
      const ruleStart = rule.pageStart ?? rule.page;
      const ruleEnd = rule.pageEnd ?? rule.page;
      const tableStart = chunk.pageStart ?? chunk.page;
      const tableEnd = chunk.pageEnd ?? chunk.page;
      if (
        ruleStart != null &&
        ruleEnd != null &&
        tableStart != null &&
        tableEnd != null &&
        (ruleEnd < tableStart || ruleStart > tableEnd)
      )
        selection.crossPage.add(rule.id);
      ruleChunks.set(source.id, selection);
      if (!ranks.some(({ id }) => id === source.id))
        ranks.push({ id: source.id, score: rank.score, methods: rank.methods });
    }
  }
  const directOrder = new Map(directTableCandidates.map(({ rank }, index) => [rank.id, index]));
  ranks.sort(
    (left, right) =>
      (directOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
        (directOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER) ||
      Number(ruleChunks.has(right.id)) - Number(ruleChunks.has(left.id)),
  );
  const directTableScores = new Map(
    directTableCandidates.map(({ rank, score }) => [rank.id, score]),
  );
  for (const rank of ranks) {
    const hit = byChunk.get(rank.id);
    if (!hit) continue;
    const { chunk, manifest } = hit;
    const subtree = subtrees.get(manifest);
    if (subtree && !subtree.sectionIds.has(chunk.sectionId)) continue;
    const docKey = manifest.documentId + ':' + manifest.retrievalRevision;
    const sectionKey = docKey + ':' + chunk.sectionId;
    const sourceType = chunk.sourceType ?? 'TEXT';
    const tableKey = chunk.tableId ? docKey + ':table:' + chunk.tableId : undefined;
    if (
      used.has(docKey) ||
      used.has(sectionKey) ||
      used.has(rank.id) ||
      (tableKey && used.has(tableKey))
    )
      continue;
    const sourceBlocks = manifest.blocks.filter((block) => block.sectionId === chunk.sectionId);
    const selections: Array<{
      text: string;
      mode: KnowledgeEvidence['mode'];
      key: string;
      sameSectionRuleCount?: number;
      crossPageRuleCount?: number;
      adjacentRuleCount?: number;
    }> = [];
    if (overview && !subtree && input.query.includes(manifest.title)) {
      selections.push({ text: manifest.text, mode: 'FULL_DOCUMENT', key: docKey });
    }
    if (sourceType === 'TABLE') {
      const resolved = resolvedTables.get(chunk.id);
      if (resolved)
        selections.push({ text: resolved.text, mode: 'TABLE', key: tableKey ?? chunk.id });
      const tableContext = tableWithRuleContext(
        manifest,
        chunk.tableId ?? chunk.blockIds[0],
        input.relevanceQuery ?? input.query,
      );
      if (tableContext) {
        selections.push({
          text: tableContext.expanded,
          mode: 'TABLE',
          key: (tableKey ?? docKey + ':table:' + chunk.blockIds[0]) + ':context',
          sameSectionRuleCount: tableContext.sameSectionRuleCount,
          crossPageRuleCount: tableContext.crossPageRuleCount,
          adjacentRuleCount: tableContext.adjacentRuleCount,
        });
        if (tableContext.expanded !== tableContext.table)
          selections.push({
            text: tableContext.table,
            mode: 'TABLE',
            key: tableKey ?? docKey + ':table:' + chunk.blockIds[0],
          });
      }
    } else if (ruleChunks.has(chunk.id)) {
      const rules = ruleChunks.get(chunk.id)!;
      selections.push({
        text: rules.blocks.map((block) => block.text).join('\n\n'),
        mode: 'CHUNK',
        key: chunk.id,
        sameSectionRuleCount: rules.sameSection.size,
        crossPageRuleCount: rules.crossPage.size,
        adjacentRuleCount: rules.adjacent.size,
      });
    } else if (chunk.sectionPath.length) {
      const textBlocks = sourceBlocks.filter((block) => block.kind !== 'table');
      selections.push({
        text: textBlocks.map((block) => block.text).join('\n\n'),
        mode: 'SECTION',
        key: sectionKey,
      });
      const nearby = nearbySectionText(manifest, chunk);
      if (nearby !== chunk.rawText)
        selections.push({ text: nearby, mode: 'CHUNK', key: sectionKey + ':near:' + chunk.id });
    } else {
      const nearby = nearbySectionText(manifest, chunk);
      if (nearby !== chunk.rawText)
        selections.push({ text: nearby, mode: 'CHUNK', key: sectionKey + ':near:' + chunk.id });
    }
    selections.push({ text: chunk.rawText, mode: 'CHUNK', key: chunk.id });
    for (const selection of selections) {
      const cost =
        input.countTokens(
          `${manifest.title}\n${chunk.sectionPath.join(' / ')}\n${chunk.tableCaption ?? ''}\n${selection.text}`,
        ) + 64;
      if (!Number.isFinite(cost) || cost < 0 || tokens + cost > input.tokenBudget) continue;
      if (selection.mode !== 'CHUNK') {
        const overlaps = evidence.filter(
          (previous) =>
            previous.documentId === manifest.documentId &&
            (selection.mode === 'FULL_DOCUMENT' ||
              (selection.mode === 'TABLE' && previous.tableId === chunk.tableId) ||
              (selection.mode === 'SECTION' &&
                previous.sourceType !== 'TABLE' &&
                previous.sectionPath.join('/') === chunk.sectionPath.join('/'))),
        );
        if (overlaps.length) continue;
      }
      const item: KnowledgeEvidence = {
        chunkId: chunk.id,
        documentId: manifest.documentId,
        retrievalRevision: manifest.retrievalRevision,
        sectionId: chunk.sectionId,
        text: selection.text,
        sourceType,
        sectionPath: selection.mode === 'FULL_DOCUMENT' ? [] : chunk.sectionPath,
        ...(selection.mode !== 'FULL_DOCUMENT' && {
          ...(chunk.page != null && { page: chunk.page }),
          ...(chunk.pageStart != null && { pageStart: chunk.pageStart }),
          ...(chunk.pageEnd != null && { pageEnd: chunk.pageEnd }),
          ...(chunk.tableId && { tableId: chunk.tableId }),
          ...(chunk.tableCaption && { tableCaption: chunk.tableCaption }),
        }),
        mode: selection.mode,
        ...(selection.text === resolvedTables.get(chunk.id)?.text && {
          tableSelection: resolvedTables.get(chunk.id)?.diagnostics,
        }),
        score: rank.score,
        methods: rank.methods,
        ...(directTableScores.has(chunk.id) && {
          directTableRelevanceScore: directTableScores.get(chunk.id),
        }),
        ...(selection.sameSectionRuleCount != null && {
          sameSectionRuleCount: selection.sameSectionRuleCount,
        }),
        ...(selection.crossPageRuleCount != null && {
          crossPageRuleCount: selection.crossPageRuleCount,
        }),
        ...(selection.adjacentRuleCount != null && {
          adjacentRuleCount: selection.adjacentRuleCount,
        }),
      };
      addEvidence(item, cost);
      used.add(selection.key);
      used.add(chunk.id);
      if (tableKey) used.add(tableKey);
      break;
    }
    if (evidence.length >= (input.topK ?? 6)) break;
  }
  if (explicitEntities.length > 1) {
    const topK = input.topK ?? 6;
    const matchedDocuments = new Map(
      explicitEntities.map((entity) => [
        entity.key,
        new Set(
          input.manifests
            .filter((manifest) => explicitKnowledgeEntityMatchesText(entity, manifest.title))
            .map((manifest) => manifest.documentId),
        ),
      ]),
    );
    const evidenceServesEntity = (item: KnowledgeEvidence, entityKey: string) =>
      matchedDocuments.get(entityKey)?.has(item.documentId) === true &&
      isDirectExplicitKnowledgeEvidence({
        query: input.relevanceQuery ?? input.query,
        text: item.text,
        mode: item.mode,
        directTableRelevanceScore: item.directTableRelevanceScore,
      });
    const canRemove = (index: number) => {
      if (index <= 0 || evidence[index].entityCoverage) return false;
      return explicitEntities.every((entity) => {
        if (!evidenceServesEntity(evidence[index], entity.key)) return true;
        return evidence.some(
          (candidate, candidateIndex) =>
            candidateIndex !== index && evidenceServesEntity(candidate, entity.key),
        );
      });
    };
    let coverageInsertIndex = Math.min(1, evidence.length);
    for (const entity of explicitEntities) {
      if (evidence.some((item) => evidenceServesEntity(item, entity.key))) continue;
      const documentIds = matchedDocuments.get(entity.key);
      if (!documentIds?.size) continue;
      const rankedCandidates = input.ranks
        .map((rank, rankIndex) => {
          const hit = byChunk.get(rank.id);
          let directRelevance = 0;
          if (hit && (hit.chunk.sourceType ?? 'TEXT') === 'TABLE') {
            directRelevance =
              resolvedTables.get(rank.id)?.score ??
              deterministicDirectTableRelevanceScore(
                input.relevanceQuery ?? input.query,
                [hit.chunk.tableCaption, hit.chunk.rawText].filter(Boolean).join('\n'),
              );
          } else if (hit) {
            directRelevance = deterministicKnowledgeOverlapScore(
              input.relevanceQuery ?? input.query,
              hit.chunk.rawText,
            );
          }
          return { rank, rankIndex, hit, directRelevance };
        })
        .filter(
          (
            candidate,
          ): candidate is {
            rank: (typeof input.ranks)[number];
            rankIndex: number;
            hit: { manifest: KnowledgeManifest; chunk: KnowledgeChunk };
            directRelevance: number;
          } =>
            Boolean(
              candidate.hit &&
                documentIds.has(candidate.hit.manifest.documentId) &&
                isDirectExplicitKnowledgeEvidence({
                  query: input.relevanceQuery ?? input.query,
                  text: candidate.hit.chunk.rawText,
                  mode: (candidate.hit.chunk.sourceType ?? 'TEXT') === 'TABLE' ? 'TABLE' : 'CHUNK',
                  directTableRelevanceScore:
                    (candidate.hit.chunk.sourceType ?? 'TEXT') === 'TABLE'
                      ? candidate.directRelevance
                      : undefined,
                }),
            ),
        )
        .sort(
          (left, right) =>
            Number((right.hit.chunk.sourceType ?? 'TEXT') === 'TABLE') -
              Number((left.hit.chunk.sourceType ?? 'TEXT') === 'TABLE') ||
            right.directRelevance - left.directRelevance ||
            left.rankIndex - right.rankIndex,
        );
      const candidate = rankedCandidates[0];
      if (!candidate) continue;
      const { manifest, chunk } = candidate.hit;
      const sourceType = chunk.sourceType ?? 'TEXT';
      const tableContext =
        sourceType === 'TABLE'
          ? tableWithRuleContext(
              manifest,
              chunk.tableId ?? chunk.blockIds[0],
              input.relevanceQuery ?? input.query,
            )
          : null;
      const item: KnowledgeEvidence = {
        chunkId: chunk.id,
        documentId: manifest.documentId,
        retrievalRevision: manifest.retrievalRevision,
        sectionId: chunk.sectionId,
        text: resolvedTables.get(chunk.id)?.text ?? tableContext?.expanded ?? chunk.rawText,
        sourceType,
        sectionPath: chunk.sectionPath,
        ...(chunk.page != null && { page: chunk.page }),
        ...(chunk.pageStart != null && { pageStart: chunk.pageStart }),
        ...(chunk.pageEnd != null && { pageEnd: chunk.pageEnd }),
        ...(chunk.tableId && { tableId: chunk.tableId }),
        ...(chunk.tableCaption && { tableCaption: chunk.tableCaption }),
        mode: sourceType === 'TABLE' ? 'TABLE' : 'CHUNK',
        ...(resolvedTables.has(chunk.id) && {
          tableSelection: resolvedTables.get(chunk.id)?.diagnostics,
        }),
        methods: candidate.rank.methods,
        score: candidate.rank.score,
        ...(directTableScores.has(chunk.id) && {
          directTableRelevanceScore: directTableScores.get(chunk.id),
        }),
        ...(tableContext && {
          sameSectionRuleCount: tableContext.sameSectionRuleCount,
          crossPageRuleCount: tableContext.crossPageRuleCount,
          adjacentRuleCount: tableContext.adjacentRuleCount,
        }),
        entityCoverage: true,
        explicitEntityKey: entity.key,
      };
      if (
        evidence.some(
          (current) =>
            current.documentId === item.documentId &&
            current.retrievalRevision === item.retrievalRevision &&
            current.chunkId === item.chunkId,
        )
      )
        continue;
      const cost =
        input.countTokens(
          `${manifest.title}\n${chunk.sectionPath.join(' / ')}\n${chunk.tableCaption ?? ''}\n${item.text}`,
        ) + 64;
      if (!Number.isFinite(cost) || cost < 0 || cost > input.tokenBudget) continue;
      while (evidence.length >= topK || tokens + cost > input.tokenBudget) {
        const removableIndex = evidence.findLastIndex((_current, index) => canRemove(index));
        if (removableIndex < 0) break;
        const [removed] = evidence.splice(removableIndex, 1);
        tokens -= evidenceCosts.get(removed) ?? 0;
        evidenceCosts.delete(removed);
        if (removableIndex < coverageInsertIndex) coverageInsertIndex--;
      }
      if (evidence.length >= topK || tokens + cost > input.tokenBudget) continue;
      evidence.splice(coverageInsertIndex, 0, item);
      coverageInsertIndex++;
      evidenceCosts.set(item, cost);
      tokens += cost;
    }
  }
  return {
    evidence,
    tokens,
    diagnostics: {
      tableCandidateCount: tableCandidates.length,
      directTableCandidateCount: directTableCandidates.length,
      ...(protectedDirectTable && {
        protectedDirectTableChunkId: protectedDirectTable.rank.id,
        protectedDirectTableOriginalRank: protectedDirectTable.originalRank,
      }),
      protectedDirectTableSelected: Boolean(
        protectedDirectTable &&
          evidence.some((item) => item.chunkId === protectedDirectTable.rank.id),
      ),
    },
  };
}
