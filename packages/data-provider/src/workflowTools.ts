import { z } from 'zod';

export const workflowToolReferenceSchema = z
  .object({
    source: z.enum(['mcp', 'builtin', 'skill']),
    resourceId: z.string().min(1).max(200),
    operation: z.string().min(1).max(200),
    version: z.string().max(200).optional(),
    digest: z.string().max(200).optional(),
    contractFingerprint: z.string().max(200).optional(),
    imageId: z.string().max(200).optional(),
  })
  .strict();

export type WorkflowToolReference = z.infer<typeof workflowToolReferenceSchema>;

export const BUILTIN_REPORT_TOOLS: readonly WorkflowToolReference[] = [
  { source: 'builtin', resourceId: 'documents', operation: 'word.generate' },
  { source: 'builtin', resourceId: 'documents', operation: 'pdf.convert' },
  { source: 'builtin', resourceId: 'documents', operation: 'word.report' },
  { source: 'builtin', resourceId: 'documents', operation: 'word.visual' },
  { source: 'builtin', resourceId: 'spreadsheets', operation: 'xlsx.generate' },
];

export function isBuiltinReportTool(ref: WorkflowToolReference): boolean {
  return BUILTIN_REPORT_TOOLS.some(
    (tool) =>
      ref.source === tool.source &&
      ref.resourceId === tool.resourceId &&
      ref.operation === tool.operation,
  );
}

export function isBuiltinComputationTool(ref: WorkflowToolReference): boolean {
  return (
    ref.source === 'builtin' &&
    ref.resourceId === 'python' &&
    ['data.aggregate', 'data.radar'].includes(ref.operation ?? '')
  );
}

export type WorkflowToolDescriptor = {
  ref: WorkflowToolReference;
  resourceName: string;
  name: string;
  description: string;
  inputSchema: import('./workflows').WorkflowObject;
  output: { kind: 'schema' | 'mcp' | 'unknown'; schema?: import('./workflows').WorkflowObject };
  adapter: string;
  dependency: { status: 'READY' | 'UNAVAILABLE'; reason?: string };
  network: 'local' | 'remote';
  effect: 'read' | 'artifact' | 'write';
};
