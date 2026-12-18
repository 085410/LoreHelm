import type { TranslationKeys } from '~/hooks/useLocalize';
import type useLocalize from '~/hooks/useLocalize';

const bindingErrors: Readonly<Record<string, TranslationKeys>> = {
  ASSISTANT_SKILL_LIMIT: 'com_ui_business_skills_binding_limit',
  DUPLICATE_BINDING: 'com_ui_business_skills_binding_duplicate',
  SKILL_BINDING_NOT_ALLOWED: 'com_ui_business_skills_binding_unavailable',
  SKILL_DISABLED: 'com_ui_business_skills_binding_disabled',
  SKILL_NOT_PUBLISHED: 'com_ui_business_skills_binding_unpublished',
};

const messages: Readonly<Record<string, TranslationKeys>> = {
  'Skill not found': 'com_ui_business_skills_not_found',
  'Skill key is immutable': 'com_ui_business_skills_key_immutable',
  'Skill name is required': 'com_ui_business_skills_name_needed',
  'Skill cannot be disabled': 'com_ui_business_skills_disable_failed',
  'Draft-only skills cannot be disabled': 'com_ui_business_skills_disable_failed',
  'Skill cannot be enabled': 'com_ui_business_skills_enable_failed',
  'An assistant can bind at most three business Skills': 'com_ui_business_skills_binding_limit',
  'Duplicate skill binding': 'com_ui_business_skills_binding_duplicate',
  'Skill cannot be bound': 'com_ui_business_skills_binding_unavailable',
  'Disabled skills cannot be bound': 'com_ui_business_skills_binding_disabled',
  'Unpublished skills cannot be bound': 'com_ui_business_skills_binding_unpublished',
};

export function businessSkillBindingErrorKey(code: unknown): TranslationKeys | undefined {
  return typeof code === 'string' ? bindingErrors[code] : undefined;
}

/** Map known BusinessSkill server copy without rewriting user names or arbitrary error details. */
export function businessSkillMessage(
  text: string,
  localize: ReturnType<typeof useLocalize>,
): string {
  const key = messages[text];
  return key ? localize(key) : text;
}
