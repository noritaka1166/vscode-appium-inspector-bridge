import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

const mask = '[REDACTED]';
const maxLineLength = 64 * 1024;

// Match quoted JSON and CLI/header names, including appium:udid and X-API-Key.
const field =
  /(\b(?:password|passwd|pwd|(?:access[-_]?|refresh[-_]?|auth[-_]?|id[-_]?)?token|api[-_]?key|access[-_]?key|authorization|session[-_ ]?id|device[-_]?udid|udid)\b\\?["']?\s*(?:[:=]\s*|\bis\s+)|--(?:password|access-token|api-key|session-id|udid)\s+|\badb(?:\.exe)?["']?\s+-s\s+)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\n]*)/gi;

export function redactLogLine(input: string): string {
  return (
    stripVTControlCharacters(input)
      // Appium prints full session UUIDs and abbreviated log prefixes.
      .replace(
        /\b(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{8}-[a-f0-9]{16}|[a-f0-9]{40}|emulator-\d+)\b/gi,
        mask,
      )
      .replace(
        /(\b(?:using device|device with udid|session id)\s+)(?!is\b|with\b)["']?[\w-][\w.:-]*["']?/gi,
        '$1[REDACTED]',
      )
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
      .replace(/(\/sessions?\/)[^/?#\s"']+/gi, '$1[REDACTED]')
      .replace(/(\b(?:Bearer|Basic)\s+)[^\s"',}]+/gi, '$1[REDACTED]')
      .replace(/\[([a-f0-9]{8})\](?=\[)/gi, '[REDACTED]')
      .replace(field, (match, prefix: string) => {
        const quote = match[prefix.length];
        if ((quote === '"' || quote === "'") && match.endsWith(quote))
          return prefix + quote + mask + quote;
        // Unquoted passwords and headers can contain spaces and punctuation.
        return prefix + mask;
      })
  );
}

type Output = { append(text: string): void };

/** Each pipe has its own decoder and partial line. Never emit a partial secret. */
export function forwardProcessLogs(
  child: ChildProcessWithoutNullStreams,
  output: Output,
): void {
  for (const stream of [child.stdout, child.stderr]) {
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let oversized = false;
    function flush() {
      output.append(`${oversized ? mask : redactLogLine(pending)}\n`);
      pending = '';
      oversized = false;
    }
    function consume(text: string) {
      let start = 0;
      while (start < text.length) {
        const end = text.indexOf('\n', start);
        const part = text.slice(start, end === -1 ? undefined : end);
        if (pending.length + part.length > maxLineLength) oversized = true;
        if (!oversized) pending += part;
        if (end === -1) return;
        flush();
        start = end + 1;
      }
    }
    stream.on('data', (chunk: Buffer | string) =>
      consume(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
    );
    child.once('close', () => {
      consume(decoder.end());
      if (pending || oversized) flush();
    });
  }
}
