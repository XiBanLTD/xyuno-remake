// Export only committed objects: never inspect the legacy working tree or runtime.
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync, readFileSync, unlinkSync, lstatSync, readlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
export const baselineCommit = '6b2807d962d1d7534dc5ed73b796aa715ab4e661';
export const baselineTree = '98c16f7b6d32301d028e2289d0919c90bc4b2699';
const root = fileURLToPath(new URL('../../', import.meta.url));
const repository = resolve(root, '../xyuno');
export const baselineSource = resolve(root, '.runtime/business-v0-local/baseline', baselineCommit);
const git = args => execFileSync('git', ['-C', repository, ...args], { maxBuffer: 128 * 1024 * 1024 });
function snapshot(source) {
  const entries = git(['ls-tree', '-rz', baselineCommit]).toString().split('\0').filter(Boolean);
  return Object.fromEntries(entries.map(entry => {
    const [header, path] = entry.split('\t');
    const [mode, type, object] = header.split(' ');
    if (type !== 'blob') throw new Error(`Unsupported fixed tree object: ${path}`);
    const file = `${source}/${path}`;
    const bytes = mode === '120000' ? Buffer.from(readlinkSync(file)) : readFileSync(file);
    return [path, { sha256: createHash('sha256').update(bytes).digest('hex'), mode: lstatSync(file).mode & 0o111, object }];
  }));
}
function verifySnapshot(source, expected) {
  const actual = snapshot(source);
  for (const [path, entry] of Object.entries(actual)) {
    if (expected) {
      if (JSON.stringify(entry) !== JSON.stringify(expected[path])) throw new Error(`Isolated artifact changed: ${path}`);
    } else {
      const bytes = lstatSync(`${source}/${path}`).isSymbolicLink() ? Buffer.from(readlinkSync(`${source}/${path}`)) : readFileSync(`${source}/${path}`);
      if (createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== entry.object) throw new Error(`Fixed object mismatch: ${path}`);
    }
  }
  return actual;
}
export function prepareBaseline(source = baselineSource) {
  if (git(['rev-parse', `${baselineCommit}^{tree}`]).toString().trim() !== baselineTree) throw new Error('Fixed legacy tree mismatch');
  const manifestPath = `${source}/baseline-manifest.json`;
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath));
    if (manifest.commit !== baselineCommit || manifest.tree !== baselineTree) throw new Error('Baseline manifest mismatch');
    verifySnapshot(source, manifest.artifactFiles);
    return source;
  }
  if (existsSync(source)) throw new Error('Incomplete baseline export: inspect it before retrying');
  const paths = git(['ls-tree', '-r', '--name-only', baselineCommit]).toString().trim().split('\n');
  if (paths.some(path => /(^|\/)(?:node_modules|\.git|\.runtime|\.env(?:\..*)?|credentials|keys|[^/]+\.(?:pem|key))($|\/)/.test(path))) throw new Error('Baseline includes a private/runtime path; explicitly review before export');
  mkdirSync(resolve(source, '..'), { recursive: true, mode: 0o700 });
  const archivePath = `${source}.tar`;
  git(['archive', '--format=tar', `--output=${archivePath}`, baselineCommit]);
  mkdirSync(source, { mode: 0o700 });
  execFileSync('tar', ['-xf', archivePath, '-C', source]);
  const archive = readFileSync(archivePath);
  unlinkSync(archivePath);
  writeFileSync(manifestPath, JSON.stringify({ commit: baselineCommit, tree: baselineTree, archive_sha256: createHash('sha256').update(archive).digest('hex'), files: paths.length, artifactFiles: verifySnapshot(source), patches: [], database: 'isolated local database only; schema initialized by fixed legacy source' }, null, 2) + '\n');
  return source;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(prepareBaseline());

// Apply reviewed remake-owned compatibility additions only to the exported tree.
export function prepareWorkflowBaseline() {
  const patch = resolve(root, 'xyuno-backend/legacy-v0/6b2807d-workflows.patch');
  const sql = resolve(root, 'xyuno-backend/legacy-v0/workflows.sql');
  if (!existsSync(patch) || !existsSync(sql)) throw new Error('Fixed baseline workflow patch and SQL are required before startup');
  const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  const sha256 = digest(patch);
  const buildId = createHash('sha256').update(sha256 + ':' + digest(sql)).digest('hex').slice(0, 16);
  const source = prepareBaseline(`${baselineSource}-workflow-${buildId}`);
  const manifestPath = `${source}/baseline-manifest.json`;
  const manifest = JSON.parse(readFileSync(manifestPath));
  if (manifest.databaseIncrement && manifest.databaseIncrement.sha256 !== digest(sql)) throw new Error('Workflow SQL checksum changed; preserve the applied migration and add an explicit increment');
  const previous = manifest.patches.find(item => item.path === 'xyuno-backend/legacy-v0/6b2807d-workflows.patch');
  if (previous && previous.sha256 !== sha256) throw new Error('Workflow patch changed; create a fresh isolated artifact before applying it');
  if (!previous) {
    execFileSync('git', ['apply', '--check', patch], { cwd: source });
    execFileSync('git', ['apply', patch], { cwd: source });
    manifest.patches.push({ path: 'xyuno-backend/legacy-v0/6b2807d-workflows.patch', sha256 });
  }
  manifest.artifactFiles = snapshot(source);
  manifest.databaseIncrement = { path: 'xyuno-backend/legacy-v0/workflows.sql', sha256: digest(sql) };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return source;
}
