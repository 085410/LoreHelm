import { z } from 'zod';

export const SANDBOX_PROFILE = 'python-doc-v1';
export const SANDBOX_PROTOCOL = 'lorehelm-skill-executor/v1';

export type SandboxFile = { path: string; bytes: string; sha256: string };
export type SandboxBinding = {
  tenantId: string;
  userId: string;
  requestId: string;
  conversationId: string;
  messageId: string;
  parentMessageId?: string;
  installationId: string;
  packageId: string;
  digest: string;
  version: string;
  profile: typeof SANDBOX_PROFILE;
  imageId: string;
};
export type SandboxStart = {
  jobId: string;
  binding: SandboxBinding;
  profile: typeof SANDBOX_PROFILE;
  packageFiles: SandboxFile[];
  inputs: SandboxFile[];
};
export type SandboxCall = {
  binding: SandboxBinding;
  toolCallId: string;
  code: string;
  inputs: SandboxFile[];
  outputs: string[];
};
export type SandboxHealth = {
  protocol: typeof SANDBOX_PROTOCOL;
  ready: boolean;
  reason: string;
  profile: typeof SANDBOX_PROFILE;
  imageId?: string;
  isolation: 'gvisor';
  boundary?: 'rootless' | 'userns-remap';
  dependencies: { [name: string]: string };
  checkedAt: string;
};

export function isTransientSandboxHealth(reason: string): boolean {
  return ['SANDBOX_UNAVAILABLE', 'SANDBOX_HEALTH_EXPIRED', 'SANDBOX_PROFILE_PROBE_FAILED'].includes(
    reason,
  );
}
export type SandboxResult = {
  jobId: string;
  toolCallId: string;
  exitCode: number;
  startedAt: string;
  finishedAt: string;
  stdout: string;
  stderr: string;
  truncated: boolean;
  profile: typeof SANDBOX_PROFILE;
  files: SandboxFile[];
  failures: string[];
};

export const sandboxFile: z.ZodType<SandboxFile, z.ZodTypeDef, unknown> = z.object({
  path: z.string().min(1).max(240),
  bytes: z.string().max(24 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const sandboxBinding: z.ZodType<SandboxBinding, z.ZodTypeDef, unknown> = z.object({
  tenantId: z.string().min(1).max(100),
  userId: z.string().min(1).max(100),
  requestId: z.string().min(1).max(100),
  conversationId: z.string().min(1).max(100),
  messageId: z.string().min(1).max(100),
  parentMessageId: z.string().max(100).optional(),
  installationId: z.string().min(1).max(100),
  packageId: z.string().min(1).max(100),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  version: z.string().min(1).max(100),
  profile: z.literal(SANDBOX_PROFILE),
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
export const sandboxStart: z.ZodType<SandboxStart, z.ZodTypeDef, unknown> = z.object({
  jobId: z.string().uuid(),
  binding: sandboxBinding,
  profile: z.literal(SANDBOX_PROFILE),
  packageFiles: z.array(sandboxFile).min(1).max(512),
  inputs: z.array(sandboxFile).max(100),
});
export const sandboxCall: z.ZodType<SandboxCall, z.ZodTypeDef, unknown> = z.object({
  binding: sandboxBinding,
  toolCallId: z.string().min(1).max(100),
  code: z
    .string()
    .min(1)
    .max(64 * 1024),
  inputs: z.array(sandboxFile).max(100),
  outputs: z
    .array(
      z
        .string()
        .min(1)
        .max(200)
        .regex(/\.(?:docx|pdf|xlsx|pptx)$/),
    )
    .max(8)
    .default([])
    .refine((paths) => new Set(paths).size === paths.length),
});
export const sandboxHealth: z.ZodType<SandboxHealth, z.ZodTypeDef, unknown> = z.object({
  protocol: z.literal(SANDBOX_PROTOCOL),
  ready: z.boolean(),
  reason: z.string().max(100),
  profile: z.literal(SANDBOX_PROFILE),
  imageId: z.string().max(100).optional(),
  isolation: z.literal('gvisor'),
  boundary: z.enum(['rootless', 'userns-remap']).optional(),
  dependencies: z.record(z.string()).default({}),
  checkedAt: z.string(),
});
export const sandboxResult: z.ZodType<SandboxResult, z.ZodTypeDef, unknown> = z.object({
  jobId: z.string().uuid(),
  toolCallId: z.string().max(100),
  exitCode: z.number().int(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
  stdout: z.string().max(24000),
  stderr: z.string().max(24000),
  truncated: z.boolean(),
  profile: z.literal(SANDBOX_PROFILE),
  files: z.array(sandboxFile).max(8),
  failures: z.array(z.string().max(200)).max(8),
});
