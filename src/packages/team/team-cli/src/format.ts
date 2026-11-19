/** Plain-text rendering helpers for human output. */

/**
 * Render rows as an aligned table with an upper-case header.
 * @param columns - header labels.
 * @param rows - cell strings, one array per row.
 */
export function table(columns: readonly string[], rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return '(none)'
  const widths = columns.map((c, i) => Math.max(c.length, ...rows.map(r => (r[i] ?? '').length)))
  const line = (cells: readonly string[]) => cells.map((c, i) => i === cells.length - 1 ? c : c.padEnd(widths[i] ?? 0)).join('  ').trimEnd()
  return [line(columns.map(c => c.toUpperCase())), ...rows.map(line)].join('\n')
}

/** `key: value` lines with aligned keys; empty/null values render as `-`. */
export function fields(entries: readonly (readonly [string, unknown])[]): string {
  const width = Math.max(...entries.map(([k]) => k.length))
  return entries.map(([k, v]) => `${`${k}:`.padEnd(width + 1)} ${v === null || v === undefined || v === '' ? '-' : typeof v === 'object' ? JSON.stringify(v) : String(v as string | number | boolean)}`).join('\n')
}

/** Shorten a single-line preview. */
export function clip(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}
