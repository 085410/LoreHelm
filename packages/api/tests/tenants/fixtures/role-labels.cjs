const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const {
  createMethods,
  createModels,
  PlatformAdminAnchorCapability,
  tenantStorage,
} = require('@lorehelm/data-schemas');
const {
  createTenantRoleLabelHandlers,
  createMCPPermissionManagementService,
  createMCPToolResourceId,
} = require('@lorehelm/api');
const {
  PermissionBits,
  PrincipalType,
  ResourceType,
  SystemRoles,
} = require('@lorehelm/data-provider');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  try {
    const models = createModels(mongoose);
    const methods = createMethods(mongoose);
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    const handlers = createTenantRoleLabelHandlers(mongoose);
    const tenantA = 'tenant-role-label-a';
    const tenantB = 'tenant-role-label-b';
    const id = () => new mongoose.Types.ObjectId();
    const admin = id();
    const regular = id();
    const customRole = id();
    const external = id();
    const platform = id();
    const nextMember = id();
    await models.User.collection.insertMany([
      { _id: admin, name: 'Admin', role: SystemRoles.ADMIN, tenantId: tenantA },
      { _id: regular, name: 'Regular', role: SystemRoles.USER, tenantId: tenantA },
      { _id: customRole, name: 'Custom role', role: 'ANALYST', tenantId: tenantA },
      { _id: external, name: 'Other tenant', role: SystemRoles.USER, tenantId: tenantB },
      { _id: platform, name: 'Platform admin', role: SystemRoles.USER, tenantId: tenantA },
    ]);
    await models.SystemGrant.collection.insertOne({
      principalType: PrincipalType.USER,
      principalId: platform,
      capability: PlatformAdminAnchorCapability,
    });
    const asTenant = (tenantId, fn) => tenantStorage.run({ tenantId }, fn);
    async function call(method, tenantId, args = {}) {
      const result = { statusCode: 200 };
      const response = {
        status: (code) => {
          result.statusCode = code;
          return response;
        },
        setHeader: () => response,
        json: (body) => {
          result.body = body;
          return response;
        },
      };
      await asTenant(tenantId, () =>
        handlers[method](
          { user: { id: String(admin), tenantId }, params: {}, query: {}, ...args },
          response,
        ),
      );
      return result;
    }
    const [initial, concurrent] = await Promise.all([call('list', tenantA), call('list', tenantA)]);
    assert.equal(initial.statusCode, 200);
    const [defaultLabel] = initial.body.labels;
    assert.equal(defaultLabel.isDefault, true);
    assert.deepEqual(concurrent.body.labels, [defaultLabel]);
    const anotherTenant = await call('list', tenantB);
    assert.notEqual(defaultLabel.id, anotherTenant.body.labels[0].id);
    const created = await call('create', tenantA, { body: { name: 'Monitoring' } });
    assert.equal(created.statusCode, 201);
    const label = created.body;
    assert.equal((await call('create', tenantA, { body: { name: 'monitoring' } })).statusCode, 409);
    assert.equal(
      (
        await call('rename', tenantA, {
          params: { labelId: label.id },
          body: { name: 'Field team' },
        })
      ).body.name,
      'Field team',
    );
    assert.equal(
      (await call('rename', tenantB, { params: { labelId: label.id }, body: { name: 'bad' } }))
        .statusCode,
      404,
    );
    const child = await call('create', tenantA, {
      body: { name: 'East team', parentId: label.id },
    });
    assert.equal(child.statusCode, 201);
    assert.equal(child.body.parentId, label.id);
    const nested = await call('create', tenantA, {
      body: { name: 'Station 1', parentId: child.body.id },
    });
    assert.equal(nested.statusCode, 201);
    assert.equal(
      (await call('create', tenantB, { body: { name: 'Foreign child', parentId: label.id } }))
        .statusCode,
      404,
    );
    assert.equal(
      (
        await call('create', tenantA, {
          body: { name: 'Bad default child', parentId: defaultLabel.id },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (await call('remove', tenantA, { params: { labelId: label.id } })).body.code,
      'ROLE_LABEL_HAS_CHILDREN',
    );
    const assign = (tenantId, userId, labelId) =>
      call('assign', tenantId, { params: { userId: String(userId) }, body: { labelId } });
    assert.equal((await assign(tenantA, admin, label.id)).statusCode, 404);
    assert.equal((await assign(tenantA, platform, label.id)).statusCode, 404);
    assert.equal((await assign(tenantA, external, label.id)).statusCode, 404);
    assert.equal((await assign(tenantA, regular, anotherTenant.body.labels[0].id)).statusCode, 404);
    assert.equal((await assign(tenantA, customRole, nested.body.id)).statusCode, 200);
    assert.equal(
      (await call('list', tenantA)).body.memberLabels[String(customRole)],
      nested.body.id,
    );
    const parentMembers = await call('members', tenantA, { params: { labelId: label.id } });
    assert.deepEqual(
      parentMembers.body.members.map(({ id, labelId }) => ({ id, labelId })),
      [{ id: String(customRole), labelId: nested.body.id }],
    );
    assert.equal(
      (await call('members', tenantA, { params: { labelId: defaultLabel.id } })).body.total,
      1,
    );
    assert.equal(
      (await call('members', tenantB, { params: { labelId: label.id } })).statusCode,
      404,
    );

    const agentId = id();
    const serverId = id();
    const toolName = 'read_data';
    const toolId = new mongoose.Types.ObjectId(createMCPToolResourceId(serverId, toolName));
    const makeGrant = (type, principalId, resourceType, resourceId) => ({
      tenantId: tenantA,
      principalType: type,
      principalId,
      resourceType,
      resourceId,
      permBits: PermissionBits.VIEW,
    });
    await models.AclEntry.collection.insertMany([
      makeGrant(
        PrincipalType.GROUP,
        new mongoose.Types.ObjectId(label.id),
        ResourceType.AGENT,
        agentId,
      ),
      makeGrant(PrincipalType.USER, regular, ResourceType.AGENT, agentId),
    ]);
    const server = {
      _id: serverId,
      tenantId: tenantA,
      serverName: 'fixture',
      sourceType: 'TENANT_MANAGED',
      status: 'ACTIVE',
    };
    const service = createMCPPermissionManagementService(mongoose, {
      findMCPServerByObjectId: async (serverId) =>
        String(serverId) === String(server._id) ? server : null,
      findUsers: methods.findUsers,
      discoverTools: async () => [{ name: toolName }],
      readMetadata: async () => [{ name: toolName }],
    });
    const requester = { id: String(admin), role: SystemRoles.ADMIN, tenantId: tenantA };
    await models.AclEntry.collection.insertMany([
      makeGrant(PrincipalType.ROLE, SystemRoles.ADMIN, ResourceType.MCPSERVER, serverId),
      makeGrant(PrincipalType.USER, platform, ResourceType.MCPSERVER, serverId),
    ]);
    const groupGrant = {
      principalType: PrincipalType.GROUP,
      principalId: label.id,
      serverAllowed: true,
      tools: [{ name: toolName, allowed: true }],
    };
    await asTenant(tenantA, () => methods.seedDefaultRoles());
    await assert.rejects(
      asTenant(tenantA, () =>
        service.updatePermissions(requester, String(serverId), {
          ...groupGrant,
          principalId: anotherTenant.body.labels[0].id,
        }),
      ),
      { code: 'PRINCIPAL_NOT_FOUND' },
    );
    assert.equal(
      (
        await asTenant(tenantA, () =>
          service.updatePermissions(requester, String(serverId), groupGrant),
        )
      ).serverAllowed,
      true,
    );
    assert.equal(
      (
        await asTenant(tenantA, () =>
          service.getPermissionState(requester, String(serverId), {
            principalType: PrincipalType.USER,
            principalId: String(customRole),
          }),
        )
      ).serverLabelAllowed,
      true,
    );
    const summary = await asTenant(tenantA, () =>
      service.listAuthorizedMembers(requester, String(serverId)),
    );
    assert.deepEqual(summary.authorizedLabels, [
      { id: label.id, name: 'Field team', isDefault: false },
    ]);
    assert.deepEqual(
      summary.members.map(({ id, allowedTools, sources }) => ({ id, allowedTools, sources })),
      [{ id: String(customRole), allowedTools: 1, sources: ['INHERITED'] }],
    );
    const check = (userId, resourceType, resourceId) =>
      asTenant(tenantA, async () => {
        const principals = await methods.getUserPrincipals({ userId, resourceType });
        return methods.hasPermission(principals, resourceType, resourceId, PermissionBits.VIEW);
      });
    assert.equal(await check(customRole, ResourceType.AGENT, agentId), true);
    assert.equal(await check(customRole, ResourceType.MCPSERVER, serverId), true);
    assert.equal(await check(customRole, ResourceType.MCP_TOOL, toolId), true);
    const nestedState = await asTenant(tenantA, () =>
      service.getPermissionState(requester, String(serverId), {
        principalType: PrincipalType.GROUP,
        principalId: nested.body.id,
      }),
    );
    assert.equal(nestedState.serverAllowed, false);
    assert.equal(nestedState.serverEffectiveAllowed, true);
    assert.deepEqual(
      nestedState.inheritedLabels.map(({ id }) => id),
      [label.id, child.body.id],
    );
    assert.equal(nestedState.tools[0].effectiveAllowed, true);
    const platformLabel = await asTenant(tenantA, () =>
      methods.getUserPrincipals({ userId: platform, resourceType: ResourceType.AGENT }),
    );
    assert.ok(!platformLabel.some((principal) => principal.principalType === PrincipalType.GROUP));
    const systemPrincipals = await asTenant(tenantA, () =>
      methods.getUserPrincipals({ userId: customRole }),
    );
    assert.ok(
      !systemPrincipals.some((principal) => principal.principalType === PrincipalType.GROUP),
    );

    await models.User.collection.insertOne({
      _id: nextMember,
      name: 'Joined later',
      role: SystemRoles.USER,
      tenantId: tenantA,
    });
    assert.equal(await check(nextMember, ResourceType.AGENT, agentId), false);
    assert.equal((await assign(tenantA, nextMember, child.body.id)).statusCode, 200);
    assert.equal(await check(nextMember, ResourceType.AGENT, agentId), true);
    const batch = {
      labelId: label.id,
      serverAllowed: true,
      tools: [{ name: toolName, allowed: true }],
    };
    await assert.rejects(
      asTenant(tenantA, () =>
        service.updateLabelMembers(requester, String(serverId), {
          ...batch,
          userIds: [String(customRole), String(regular)],
        }),
      ),
      { code: 'ROLE_LABEL_MEMBERS_CHANGED' },
    );
    assert.equal(
      (
        await asTenant(tenantA, () =>
          service.updateLabelMembers(requester, String(serverId), {
            ...batch,
            userIds: [String(nextMember)],
          }),
        )
      ).updated,
      1,
    );
    assert.equal((await assign(tenantA, customRole, defaultLabel.id)).statusCode, 200);
    assert.equal(await check(customRole, ResourceType.AGENT, agentId), false);
    assert.equal(await check(customRole, ResourceType.MCPSERVER, serverId), false);
    assert.equal(await check(customRole, ResourceType.MCP_TOOL, toolId), false);
    assert.equal(await check(regular, ResourceType.AGENT, agentId), true);
    assert.equal(await asTenant(tenantA, () => methods.deleteGroup(defaultLabel.id)), null);
    assert.equal(
      (await call('remove', tenantA, { params: { labelId: nested.body.id } })).statusCode,
      200,
    );
    assert.equal(
      (await call('remove', tenantA, { params: { labelId: child.body.id } })).statusCode,
      200,
    );
    const removed = await call('remove', tenantA, { params: { labelId: label.id } });
    assert.equal(removed.statusCode, 200);
    assert.equal(await check(nextMember, ResourceType.AGENT, agentId), false);
    assert.equal(await check(nextMember, ResourceType.MCP_TOOL, toolId), true);
    assert.equal(await check(regular, ResourceType.AGENT, agentId), true);
    assert.equal(
      (await call('members', tenantA, { params: { labelId: defaultLabel.id } })).body.total,
      3,
    );
    assert.equal(
      await models.AclEntry.collection.countDocuments({ principalType: PrincipalType.GROUP }),
      0,
    );
    process.stdout.write('VERIFIED\n');
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
