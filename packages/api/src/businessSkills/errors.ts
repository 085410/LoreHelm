export type BusinessSkillErrorDetails = {
  skillNames?: string[];
  valueKey?: string;
  field?: string;
  resourceName?: string;
};

export class BusinessSkillError extends Error {
  constructor(
    message: string,
    public statusCode = 400,
    public code = 'BUSINESS_SKILL_INVALID',
    public details: BusinessSkillErrorDetails | undefined = undefined,
  ) {
    super(message);
  }
}
