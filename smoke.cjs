'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');

const temp = fs.realpathSync(os.tmpdir());
const scratch = fs.mkdtempSync(path.join(temp, 'release manifest smoke '));
const entry = path.join(__dirname, 'index.cjs');
const paths = [
  'fixtures/empty.dat',
  'fixtures/nested folder/alpha notes.txt',
  'fixtures/zeta bundle.txt',
];

after(() => {
  const resolved = fs.realpathSync(scratch);
  assert.equal(path.dirname(resolved), temp);
  assert.match(path.basename(resolved), /^release manifest smoke /);
  fs.rmSync(resolved, { recursive: true });
});

function workspace() {
  const dir = fs.mkdtempSync(path.join(scratch, 'workspace '));
  fs.cpSync(path.join(__dirname, 'fixtures'), path.join(dir, 'fixtures'), { recursive: true });
  return dir;
}

function invoke(dir, files, output = path.join(scratch, 'github output.txt')) {
  const result = spawnSync(process.execPath, [entry], {
    cwd: scratch,
    env: { GITHUB_WORKSPACE: dir, INPUT_FILES: files, GITHUB_OUTPUT: output, OMP_NUM_THREADS: '1' },
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

function run(dir, files) {
  const output = path.join(scratch, 'github output.txt');
  fs.writeFileSync(output, 'previous=value\n');
  const result = invoke(dir, files, output);
  assert.equal(result.status, 0, result.stderr);
  const command = fs.readFileSync(output, 'utf8');
  const match = /^previous=value\nmarkdown_path=(release-asset-manifest-[\w-]+)\/manifest\.md\njson_path=\1\/manifest\.json\n$/.exec(command);
  assert.ok(match, command);
  const outputDir = path.join(dir, match[1]);
  return {
    outputDir,
    markdown: fs.readFileSync(path.join(outputDir, 'manifest.md'), 'utf8'),
    json: fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'),
  };
}

function expectFailure(dir, files, message) {
  const output = path.join(scratch, 'github output.txt');
  fs.writeFileSync(output, '');
  const existing = fs.readdirSync(dir);
  const result = invoke(dir, files, output);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
  assert.equal(fs.readFileSync(output, 'utf8'), '');
  assert.deepEqual(fs.readdirSync(dir), existing);
}

test('stable output bytes, correct paths, sizes, and hashes with reordered CRLF input', () => {
  const dir = workspace();
  const first = run(dir, [...paths].reverse().join('\n'));
  const second = run(dir, [...paths, `./${paths[2]}`, '', ' '].join('\r\n'));
  assert.notEqual(first.outputDir, second.outputDir);
  for (const extension of ['md', 'json']) {
    const format = extension === 'md' ? 'markdown' : 'json';
    const sample = fs.readFileSync(path.join(__dirname, 'samples', `manifest.${extension}`), 'utf8');
    assert.equal(first[format], sample);
    assert.equal(second[format], sample);
  }
  assert.deepEqual(JSON.parse(first.json), {
    schemaVersion: 1,
    assets: paths.map((file) => {
      const contents = fs.readFileSync(path.join(dir, file));
      return { path: file, bytes: contents.length, sha256: createHash('sha256').update(contents).digest('hex') };
    }),
  });
});

test('hashes a file larger than the read buffer', () => {
  const dir = workspace();
  const contents = Buffer.concat([Buffer.alloc(70_000, 0x2f), Buffer.alloc(70_101, 0xdb)]);
  fs.writeFileSync(path.join(dir, 'synthetic binary.dat'), contents);
  const result = run(dir, 'synthetic binary.dat');
  assert.deepEqual(JSON.parse(result.json).assets, [{
    path: 'synthetic binary.dat',
    bytes: contents.length,
    sha256: createHash('sha256').update(contents).digest('hex'),
  }]);
});

test('rejects empty lists, directories, missing files and paths beyond the workspace', () => {
  const dir = workspace();
  expectFailure(dir, ' \n ', /Provide at least one file/);
  expectFailure(dir, 'fixtures', /Expected a regular file/);
  expectFailure(dir, `${paths[0]}\nfixtures/missing.txt`, /ENOENT/);
  expectFailure(dir, '../outside.txt', /Expected a workspace-relative file path/);
  expectFailure(dir, '..\\outside.txt', /Expected a workspace-relative file path/);
  expectFailure(dir, '/outside.txt', /Expected a workspace-relative file path/);
  expectFailure(dir, 'C:/outside.txt', /Expected a workspace-relative file path/);
  expectFailure(dir, `${paths[0]}:stream`, /Expected a workspace-relative file path/);
});

test('rejects outside directory links and accepts links that stay inside', () => {
  const dir = workspace();
  // A sibling with the same path prefix catches string-only containment checks.
  const sibling = `${dir}-outside`;
  fs.mkdirSync(sibling);
  const outside = path.join(sibling, 'synthetic outside.txt');
  fs.writeFileSync(outside, 'Synthetic outside bytes.');
  const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(sibling, path.join(dir, 'outside folder'), directoryLink);
  expectFailure(dir, `outside folder/${path.basename(outside)}`, /Path resolves outside the workspace/);

  fs.symlinkSync(path.join(dir, 'fixtures'), path.join(dir, 'inside folder'), directoryLink);
  const result = run(dir, 'inside folder/empty.dat');
  assert.equal(JSON.parse(result.json).assets[0].path, 'inside folder/empty.dat');
});

test('rejects an outside file symlink', (context) => {
  const dir = workspace();
  const outside = path.join(scratch, 'outside target.txt');
  fs.writeFileSync(outside, 'Synthetic outside bytes.');
  try {
    fs.symlinkSync(outside, path.join(dir, 'outside link.txt'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      context.skip('Windows file symlink permission unavailable');
      return;
    }
    throw error;
  }
  expectFailure(dir, 'outside link.txt', /Path resolves outside the workspace/);
});

test('removes generated files if the runner output cannot be written', () => {
  const dir = workspace();
  const before = fs.readdirSync(dir);
  const result = invoke(dir, paths[0], scratch);
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(fs.readdirSync(dir), before);
});
