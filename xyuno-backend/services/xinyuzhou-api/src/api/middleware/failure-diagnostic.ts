// Do not log error messages or complete stacks: Drizzle includes SQL and bound
// parameters in its message, and PostgreSQL details can contain personal data.
export function failureDiagnostic(error: unknown) {
  const chain: { category: string; code?: string; locations: string[] }[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current) && chain.length < 6) {
    seen.add(current);
    const code = 'code' in current ? current.code : undefined;
    const locations = (current.stack ?? '').split('\n').slice(1).flatMap(line => {
      // Retain only repository/dependency source paths and line/column numbers,
      // never the error text, function arguments, absolute home path or URL.
      const match = /\/(src|backend|node_modules)\/([A-Za-z0-9_@./-]+\.[cm]?[jt]s):(\d+):(\d+)\)?$/.exec(line.trim());
      return match ? [`${match[1]}/${match[2]}:${match[3]}:${match[4]}`] : [];
    }).slice(0, 5);
    chain.push({
      category: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(current.name) ? current.name : 'Error',
      ...(typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? { code } : {}),
      locations,
    });
    current = current.cause;
  }
  return chain.length ? chain : [{ category: 'NonError', locations: [] }];
}
