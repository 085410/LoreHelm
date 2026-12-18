const express = require('express');
const mongoose = require('mongoose');
const { logger, runAsSystem, SystemCapabilities } = require('@lorehelm/data-schemas');
const {
  resolveMCPDisplayNames,
  serializeTenantInventoryAgent,
  withAgentAuthors,
  findTenantResourceOwner,
} = require('@lorehelm/api');
const { parseMCPToolKey } = require('@lorehelm/data-provider');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

router.use(
  requireJwtAuth,
  requireCapability(SystemCapabilities.ACCESS_ADMIN),
  requireCapability(SystemCapabilities.MANAGE_AGENTS),
);

router.get('/', async (req, res) => {
  try {
    const owner = await findTenantResourceOwner(mongoose, req.user.tenantId);
    const agents = await withAgentAuthors(
      (await db.listTenantAgents()).filter(
        (agent) =>
          agent.sourceType === 'PLATFORM_MANAGED' ||
          (owner && String(agent.author) === owner && agent.sourceType !== 'PERSONAL'),
      ),
      req.user.tenantId,
      db.findUsers,
    );
    const tenantServers = (await db.listMCPServers()).filter(
      (server) =>
        server.tenantId === req.user.tenantId &&
        (server.sourceType === 'PLATFORM_MANAGED' ||
          (owner && String(server.author) === owner && server.sourceType !== 'PERSONAL')),
    );
    const serverDisplayNames = await resolveMCPDisplayNames(
      tenantServers,
      db.findMCPServiceCatalogNamesByIds,
    );
    const displayNamesByServerName = new Map(
      tenantServers.flatMap((server, index) => {
        const displayName = serverDisplayNames[index];
        return displayName ? [[server.serverName, displayName]] : [];
      }),
    );
    const requestedCatalogKeys = [
      ...new Set(
        agents.flatMap((agent) =>
          (agent.requestedMcpDependencies ?? []).map(({ catalogKey }) => catalogKey),
        ),
      ),
    ];
    const catalogNames = requestedCatalogKeys.length
      ? await db.findMCPServiceCatalogNamesByKeys(requestedCatalogKeys).catch(() => [])
      : [];
    const displayNamesByCatalogKey = new Map(
      catalogNames.flatMap((catalog) => {
        const displayName = typeof catalog.name === 'string' ? catalog.name.trim() : '';
        return displayName ? [[catalog.key, displayName]] : [];
      }),
    );
    const skillIds = [
      ...new Set(
        agents.flatMap((agent) =>
          (agent.skillBindings ?? []).map(({ skillId }) => String(skillId)),
        ),
      ),
    ].filter((skillId) => mongoose.isValidObjectId(skillId));
    const skills = skillIds.length
      ? await runAsSystem(() =>
          mongoose.models.BusinessSkill.find({ _id: { $in: skillIds } })
            .select({ _id: 1, name: 1, status: 1, ownershipScope: 1, tenantId: 1 })
            .lean(),
        )
      : [];
    const skillsById = new Map(skills.map((skill) => [String(skill._id), skill]));

    return res.status(200).json({
      agents: agents.map((agent) => {
        const platformManaged = agent.sourceType === 'PLATFORM_MANAGED';
        const summaries = (agent.skillBindings ?? []).map(({ skillId }) => {
          const skill = skillsById.get(String(skillId));
          const allowed =
            skill != null &&
            (platformManaged
              ? skill.ownershipScope === 'PLATFORM'
              : skill.ownershipScope === 'TENANT' &&
                String(skill.tenantId) === String(req.user.tenantId));
          if (!allowed) return { name: null, status: 'UNAVAILABLE' };
          return {
            name: skill.name,
            status: skill.status === 'ACTIVE' ? 'ACTIVE' : 'DISABLED',
          };
        });
        const serialized = serializeTenantInventoryAgent(agent, req.user.id, summaries);
        const identities = platformManaged
          ? (agent.requestedMcpDependencies ?? []).map(({ catalogKey }) => catalogKey)
          : (agent.tools ?? []).flatMap((toolKey) => {
              const parsed = parseMCPToolKey(toolKey);
              return parsed ? [parsed.serverName] : [];
            });
        return {
          ...serialized,
          mcpServices: [...new Set(identities)].map((identity) => ({
            identity,
            ...(platformManaged
              ? displayNamesByCatalogKey.get(identity) && {
                  displayName: displayNamesByCatalogKey.get(identity),
                }
              : displayNamesByServerName.get(identity) && {
                  displayName: displayNamesByServerName.get(identity),
                }),
          })),
        };
      }),
    });
  } catch (error) {
    logger.error('[Agent inventory] Failed to list tenant agents', error);
    return res.status(500).json({ error: 'Failed to list organization assistants' });
  }
});

module.exports = router;
