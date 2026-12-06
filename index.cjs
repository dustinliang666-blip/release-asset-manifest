'use strict';

const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

function parsePaths(input) {
  const paths = input.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (paths.length === 0) throw new Error('Provide at least one file in the files input.');

  const normalized = paths.map((entry) => {
    const parts = entry.split('/').filter((part) => part && part !== '.');
    if (entry.startsWith('/') || /[\\:\x00-\x1f\x7f]/.test(entry)
        || parts.length === 0 || parts.includes('..')) {
      throw new Error(`Expected a workspace-relative file path: ${entry}`);
    }
    if (process.platform === 'win32' && parts.some((part) => /[. ]$/.test(part)
        || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))) {
      throw new Error(`Unsupported Windows path: ${entry}`);
    }
    return parts.join('/');
  });

  return [...new Set(normalized)].sort();
}

function sameFile(first, second) {
  return first.dev === second.dev && first.ino === second.ino
    && first.size === second.size && first.mtimeNs === second.mtimeNs
    && first.ctimeNs === second.ctimeNs;
}

async function describeFile(root, relativePath) {
  const source = path.join(root, relativePath);
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
  let target = root;
  for (const part of relativePath.split('/')) {
    target = await fs.realpath(path.join(target, part));
    if (target !== root && !target.startsWith(rootPrefix)) {
      throw new Error(`Path resolves outside the workspace: ${relativePath}`);
    }
  }

  const initial = await fs.lstat(target, { bigint: true });
  if (!initial.isFile()) throw new Error(`Expected a regular file: ${relativePath}`);
  if (initial.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`File size exceeds the JSON safe integer limit: ${relativePath}`);
  }

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const file = await fs.open(target, flags);
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || !sameFile(stat, initial) || await fs.realpath(source) !== target) {
      throw new Error(`File changed before hashing: ${relativePath}`);
    }

    const sha256 = createHash('sha256');
    const buffer = Buffer.alloc(64 * 1024);
    const size = Number(stat.size);
    let bytes = 0;
    while (bytes < size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - bytes), bytes);
      if (bytesRead === 0) break;
      sha256.update(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
    }
    if (bytes !== size || !sameFile(stat, await file.stat({ bigint: true }))
        || await fs.realpath(source) !== target) {
      throw new Error(`File changed during hashing: ${relativePath}`);
    }
    return { path: relativePath, bytes, sha256: sha256.digest('hex') };
  } finally {
    await file.close();
  }
}

function codeCell(value) {
  // A longer fence preserves literal backticks. GFM table cells also need escaped pipes.
  const longestRun = (value.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = '`'.repeat(longestRun + 1);
  return `${fence} ${value.replaceAll('|', '\\|')} ${fence}`;
}

function renderMarkdown(assets) {
  return [
    '# Release asset manifest',
    '',
    '| Path | Bytes | SHA-256 |',
    '| --- | ---: | --- |',
    ...assets.map(({ path: filePath, bytes, sha256 }) =>
      `| ${codeCell(filePath)} | ${bytes} | \`${sha256}\` |`),
    '',
  ].join('\n');
}

async function main() {
  const { GITHUB_WORKSPACE: workspace, INPUT_FILES: input = '', GITHUB_OUTPUT: output } = process.env;
  if (!workspace || !output) throw new Error('Set GITHUB_WORKSPACE and GITHUB_OUTPUT.');
  const paths = parsePaths(input);
  const root = await fs.realpath(workspace);
  const assets = [];
  for (const relativePath of paths) assets.push(await describeFile(root, relativePath));

  const dir = await fs.mkdtemp(path.join(root, 'release-asset-manifest-'));
  const markdown = path.join(dir, 'manifest.md');
  const json = path.join(dir, 'manifest.json');
  try {
    await fs.writeFile(markdown, renderMarkdown(assets), { flag: 'wx' });
    await fs.writeFile(json, JSON.stringify({ schemaVersion: 1, assets }, null, 2) + '\n', { flag: 'wx' });
    const prefix = path.basename(dir);
    await fs.appendFile(output, `markdown_path=${prefix}/manifest.md\njson_path=${prefix}/manifest.json\n`);
  } catch (error) {
    await Promise.allSettled([fs.unlink(markdown), fs.unlink(json)]);
    await fs.rmdir(dir).catch(() => {});
    throw error;
  }
  console.log(`Generated manifests for ${assets.length} release file(s).`);
}

main().catch((error) => {
  console.error(`Release Asset Manifest: ${error.message.replace(/[\r\n]/g, ' ')}`);
  process.exitCode = 1;
});
