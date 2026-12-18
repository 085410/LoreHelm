export interface TTenantRoleLabel {
  id: string;
  name: string;
  isDefault: boolean;
  parentId?: string | null;
}

export interface TTenantRoleLabels {
  labels: TTenantRoleLabel[];
  memberLabels: Record<string, string>;
}

export interface TTenantRoleLabelMembers {
  members: Array<{ id: string; name: string; labelId?: string }>;
  total: number;
}
