import type {
  IntegrationChannel,
  IntegrationRun,
  IntegrationSession,
} from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';

export type GuideLocalize = (
  key: TranslationKeys,
  values?: { agent?: string; channel?: string },
) => string;
type Field = [name: string, type: string, description: string];
type Status = [status: string, code: string, description: string];

function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function integrationContract(channel: IntegrationChannel, base: string, t: GuideLocalize) {
  const keyMode = channel.accessMode === 'key';
  const agentName = channel.agentName.trim() || t('com_ui_integration_agent');
  const example = { agent: agentName, channel: channel.name.trim() || agentName };
  const renamedTitle = t('com_ui_integration_example_renamed', example).slice(0, 100);
  const required = t('com_ui_integration_guide_required');
  const optional = t('com_ui_integration_guide_optional');
  const keyPrompt = keyMode
    ? 'read -rsp ' +
      shellQuote(t('com_ui_integration_guide_key_prompt') + ' ') +
      " LOREHELM_KEY && printf '\\n'"
    : '';
  const setup = [
    'LOREHELM_BASE=' + shellQuote(base),
    'LOREHELM_TEST_USER="ubuntu-selftest-$(cat /proc/sys/kernel/random/uuid)"',
    'LOREHELM_CREATE_ID=$(cat /proc/sys/kernel/random/uuid)',
    'LOREHELM_MESSAGE_ID=$(cat /proc/sys/kernel/random/uuid)',
  ].join('\n');
  const session = {
    id: 'c12a6a21-4abe-4c0a-a75e-69904db5c094',
    title: t('com_ui_integration_example_title', example).slice(0, 100),
    subject: '3f2f9a317a32',
    publicationRevision: channel.publicationRevision,
    active: false,
    saved: false,
    createdAt: '2026-01-15T08:00:00.000Z',
    updatedAt: '2026-01-15T08:00:00.000Z',
  } satisfies IntegrationSession;
  const message = t('com_ui_integration_example_message', example);
  const reply = t('com_ui_integration_guide_reply_example');
  const result = { reply, blocks: [{ type: 'markdown' as const, content: reply }], files: [] };
  const run = {
    id: 'e14dbcac-8be7-4651-9906-e9a71da743d7',
    sessionId: session.id,
    requestId: '4d94e75d-9458-4e93-8480-17d4e9342169',
    messageId: '01eca6f9-4cb4-4ed8-8dd9-45075c443e74',
    status: 'pending',
    publicationRevision: channel.publicationRevision,
    createdAt: '2026-01-15T08:01:00.000Z',
  } satisfies IntegrationRun;
  const event = {
    runId: run.id,
    sessionId: run.sessionId,
    requestId: run.requestId,
    messageId: run.messageId,
  };
  const streaming = [
    { ...event, seq: 1, type: 'start', status: 'running' },
    { ...event, seq: 2, type: 'text', mode: 'append', content: reply },
    { ...event, seq: 3, type: 'end', status: 'done', ...result },
  ]
    .map((item) => 'id: ' + item.seq + '\ndata: ' + JSON.stringify(item))
    .join('\n\n');
  const json = (value: object) => JSON.stringify(value, null, 2);
  const requireVariable = (name: string, hint: TranslationKeys) =>
    '${' + name + ':?' + t(hint) + '}';
  const auth = keyMode
    ? [
        '  -H "Authorization: Bearer ' +
          requireVariable('LOREHELM_KEY', 'com_ui_integration_guide_key_prompt') +
          '"',
      ]
    : [];
  const baseVariable = requireVariable('LOREHELM_BASE', 'com_ui_integration_guide_setup_prompt');
  const userVariable = requireVariable(
    'LOREHELM_TEST_USER',
    'com_ui_integration_guide_session_prompt',
  );
  const createIdVariable = requireVariable(
    'LOREHELM_CREATE_ID',
    'com_ui_integration_guide_setup_prompt',
  );
  const messageIdVariable = requireVariable(
    'LOREHELM_MESSAGE_ID',
    'com_ui_integration_guide_setup_prompt',
  );
  const shellJson = (body: object) => {
    const escape = (value: string) => value.replace(/[\\$`]/g, '\\$&');
    let encoded = escape(json(body));
    for (const expression of [userVariable, createIdVariable, messageIdVariable]) {
      encoded = encoded.replaceAll(escape(expression), expression);
    }
    return encoded;
  };
  const sessionPath =
    '/sessions/${LOREHELM_SESSION_ID:?' + t('com_ui_integration_guide_session_prompt') + '}';
  const curl = (method: string, path: string, body?: object, stream?: boolean) => {
    const first =
      'curl -sS -i' + (stream ? ' -N' : '') + ' -X ' + method + ' "' + baseVariable + path + '"';
    return (
      [
        first,
        ...auth,
        ...(body
          ? ["  -H 'Content-Type: application/json'", '  --data-binary @- <<LOREHELM_JSON']
          : ['  --get', '  --data-urlencode "externalUserId=' + userVariable + '"']),
      ].join(' \\\n') + (body ? '\n' + shellJson(body) + '\nLOREHELM_JSON' : '')
    );
  };
  const testIdentity = { externalUserId: userVariable };
  const createCommand = curl('POST', '/sessions', {
    ...testIdentity,
    requestId: createIdVariable,
    title: session.title,
  }).replace('curl -sS -i', 'curl -sS');
  const create = [
    'LOREHELM_TEST_USER=${LOREHELM_TEST_USER:-ubuntu-selftest-$(cat /proc/sys/kernel/random/uuid)}',
    'LOREHELM_CREATE_ID=${LOREHELM_CREATE_ID:-$(cat /proc/sys/kernel/random/uuid)}',
    'LOREHELM_SESSION_ID=',
    'LOREHELM_SESSION=$(\n' + createCommand + '\n) &&',
    '  printf \'%s\\n\' "$LOREHELM_SESSION" &&',
    '  LOREHELM_SESSION_ID=$(printf \'%s\' "$LOREHELM_SESSION" |',
    '    python3 -c \'import json, sys; print(json.load(sys.stdin).get("id", ""))\')',
  ].join('\n');
  const userField: Field = [
    'externalUserId',
    'string',
    required + ' · ' + t('com_ui_integration_guide_user_field'),
  ];
  const requestField: Field = [
    'requestId',
    'string',
    required + ' · ' + t('com_ui_integration_guide_request_field'),
  ];
  const idField: Field = [
    'sessionId',
    'UUID',
    required + ' · ' + t('com_ui_integration_guide_id_field'),
  ];
  const title = t('com_ui_integration_guide_title_field');
  const before: Field = [
    'before',
    'string',
    optional + ' · ' + t('com_ui_integration_guide_cursor_field'),
  ];
  const sessionFields: Field[] = [
    ['id', 'UUID', t('com_ui_integration_guide_id_field')],
    ['title', 'string', title],
    ['subject', 'string', t('com_ui_integration_guide_subject_field')],
    ['saved / active', 'boolean', t('com_ui_integration_guide_saved_field')],
    ['publicationRevision', 'number', t('com_ui_integration_guide_revision_field')],
    ['createdAt / updatedAt', 'ISO 8601', t('com_ui_integration_guide_time_fields')],
  ];
  const next: Field = ['nextCursor', 'string | null', t('com_ui_integration_guide_cursor_field')];
  const sessionSaved = { ...session, saved: true, updatedAt: '2026-01-15T08:01:05.000Z' };
  const limitError = {
    code: 'CONVERSATION_HISTORY_LIMIT',
    message: t('com_ui_integration_limit_message'),
    current: 30,
    limit: 30,
  };
  const operations = [
    {
      title: t('com_ui_integration_new_session'),
      method: 'POST',
      path: '/sessions',
      status: '201',
      request: [userField, requestField, ['title', 'string', optional + ' · ' + title] as Field],
      response: sessionFields,
      command: create,
      examples: [{ status: '201', format: 'json', body: json(session) }],
    },
    {
      title: t('com_ui_integration_send_message'),
      method: 'POST',
      path: '/sessions/{sessionId}/messages',
      status: '200 / 202',
      request: [
        idField,
        userField,
        requestField,
        [
          'message',
          'string',
          required + ' · ' + t('com_ui_integration_guide_message_field'),
        ] as Field,
        [
          'stream',
          'boolean',
          optional + ' · ' + t('com_ui_integration_guide_stream_field'),
        ] as Field,
      ],
      response: [
        ['seq / type', 'number / string', t('com_ui_integration_guide_event_field')],
        [
          'runId / sessionId / requestId / messageId',
          'string',
          t('com_ui_integration_guide_event_ids'),
        ],
        ['content / mode', 'string', t('com_ui_integration_guide_text_fields')],
        ['block / file', 'object', t('com_ui_integration_guide_block_fields')],
        [
          'reply / blocks / files / status',
          'string / array / array / string',
          t('com_ui_integration_guide_result_fields'),
        ],
        ['code / message', 'string', t('com_ui_integration_guide_sse_error')],
        [
          'id / status / publicationRevision / createdAt',
          '202 JSON',
          t('com_ui_integration_guide_async_fields'),
        ],
      ] satisfies Field[],
      command: [
        'LOREHELM_MESSAGE_ID=${LOREHELM_MESSAGE_ID:-$(cat /proc/sys/kernel/random/uuid)}',
        curl(
          'POST',
          sessionPath + '/messages',
          {
            ...testIdentity,
            requestId: messageIdVariable,
            message,
            stream: true,
          },
          true,
        ),
      ].join('\n'),
      examples: [
        { status: '200 · text/event-stream', format: 'text', body: streaming },
        { status: '202 · application/json', format: 'json', body: json(run) },
      ],
    },
    {
      title: t('com_ui_integration_history_list'),
      method: 'GET',
      path: '/sessions',
      status: '200',
      request: [userField, before],
      response: [
        ['sessions', 'object[]', t('com_ui_integration_guide_sessions_field')],
        next,
        ['usage.current / usage.limit', 'number', t('com_ui_integration_guide_usage_field')],
      ] satisfies Field[],
      command: curl('GET', '/sessions'),
      examples: [
        {
          status: '200',
          format: 'json',
          body: json({
            sessions: [sessionSaved],
            nextCursor: null,
            usage: { current: 1, limit: 30 },
          }),
        },
      ],
    },
    {
      title: t('com_ui_integration_history_detail'),
      method: 'GET',
      path: '/sessions/{sessionId}',
      status: '200',
      request: [idField, userField, before],
      response: [
        ['sessionId / title', 'string', t('com_ui_integration_guide_id_title')],
        ['turns', 'object[]', t('com_ui_integration_guide_turns_field')],
        ['turns[].result / turns[].error', 'object', t('com_ui_integration_guide_turn_result')],
        next,
        ['truncated', 'boolean', t('com_ui_integration_guide_truncated_field')],
      ] satisfies Field[],
      command: curl('GET', sessionPath),
      examples: [
        {
          status: '200',
          format: 'json',
          body: json({
            sessionId: session.id,
            title: session.title,
            turns: [
              {
                ...run,
                question: message,
                status: 'done',
                completedAt: sessionSaved.updatedAt,
                result,
              },
            ],
            nextCursor: null,
            truncated: false,
          }),
        },
      ],
    },
    {
      title: t('com_ui_integration_rename_session'),
      method: 'PATCH',
      path: '/sessions/{sessionId}',
      status: '200',
      request: [idField, userField, ['title', 'string', required + ' · ' + title] as Field],
      response: sessionFields,
      command: curl('PATCH', sessionPath, {
        ...testIdentity,
        title: renamedTitle,
      }),
      examples: [
        {
          status: '200',
          format: 'json',
          body: json({
            ...sessionSaved,
            title: renamedTitle,
          }),
        },
      ],
    },
    {
      title: t('com_ui_integration_delete_session'),
      method: 'DELETE',
      path: '/sessions/{sessionId}',
      status: '204',
      request: [idField, userField],
      response: [],
      command: curl('DELETE', sessionPath),
      examples: [{ status: '204', format: 'http', body: 'HTTP/1.1 204 No Content' }],
    },
  ];
  const statuses: Status[] = [
    [
      '400',
      'INTEGRATION_INVALID_INPUT / INTEGRATION_CURSOR_INVALID',
      t('com_ui_integration_guide_status_400'),
    ],
    ['401', 'INTEGRATION_KEY_INVALID', t('com_ui_integration_guide_status_401')],
    [
      '403',
      'INTEGRATION_SOURCE_DENIED / INTEGRATION_ORIGIN_DENIED / INTEGRATION_AGENT_FORBIDDEN',
      t('com_ui_integration_guide_status_403'),
    ],
    [
      '404',
      'INTEGRATION_SESSION_NOT_FOUND / INTEGRATION_RUN_NOT_FOUND',
      t('com_ui_integration_guide_status_404'),
    ],
    ['409', 'CONVERSATION_HISTORY_LIMIT', t('com_ui_integration_limit_help')],
    [
      '409',
      'INTEGRATION_SESSION_BUSY / INTEGRATION_REQUEST_CONFLICT',
      t('com_ui_integration_guide_status_409'),
    ],
    [
      '409',
      'INTEGRATION_REPUBLISH_REQUIRED / INTEGRATION_SESSION_VERSION',
      t('com_ui_integration_guide_status_version'),
    ],
    ['429', 'INTEGRATION_BUSY', t('com_ui_integration_guide_status_429')],
    ['500', 'INTEGRATION_EXECUTION_FAILED', t('com_ui_integration_guide_status_500')],
  ];
  return { setup, keyPrompt, operations, statuses, limitError, keyMode };
}

export function integrationGuideMarkdown(
  channel: IntegrationChannel,
  base: string,
  t: GuideLocalize,
): string {
  const contract = integrationContract(channel, base, t);
  const heading = (value: string) =>
    value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>#]/g, '\\$&');
  const inline = (value: string) => '`' + value + '`';
  const fence = (format: string, value: string) => '```' + format + '\n' + value + '\n```';
  const table = (head: string[], rows: string[][]) =>
    [head, head.map(() => '---'), ...rows]
      .map((row) => '| ' + row.map((cell) => cell.replaceAll('|', '\\|')).join(' | ') + ' |')
      .join('\n');
  const fields = (rows: Field[]) =>
    table(
      [
        t('com_ui_integration_guide_field'),
        t('com_ui_integration_guide_type'),
        t('com_ui_integration_guide_notes'),
      ],
      rows.map(([name, type, description]) => [inline(name), inline(type), description]),
    );
  const blocks = [
    '# ' + heading(channel.name) + ' · ' + t('com_ui_integration_docs'),
    '- **' +
      t('com_ui_integration_agent') +
      '** ' +
      heading(channel.agentName) +
      '\n- **' +
      t('com_ui_integration_endpoint') +
      '** ' +
      inline(base) +
      '\n- **' +
      t('com_ui_integration_access_mode') +
      '** ' +
      t(contract.keyMode ? 'com_ui_integration_key_access' : 'com_ui_integration_allowlist'),
    t('com_ui_integration_guide_reachable'),
    t(contract.keyMode ? 'com_ui_integration_guide_key_help' : 'com_ui_integration_network_help'),
    t('com_ui_integration_guide_identity'),
    t('com_ui_integration_draft_help'),
    '## ' + t('com_ui_integration_guide_quickstart'),
    t('com_ui_integration_guide_setup_help'),
    fence('bash', contract.setup),
  ];
  if (contract.keyPrompt) {
    blocks.push(t('com_ui_integration_guide_key_step'), fence('bash', contract.keyPrompt));
  }
  blocks.push(t('com_ui_integration_guide_steps'));
  for (const operation of contract.operations) {
    blocks.push(
      '## ' + operation.title,
      '### ' + t('com_ui_integration_guide_address'),
      inline(operation.method + ' ' + base + operation.path),
      '### ' + t('com_ui_integration_guide_request'),
      fields(operation.request),
      '### ' + t('com_ui_integration_guide_response'),
      operation.response.length
        ? fields(operation.response)
        : t('com_ui_integration_guide_no_body'),
      '### ' + t('com_ui_integration_guide_request_example'),
      ...(operation.method === 'DELETE' ? [t('com_ui_integration_guide_delete_test')] : []),
      fence('bash', operation.command),
      '### ' + t('com_ui_integration_guide_response_example'),
      ...operation.examples.flatMap((example) => [
        '**HTTP ' + example.status + '**',
        fence(example.format, example.body),
      ]),
    );
  }
  blocks.push(
    '## ' + t('com_ui_integration_guide_status'),
    t('com_ui_integration_guide_status_help'),
    table(
      ['HTTP', 'code', t('com_ui_integration_guide_notes')],
      contract.statuses.map(([status, code, description]) => [status, inline(code), description]),
    ),
    '### ' + t('com_ui_integration_limit_response'),
    fence('json', JSON.stringify(contract.limitError, null, 2)),
    '## ' + t('com_ui_integration_guide_rendering'),
    t('com_ui_integration_guide_stream_processing'),
    t('com_ui_integration_guide_structured'),
    t('com_ui_integration_guide_run_actions'),
    fence(
      'http',
      [
        'GET ' + base + '/runs/{runId}?externalUserId={externalUserId}',
        'GET ' + base + '/runs/{runId}/events?externalUserId={externalUserId}&after={seq}',
        'POST ' + base + '/runs/{runId}/stop',
      ].join('\n'),
    ),
  );
  return blocks.join('\n\n') + '\n';
}
