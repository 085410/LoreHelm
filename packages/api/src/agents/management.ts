export type AgentManagementHints = {
  organization: boolean;
  catalog: boolean;
};

export async function resolveAgentManagementHints(checks: {
  hasManageAgents: () => Promise<boolean>;
  hasManageCatalog: () => Promise<boolean>;
}): Promise<AgentManagementHints> {
  const [manageAgents, catalog] = await Promise.all([
    checks.hasManageAgents(),
    checks.hasManageCatalog(),
  ]);

  return {
    organization: manageAgents,
    catalog,
  };
}
