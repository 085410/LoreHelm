import { z } from 'zod';

export const automationTimezone = 'Asia/Shanghai';
const hour = z.number().int().min(0).max(23);
export const automationScheduleSchema = z.discriminatedUnion('frequency', [
  z.object({ frequency: z.literal('hourly') }).strict(),
  z.object({ frequency: z.literal('daily'), hour }).strict(),
  z
    .object({ frequency: z.literal('weekly'), weekday: z.number().int().min(0).max(6), hour })
    .strict(),
]);
export const automationInputSchema = z
  .object({
    description: z.string().trim().min(1).max(16000),
    schedule: automationScheduleSchema,
    provider: z.string().trim().min(1).max(200),
    model: z.string().trim().min(1).max(200),
    serverIds: z.array(z.string().min(1).max(200)).max(50),
    fileIds: z.array(z.string().uuid()).max(10),
    output: z.literal('lorehelm'),
  })
  .strict();

export type AutomationInput = z.infer<typeof automationInputSchema>;
export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;
export type AutomationResult =
  | { status: 'succeeded'; at: string; conversationId: string }
  | { status: 'failed'; at: string; code: string };
export type AutomationTask = AutomationInput & {
  id: string;
  enabled: boolean;
  running: boolean;
  nextRunAt: string | null;
  lastRun?: AutomationResult;
};
