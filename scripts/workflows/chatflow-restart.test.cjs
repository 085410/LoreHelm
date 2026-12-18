const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const net = require('node:net');
const { test } = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createWorkflowModels } = require('@lorehelm/data-schemas');
const { createChatflowDefinition } = require('@lorehelm/data-provider');
const { createWorkflowService, executeWorkflow } = require('@lorehelm/api');

const actor = { tenantId: 'chatflow-restart-fixture', userId: 'owner' };

function definition() {
  const graph = createChatflowDefinition();
  const [start, input, output, end] = graph.nodes;
  const query = {
    id: 'query',
    name: 'Simulated MCP',
    type: 'mcp',
    config: {
      serverName: 'fixture',
      toolName: 'query',
      contractFingerprint: 'fixture',
      effect: 'read',
    },
    inputs: { text: { kind: 'node', nodeId: input.id, path: 'text' } },
  };
  const waiting = {
    id: 'question',
    name: 'Question',
    type: 'output',
    config: { format: 'structured', waitForReply: { question: 'Continue?' } },
    inputs: { data: { kind: 'node', nodeId: query.id, path: '' } },
  };
  const model = {
    id: 'model',
    name: 'Simulated model',
    type: 'llm',
    config: { prompt: 'Use the saved receipt' },
    inputs: {
      reply: { kind: 'node', nodeId: waiting.id, path: 'reply' },
      evidence: { kind: 'node', nodeId: query.id, path: '' },
    },
  };
  output.inputs = { text: { kind: 'node', nodeId: model.id, path: 'text' } };
  graph.nodes = [start, input, query, waiting, model, output, end];
  graph.edges = graph.nodes
    .slice(1)
    .map((node, index) => ({ source: graph.nodes[index].id, target: node.id }));
  return graph;
}

async function checkReleased(port) {
  const probe = net.createServer().listen(port, '0.0.0.0');
  await once(probe, 'listening');
  await new Promise((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
}

async function worker() {
  await mongoose.connect(process.env.LOREHELM_CHATFLOW_FIXTURE_URI);
  const service = createWorkflowService(mongoose);
  let queryCalls = 0;
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const version = await service.getVersion(actor, body.versionId);
      if (req.url === '/waiting') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(await service.getRun(actor, body.runId)));
        return;
      }
      const sent = [];
      const result = await executeWorkflow({
        version,
        identity: body.identity,
        input: body.input,
        resume: body.resume,
        repository: service.repository,
        onOutput: (node, output) => sent.push({ nodeId: node.id, output }),
        adapters: {
          authorize: async () => {},
          mcp: async () => {
            queryCalls += 1;
            return { aqi: 48, city: '武汉', date: '2026-11-05' };
          },
          llm: async (_node, ctx) => ({
            text: `${ctx.inputs.reply}: ${ctx.inputs.evidence.city} AQI=${ctx.inputs.evidence.aqi}`,
          }),
        },
      });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ result, sent, queryCalls }));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  }).listen(0, '0.0.0.0');
  await once(server, 'listening');
  process.send({ port: server.address().port });
  process.once('SIGTERM', async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    process.exit(0);
  });
}

if (process.argv.includes('--worker')) {
  worker().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  test('Chatflow resumes across independent server processes without replaying the simulated MCP', async () => {
    const mongo = await MongoMemoryServer.create({ instance: { ip: '0.0.0.0' } });
    const mongoPort = mongo.instanceInfo.port;
    let child;
    let port;
    const stop = async () => {
      if (!child) return;
      const exiting = once(child, 'exit');
      child.kill('SIGTERM');
      const [exitCode] = await exiting;
      child = undefined;
      assert.equal(exitCode, 0);
      await checkReleased(port);
    };
    const start = async () => {
      child = fork(__filename, ['--worker'], {
        env: { ...process.env, LOREHELM_CHATFLOW_FIXTURE_URI: mongo.getUri() },
      });
      const [ready] = await Promise.race([
        once(child, 'message'),
        once(child, 'exit').then(([exitCode]) => {
          throw new Error(`Fixture server exited: ${exitCode}`);
        }),
      ]);
      port = ready.port;
    };
    const post = async (path, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    try {
      await mongoose.connect(mongo.getUri());
      const service = createWorkflowService(mongoose, {
        preparePublication: async (_actor, graph) => graph,
      });
      const draft = await service.saveDraft(actor, {
        name: 'Process restart fixture',
        definition: definition(),
      });
      const version = await service.publish(actor, {
        workflowId: draft.workflowId,
        expectedRevision: draft.revision,
      });
      const identity = {
        ...actor,
        assistantId: 'fixture',
        conversationId: randomUUID(),
        messageId: randomUUID(),
        chatTurnId: randomUUID(),
      };
      await start();
      const first = await post('/run', {
        versionId: version.versionId,
        identity,
        input: { text: '查询武汉 AQI' },
      });
      assert.equal(first.result.status, 'WAITING_INPUT');
      assert.equal(first.queryCalls, 1);
      assert.deepEqual(
        first.sent.map((message) => message.nodeId),
        ['question'],
      );
      await stop();
      await start();
      const waiting = await post('/waiting', {
        versionId: version.versionId,
        runId: first.result.runId,
      });
      assert.equal(waiting.status, 'WAITING_INPUT');
      assert.equal(waiting.deliveryMessageId, identity.messageId);
      const resumed = await post('/run', {
        versionId: waiting.versionId,
        identity: {
          ...identity,
          messageId: randomUUID(),
          chatTurnId: randomUUID(),
          chatReplyTo: waiting.deliveryMessageId,
        },
        input: {},
        resume: {
          runId: waiting.runId,
          expectedRevision: waiting.waiting.revision,
          input: { reply: '继续分析' },
        },
      });
      assert.equal(resumed.result.runId, waiting.runId);
      assert.equal(resumed.result.status, 'SUCCEEDED');
      assert.deepEqual(resumed.result.output, { text: '继续分析: 武汉 AQI=48' });
      assert.equal(resumed.queryCalls, 0);
      assert.deepEqual(
        resumed.sent.map((message) => message.nodeId),
        ['output'],
      );
      assert.equal(
        await createWorkflowModels(mongoose).Node.countDocuments({
          ...actor,
          runId: waiting.runId,
          nodeId: 'query',
          status: 'SUCCEEDED',
        }),
        1,
      );
    } finally {
      await stop();
      await mongoose.disconnect();
      await mongo.stop();
      await checkReleased(mongoPort);
    }
  });
}
