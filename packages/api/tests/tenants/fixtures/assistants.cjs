const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.JWT_SECRET = 'fixture-assistant-secret';
process.env.JWT_REFRESH_SECRET = 'fixture-assistant-refresh-secret';
process.env.USE_REDIS = 'false';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const { createModels, runAsSystem, SystemCapabilities } = require('@lorehelm/data-schemas');
const { PrincipalType, ResourceType, PermissionBits } = require('@lorehelm/data-provider');

async function assertPortReleased(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
}

async function waitFor(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'Tenant SSE update was not delivered');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const mongoPort = mongo.instanceInfo.port;
  process.env.MONGO_URI = mongo.getUri();
  const models = createModels(mongoose);
  let server;
  let port;
  const observers = [];
  const ids = Object.fromEntries(
    ['rateOwner', 'ratePeer', 'byteOwner', 'bytePeer', 'member'].map((key) => [
      key,
      new mongoose.Types.ObjectId(),
    ]),
  );
  const tenant = (actor) => (actor.startsWith('byte') ? 'tenant-byte' : 'tenant-rate');
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    await runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    await models.Tenant.collection.insertMany([
      { _id: 'tenant-rate', name: 'Rate', slug: 'rate-fixture', status: 'ACTIVE' },
      { _id: 'tenant-byte', name: '字节', slug: 'byte-fixture', status: 'ACTIVE' },
    ]);
    await models.User.collection.insertMany(
      Object.entries(ids).map(([actor, _id]) => ({
        _id,
        email: `fixture_${actor}`,
        name: actor,
        role: actor === 'member' ? 'USER' : 'ADMIN',
        tenantId: tenant(actor),
      })),
    );
    await models.SystemGrant.collection.insertMany([
      {
        principalType: PrincipalType.ROLE,
        principalId: 'ADMIN',
        capability: SystemCapabilities.ACCESS_ADMIN,
      },
      {
        principalType: PrincipalType.ROLE,
        principalId: 'ADMIN',
        capability: SystemCapabilities.MANAGE_AGENTS,
      },
      {
        principalType: PrincipalType.USER,
        principalId: ids.rateOwner,
        capability: SystemCapabilities.MANAGE_TENANTS,
      },
    ]);
    const credentialId = new mongoose.Types.ObjectId();
    const agentObjectIds = {
      rate: new mongoose.Types.ObjectId(),
      byte: new mongoose.Types.ObjectId(),
    };
    await models.Agent.collection.insertMany(
      ['rate', 'byte'].map((scope) => ({
        _id: agentObjectIds[scope],
        id: `agent_${scope}`,
        tenantId: `tenant-${scope}`,
        author: ids[`${scope}Owner`],
        name: `${scope} 企业助手`,
        instructions: `${scope} 共享提示词`,
        provider: 'fixture-provider',
        model: 'fixture-model',
        sourceType: 'TENANT_MANAGED',
        toolExecutionMode: 'SKILL_DERIVED',
        tools: [],
        skillBindings: [],
        modelServiceId: credentialId,
        modelCredentialOwnerUserId: ids[`${scope}Owner`],
        modelCredentialOwnerTenantId: `tenant-${scope}`,
      })),
    );
    await models.Agent.collection.insertOne({
      id: 'agent_official',
      tenantId: 'tenant-rate',
      author: ids.rateOwner,
      name: '平台官方助手',
      provider: 'fixture-provider',
      model: 'fixture-model',
      sourceType: 'PLATFORM_MANAGED',
      tools: [],
      toolExecutionMode: 'SKILL_DERIVED',
    });
    await models.AclEntry.collection.insertMany(
      ['rate', 'byte'].map((scope) => ({
        principalType: PrincipalType.USER,
        principalId: ids[`${scope}Owner`],
        resourceType: ResourceType.AGENT,
        resourceId: agentObjectIds[scope],
        tenantId: `tenant-${scope}`,
        permBits: PermissionBits.OWNER,
      })),
    );
    passport.use(require('~/strategies/jwtStrategy')());
    const { v1: router } = require('~/server/routes/agents/v1');
    const app = express();
    app.use(express.json());
    app.use(passport.initialize());
    app.use((req, _res, next) => {
      req.config = { endpoints: { agents: { capabilities: [] } }, fileStrategy: 'local' };
      next();
    });
    app.use('/api/agents', router);
    app.use('/api/admin/agent-inventory', require('~/server/routes/admin/agentInventory'));
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    port = server.address().port;
    const headers = (actor, overrideTenant) => ({
      Authorization: `Bearer ${jwt.sign({ id: String(ids[actor]), tenantId: overrideTenant ?? tenant(actor) }, process.env.JWT_SECRET, { expiresIn: '3m' })}`,
      'Content-Type': 'application/json',
    });
    let checks = 0;
    const request = async (actor, suffix, expected, options = {}) => {
      const prefix = suffix.startsWith('/api/') ? '' : '/api/agents';
      const response = await fetch(`http://127.0.0.1:${port}${prefix}${suffix}`, {
        ...options,
        headers: headers(actor, options.tenant),
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
      const result = await response.json();
      assert.equal(response.status, expected, `${actor} ${suffix}: ${JSON.stringify(result)}`);
      checks++;
      return result;
    };
    const observe = async (actor) => {
      const controller = new AbortController();
      const response = await fetch(`http://127.0.0.1:${port}/api/agents/events`, {
        headers: headers(actor),
        signal: controller.signal,
      });
      assert.equal(response.status, 200);
      const observer = { controller, messages: [], ready: false };
      observers.push(observer);
      observer.finished = (async () => {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffered = '';
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) return;
            buffered += decoder.decode(chunk.value, { stream: true });
            const frames = buffered.split('\n\n');
            buffered = frames.pop();
            for (const frame of frames) {
              if (frame.startsWith(': connected')) observer.ready = true;
              if (frame.includes('event: AGENT_STATE_CHANGED')) observer.messages.push(frame);
            }
          }
        } catch (error) {
          if (error.name !== 'AbortError') throw error;
        }
      })();
      await waitFor(() => observer.ready);
      return observer;
    };
    const rateOwner = await observe('rateOwner');
    const ratePeer = await observe('ratePeer');
    const bytePeer = await observe('bytePeer');
    for (const scope of ['rate', 'byte']) {
      const owner = `${scope}Owner`;
      const peer = `${scope}Peer`;
      const agentId = `agent_${scope}`;
      const management = await request(peer, '/management', 200);
      assert.equal(management.organization, true);
      const ownerInventory = await request(owner, '/api/admin/agent-inventory', 200);
      const peerInventory = await request(peer, '/api/admin/agent-inventory', 200);
      const sharedInventory = (rows) =>
        rows.map(({ isMine: _isMine, ...configuration }) => configuration);
      assert.deepEqual(
        sharedInventory(peerInventory.agents),
        sharedInventory(ownerInventory.agents),
      );
      assert.equal(ownerInventory.agents.find(({ id }) => id === agentId).isMine, true);
      assert.equal(peerInventory.agents.find(({ id }) => id === agentId).isMine, false);
      assert.equal(peerInventory.agents.find(({ id }) => id === agentId).canEdit, true);
      assert.equal(
        peerInventory.agents.some(({ id }) => id === `agent_${scope === 'rate' ? 'byte' : 'rate'}`),
        false,
      );
      const ownerConfig = await request(owner, `/${agentId}/expanded`, 200);
      await request(peer, `/${agentId}`, 403);
      const peerConfig = await request(peer, `/${agentId}/expanded`, 200);
      for (const key of [
        'id',
        'name',
        'instructions',
        'provider',
        'model',
        'tools',
        'skillBindings',
      ]) {
        assert.deepEqual(peerConfig[key], ownerConfig[key], `${scope} peer configuration: ${key}`);
      }
      for (const key of [
        'modelServiceId',
        'modelCredentialOwnerUserId',
        'modelCredentialOwnerTenantId',
      ]) {
        assert.equal(key in peerConfig, false, `Credential binding leaked: ${key}`);
      }
      const changes = {
        expectedConfigVersion: peerConfig.configVersion ?? 0,
        name: `${scope} 由另一位管理员编辑`,
        instructions: `${scope} 新系统提示词`,
      };
      await request(peer, `/${agentId}`, 200, { method: 'PATCH', body: changes });
      const reloaded = await request(owner, `/${agentId}/expanded`, 200);
      assert.equal(reloaded.name, changes.name);
      assert.equal(reloaded.instructions, changes.instructions);
      const stored = await models.Agent.collection.findOne({ id: agentId });
      assert.equal(String(stored.author), String(ids[owner]));
      assert.equal(String(stored.modelServiceId), String(credentialId));
      assert.equal(String(stored.modelCredentialOwnerUserId), String(ids[owner]));
      assert.equal(stored.modelCredentialOwnerTenantId, `tenant-${scope}`);
    }
    await waitFor(
      () =>
        rateOwner.messages.length === 1 &&
        ratePeer.messages.length === 1 &&
        bytePeer.messages.length === 1,
    );
    await request('member', '/agent_rate/expanded', 403);
    await request('member', '/agent_rate', 403);
    await request('bytePeer', '/agent_rate/expanded', 404);
    await request('bytePeer', '/agent_rate', 404);
    await request('bytePeer', '/agent_rate', 404, {
      method: 'PATCH',
      body: { name: 'Cross-tenant edit' },
    });
    await request('bytePeer', '/agent_rate', 404, { method: 'DELETE' });
    await request('ratePeer', '/agent_byte/expanded', 404);
    await request('ratePeer', '/agent_rate/expanded', 401, { tenant: 'tenant-byte' });
    await request('ratePeer', '/agent_official', 403, {
      method: 'PATCH',
      body: { name: 'Edit official' },
    });
    await request('ratePeer', '/agent_official', 403, { method: 'DELETE' });
    assert.equal(ratePeer.messages.length, 1);
    assert.equal(bytePeer.messages.length, 1);

    const profileId = new mongoose.Types.ObjectId();
    const knowledgeId = new mongoose.Types.ObjectId();
    const now = new Date();
    await models.EmbeddingProfile.collection.insertOne({
      _id: profileId,
      tenantId: 'tenant-rate',
      ownerUserId: ids.rateOwner,
      scope: 'TENANT_SHARED',
      model: 'fixture-embedding',
      provider: 'openai',
      baseUrl: 'https://fixture.invalid/v1',
      status: 'READY',
      dimensions: 1024,
      embeddingFingerprint: 'fixture-fingerprint',
      createdAt: now,
      updatedAt: now,
    });
    await models.KnowledgeBase.collection.insertOne({
      _id: knowledgeId,
      tenantId: 'tenant-rate',
      ownerUserId: ids.rateOwner,
      scope: 'TENANT_SHARED',
      name: '首次绑定的企业知识库',
      status: 'READY',
      embeddingProfileId: profileId,
      embeddingFingerprint: 'fixture-fingerprint',
      createdAt: now,
      updatedAt: now,
    });
    const currentConfig = await request('ratePeer', '/agent_rate/expanded', 200);
    const savedBindings = await request('ratePeer', '/agent_rate/knowledge-bases', 200, {
      method: 'PUT',
      body: { knowledgeBaseIds: [knowledgeId.toString()], expectedConfigVersion: currentConfig.configVersion ?? 0 },
    });
    assert.deepEqual(
      savedBindings.map(({ id }) => id),
      [knowledgeId.toString()],
    );
    const reopenedBindings = await request('rateOwner', '/agent_rate/knowledge-bases', 200);
    assert.deepEqual(
      reopenedBindings.map(({ id }) => id),
      [knowledgeId.toString()],
    );
    await request('bytePeer', '/agent_rate/knowledge-bases', 404);
    await waitFor(() => ratePeer.messages.length === 2 && rateOwner.messages.length === 2);
    assert.equal(bytePeer.messages.length, 1);
    const beforeRevert = await request('ratePeer', '/agent_rate/expanded', 200);
    await request('ratePeer', '/agent_rate/revert', 200, {
      method: 'POST',
      body: { version_index: 0, expectedConfigVersion: beforeRevert.configVersion ?? 0 },
    });
    await waitFor(() => ratePeer.messages.length === 3);
    await request('ratePeer', '/agent_rate', 200, { method: 'DELETE' });
    await waitFor(() => ratePeer.messages.length === 4);
    await request('rateOwner', '/agent_rate/expanded', 404);
    assert.equal(bytePeer.messages.length, 1);
    const created = await request('bytePeer', '/', 201, {
      method: 'POST',
      body: {
        name: '字节另一位管理员创建',
        instructions: '新提示词',
        provider: 'fixture-provider',
        model: 'fixture-model',
        tools: [],
        skillBindings: [],
        toolExecutionMode: 'SKILL_DERIVED',
      },
    });
    const duplicate = await request('byteOwner', `/${created.id}/duplicate`, 201, {
      method: 'POST',
    });
    await waitFor(() => bytePeer.messages.length === 3);
    const byteInventory = await request('byteOwner', '/api/admin/agent-inventory', 200);
    assert.equal(byteInventory.agents.find(({ id }) => id === created.id).canEdit, true);
    assert.equal(byteInventory.agents.find(({ id }) => id === duplicate.agent.id).canEdit, true);
    await request('byteOwner', `/${created.id}`, 200, { method: 'DELETE' });
    await request('bytePeer', `/${duplicate.agent.id}`, 200, { method: 'DELETE' });
    await waitFor(() => bytePeer.messages.length === 5);
    assert.equal(ratePeer.messages.length, 4);
    for (const observer of observers) {
      for (const frame of observer.messages) {
        assert.equal(frame.split('data: ')[1], '{"type":"AGENT_STATE_CHANGED"}');
      }
    }
    console.log(
      `VERIFIED: ${checks} real HTTP checks; Rate and Byte peer-admin editing; tenant-scoped SSE; model credential preservation; member, foreign tenant and official assistant protection`,
    );
  } finally {
    for (const observer of observers) observer.controller.abort();
    await Promise.all(observers.map((observer) => observer.finished));
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongo.stop();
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
