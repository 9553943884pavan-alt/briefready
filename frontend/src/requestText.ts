export const textareaValue = (source: string) => source.replace(/\r\n?/g, '\n');

export function replaceTextareaRange(source: string, start: number, end: number, replacement: string): string {
  // Selection offsets count textarea code units after HTML's newline normalization.
  const positions = [0];
  for (let offset = 0; offset < source.length;) {
    offset += source.startsWith('\r\n', offset) ? 2 : 1;
    positions.push(offset);
  }
  return source.slice(0, positions[start]) + replacement + source.slice(positions[end]);
}

export function applyTextareaChange(previous: string, next: string): string {
  if (!previous.includes('\r')) return next;
  const normalized = textareaValue(previous);
  let start = 0;
  while (start < Math.min(normalized.length, next.length) && normalized[start] === next[start]) start += 1;
  let oldEnd = normalized.length;
  let newEnd = next.length;
  while (oldEnd > start && newEnd > start && normalized[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return replaceTextareaRange(previous, start, oldEnd, next.slice(start, newEnd));
}
