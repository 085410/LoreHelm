import { Calendar, User, Clock, Globe, Sparkles } from 'lucide-react';
import type { specialVariables } from '@lorehelm/data-provider';

type SpecialVariableKey = keyof typeof specialVariables;

export const specialVariableIcons: Record<
  SpecialVariableKey,
  React.ComponentType<{ className?: string }>
> = {
  current_date: Calendar,
  current_time: Clock,
  current_datetime: Clock,
  timezone: Globe,
  current_user: User,
  iso_datetime: Globe,
};

export const getSpecialVariableIcon = (name: string) =>
  specialVariableIcons[name as SpecialVariableKey] ?? Sparkles;
