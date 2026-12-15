// Dependency installations are separate from immutable source artifacts and
// always use the fixed legacy package/lock pair; no production configuration.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('../../', import.meta.url));
const packages = ['packages/xinyuzhou-contracts', 'services/xinyuzhou-api'];
export function legacyDependencyRoot(source) {
  const hash = createHash('sha256');
  for (const name of packages) for (const file of ['package.json', 'package-lock.json']) hash.update(readFileSync(`${source}/${name}/${file}`));
  return resolve(root, '.runtime/business-v0-local/dependencies', hash.digest('hex').slice(0, 16));
}
export function legacyDependencyParent(source, parentURL) {
  const directory = legacyDependencyRoot(source);
  if (!existsSync(`${directory}/dependency-manifest.json`)) {
    const error = new Error('Fixed legacy dependencies are not installed. Run node tools/business-v0-local/legacy-dependencies.mjs; do not substitute current remake contracts.');
    error.code = 'legacy_dependencies_unavailable';
    throw error;
  }
  const name = parentURL?.startsWith(pathToFileURL(`${source}/packages/xinyuzhou-contracts/`).href) ? packages[0] : packages[1];
  return pathToFileURL(`${directory}/${name}/index.mjs`).href;
}
export function installLegacyDependencies(source, offline = false) {
  const directory = legacyDependencyRoot(source);
  for (const name of packages) {
    const target = `${directory}/${name}`;
    mkdirSync(target, { recursive: true, mode: 0o700 });
    for (const file of ['package.json', 'package-lock.json']) writeFileSync(`${target}/${file}`, readFileSync(`${source}/${name}/${file}`));
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=0', '--fetch-timeout=10000', `--logs-dir=${directory}/npm-logs`, ...(offline ? ['--offline'] : [])], { cwd: target, stdio: 'inherit' });
  }
  writeFileSync(`${directory}/dependency-manifest.json`, JSON.stringify({ source, packageLocks: packages.map(name => ({ path: `${name}/package-lock.json`, sha256: createHash('sha256').update(readFileSync(`${source}/${name}/package-lock.json`)).digest('hex') })), scripts: 'disabled', status: 'installed' }, null, 2) + '\n');
  return directory;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { prepareWorkflowBaseline } = await import('./prepare-baseline.mjs');
  console.log(installLegacyDependencies(prepareWorkflowBaseline(), process.argv.includes('--offline')));
}
