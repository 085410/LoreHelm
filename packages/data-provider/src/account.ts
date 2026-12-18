import { z } from 'zod';

const accountNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,119}$/;
const legacyEmailSchema = z.string().email();

export const accountSchema = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .refine((value) => accountNamePattern.test(value) || legacyEmailSchema.safeParse(value).success, {
    message: 'Account must use letters, numbers, underscores, dots or hyphens',
  })
  .transform((value) => value.toLowerCase());
