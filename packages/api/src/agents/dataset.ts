import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { createDatasetModel, isConversationDeleted } from '@lorehelm/data-schemas';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Dataset } from '@lorehelm/data-schemas';
import type { ResultTable, ResultTablePage, ResultCell } from '@lorehelm/data-provider';
import { parseResultJson, resultRecords } from './normalization';
import { hourlyTextRecords } from './timeseries';
import { relaxedDelivery } from './experience';

type DatasetIdentity = Pick<Dataset, 'tenantId' | 'user' | 'conversationId' | 'messageId'>;
type StoredIdentity = DatasetIdentity & Pick<Dataset, 'expiredAt'>;
type TableState = { identity?: StoredIdentity; tables: ResultTable[] };
const states = new WeakMap<object, TableState>();
function state(scope: object): TableState {
  let value = states.get(scope);
  if (!value) {
    value = { tables: [] };
    states.set(scope, value);
  }
  return value;
}
export function setDatasetIdentity(scope: object, identity: StoredIdentity): void {
  state(scope).identity = identity;
}
export function resultTables(scope: object): ResultTable[] {
  return state(scope).tables;
}

/** Only precision-checked JSON records become tables; model prose is never treated as source rows. */
export function extractResultTable(
  result: CallToolResult,
): Pick<Dataset, 'columns' | 'rows'> | undefined {
  if (result.isError) return;
  const content =
    relaxedDelivery() && result.structuredContent
      ? [
          ...result.content,
          { type: 'text' as const, text: JSON.stringify(result.structuredContent) },
        ]
      : result.content;
  for (const part of content) {
    if (part.type !== 'text') continue;
    const parsed = parseResultJson(part.text);
    const evidence =
      parsed && !Array.isArray(parsed) && typeof parsed.evidence === 'string'
        ? parseResultJson(parsed.evidence)
        : parsed;
    const records =
      (evidence && resultRecords(evidence)?.rows) ||
      hourlyTextRecords(
        parsed && !Array.isArray(parsed) && typeof parsed.evidence === 'string'
          ? parsed.evidence
          : part.text,
      );
    if (!records?.length) continue;
    const columns = [...new Set(records.flatMap((row) => Object.keys(row)))];
    const rows = records.map((row) =>
      columns.map((key): ResultCell => {
        const cell = row[key];
        if (cell == null) return null;
        if (typeof cell === 'object') return JSON.stringify(cell);
        return cell;
      }),
    );
    return { columns, rows };
  }
}

export async function saveResultTable(
  scope: object,
  result: CallToolResult,
  title?: string,
): Promise<void> {
  const current = state(scope);
  if (!current.identity) return;
  const table = extractResultTable(result);
  if (!table || table.rows.length < 100) return;
  const descriptor: ResultTable = {
    id: randomUUID(),
    title: title || '查询明细',
    rowCount: table.rows.length,
  };
  await createDatasetModel(mongoose).create({ ...current.identity, ...descriptor, ...table });
  current.tables.push(descriptor);
}

export async function getResultTablePage(
  input: DatasetIdentity & {
    id: string;
    offset?: string;
    pageSize?: string;
  },
): Promise<ResultTablePage | null> {
  const size = Number(input.pageSize ?? 25);
  const offset = Number(input.offset ?? 0);
  if (![25, 50, 100].includes(size) || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error('INVALID_TABLE_PAGE');
  const { id, tenantId, user, conversationId, messageId } = input;
  if (await isConversationDeleted(mongoose, user, conversationId, tenantId)) return null;
  const table = await createDatasetModel(mongoose)
    .findOne(
      {
        id,
        tenantId,
        user,
        conversationId,
        messageId,
        $or: [{ expiredAt: null }, { expiredAt: { $gt: new Date() } }],
      },
      { _id: 0, id: 1, title: 1, rowCount: 1, columns: 1, rows: { $slice: [offset, size] } },
    )
    .lean();
  if (!table) return null;
  return {
    id: table.id,
    title: table.title,
    rowCount: table.rowCount,
    columns: table.columns,
    rows: table.rows,
    offset,
    pageSize: size,
  };
}

export function datasetInstruction(scope: object): string | undefined {
  const tables = resultTables(scope);
  if (!tables.length) return;
  return `LOREHELM_SOURCE_TABLES_V1: ${JSON.stringify(tables)}\nThe UI will display complete source tables with pagination. Do not rewrite these rows in Markdown or invent table values. Analyze the complete supplied tool evidence. Briefly refer to the query details table; preserve other unrelated report sections. A saved table does not prove that upstream returned every requested record.`;
}
