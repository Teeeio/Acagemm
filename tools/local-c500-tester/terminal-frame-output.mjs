import { Writable } from 'node:stream';

// Ink 5 sends a complete frame prefixed with relative erase operations. This
// transport is only for our alternate-screen TUI (no Static or console output).
// Keep Ink's ANSI styling; replace its full-frame erase with changed-row writes.
const repaintPrefix = /^(?:\u001b\[(?:[23]J|2K|\d*A|\d*G|\d*(?:;\d*)?H))+/u;

export const createTerminalFrameOutput = (output) => {
  if (output?.isTTY !== true) return { stdout: output, dispose() {} };
  let painted = [];
  let latest = null;
  let pending = null;
  let frameTimer = null;
  let resizeTimer = null;
  let blocked = false;
  let repaint = false;
  let disposed = false;

  const flush = () => {
    frameTimer = null;
    if (disposed || blocked || resizeTimer || !pending) return;
    const lines = pending;
    pending = null;
    const count = repaint ? stdout.rows - 1 : Math.max(lines.length, painted.length);
    let changes = '';
    for (let row = 0; row < count; row += 1) {
      const line = lines[row] || '';
      if (repaint || line !== (painted[row] || '')) {
        changes += `\u001b[${row + 1};1H\u001b[0m\u001b[2K${line}\u001b[0m`;
      }
    }
    painted = lines;
    repaint = false;
    if (changes) blocked = !output.write(`\u001b[?2026h${changes}\u001b[?2026l`);
  };
  const schedule = () => {
    if (!disposed && !blocked && !resizeTimer && !frameTimer) frameTimer = setTimeout(flush, 16);
  };
  const stdout = new Writable({
    write(chunk, encoding, done) {
      const value = chunk.toString();
      // Ink's App also writes cursor visibility outside complete frames. The
      // screen session owns that lifecycle; these must not replace pending text.
      if (/^(?:\u001b\[\?25[hl])+$/u.test(value)) { done(); return; }
      const frame = value.replace(repaintPrefix, '').replace(/\n$/u, '');
      const lines = frame.split('\n');
      // Do not publish an old-height frame while the viewport is changing.
      // Components must still budget their contents; truncation here would hide
      // controls and disguise a broken layout.
      if (lines.length < stdout.rows) {
        pending = latest = lines;
        schedule();
      }
      done();
    },
  });
  Object.assign(stdout, { isTTY: true, columns: output.columns || 80, rows: output.rows || 30, viewportEvent: 'tui:resize' });

  const resize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      stdout.columns = output.columns || 80;
      stdout.rows = output.rows || 30;
      pending = null;
      repaint = true;
      // App commits the new height before Ink's resize listener calculates Yoga.
      // Publishing dimensions on one event avoids rendering the old tree first.
      stdout.emit(stdout.viewportEvent);
      stdout.emit('resize');
      // Ink can skip writing when the recalculated frame is byte-for-byte equal.
      if (!pending && latest?.length < stdout.rows) pending = latest;
      schedule();
    }, 16);
  };
  const drain = () => { blocked = false; schedule(); };
  output.on('resize', resize);
  output.on('drain', drain);

  return {
    stdout,
    dispose() {
      clearTimeout(frameTimer);
      clearTimeout(resizeTimer);
      disposed = true;
      pending = null;
      output.off('resize', resize);
      output.off('drain', drain);
    },
  };
};
