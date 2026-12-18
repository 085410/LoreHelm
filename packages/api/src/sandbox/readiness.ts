import type { PluginRequirements } from '@lorehelm/data-provider';
import type { SandboxHealth } from './contract';
import { parseSkillMarkdown } from '~/skills/parse';

const STANDARD = new Set(
  'argparse array ast base64 binascii bisect builtins calendar collections contextlib copy csv dataclasses datetime decimal difflib enum functools fractions glob gzip hashlib heapq html http importlib inspect io itertools json logging math operator os pathlib pickle platform pprint random re secrets shlex shutil signal socket sqlite3 statistics string struct subprocess sys tempfile textwrap threading time traceback types typing unittest urllib uuid warnings weakref xml zipfile zlib'.split(
    ' ',
  ),
);
const DISTRIBUTIONS: { [module: string]: string } = {
  docx: 'python-docx',
  matplotlib: 'matplotlib',
  PIL: 'Pillow',
  lxml: 'lxml',
  numpy: 'numpy',
  typing_extensions: 'typing_extensions',
  openpyxl: 'openpyxl',
  xlwt: 'xlwt',
  et_xmlfile: 'et_xmlfile',
};
export function pluginExecutionReadiness(
  files: Map<string, Buffer>,
  requirements: PluginRequirements,
  health?: SandboxHealth,
): { ready: boolean; reasons: string[] } {
  const reasons = new Set<string>();
  const body = files.get('SKILL.md')?.toString('utf8') ?? '';
  const parsed = parseSkillMarkdown(body);
  const front = parsed.frontmatter ?? {};
  const license = typeof front.license === 'string' ? front.license : requirements.license;
  const licenseFiles = [...files].filter(([name]) => /(^|\/)licen[cs]e(?:\.[^/]*)?$/i.test(name));
  if (
    !/^(MIT|MIT-0|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC)$/i.test(license ?? '') &&
    !licenseFiles.some(([, bytes]) =>
      /MIT License|Apache License[\s\S]{0,80}Version 2\.0|BSD [23]-Clause License|ISC License/.test(
        bytes.toString('utf8'),
      ),
    )
  )
    reasons.add('LICENSE_UNKNOWN');
  if (
    parsed.parseError ||
    (typeof front.compatibility === 'string' &&
      !/^(?:LoreHelm (?:instructions|python-doc-v1)|Python\s*(?:3(?:\.(?:10|11|12))?\+?)?)$/i.test(
        front.compatibility.trim(),
      ))
  )
    reasons.add('HOST_UNSUPPORTED');
  const declarations: object[] = [front];
  const dependencyReady = (value: unknown): boolean => {
    if (typeof value !== 'string') return false;
    const match = /^([\w-]+)(?:==([\w.]+))?$/.exec(value);
    const actual =
      match &&
      Object.entries(health?.dependencies ?? {}).find(
        ([key]) =>
          key.toLowerCase().replace(/_/g, '-') === match[1].toLowerCase().replace(/_/g, '-'),
      );
    return Boolean(actual && (!match?.[2] || match[2] === actual[1]));
  };
  const binsReady = (value: unknown): boolean =>
    Array.isArray(value) &&
    value.every(
      (bin) =>
        health?.ready &&
        (['python', 'python3', 'libreoffice', 'soffice'].includes(bin) ||
          (['pdftotext', 'pdfinfo'].includes(bin) && Boolean(health.dependencies[bin]))),
    );
  let inspected = 0;
  while (declarations.length) {
    if (++inspected > 1000) {
      reasons.add('EXTERNAL_REQUIREMENTS_UNVERIFIED');
      break;
    }
    for (const [key, value] of Object.entries(declarations.pop()!)) {
      if (/^bins$/i.test(key)) {
        if (!binsReady(value)) reasons.add('DEPENDENCIES_UNVERIFIED');
        continue;
      }
      if (/^dependencies$/i.test(key)) {
        const names =
          typeof value === 'string' ? value.replace(/^pip3? install /, '').split(/\s+/) : value;
        if (!Array.isArray(names) || !names.length || !names.every(dependencyReady))
          reasons.add('DEPENDENCIES_UNVERIFIED');
        continue;
      }
      if (
        /^requires?$/i.test(key) &&
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).every((field) => field === 'bins') &&
        binsReady((value as { bins?: unknown }).bins)
      )
        continue;
      if (
        /^(?:requires?|allowed.tools|mcp|permissions?|install|env|bins|runtime|host)$/i.test(key) &&
        value != null &&
        value !== false
      )
        reasons.add('EXTERNAL_REQUIREMENTS_UNVERIFIED');
      if (value && typeof value === 'object') declarations.push(value);
    }
  }
  for (const [name, bytes] of files) {
    if (
      /(?:package\.json|pyproject\.toml|uv\.lock|Pipfile|environment\.ya?ml)$/.test(name) ||
      /\.(?:sh|js|ts|bash|ps1|exe|so|wasm|jar|rb|go|php|bin)$/i.test(name)
    )
      reasons.add('DEPENDENCIES_UNVERIFIED');
    if (/requirements[^/]*\.txt$/.test(name)) {
      for (const line of bytes
        .toString('utf8')
        .split(/\r?\n/)
        .map((v) => v.trim())
        .filter((v) => v && !v.startsWith('#'))) {
        const dependency = /^([\w-]+)(?:==([\w.]+))?$/.exec(line);
        const actual =
          dependency &&
          Object.entries(health?.dependencies ?? {}).find(
            ([key]) =>
              key.toLowerCase().replace(/_/g, '-') ===
              dependency[1].toLowerCase().replace(/_/g, '-'),
          );
        if (!actual || (dependency?.[2] && dependency[2] !== actual[1]))
          reasons.add('DEPENDENCIES_UNVERIFIED');
      }
    }
    if (!name.endsWith('.py')) continue;
    const code = bytes.toString('utf8');
    if (/__import__|import_module|pip\s+install/.test(code))
      reasons.add('EXTERNAL_REQUIREMENTS_UNVERIFIED');
    for (const match of code.matchAll(
      /^\s*(?:from\s+([\w.]+)\s+import[^\n]*|import\s+([^\n#;]+))/gm,
    )) {
      const modules = match[1]
        ? [match[1]]
        : match[2].split(',').map((name) => name.trim().split(/\s+as\s+/)[0]);
      for (const imported of modules) {
        const module = imported.split('.').find(Boolean) ?? '';
        const local = [...files.keys()].some(
          (key) =>
            key.endsWith('/' + module + '.py') ||
            key === module + '.py' ||
            key.startsWith(module + '/') ||
            key.includes('/' + module + '/__init__.py'),
        );
        if (
          !STANDARD.has(module) &&
          !local &&
          !health?.dependencies[DISTRIBUTIONS[module] ?? module]
        )
          reasons.add('DEPENDENCIES_UNVERIFIED');
      }
    }
  }
  if (!health?.ready) reasons.add(health?.reason ?? 'EXECUTION_BACKEND_NOT_CONFIGURED');
  return { ready: reasons.size === 0, reasons: [...reasons] };
}
