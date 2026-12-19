import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

const mask = '[REDACTED]';
const maxLineLength = 64 * 1024;

// Find names independently of their values. The first field owns its entire
// quoted value, including any escaped quotes or other field names inside it.
const fieldNames = [
  /\b(?:password|passwd|pwd|authorization|token|udid)\b/gi,
  /\b(?:access|refresh|auth|id)[-_]?token\b/gi,
  /\b(?:api|access)[-_]?key\b/gi,
  /\b(?:device[-_]?udid|session[-_ ]?id)\b/gi,
];
const separator = /\\?["']?\s*(?:[:=]\s*|\bis\s+)/iy;
const commandPrefixes = [
  /--(?:password|access-token|api-key|session-id|udid)\s+/gi,
  /\badb(?:\.exe)?["']?\s+-s\s+/gi,
];

function valueOffsets(line: string): number[] {
  const offsets = [];
  for (const prefix of commandPrefixes) {
    for (const match of line.matchAll(prefix))
      offsets.push(match.index + match[0].length);
  }
  for (const names of fieldNames) {
    for (const match of line.matchAll(names)) {
      separator.lastIndex = match.index + match[0].length;
      if (separator.test(line)) offsets.push(separator.lastIndex);
    }
  }
  return offsets.sort((a, b) => a - b);
}

function closingQuote(line: string, start: number): number {
  const quote = line[start];
  if (quote !== '"' && quote !== "'") return -1;
  let escaped = false;
  for (let i = start + 1; i < line.length; i++) {
    if (!escaped && line[i] === quote) return i;
    escaped = !escaped && line[i] === '\\';
  }
  return -1;
}

function redactFields(line: string): string {
  let result = '';
  let cursor = 0;
  for (const start of valueOffsets(line)) {
    if (start < cursor) continue;
    result += line.slice(cursor, start);
    const end = closingQuote(line, start);
    // Unquoted or incomplete values can include spaces and punctuation.
    if (end === -1) return result + mask;
    result += line[start] + mask + line[end];
    cursor = end + 1;
  }
  return result + line.slice(cursor);
}

export function redactLogLine(input: string): string {
  return redactFields(
    stripVTControlCharacters(input)
      // Appium prints full session UUIDs and abbreviated log prefixes.
      .replace(/\b[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\b/gi, mask)
      .replace(/\b[a-f0-9]{8}-[a-f0-9]{16}\b/gi, mask)
      .replace(/\b[a-f0-9]{40}\b/gi, mask)
      .replace(/\bemulator-\d+\b/gi, mask)
      .replace(
        /(\b(?:using device|device with udid|session id)\s+)(?!is\b|with\b)["']?[\w-][\w.:-]*["']?/gi,
        '$1[REDACTED]',
      )
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
      .replace(/(\/sessions?\/)[^/?#\s"']+/gi, '$1[REDACTED]')
      .replace(/(\b(?:Bearer|Basic)\s+)[^\s"',}]+/gi, '$1[REDACTED]')
      .replace(/\[([a-f0-9]{8})\](?=\[)/gi, '[REDACTED]'),
  );
}

type Output = { append(text: string): void };

class LogBuffer {
  private pending = '';
  private oversized = false;

  constructor(private readonly output: Output) {}

  flush(): void {
    if (this.pending || this.oversized) this.writeLine();
  }

  private writeLine(): void {
    const line = this.oversized ? mask : redactLogLine(this.pending);
    this.output.append(`${line}\n`);
    this.pending = '';
    this.oversized = false;
  }

  consume(text: string): void {
    let start = 0;
    while (start < text.length) {
      const end = text.indexOf('\n', start);
      const part = text.slice(start, end === -1 ? undefined : end);
      if (this.pending.length + part.length > maxLineLength)
        this.oversized = true;
      if (!this.oversized) this.pending += part;
      if (end === -1) return;
      this.writeLine();
      start = end + 1;
    }
  }
}

/** Each pipe has its own decoder and partial line. Never emit a partial secret. */
export function forwardProcessLogs(
  child: ChildProcessWithoutNullStreams,
  output: Output,
): void {
  for (const stream of [child.stdout, child.stderr]) {
    const decoder = new StringDecoder('utf8');
    const buffer = new LogBuffer(output);
    stream.on('data', (chunk: Buffer | string) =>
      buffer.consume(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
    );
    child.once('close', () => {
      buffer.consume(decoder.end());
      buffer.flush();
    });
  }
}
