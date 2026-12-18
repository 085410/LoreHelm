import { randomUUID, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { SkillExecutorClient } from '../../src/sandbox/client';
import {
  WORKFLOW_PRESENTATION_CODE,
  WORKFLOW_PRESENTATION_VERSION,
  WORKFLOW_PRESENTATION_DIGEST,
} from '../../src/workflows/presentations';
import {
  createBuiltinWorkflowTools,
  prepareBuiltinWorkflowTool,
} from '../../src/workflows/plugins';
import type { SandboxBinding } from '../../src/sandbox/contract';

const run = process.env.RATEWEAVE_REAL_DOCUMENTS === 'true' ? test : test.skip;
run(
  'real existing Sandbox internally generates and self-checks PPTX while unsupported export remains unavailable',
  async () => {
    const client = new SkillExecutorClient();
    const health = await client.health();
    expect(health?.ready).toBe(true);
    const descriptor = createBuiltinWorkflowTools({ canExecute: true, health }).find(
      (tool) => tool.ref.resourceId === 'presentations',
    )!;
    expect(descriptor.dependency).toEqual({
      status: 'UNAVAILABLE',
      reason: 'WORKFLOW_PRESENTATION_EXPORT_UNAVAILABLE',
    });
    await expect(
      prepareBuiltinWorkflowTool(
        { source: 'builtin', resourceId: 'presentations', operation: 'pptx.generate' },
        async () => undefined,
        client,
      ),
    ).rejects.toMatchObject({ code: 'WORKFLOW_PRESENTATION_EXPORT_UNAVAILABLE' });
    const id = randomUUID();
    const directory = resolve(__dirname, '../../../../output/RateWeave_plugins_20261030', id);
    const binding: SandboxBinding = {
      tenantId: 'rateweave-presentation-fixture',
      userId: 'fixture-user',
      requestId: id,
      conversationId: id,
      messageId: id,
      installationId: 'workflow-presentation-fixture',
      packageId: 'builtin-presentations',
      version: WORKFLOW_PRESENTATION_VERSION,
      digest: WORKFLOW_PRESENTATION_DIGEST,
      profile: 'python-doc-v1',
      imageId: health!.imageId!,
    };
    const packet = (path: string, bytes: Buffer) => ({
      path,
      bytes: bytes.toString('base64'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const receipt = {
      fixture: true,
      imageId: binding.imageId,
      isolation: health!.isolation,
      boundary: health!.boundary,
      scriptDigest: WORKFLOW_PRESENTATION_DIGEST,
      internalGeneration: false,
      actualPptxExport: false,
      actualPptxFileRefs: 0,
      actualLayoutPreview: false,
      blockingReason: descriptor.dependency.reason,
      jobClosed: false,
    };
    try {
      await client.create({
        jobId: id,
        binding,
        profile: binding.profile,
        packageFiles: [packet('presentation.py', Buffer.from(WORKFLOW_PRESENTATION_CODE))],
        inputs: [
          packet(
            'presentation.json',
            Buffer.from(
              JSON.stringify({
                title: '受控演示文稿验证',
                slides: [
                  {
                    title: '武汉区域统计',
                    bullets: ['受控样本共四条。', '汇总值由上游固定计算节点提供。'],
                  },
                  {
                    title: '证据范围',
                    bullets: [
                      '使用合成数据，不包含真实业务信息。',
                      '本次只验证沙箱内部生成，不导出文件。',
                    ],
                  },
                ],
              }),
            ),
          ),
        ],
      });
      const result = await client.execute(id, {
        binding,
        toolCallId: 'internal-pptx-generator-probe',
        code: "exec(compile(open('/skill/presentation.py', encoding='utf-8').read(), '/skill/presentation.py', 'exec'))",
        inputs: [],
        outputs: [],
      });
      if (result.exitCode !== 0)
        throw new Error('REAL_PPTX_SCRIPT_FAILED:' + result.stderr.slice(-2000));
      expect(result.truncated).toBe(false);
      expect(result.failures).toEqual([]);
      expect(result.files).toEqual([]);
      expect(JSON.parse(result.stdout)).toEqual({
        generated: true,
        slides: 2,
        format: 'pptx',
        preview: 'text-only',
      });
      receipt.internalGeneration = true;
    } finally {
      await client.cancel(id, binding);
      receipt.jobClosed = true;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, 'presentation-probe.json'), JSON.stringify(receipt, null, 2));
      console.log('RATEWEAVE_PRESENTATION_PROBE=' + join(directory, 'presentation-probe.json'));
    }
  },
  150000,
);
