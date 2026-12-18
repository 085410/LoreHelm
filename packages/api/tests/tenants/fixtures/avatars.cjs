const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs/promises');
const sharp = require('sharp');
const jwt = require('jsonwebtoken');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.JWT_REFRESH_SECRET = 'fixture-avatar-secret';
const { createModels, createAgentWorkbenchModel, tenantStorage, SystemCapabilities } = require('@lorehelm/data-schemas');
const { PrincipalType, ResourceType, PermissionBits, FileContext, FileSources } = require('@lorehelm/data-provider');

async function assertPortReleased(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
}

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const models = createModels(mongoose);
  let server;
  let port;
  let imageDirectory;
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'lorehelm-avatar-'));
  const mongoPort = mongo.instanceInfo.port;
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const middleware = require('~/server/middleware/validateImageRequest');
    const { hasPlatformCapability } = require('~/server/middleware/roles/capabilities');
    const { subscribeToTenantAgentInventory } = require('@lorehelm/api');
    const { uploadAgentAvatar } = require('~/server/controllers/agents/v1');
    const ids = Object.fromEntries(
      ['owner', 'admin', 'viewer', 'member', 'foreign'].map((key) => [key, new mongoose.Types.ObjectId()]),
    );
    const avatarPath = (id, file) => `/images/${id}/${file}`;
    const agentPath = avatarPath(ids.owner, 'agent-agent_example-avatar-100.png');
    const platformPath = avatarPath(ids.owner, 'agent-agent_platform-avatar-100.png');
    const tenantPath = avatarPath(ids.foreign, 'avatar-tenant.png');
    const profilePath = avatarPath(ids.owner, 'avatar-profile.png');
    await models.User.collection.insertMany(
      Object.entries(ids).map(([name, _id]) => ({
        _id,
        name,
        email: `fixture_${name}`,
        tenantId: name === 'foreign' ? 'tenant-b' : 'tenant-a',
        role: ['owner', 'admin', 'foreign'].includes(name) ? 'ADMIN' : 'USER',
        ...(name === 'owner' ? { avatar: profilePath } : {}),
      })),
    );
    await models.Tenant.collection.insertMany([
      { _id: 'tenant-a', name: 'A', slug: 'a', status: 'ACTIVE', avatar: `${tenantPath}?manual=false` },
      { _id: 'tenant-b', name: 'B', slug: 'b', status: 'ACTIVE' },
    ]);
    const agentId = new mongoose.Types.ObjectId();
    await models.Agent.collection.insertMany([
      { _id: agentId, id: 'agent_example', tenantId: 'tenant-a', author: ids.owner, provider: 'openAI', model: 'fixture',
        sourceType: 'TENANT_MANAGED', avatar: { filepath: `${agentPath}?manual=false` } },
      { id: 'agent_platform', tenantId: 'tenant-a', author: ids.owner,
        sourceType: 'PLATFORM_MANAGED', avatar: { filepath: platformPath } },
    ]);
    await models.SystemGrant.collection.insertMany([
      { principalType: PrincipalType.ROLE, principalId: 'ADMIN', capability: SystemCapabilities.MANAGE_AGENTS },
      { principalType: PrincipalType.USER, principalId: ids.owner, capability: SystemCapabilities.MANAGE_TENANTS },
    ]);
    await models.AclEntry.collection.insertOne({
      principalType: PrincipalType.USER, principalId: ids.viewer, resourceType: ResourceType.AGENT,
      resourceId: agentId, tenantId: 'tenant-a', permBits: PermissionBits.VIEW,
    });
    const app = express();
    app.use('/images', middleware(), (_req, res) => res.status(200).end('image'));
    const buffer = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#008060' } }).png().toBuffer();
    const uploadPath = path.join(temporaryDirectory, 'avatar.png');
    await fs.writeFile(uploadPath, buffer);
    imageDirectory = path.resolve(__dirname, '../../../../../client/public/images', String(ids.admin));
    app.post('/upload-avatar', (req, _res, next) => {
      req.params.agent_id = 'agent_example';
      req.user = { id: String(ids.admin), _id: ids.admin, tenantId: 'tenant-a', role: 'ADMIN' };
      req.config = { fileStrategy: 'local', fileConfig: {} };
      req.body = {};
      req.file = { path: uploadPath, size: buffer.length, mimetype: 'image/png', originalname: 'avatar.png' };
      return tenantStorage.run({ tenantId: 'tenant-a', userId: req.user.id }, async () => next());
    }, uploadAgentAvatar);
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    port = server.address().port;
    const request = async (name, image, expected) => {
      const token = name ? jwt.sign({ id: String(ids[name]) }, process.env.JWT_REFRESH_SECRET, { expiresIn: '1m' }) : null;
      const res = await fetch(`http://127.0.0.1:${port}${image}`, {
        headers: token ? { cookie: `refreshToken=${token}` } : {},
      });
      await res.text();
      assert.equal(res.status, expected, `${name}: ${image}`);
    };
    await request('owner', agentPath, 200);
    await request('admin', agentPath, 200);
    await request('viewer', agentPath, 200);
    await request('member', agentPath, 403);
    await request('foreign', agentPath, 403);
    await request(null, agentPath, 401);
    await request('admin', agentPath.replace('-100.png', '-old.png'), 403);
    await request('owner', agentPath.replace('-100.png', '-old.png'), 403);
    await request('admin', platformPath, 403);
    await request('member', profilePath, 200);
    await request('foreign', profilePath, 403);
    await request('member', tenantPath, 200);
    await request('member', tenantPath.replace('avatar-tenant', 'avatar-unreferenced'), 403);
    const stagedPath = avatarPath(ids.owner, 'agent-draft_fixture-avatar-100.png');
    await models.File.collection.insertOne({
      tenantId: 'tenant-a', user: ids.owner, file_id: 'portrait-fixture',
      context: FileContext.avatar, source: FileSources.local, filepath: stagedPath,
    });
    await request('owner', stagedPath, 200);
    await request('viewer', stagedPath, 403);
    const workbenches = createAgentWorkbenchModel(mongoose);
    await workbenches.collection.insertOne({
      tenantId: 'tenant-a', assistantId: 'agent_example', ownerUserId: String(ids.owner),
      configJson: '{}', revision: 1,
      publicationJson: JSON.stringify({ avatar: { filepath: stagedPath, source: FileSources.local } }),
    });
    await request('viewer', stagedPath, 200);
    await request('admin', stagedPath, 200);
    await request('member', stagedPath, 403);
    await request('foreign', stagedPath, 403);
    await workbenches.collection.deleteMany({});
    await request('viewer', stagedPath, 403);
    let tenantEvents = 0;
    let foreignEvents = 0;
    const unsubscribe = subscribeToTenantAgentInventory({ userId: String(ids.viewer), tenantId: 'tenant-a', onEvent: () => { tenantEvents++; } });
    const unsubscribeForeign = subscribeToTenantAgentInventory({ userId: String(ids.foreign), tenantId: 'tenant-b', onEvent: () => { foreignEvents++; } });
    let updatedPath;
    try {
      const upload = await fetch(`http://127.0.0.1:${port}/upload-avatar`, { method: 'POST' });
      const updatedAgent = await upload.json();
      assert.equal(upload.status, 201, JSON.stringify(updatedAgent));
      updatedPath = updatedAgent.avatar.filepath;
      assert.ok(updatedPath.startsWith(`/images/${ids.admin}/`));
      assert.equal(tenantEvents, 1);
      assert.equal(foreignEvents, 0);
      assert.equal((await fs.stat(path.join(imageDirectory, path.basename(updatedPath.split('?')[0])))).size > 0, true);
    } finally {
      unsubscribe();
      unsubscribeForeign();
    }
    await request('owner', updatedPath, 200);
    await request('admin', updatedPath, 200);
    await request('viewer', updatedPath, 200);
    await request('admin', agentPath, 403);
    await models.AclEntry.collection.deleteMany({ principalId: ids.viewer });
    await request('viewer', updatedPath, 403);
    const platformCapability = (name) => tenantStorage.run({ tenantId: 'tenant-a' }, async () =>
      hasPlatformCapability({ id: String(ids[name]), role: 'ADMIN', tenantId: 'tenant-a' }, SystemCapabilities.MANAGE_TENANTS),
    );
    assert.equal(await platformCapability('owner'), true);
    assert.equal(await platformCapability('admin'), false);
    console.log('VERIFIED: 18 HTTP avatar checks, real avatar upload, tenant events, ACL revocation, strict tenant context and platform grants');
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongo.stop();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
    if (imageDirectory) await fs.rm(imageDirectory, { recursive: true, force: true });
    if (port) await assertPortReleased(port);
    await assertPortReleased(mongoPort);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
