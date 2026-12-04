export function mentionDeletion(text, ranges, start, end, key) {
  if (start === end) {
    if (key === 'Backspace') {
      const range = ranges.find(({ start: from, end: to }) => from < start && (start <= to || (start === to + 1 && text[to] === ' ')));
      return range ? [range.start, Math.max(range.end, end)] : null;
    }
    const range = ranges.find(({ start: from, end: to }) => from <= start && start < to);
    return range ? [range.start, range.end] : null;
  }
  const touched = ranges.filter(range => range.start < end && range.end > start);
  return touched.length ? [Math.min(start, touched[0].start), Math.max(end, touched.at(-1).end)] : null;
}
