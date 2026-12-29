// What the worker reads and computes, told to an app that asked for it (worker.mjs, the `debug`
// op): loaded only then. Lines are gathered and sent as one `debug` event at most every
// `FLUSH_MS`, so that thousands of reads do not become thousands of messages.
//
// `{t: 'read', source, kind, address, at, ms, bytes}`: a chunk or file from the node, `bytes` null
// if it does not have it, `error` if the read failed; `at` its start on the worker's clock, `ms`
// with its time in the queue. Answers from
// this browser's cache are not among them.
// `{t: 'retry', source, address, error}`: a read that is made again.
// `{t: 'wasm', call, ms, error}`: a call into a module that took `SLOW_MS` or failed.
// `{t: 'calls', calls: {name: [count, ms]}}`: all of them since the last event.

import { hex32 } from './transport.mjs';

const FLUSH_MS = 250;
export const SLOW_MS = 50;

/** What the module needs around a call, not worth a line. */
const PLUMBING = new Set(['memory', 'e2s_alloc', 'e2s_free', 'e2s_out_ptr', 'e2s_out_len']);

export function createDebug(send, { now = () => performance.now(), flushMs = FLUSH_MS } = {}) {
  let lines = [];
  let calls = {};
  let timer = null;

  function flush() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    if (Object.keys(calls).length) lines.push({ t: 'calls', calls });
    send(lines);
    lines = [];
    calls = {};
  }
  const soon = () => void (timer ??= setTimeout(flush, flushMs));
  const add = (line) => {
    lines.push(line);
    soon();
  };
  const text = (e) => String(e?.stack || e?.message || e);

  async function timed(source, kind, address, read) {
    const start = now();
    const line = { t: 'read', source, kind, address: hex32(address), at: start };
    try {
      const data = await read();
      add({ ...line, ms: now() - start, bytes: data?.length ?? null });
      return data;
    } catch (e) {
      add({ ...line, ms: now() - start, bytes: null, error: String(e?.message ?? e) });
      throw e;
    }
  }

  return {
    /** Sends what is gathered: before each reply, as the page may end the worker after it. */
    flush,

    /** A read is made again (transport.mjs, `onRetry`). */
    retry: (source) => (e, address) => add({ t: 'retry', source, address, error: String(e?.message ?? e) }),

    /** `src`, with a line for each read of it. */
    source: (src) => ({
      ...src,
      chunk: (address, kind) => timed(src.name, kind === 'cac' ? 'chunk' : 'record or chunk', address, () => src.chunk(address, kind)),
      bytes: (reference, length) => timed(src.name, 'file', reference, () => src.bytes(reference, length)),
    }),

    /** Has the calls into a module (e2s.mjs) counted and timed. */
    module(e2s) {
      const exports = e2s.x;
      const x = {};
      for (const [name, value] of Object.entries(exports)) {
        if (PLUMBING.has(name) || typeof value !== 'function') {
          x[name] = value;
          continue;
        }
        x[name] = (...args) => {
          const start = now();
          let error;
          try {
            const status = value(...args);
            // What it refused is in its output, which the caller reads next.
            if (typeof status === 'number' && status !== 0) {
              error = new TextDecoder().decode(new Uint8Array(exports.memory.buffer, exports.e2s_out_ptr(), exports.e2s_out_len()).slice());
            }
            return status;
          } catch (e) {
            error = text(e);
            throw e;
          } finally {
            const ms = now() - start;
            const all = (calls[name] ??= [0, 0]);
            all[0]++;
            all[1] += ms;
            soon();
            if (error !== undefined || ms >= SLOW_MS) lines.push({ t: 'wasm', call: name, ms, error });
          }
        };
      }
      e2s.x = x;
      return e2s;
    },
  };
}
