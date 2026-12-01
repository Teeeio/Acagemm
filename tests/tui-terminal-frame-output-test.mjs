import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import React from 'react';
import { render, Text } from 'ink';
import { createTerminalFrameOutput } from '../tools/local-c500-tester/terminal-frame-output.mjs';

const pause = () => new Promise(resolve => setTimeout(resolve, 40));
const redirected = { isTTY: false };
assert.equal(createTerminalFrameOutput(redirected).stdout, redirected);
const output = new EventEmitter();
const writes = [];
let writable = true;
Object.assign(output, { isTTY: true, columns: 40, rows: 12, write(value) { writes.push(value); return writable; } });
const frames = createTerminalFrameOutput(output), { stdout } = frames;
const inkFrame = header => `\x1b[2K\x1b[1A\x1b[2K\x1b[G${header}\nunchanged body\n`;
stdout.write(inkFrame('\x1b[32mheader\x1b[39m'));
await pause();
assert.equal(writes.length, 1);
assert.match(writes[0], /\x1b\[32mheader\x1b\[39m/u, 'Ink styling is preserved');
assert.ok(writes[0].startsWith('\x1b[?2026h') && writes[0].endsWith('\x1b[?2026l'));
assert.match(writes[0], /\x1b\[1;1H\x1b\[0m\x1b\[2K/u, 'clear each row before writing, including full-width rows');
stdout.write(inkFrame('next header'));
await pause();
assert.equal(writes.length, 2);
assert.doesNotMatch(writes[1], /unchanged body|\n/u, 'changed rows do not resend the body or scroll');
stdout.write(inkFrame('next header'));
await pause();
assert.equal(writes.length, 2, 'identical frames produce no terminal output');

writable = false;
stdout.write(inkFrame('blocked header'));
await pause();
assert.equal(writes.length, 3);
stdout.write(inkFrame('superseded header'));
stdout.write(inkFrame('latest header'));
await pause();
assert.equal(writes.length, 3, 'wait for the native stream to drain');
writable = true;
output.emit('drain');
await pause();
assert.equal(writes.length, 4);
assert.match(writes[3], /latest header/u);
assert.doesNotMatch(writes[3], /superseded/u, 'keep only the latest complete frame under backpressure');

const events = [];
stdout.on(stdout.viewportEvent, () => { events.push('app'); stdout.write(inkFrame(`size ${stdout.columns}`)); });
stdout.on('resize', () => events.push('ink'));
output.columns = 20;
output.emit('resize');
output.columns = 30;
output.emit('resize');
await pause(); await pause();
assert.deepEqual(events, ['app', 'ink'], 'coalesce resize events, update App before Ink');
assert.equal(stdout.columns, 30);
assert.match(writes.at(-1), /size 30/u);
assert.equal(writes.some(value => /\x1b\[(?:2|3)J/u.test(value)), false);
const count = writes.length;
stdout.write(inkFrame('must not render after cleanup'));
frames.dispose();
output.emit('resize');
await pause();
assert.equal(writes.length, count);
assert.equal(output.listenerCount('resize'), 0);
assert.equal(output.listenerCount('drain'), 0);
// Ink's mount/unmount writes standalone cursor controls after rendering. They
// must not replace the first frame while waiting for the transport's flush.
const realOutput = new PassThrough(), realInput = new PassThrough();
Object.assign(realOutput, { isTTY: true, columns: 40, rows: 12 });
Object.assign(realInput, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
const realWrites = [];
realOutput.on('data', chunk => realWrites.push(String(chunk)));
const realFrames = createTerminalFrameOutput(realOutput);
const ui = render(React.createElement(Text, null, 'first frame\nsecond line'), {
  stdout: realFrames.stdout, stderr: realOutput, stdin: realInput, patchConsole: false, exitOnCtrlC: false,
});
try {
  await pause();
  assert.equal(realWrites.length, 1, 'Ink cursor writes cannot overwrite or add a text frame');
  assert.match(realWrites[0], /first frame/u);
  assert.match(realWrites[0], /second line/u);
} finally {
  ui.unmount(); ui.cleanup(); realFrames.dispose(); realInput.destroy(); realOutput.destroy();
}
console.log('[tui-terminal-frame-output] row diffs, ANSI, resize ordering, backpressure and cleanup passed; CPU only');
