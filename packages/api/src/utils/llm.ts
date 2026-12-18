import { lorehelm } from '@lorehelm/data-provider';
import type { DynamicSettingProps } from '@lorehelm/data-provider';

type LoreHelmKeys = keyof typeof lorehelm;

type LoreHelmParams = {
  modelOptions: Omit<NonNullable<DynamicSettingProps['conversation']>, LoreHelmKeys>;
  resendFiles: boolean;
  promptPrefix?: string | null;
  maxContextTokens?: number;
  fileTokenLimit?: number;
  modelLabel?: string | null;
};

/**
 * Separates LoreHelm-specific parameters from model options
 * @param options - The combined options object
 */
export function extractLoreHelmParams(
  options?: DynamicSettingProps['conversation'],
): LoreHelmParams {
  if (!options) {
    return {
      modelOptions: {} as Omit<NonNullable<DynamicSettingProps['conversation']>, LoreHelmKeys>,
      resendFiles: lorehelm.resendFiles.default as boolean,
    };
  }

  const modelOptions = { ...options };

  const resendFiles =
    (delete modelOptions.resendFiles, options.resendFiles) ??
    (lorehelm.resendFiles.default as boolean);
  const promptPrefix = (delete modelOptions.promptPrefix, options.promptPrefix);
  const maxContextTokens = (delete modelOptions.maxContextTokens, options.maxContextTokens);
  const fileTokenLimit = (delete modelOptions.fileTokenLimit, options.fileTokenLimit);
  const modelLabel = (delete modelOptions.modelLabel, options.modelLabel);

  return {
    modelOptions: modelOptions as Omit<
      NonNullable<DynamicSettingProps['conversation']>,
      LoreHelmKeys
    >,
    maxContextTokens,
    fileTokenLimit,
    promptPrefix,
    resendFiles,
    modelLabel,
  };
}
