const fs = require('node:fs/promises');
const mongoose = require('mongoose');
const { createAgentPortraitRouter, checkAccess } = require('@lorehelm/api');
const { SystemCapabilities } = require('@lorehelm/data-schemas');
const { Permissions, PermissionTypes, FileSources } = require('@lorehelm/data-provider');
const { hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
const { getRoleByName } = require('~/models');
const { filterFile } = require('~/server/services/Files/process');
const { getFileStrategy } = require('~/server/utils/getFileStrategy');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const { resizeAvatar } = require('~/server/services/Files/images/avatar');

module.exports = createAgentPortraitRouter({
  mongoose,
  canAuthor: async (req) =>
    (await hasPlatformCapability(req.user, SystemCapabilities.MANAGE_AGENT_CATALOG)) ||
    checkAccess({
      req,
      user: req.user,
      permissionType: PermissionTypes.AGENTS,
      permissions: [Permissions.USE],
      getRoleByName,
    }),
  render: async (req, id) => {
    filterFile({ req, file: req.file, image: true, isAvatar: true });
    const buffer = await resizeAvatar({
      userId: req.user.id,
      input: await fs.readFile(req.file.path),
    });
    const source = getFileStrategy(req.config, { isAvatar: true });
    const filepath = await getStrategyFunctions(source).processAvatar({
      buffer,
      userId: req.user.id,
      manual: 'false',
      agentId: `draft_${id}`,
      tenantId: req.user.tenantId,
    });
    return {
      filepath: source === FileSources.local ? filepath.split('?')[0] : filepath,
      source,
      bytes: buffer.length,
      type: req.file.mimetype === 'image/gif' ? 'image/gif' : 'image/png',
    };
  },
});
