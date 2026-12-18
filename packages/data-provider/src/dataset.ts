import { z } from 'zod';

export const resultTableSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  rowCount: z.number().int().nonnegative(),
});
export type ResultTable = z.infer<typeof resultTableSchema>;
export type ResultCell = string | number | boolean | null;
export type ResultTablePage = ResultTable & {
  columns: string[];
  rows: ResultCell[][];
  offset: number;
  pageSize: number;
};
export function readResultTables(value: unknown): ResultTable[] {
  const parsed = z.array(resultTableSchema).safeParse(value);
  return parsed.success ? parsed.data : [];
}
