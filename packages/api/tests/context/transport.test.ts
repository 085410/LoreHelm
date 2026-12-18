import { execFileSync } from 'node:child_process';

/** Node's native loader handles the provider ESM dependencies of the compiled MCP runtime. */
function verify(body: string): void {
  const script = `
    const assert = require('node:assert/strict');
    const { Response } = require('undici');
    const { guardMCPStreamableHTTPResponse: guard } = require('@lorehelm/api');
    (async () => { ${body} })().then(() => { console.log('VERIFIED'); process.exit(0); })
      .catch(error => { console.error(error); process.exit(1); });
  `;
  expect(
    execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 15000 }),
  ).toContain('VERIFIED');
}
describe('MCP transport context guard', () => {
  test('preserves SSE event types, multiline data and Unicode across fragmented line endings', () => {
    verify(String.raw`
      const { createParser } = require('eventsource-parser');
      for (const newline of ['\n', '\r\n', '\r']) {
        const body = ['event: endpoint', 'data: /messages/?session_id=fixture', '',
          'event: message', 'data: first', 'data: 天气', '', ''].join(newline);
        const bytes = new TextEncoder().encode(body);
        for (const chunkSize of [1, 7, bytes.length]) {
          const response = new Response(new ReadableStream({start(controller) {
            for (let i = 0; i < bytes.length; i += chunkSize) {
              controller.enqueue(bytes.slice(i, i + chunkSize));
            }
            controller.close();
          }}), {headers:{'content-type':'text/event-stream'}});
          const guarded = await guard(response, {logPrefix:'fixture',method:'GET',url:'https://fixture.invalid'});
          const events = [];
          const parser = createParser({onEvent: event => events.push(event)});
          const decoder = new TextDecoder();
          for await (const chunk of guarded.body) parser.feed(decoder.decode(chunk, {stream:true}));
          parser.feed(decoder.decode());
          assert.deepEqual(events.map(({event, data}) => ({event, data})), [
            {event:'endpoint', data:'/messages/?session_id=fixture'},
            {event:'message', data:'first\n天气'},
          ]);
        }
      }
    `);
  });
  test('catalog diagnostics initialize and discover tools through real SDK SSE transports with CRLF', () => {
    verify(String.raw`
      const { createServer } = require('node:http');
      const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
      const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
      const { ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
      const { testPlatformMCPCatalogConnection } = require('@lorehelm/api');
      const sessions = new Map();
      const server = createServer(async (req, res) => {
        try {
          if (req.method === 'GET' && req.url === '/sse') {
            const write = res.write.bind(res);
            res.write = (chunk) => write(typeof chunk === 'string' ? chunk.replace(/\n/g, '\r\n') : chunk);
            const transport = new SSEServerTransport('/messages', res);
            const mcp = new Server({name:'fixture',version:'1.0'}, {capabilities:{tools:{}}});
            mcp.setRequestHandler(ListToolsRequestSchema, async () => ({tools:[{
              name:'weather', description:'Weather fixture', inputSchema:{type:'object'},
              outputSchema:{type:'object',properties:{result:{type:'string'}},required:['result']},
            }, {
              name:'optional_schema', inputSchema:{type:'object'},
            }]}));
            sessions.set(transport.sessionId, mcp);
            await mcp.connect(transport);
            sessions.set(transport.sessionId, {mcp, transport});
            return;
          }
          const id = new URL(req.url, 'http://localhost').searchParams.get('sessionId');
          const session = sessions.get(id);
          if (req.method === 'POST' && session?.transport) {
            await session.transport.handlePostMessage(req, res);
            return;
          }
          res.writeHead(404).end();
        } catch (error) {
          res.destroy(error);
        }
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;
      try {
        const result = await testPlatformMCPCatalogConnection({
          catalogId:'fixture', catalogKey:'fixture',
          config:{type:'sse',url:'http://127.0.0.1:'+port+'/sse',timeout:2000,initTimeout:2000},
          allowedAddresses:['127.0.0.1'], validateNetworkPolicy:async () => {},
        });
        assert.equal(result.success, true, JSON.stringify(result));
        assert.equal(result.initialization.success, true);
        assert.equal(result.toolDiscovery.count, 2);
        assert.equal(result.toolDiscovery.tools[0].name, 'weather');
        assert.deepEqual(result.toolDiscovery.tools[0].outputSchema, {
          type:'object',properties:{result:{type:'string'}},required:['result'],
        });
        assert.equal(Object.hasOwn(result.toolDiscovery.tools[1], 'outputSchema'), false);
      } finally {
        for (const session of sessions.values()) await (session.mcp ?? session).close();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      const probe = createServer();
      await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(port, '127.0.0.1', resolve);
      });
      await new Promise(resolve => probe.close(resolve));
    `);
  });
  test('accepts a 16 MiB HTTP body and rejects one extra byte', () => {
    verify(`
      delete process.env.MCP_STREAMABLE_HTTP_MAX_RESPONSE_BYTES;
      const limit = 16 * 1024 * 1024;
      const context = {logPrefix:'fixture',method:'POST',url:'https://fixture.invalid'};
      const json = (size) => new Response('x'.repeat(size), {headers:{'content-type':'application/json'}});
      const accepted = await guard(json(limit), context);
      assert.equal((await accepted.arrayBuffer()).byteLength, limit);
      process.env.MCP_STREAMABLE_HTTP_MAX_RESPONSE_BYTES = String(limit * 2);
      const guarded = await guard(json(limit + 1), context);
      await assert.rejects(guarded.text(), /exceeded byte limit/);
    `);
  });
  test('accepts one MCP SSE line above the former limits and honors a lower line override', () => {
    verify(String.raw`
      delete process.env.MCP_STREAMABLE_HTTP_MAX_RESPONSE_BYTES;
      delete process.env.MCP_STREAMABLE_HTTP_MAX_LINE_BYTES;
      const payload = 'data: '+JSON.stringify({result:'x'.repeat(9 * 1024 * 1024)})+'\n\n';
      const response = () => new Response(payload, {headers:{'content-type':'text/event-stream'}});
      const context = {logPrefix:'fixture',method:'POST',url:'https://fixture.invalid'};
      const accepted = await guard(response(), context);
      assert.equal((await accepted.arrayBuffer()).byteLength, payload.length);
      process.env.MCP_STREAMABLE_HTTP_MAX_LINE_BYTES = String(8 * 1024 * 1024);
      const lowered = await guard(response(), context);
      await assert.rejects(lowered.text(), /oversized SSE line/);
    `);
  });
  test('long-lived SSE permits many bounded events without counting the entire connection as one response', () => {
    verify(String.raw`
      const event = 'data: '+JSON.stringify({ok:'x'.repeat(1024*1024)})+'\n\n';
      const response = new Response(event.repeat(17), {headers:{'content-type':'text/event-stream'}});
      const guarded = await guard(response, {logPrefix:'fixture',method:'GET',url:'https://fixture.invalid'});
      assert.equal((await guarded.text()).length, event.length*17);
    `);
  });
  test('SSE limits a multiline event before the SDK accumulates an unbounded object', () => {
    verify(String.raw`
      const line='data: '+'x'.repeat(1024*1024)+'\n';
      delete process.env.MCP_STREAMABLE_HTTP_MAX_RESPONSE_BYTES;
      delete process.env.MCP_STREAMABLE_HTTP_MAX_LINE_BYTES;
      const response = new Response(line.repeat(17)+'\n', {headers:{'content-type':'text/event-stream'}});
      const guarded = await guard(response, {logPrefix:'fixture',method:'GET',url:'https://fixture.invalid'});
      await assert.rejects(guarded.text(), /exceeded byte limit/);
    `);
  });
});
