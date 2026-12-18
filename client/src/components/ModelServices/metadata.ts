import {
  AudioLines,
  Globe,
  Image,
  Layers,
  Lightbulb,
  ListFilter,
  Video,
  Wrench,
} from 'lucide-react';
import type { TModelCapability, TModelMetadata } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';

export const capabilityLabels: Record<TModelCapability, TranslationKeys> = {
  reasoning: 'com_ui_model_cap_reasoning',
  tools: 'com_ui_model_cap_tools',
  webSearch: 'com_ui_model_cap_web',
  vision: 'com_ui_model_cap_vision',
  audio: 'com_ui_model_cap_audio',
  video: 'com_ui_model_cap_video',
  embedding: 'com_ui_model_cap_embedding',
  rerank: 'com_ui_model_cap_rerank',
};
export const capabilityIcons = {
  reasoning: Lightbulb,
  tools: Wrench,
  webSearch: Globe,
  vision: Image,
  audio: AudioLines,
  video: Video,
  embedding: Layers,
  rerank: ListFilter,
};
export const capabilityColors: Record<TModelCapability, string> = {
  reasoning: 'bg-violet-500/10 text-violet-600 dark:text-violet-300',
  tools: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  webSearch: 'bg-blue-500/10 text-blue-600 dark:text-blue-300',
  vision: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
  audio: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
  video: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
  embedding: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
  rerank: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
};

export const metadataSourceLabels: Record<
  NonNullable<TModelMetadata['capabilities'][TModelCapability]>['source'],
  TranslationKeys
> = {
  API: 'com_ui_model_source_api',
  PROFILE: 'com_ui_model_source_profile',
  CATALOG: 'com_ui_model_source_catalog',
  USER: 'com_ui_model_source_user',
};
