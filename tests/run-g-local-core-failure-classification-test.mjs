import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { classifyFailure } from '../scripts/run-g-local-core-batch.mjs';

// This suite pins the *reporting* contract of classifyFailure. It creates real
// retained-run fixtures under the OS temp directory so the real exported
// function must actually read a log file; nothing is mocked, and the project
// directory is never written to. Each fixture is removed in `finally`.

const HOST_ERROR = 'Error: read ENOTCONN';
const HOST_FRAME = 'at createSocket (node:internal/child_process:1:1)';
const DEATH_BANNER = 'Node.js v22.23.2';
// The banner regex is /^Node\.js v\d+\./mu, so the *matched text* — and thus the
// evidence — is exactly this shorter prefix, not the full version banner.
const DEATH_EVIDENCE = 'Node.js v22.';

const withRunRoot = async (files, body) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'g-local-failure-classify-'));
  try {
    for (const [segments, text] of files) {
      const target = path.join(root, ...segments);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text, 'utf8');
    }
    return await body(root, (...segments) => path.join(root, ...segments));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const PRODUCTION_LOG = ['production-home', 'logs', 'runtime.log'];
const FALLBACK_LOG = ['runtime.log'];

test('null run root reports no-evidence with no runtime log selected', async () => {
  const result = await classifyFailure({ runRoot: null, summaryPresent: false });
  assert.equal(result.failureClass, 'no-evidence');
  assert.equal(result.runtimeLog, null);
  assert.equal(result.evidence, null);
});

test('null run root with a summary present reports driver-reported-failure', async () => {
  const result = await classifyFailure({ runRoot: null, summaryPresent: true });
  assert.equal(result.failureClass, 'driver-reported-failure');
  assert.equal(result.runtimeLog, null);
  assert.equal(result.evidence, null);
});

test('missing logs keep the summary/no-summary split and select no log', async () => {
  await withRunRoot([], async (root) => {
    const withoutSummary = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(withoutSummary.failureClass, 'no-evidence');
    assert.equal(withoutSummary.runtimeLog, null);
    assert.equal(withoutSummary.evidence, null);

    const withSummary = await classifyFailure({ runRoot: root, summaryPresent: true });
    assert.equal(withSummary.failureClass, 'driver-reported-failure');
    assert.equal(withSummary.runtimeLog, null);
    assert.equal(withSummary.evidence, null);
  });
});

test('whitespace-only preferred log falls through to the top-level fallback log', async () => {
  await withRunRoot([
    [PRODUCTION_LOG, '   \n\t\n  \n'],
    [FALLBACK_LOG, 'driver: mission settled without crash\n'],
  ], async (root, at) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: true });
    assert.equal(result.failureClass, 'driver-reported-failure');
    assert.equal(result.runtimeLog, at('runtime.log'));
    assert.equal(result.evidence, null);
  });
});

test('healthy nonempty preferred log wins over an alarming fallback log', async () => {
  await withRunRoot([
    [PRODUCTION_LOG, 'runtime: ready\nruntime: mission complete\n'],
    [FALLBACK_LOG, `runtime: crash\n${DEATH_BANNER}\n`],
  ], async (root, at) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(result.failureClass, 'no-evidence');
    assert.equal(result.runtimeLog, at('production-home', 'logs', 'runtime.log'));
    assert.equal(result.evidence, null);
  });
});

test('fallback-only CRLF death log is classified as an unhandled runtime death', async () => {
  await withRunRoot([
    [FALLBACK_LOG, 'runtime: boot\r\nruntime: crash\r\nNode.js v22.23.2\r\n'],
  ], async (root, at) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(result.failureClass, 'runtime-died-unhandled');
    assert.equal(result.runtimeLog, at('runtime.log'));
    assert.equal(result.evidence, DEATH_EVIDENCE);
  });
});

test('full host socket-race signature is blamed on the host, not the product', async () => {
  await withRunRoot([
    [PRODUCTION_LOG, `runtime: boot\n${HOST_ERROR}\n${HOST_FRAME}\n${DEATH_BANNER}\n`],
  ], async (root, at) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(result.failureClass, 'runtime-killed-by-host-socket-race');
    assert.equal(result.runtimeLog, at('production-home', 'logs', 'runtime.log'));
    assert.equal(result.evidence, HOST_ERROR);
  });
});

test('death without the ENOTCONN error line is runtime-died-unhandled', async () => {
  await withRunRoot([
    [PRODUCTION_LOG, `runtime: boot\n${HOST_FRAME}\n${DEATH_BANNER}\n`],
  ], async (root) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(result.failureClass, 'runtime-died-unhandled');
    assert.equal(result.evidence, DEATH_EVIDENCE);
  });
});

test('death without the createSocket frame is runtime-died-unhandled', async () => {
  await withRunRoot([
    [PRODUCTION_LOG, `runtime: boot\n${HOST_ERROR}\n${DEATH_BANNER}\n`],
  ], async (root) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(result.failureClass, 'runtime-died-unhandled');
    assert.equal(result.evidence, DEATH_EVIDENCE);
  });
});

test('death without the Node.js banner is not a death at all', async () => {
  await withRunRoot([
    [PRODUCTION_LOG, `runtime: boot\n${HOST_ERROR}\n${HOST_FRAME}\n`],
  ], async (root) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: false });
    assert.equal(result.failureClass, 'no-evidence');
    assert.equal(result.evidence, null);
  });

  await withRunRoot([
    [PRODUCTION_LOG, `runtime: boot\n${HOST_ERROR}\n${HOST_FRAME}\n`],
  ], async (root) => {
    const result = await classifyFailure({ runRoot: root, summaryPresent: true });
    assert.equal(result.failureClass, 'driver-reported-failure');
    assert.equal(result.evidence, null);
  });
});
