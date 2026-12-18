import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const JSZip = createRequire(import.meta.url)('jszip');
const types = {
  type: 'object',
  properties: {
    province: { type: 'string' },
    city: { type: 'string' },
    period: { type: 'string' },
  },
  required: ['province', 'city', 'period'],
  additionalProperties: false,
};
const noiseValues = [65, 70, 60];
const averageDb = Number(
  (
    10 *
    Math.log10(noiseValues.reduce((sum, value) => sum + 10 ** (value / 10), 0) / noiseValues.length)
  ).toFixed(4),
);
const literal = (value) => ({ kind: 'literal', value });
const from = (nodeId, path = '') => ({ kind: 'node', nodeId, path });
const model = (model) => ({
  provider: 'WorkbenchFixture',
  model,
  model_parameters: { useResponsesApi: false, max_tokens: 1024 },
});
const agent = (id, name, prompt, inputs, tools = [], extra = {}) => ({
  id,
  name,
  type: 'agent',
  inputs,
  config: {
    model: model(`v2-${id}`),
    prompt,
    promptRole: 'task',
    tools,
    knowledgeBaseIds: [],
    maxIterations: 4,
    maxToolCalls: tools.length ? 2 : 0,
    timeoutMs: 30000,
    ...extra,
  },
});
export function installV2Fixtures(mcp, z) {
  const state = { calls: [], models: [], revoked: new Set() };
  const definitions = [
    {
      server: 'air-hubei-fixture',
      name: 'air_hubei_hotspots',
      title: '湖北空气质量（合成测试）',
      description: '只读空气质量高值热点；不提供噪声数据',
      inputSchema: types,
      outputSchema: {
        type: 'object',
        properties: {
          province: { type: 'string' },
          city: { type: 'string' },
          period: { type: 'string' },
          hotspots: {
            type: 'array',
            items: {
              type: 'object',
              properties: { station: { type: 'string' }, aqi: { type: 'number' } },
              required: ['station', 'aqi'],
            },
          },
          evidenceId: { type: 'string' },
        },
        required: ['province', 'city', 'period', 'hotspots', 'evidenceId'],
        additionalProperties: false,
      },
    },
    {
      server: 'air-hunan-fixture',
      name: 'air_hunan_hotspots',
      title: '湖南空气质量（合成测试）',
      description: '只读空气质量高值热点；不提供噪声数据',
      inputSchema: types,
      outputSchema: {
        type: 'object',
        properties: {
          region: { type: 'string' },
          city: { type: 'string' },
          period: { type: 'string' },
          records: {
            type: 'array',
            items: {
              type: 'object',
              properties: { station: { type: 'string' }, aqi: { type: 'number' } },
              required: ['station', 'aqi'],
            },
          },
          evidenceId: { type: 'string' },
        },
        required: ['region', 'city', 'period', 'records', 'evidenceId'],
        additionalProperties: false,
      },
    },
    {
      server: 'noise-fixture',
      name: 'query_noise_records',
      title: '噪声数据（合成测试）',
      description: '只读合成监测记录，单位 dB(A)',
      inputSchema: {
        type: 'object',
        properties: { city: { type: 'string' }, period: { type: 'string' } },
        required: ['city', 'period'],
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: {
          city: { type: 'string' },
          period: { type: 'string' },
          values: { type: 'array', items: { type: 'number' } },
          evidenceId: { type: 'string' },
        },
        required: ['city', 'period', 'values', 'evidenceId'],
        additionalProperties: false,
      },
    },
    {
      server: 'noise-fixture',
      name: 'verify_noise_statistics',
      title: '核对噪声统计（合成测试）',
      description: '核对能量平均声级，不修改业务记录',
      inputSchema: {
        type: 'object',
        properties: { averageDb: { type: 'number' } },
        required: ['averageDb'],
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: { verified: { type: 'boolean' } },
        required: ['verified'],
        additionalProperties: false,
      },
    },
  ];
  for (const tool of definitions) {
    const inputSchema = tool.name.includes('air_')
      ? { province: z.string(), city: z.string(), period: z.string() }
      : tool.name === 'query_noise_records'
        ? { city: z.string(), period: z.string() }
        : { averageDb: z.number() };
    mcp.registerTool(tool.name, { description: tool.description, inputSchema }, async (input) => {
      state.calls.push({ server: tool.server, operation: tool.name, input });
      let structuredContent;
      if (tool.name === 'verify_noise_statistics') {
        assert(Math.abs(input.averageDb - averageDb) < 0.001);
        structuredContent = { verified: true };
      } else if (tool.name === 'query_noise_records')
        structuredContent = { ...input, values: noiseValues, evidenceId: 'synthetic-noise-v2' };
      else {
        assert.equal(input.province, tool.server.includes('hubei') ? '湖北' : '湖南');
        const records = [{ station: '合成站点', aqi: 180 }];
        structuredContent = tool.server.includes('hubei')
          ? { ...input, hotspots: records, evidenceId: 'synthetic-air-hubei-v2' }
          : {
              region: input.province,
              city: input.city,
              period: input.period,
              records,
              evidenceId: 'synthetic-air-hunan-v2',
            };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
        structuredContent,
      };
    });
  }
  return {
    state,
    definitions,
    models: [
      'v2-extract',
      'v2-noise_extract',
      'v2-analysis',
      'v2-noise_analysis',
      'v2-noise_report',
    ],
    handleModel(body, res, complete, stream) {
      if (!body.model?.startsWith('v2-')) return false;
      const content = JSON.stringify(body.messages);
      assert(!content.includes('V2_UI_GREETING'));
      state.models.push({
        model: body.model,
        tools: (body.tools ?? []).map((tool) => tool.function.name),
        inputContext: content.includes('V2_INPUT_ONLY'),
        outputContext: content.includes('V2_OUTPUT_ONLY'),
        goal: content.includes('V2_GOAL'),
        constraints: content.includes('V2_CONSTRAINT'),
      });
      if (body.model === 'v2-noise_extract') {
        assert(body.stream);
        assert(content.includes('V2_INPUT_ONLY'));
        assert(!content.includes('V2_OUTPUT_ONLY'));
        stream(res, body.model, JSON.stringify({ city: '武汉', period: '2026-10' }));
        return true;
      }
      if (body.model === 'v2-extract') {
        assert(body.stream);
        assert(content.includes('V2_INPUT_ONLY'));
        assert(!content.includes('V2_OUTPUT_ONLY'));
        const province = content.includes('广东')
          ? '广东'
          : content.includes('湖南')
            ? '湖南'
            : '湖北';
        stream(
          res,
          body.model,
          JSON.stringify({
            province,
            city: province === '湖南' ? '长沙' : '武汉',
            period: '2026-10',
          }),
        );
        return true;
      }
      assert(!body.stream);
      assert(!content.includes('V2_INPUT_ONLY'));
      if (body.model === 'v2-analysis') {
        assert.deepEqual(
          body.tools.map((tool) => tool.function.name),
          ['request_input'],
        );
        complete(res, body.model, {
          role: 'assistant',
          content: '合成空气质量热点：AQI 180；来源为对应省份的合成证据，非真实业务结论。',
        });
        return true;
      }
      if (body.model === 'v2-noise_analysis') {
        assert.deepEqual(
          body.tools.map((tool) => tool.function.name),
          ['tool_1', 'request_input'],
        );
        assert(content.includes(String(averageDb)));
        if (body.messages.at(-1).role !== 'tool')
          complete(
            res,
            body.model,
            {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: randomUUID(),
                  type: 'function',
                  function: { name: 'tool_1', arguments: JSON.stringify({ averageDb }) },
                },
              ],
            },
            'tool_calls',
          );
        else
          complete(res, body.model, {
            role: 'assistant',
            content: JSON.stringify({
              averageDb,
              city: '武汉',
              period: '2026-10',
              evidenceId: 'synthetic-noise-v2',
            }),
          });
        return true;
      }
      assert.equal(body.model, 'v2-noise_report');
      assert(content.includes('V2_OUTPUT_ONLY'));
      assert.deepEqual(
        body.tools.map((tool) => tool.function.name),
        ['request_input'],
      );
      complete(res, body.model, {
        role: 'assistant',
        content: JSON.stringify({
          title: '噪声分析报告（合成测试）',
          sections: [
            {
              heading: '统计结果',
              paragraphs: [
                `武汉；2026-10；能量平均声级 ${averageDb} dB(A)。原始样本 65、70、60 dB(A)。`,
                `数据来源：synthetic-noise-v2，仅用于执行链路验收。`,
              ],
            },
          ],
        }),
      });
      return true;
    },
  };
}
export async function runV2Scenarios({
  api,
  fixture,
  apiPort,
  root,
  writeFile,
  mongoose,
  tenantStorage,
  actor,
}) {
  const evidence = {
    testClass:
      '真实 HTTP/MCP SDK、执行器、Mongo、现有 gVisor Python 与 Word/PDF；模型与业务数据为明确标注 fixture',
    air: [],
    noise: null,
    nodeTest: null,
    permissions: null,
  };
  const ref = (server, operation) => ({ source: 'mcp', resourceId: server, operation });
  const out = (inputs, format = 'combined') => ({
    id: 'end',
    name: '结束',
    type: 'output',
    config: { format },
    inputs,
  });
  const prepare = async (name, definition) => {
    const agent = await api('/api/agents?mcpAuthoringMode=personal', 'POST', {
      name,
      instructions: '',
      tools: [],
    });
    const saved = (await api('/api/workflows', 'POST', { name, definition })).workflow;
    const route = `/api/workflows/agents/${agent.id}/workbench`;
    let workbench = (await api(route)).workbench;
    workbench = (
      await api(route, 'PUT', {
        expectedRevision: workbench.revision,
        config: {
          ...workbench.config,
          name,
          promptContextVersion: 2,
          greeting: 'V2_UI_GREETING',
          prompts: {
            goal: 'V2_GOAL：完成合成业务验收',
            workflowInstructions: 'V2_INPUT_ONLY：按结构化输出契约提取输入，不改写字段。',
            outputPreferences: 'V2_OUTPUT_ONLY：中文报告并说明合成证据。',
            constraints: 'V2_CONSTRAINT：仅使用授权资源，不编造业务数据。',
          },
          promptBindings: {
            goalNodeIds: ['deleted_node'],
            inputNodeIds: [],
            outputNodeIds: [],
            constraintNodeIds: [],
          },
          workflow: { kind: 'draft', workflowId: saved.workflowId, revision: saved.revision },
        },
      })
    ).workbench;
    return { agent, saved, route, workbench };
  };
  const air = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: '开始',
        type: 'start',
        inputs: {},
        config: { fields: [] },
        position: { x: 30, y: 250 },
      },
      {
        id: 'extract',
        name: '地区和时间参数解析',
        type: 'llm',
        inputs: { message: { kind: 'input', path: 'text' } },
        config: {
          model: model('v2-extract'),
          promptRole: 'parameter_extraction',
          prompt: '按用户文字提取省份、城市和期间：{{message}}',
          outputSchema: types,
        },
        position: { x: 310, y: 250 },
      },
      {
        id: 'region',
        name: '湖南或湖北',
        type: 'condition',
        inputs: {
          province: from('extract', 'data.province'),
          hubei: literal('湖北'),
          hunan: literal('湖南'),
        },
        config: {
          operator: 'equals',
          branches: [
            { id: 'hubei', label: '湖北', operator: 'equals', left: 'province', right: 'hubei' },
            { id: 'hunan', label: '湖南', operator: 'equals', left: 'province', right: 'hunan' },
          ],
        },
        position: { x: 590, y: 250 },
      },
      ...['hubei', 'hunan'].map((province, index) => ({
        id: province,
        name: index ? '湖南空气质量 MCP' : '湖北空气质量 MCP',
        type: 'tool',
        inputs: {
          province: from('extract', 'data.province'),
          city: from('extract', 'data.city'),
          period: from('extract', 'data.period'),
        },
        config: { tool: ref(`air-${province}-fixture`, `air_${province}_hotspots`) },
        position: { x: 880, y: 80 + index * 230 },
      })),
      {
        id: 'unsupported',
        name: '拒绝不支持地区',
        type: 'data',
        inputs: { value: from('extract', 'data.province') },
        config: { operation: 'cast', targetType: 'object' },
        position: { x: 880, y: 540 },
      },
      {
        id: 'normalize',
        name: '数据结构规范化',
        type: 'data',
        inputs: {
          value: {
            kind: 'branch',
            sources: [
              { nodeId: 'hubei', path: 'structuredContent' },
              { nodeId: 'normalize_hunan', path: '' },
            ],
          },
        },
        config: {
          operation: 'map',
          fields: [
            { target: 'city', source: 'value.city' },
            { target: 'period', source: 'value.period' },
            { target: 'evidenceId', source: 'value.evidenceId' },
            { target: 'hotspots', source: 'value.hotspots' },
          ],
        },
        position: { x: 1170, y: 250 },
      },
      {
        id: 'normalize_hunan',
        name: '湖南字段映射',
        type: 'data',
        inputs: { value: from('hunan', 'structuredContent') },
        config: {
          operation: 'map',
          fields: [
            { target: 'province', source: 'value.region' },
            { target: 'city', source: 'value.city' },
            { target: 'period', source: 'value.period' },
            { target: 'evidenceId', source: 'value.evidenceId' },
            { target: 'hotspots', source: 'value.records' },
          ],
        },
        position: { x: 1170, y: 500 },
      },
      agent(
        'analysis',
        '热点分析智能体',
        '基于规范化的空气质量热点形成结论；输入 {{data}}',
        { data: from('normalize') },
        [],
        { promptRole: 'report' },
      ),
      out({ text: from('analysis', 'text'), data: from('normalize') }),
    ],
    edges: [
      { source: 'start', target: 'extract' },
      { source: 'extract', target: 'region' },
      ...['hubei', 'hunan'].map((id) => ({ source: 'region', target: id, sourceHandle: id })),
      { source: 'region', target: 'unsupported', sourceHandle: 'else' },
      { source: 'unsupported', target: 'end' },
      { source: 'hubei', target: 'normalize' },
      { source: 'hunan', target: 'normalize_hunan' },
      { source: 'normalize_hunan', target: 'normalize' },
      { source: 'normalize', target: 'analysis' },
      { source: 'analysis', target: 'end' },
    ],
  };
  air.nodes.find((node) => node.id === 'analysis').position = { x: 1450, y: 250 };
  air.nodes.find((node) => node.id === 'end').position = { x: 1730, y: 250 };
  const airApp = await prepare('空气质量高值热点分析 · V2 合成测试', air);
  await writeFile(
    `${root}/docs/evidence/LoreHelm_v2_air_workflow_fixture.json`,
    JSON.stringify(air, null, 2),
  );
  for (const province of ['湖北', '湖南', '广东']) {
    const before = fixture.state.calls.length;
    const result = await api(`${airApp.route}/debug`, 'POST', {
      expectedRevision: airApp.workbench.revision,
      text: `${province} 2026-10 空气质量高值热点`,
    });
    assert.equal(result.status, province === '广东' ? 'FAILED' : 'SUCCEEDED', result.errorCode);
    const steps = (await api(`/api/workflows/runs/${result.runId}/nodes`)).nodes;
    const chosen = steps.find((node) => node.nodeId === 'region').output.branch;
    assert.equal(chosen, province === '湖北' ? 'hubei' : province === '湖南' ? 'hunan' : 'else');
    const calls = fixture.state.calls.slice(before);
    assert.equal(calls.length, province === '广东' ? 0 : 1);
    evidence.air.push({
      province,
      runId: result.runId,
      status: result.status,
      chosen,
      calls,
      steps,
    });
  }
  const published = (
    await api(`${airApp.route}/publish`, 'POST', { expectedRevision: airApp.workbench.revision })
  ).workbench;
  const single = await api(`${airApp.route}/node-test`, 'POST', {
    expectedRevision: published.revision,
    workflowId: airApp.saved.workflowId,
    workflowRevision: airApp.saved.revision,
    nodeId: 'normalize',
    inputs: {
      value: { city: '武汉', period: '2026-10', evidenceId: 'single-node-synthetic', hotspots: [] },
    },
  });
  assert.equal(single.status, 'SUCCEEDED', single.errorCode);
  evidence.nodeTest = {
    runId: single.runId,
    status: single.status,
    steps: (await api(`/api/workflows/runs/${single.runId}/nodes`)).nodes,
  };
  fixture.state.revoked.add('air-hubei-fixture');
  const deniedResponse = await fetch(`http://127.0.0.1:${apiPort}${airApp.route}/debug`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: published.revision, text: '湖北 2026-10' }),
  });
  assert.equal(deniedResponse.status, 403);
  const denied = await deniedResponse.json();
  fixture.state.revoked.clear();
  const foreign = await fetch(
    `http://127.0.0.1:${apiPort}/api/workflows/runs/${single.runId}/nodes`,
    { headers: { 'x-fixture-user': 'other' } },
  );
  assert([403, 404].includes(foreign.status));
  evidence.permissions = { revoked: denied.error, foreignAudit: foreign.status };
  const word = (await api('/api/workflows/tool-catalog')).tools.find(
    (tool) => tool.ref.operation === 'word.generate',
  );
  assert.equal(word.dependency.status, 'READY');
  const noise = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'start',
        name: '地区和期间',
        type: 'start',
        inputs: {},
        config: {
          fields: [
            { name: 'city', label: '城市', type: 'string', required: true },
            { name: 'period', label: '期间', type: 'string', required: true },
          ],
        },
      },
      {
        id: 'noise_extract',
        name: '噪声参数提取',
        type: 'llm',
        inputs: { city: from('start', 'city'), period: from('start', 'period') },
        config: {
          model: model('v2-noise_extract'),
          promptRole: 'parameter_extraction',
          prompt: '规范化城市 {{city}} 与期间 {{period}}，返回 city、period。',
          outputSchema: {
            type: 'object',
            properties: { city: { type: 'string' }, period: { type: 'string' } },
            required: ['city', 'period'],
            additionalProperties: false,
          },
        },
      },
      {
        id: 'query',
        name: '噪声 MCP 查询',
        type: 'tool',
        config: { tool: ref('noise-fixture', 'query_noise_records') },
        inputs: {
          city: from('noise_extract', 'data.city'),
          period: from('noise_extract', 'data.period'),
        },
      },
      {
        id: 'compute',
        name: '噪声能量平均计算',
        type: 'python',
        inputs: { records: from('query', 'structuredContent') },
        config: {
          code: 'import json, math\nr=inputs["records"]\na=10*math.log10(sum(10**(v/10) for v in r["values"])/len(r["values"]))\nprint(json.dumps({"averageDb": round(a,4),"city":r["city"],"period":r["period"],"evidenceId":r["evidenceId"]}))',
          outputSchema: {
            type: 'object',
            properties: {
              averageDb: { type: 'number' },
              city: { type: 'string' },
              period: { type: 'string' },
              evidenceId: { type: 'string' },
            },
            required: ['averageDb', 'city', 'period', 'evidenceId'],
            additionalProperties: false,
          },
        },
      },
      agent(
        'noise_analysis',
        '统计分析智能体',
        '核对 {{data}} 的能量平均声级，调用核对工具后只返回 JSON',
        { data: from('compute') },
        [ref('noise-fixture', 'verify_noise_statistics')],
        {
          outputSchema: {
            type: 'object',
            properties: {
              averageDb: { type: 'number' },
              city: { type: 'string' },
              period: { type: 'string' },
              evidenceId: { type: 'string' },
            },
            required: ['averageDb', 'city', 'period', 'evidenceId'],
            additionalProperties: false,
          },
        },
      ),
      agent(
        'noise_report',
        '报告智能体',
        '将 {{data}} 组织为含 title 和 sections 的结构化报告，保留证据 ID',
        { data: from('noise_analysis', 'data') },
        [],
        {
          promptRole: 'report',
          outputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              sections: { type: 'array', items: { type: 'object' } },
            },
            required: ['title', 'sections'],
            additionalProperties: false,
          },
        },
      ),
      {
        id: 'document',
        name: 'Word 与 PDF 技能插件',
        type: 'tool',
        config: { tool: word.ref },
        inputs: {
          title: from('noise_report', 'data.title'),
          sections: from('noise_report', 'data.sections'),
          format: literal('docx+pdf'),
          filename: literal('noise-v2-fixture.docx'),
        },
      },
      out({
        text: literal('噪声分析完成（合成测试）；真实 Word/PDF 文件已生成。'),
        data: from('compute'),
        files: from('document', 'artifacts'),
      }),
    ],
    edges: [
      ['start', 'noise_extract'],
      ['noise_extract', 'query'],
      ['query', 'compute'],
      ['compute', 'noise_analysis'],
      ['noise_analysis', 'noise_report'],
      ['noise_report', 'document'],
      ['document', 'end'],
    ].map(([source, target]) => ({ source, target })),
  };
  noise.nodes.forEach((node, index) => (node.position = { x: 32 + index * 280, y: 120 }));
  const noiseApp = await prepare('噪声分析报告 · V2 合成测试', noise);
  await writeFile(
    `${root}/docs/evidence/LoreHelm_v2_noise_workflow_fixture.json`,
    JSON.stringify(noise, null, 2),
  );
  const waiting = await api(`${noiseApp.route}/debug`, 'POST', {
    expectedRevision: noiseApp.workbench.revision,
    text: '请生成噪声分析报告',
    input: { city: '武汉' },
  });
  assert.equal(waiting.status, 'WAITING_INPUT');
  const result = await api(`${noiseApp.route}/debug`, 'POST', {
    expectedRevision: noiseApp.workbench.revision,
    text: '2026-10',
    conversationId: waiting.conversationId,
    resume: {
      runId: waiting.runId,
      expectedRevision: waiting.waiting.revision,
      input: { period: '2026-10' },
    },
  });
  assert.equal(result.status, 'SUCCEEDED', result.errorCode);
  assert.equal(result.files.length, 2);
  const files = [];
  for (const file of result.files) {
    const response = await fetch(`http://127.0.0.1:${apiPort}${file.filepath}`);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, file.bytes);
    let content;
    if (file.filename.endsWith('.docx')) {
      const zip = await JSZip.loadAsync(bytes);
      content = await zip.file('word/document.xml').async('string');
    } else {
      content = execFileSync('pdftotext', ['-', '-'], { input: bytes, encoding: 'utf8' });
    }
    assert(content.includes(String(averageDb)));
    assert(content.includes('synthetic-noise-v2'));
    assert(content.includes('武汉'));
    files.push({
      contentVerified: true,
      fileId: file.file_id,
      filename: file.filename,
      bytes: file.bytes,
    });
  }
  const message = await tenantStorage.run(actor, () =>
    mongoose.models.Message.findOne({
      messageId: result.files[0].message,
      tenantId: actor.tenantId,
    }).lean(),
  );
  assert.equal(message.attachments.length, 2);
  const noisePublished = (
    await api(`${noiseApp.route}/publish`, 'POST', {
      expectedRevision: noiseApp.workbench.revision,
    })
  ).workbench;
  evidence.noise = {
    assistantId: noiseApp.agent.id,
    workflowId: noiseApp.saved.workflowId,
    runId: result.runId,
    status: result.status,
    waitingRunId: waiting.runId,
    files,
    averageDb,
    publication: noisePublished.published,
    steps: (await api(`/api/workflows/runs/${result.runId}/nodes`)).nodes,
  };
  evidence.airAssistantId = airApp.agent.id;
  evidence.airWorkflowId = airApp.saved.workflowId;
  evidence.airPublication = published.published;
  evidence.models = fixture.state.models;
  evidence.calls = fixture.state.calls;
  return evidence;
}
