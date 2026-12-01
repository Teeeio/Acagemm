import { MAX_BYTES, fail, jsonBytes } from './protocol.mjs';
export const FRAMING = 'length-prefixed-json/v1';
export const frameLimits = max => {
  if (!Number.isSafeInteger(max) || max < 1024 || max > MAX_BYTES) throw new TypeError('Frame limit must be 1 KiB..16 MiB.');
  return max;
};
export const encodeFrame = (value, maxBytes = MAX_BYTES) => {
  frameLimits(maxBytes);
  const bytes = jsonBytes(value);
  if (!bytes.length || bytes.length > maxBytes) throw fail('ASCEND_STDIO_FRAME_LIMIT', 'JSON frame exceeds its byte limit.');
  const header = Buffer.alloc(4); header.writeUInt32BE(bytes.length);
  return Buffer.concat([header, bytes]);
};
// Only one incomplete frame is retained. The length is checked before allocation.
export const createFrameDecoder = ({ maxBytes = MAX_BYTES, onFrame } = {}) => {
  frameLimits(maxBytes);
  let header = Buffer.alloc(4), used = 0, body = null, offset = 0, frameNumber = 0;
  return {
    get partial() { return used !== 0 || body !== null; },
    get frameNumber() { return frameNumber; },
    push(chunk) {
      let input = Buffer.from(chunk);
      while (input.length) {
        if (!body) {
          if (used === 0) frameNumber++;
          const n = Math.min(4 - used, input.length);
          input.copy(header, used, 0, n); used += n; input = input.subarray(n);
          if (used !== 4) continue;
          const size = header.readUInt32BE();
          if (!size || size > maxBytes) throw fail('ASCEND_STDIO_FRAME_LIMIT', 'Invalid or oversized frame length.');
          body = Buffer.alloc(size); offset = 0; used = 0;
        }
        const n = Math.min(body.length - offset, input.length);
        input.copy(body, offset, 0, n); offset += n; input = input.subarray(n);
        if (offset === body.length) {
          let value;
          try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
          catch { throw fail('ASCEND_STDIO_FRAME_INVALID', 'Frame must contain exact UTF-8 JSON.'); }
          body = null; offset = 0; onFrame(value);
        }
      }
    },
    end() { if (this.partial) throw fail('ASCEND_STDIO_TRUNCATED', 'Channel ended inside a frame.'); },
  };
};
export const writeFrame = (output, value, maxBytes = MAX_BYTES) => new Promise((resolve, reject) => {
  let frame;
  try { frame = encodeFrame(value, maxBytes); } catch (error) { reject(error); return; }
  if (output.destroyed || output.writableEnded) { reject(fail('ASCEND_STDIO_CLOSED', 'Protocol output is closed.')); return; }
  output.write(frame, error => error ? reject(error) : resolve());
});
