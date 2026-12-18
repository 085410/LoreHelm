import { accountSchema } from '@lorehelm/data-provider';

export function validateAccount(value: string, errorMessage: string): true | string {
  return accountSchema.safeParse(value).success || errorMessage;
}
