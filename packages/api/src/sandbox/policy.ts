export function personalSkillExecutionEnabled(
  environment: { SKILL_EXECUTOR_ENABLED?: string } = process.env,
): boolean {
  return environment.SKILL_EXECUTOR_ENABLED === 'true';
}
