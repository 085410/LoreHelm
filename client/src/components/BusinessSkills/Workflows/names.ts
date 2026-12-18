export function workflowCopyName(name: string, existing: string[]): string {
  let base = name.trim();
  let previous: string;
  do {
    previous = base;
    base = base.replace(/(?:\s*[（(]副本(?:\s+\d+)?[）)]|\s+副本(?:\s+\d+)?)$/u, '').trim();
  } while (previous !== base);
  base = base.slice(0, 145);
  const names = new Set(existing);
  let candidate = `${base}（副本）`;
  for (let number = 2; names.has(candidate); number++) candidate = `${base}（副本 ${number}）`;
  return candidate;
}
