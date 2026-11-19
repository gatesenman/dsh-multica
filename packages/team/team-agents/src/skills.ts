/**
 * Skill packaging: unpack `.skill` / `.zip` archives into a skill file map,
 * read `SKILL.md` front matter, and resolve import URLs (GitHub tree/blob
 * links, skills.sh pages, raw `SKILL.md`, archive links) to fetchable sources.
 * Pure helpers plus one `fetch`-based loader; no storage.
 * @module @deepseek-ai/dsh-team-agents/src/skills
 */
import { unzipSync } from 'fflate'
import { TeamError } from '@deepseek-ai/dsh-team-contracts'

/** Bounds applied to one imported skill (complete unpacked result). */
export const SKILL_LIMITS = {
  maxFiles: 500,
  maxTotalBytes: 8 * 1024 * 1024,
  maxArchiveBytes: 16 * 1024 * 1024,
} as const

/** Unpacked skill content: relative path → UTF-8 text (binary files base64 with a `.b64` suffix). */
export type SkillFiles = Record<string, string>

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * Parse the YAML-ish front matter block of a `SKILL.md` (only flat
 * `key: value` scalars are read; quotes are stripped).
 * @param markdown - SKILL.md content.
 * @returns the scalar fields found (possibly empty).
 */
export function readFrontMatter(markdown: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)
  const block = match?.[1]
  if (block === undefined) return {}
  const out: Record<string, string> = {}
  for (const line of block.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    const key = kv?.[1]
    const raw = kv?.[2]
    if (key === undefined || raw === undefined) continue
    let value = raw.trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\''))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/**
 * Normalize any label into a valid skill name (`[a-z0-9][a-z0-9-]{0,63}`).
 * @param raw - Front-matter name, directory name, or file stem.
 * @returns a valid name, or null when nothing usable remains.
 */
export function normalizeSkillName(raw: string): string | null {
  const name = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return SKILL_NAME_RE.test(name) ? name : null
}

function isSafeRelativePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || /^[A-Za-z]:/.test(path)) return false
  return path.split('/').every(seg => seg !== '' && seg !== '.' && seg !== '..')
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/**
 * Encode one file for the skill map: valid UTF-8 without NUL stays text,
 * everything else becomes base64 under `<path>.b64`.
 */
function encodeFile(path: string, bytes: Uint8Array): [string, string] {
  try {
    const text = decoder.decode(bytes)
    if (!text.includes('\u0000')) return [path, text]
  } catch {
    // binary
  }
  return [`${path}.b64`, Buffer.from(bytes).toString('base64')]
}

/**
 * Select the skill root inside an unpacked tree and re-key its files relative
 * to it. The root is the shallowest directory containing `SKILL.md`; when
 * `subdir` is given, the root must be inside it.
 * @param entries - Path → bytes (directories omitted).
 * @param subdir - Optional directory to restrict the search to.
 * @returns the root-relative files and the root directory name ('' at top).
 */
export function selectSkillRoot(
  entries: ReadonlyMap<string, Uint8Array>, subdir = '',
): { files: SkillFiles; rootName: string } {
  const prefix = subdir === '' ? '' : `${subdir.replace(/^\/+|\/+$/g, '')}/`
  const roots = [...entries.keys()]
    .filter(p => p.startsWith(prefix) && (p === `${prefix}SKILL.md` || p.endsWith('/SKILL.md')))
    .map(p => p.slice(0, -'SKILL.md'.length))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  const root = roots[0]
  if (root === undefined) throw new TeamError('invalid', 'archive contains no SKILL.md')
  const files: SkillFiles = {}
  let total = 0
  let count = 0
  for (const [path, bytes] of entries) {
    if (!path.startsWith(root)) continue
    const rel = path.slice(root.length)
    if (rel.startsWith('__MACOSX/') || rel.split('/').some(seg => seg === '.DS_Store')) continue
    if (!isSafeRelativePath(rel)) throw new TeamError('invalid', `unsafe path in skill archive: ${path}`)
    count++
    total += bytes.byteLength
    if (count > SKILL_LIMITS.maxFiles) throw new TeamError('invalid', `skill has more than ${SKILL_LIMITS.maxFiles} files`)
    if (total > SKILL_LIMITS.maxTotalBytes) throw new TeamError('invalid', `skill exceeds ${SKILL_LIMITS.maxTotalBytes} bytes`)
    const [key, value] = encodeFile(rel, bytes)
    files[key] = value
  }
  if (!('SKILL.md' in files)) throw new TeamError('invalid', 'SKILL.md must be UTF-8 text')
  const rootName = root.replace(/\/$/, '').split('/').pop() ?? ''
  return { files, rootName }
}

/**
 * Unpack a `.skill` or `.zip` archive.
 * @param bytes - Archive bytes.
 * @returns path → bytes for every regular file.
 */
export function unpackArchive(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.byteLength > SKILL_LIMITS.maxArchiveBytes) {
    throw new TeamError('invalid', `archive exceeds ${SKILL_LIMITS.maxArchiveBytes} bytes`)
  }
  let raw: Record<string, Uint8Array>
  let declared = 0
  try {
    raw = unzipSync(bytes, {
      filter: (file) => {
        declared += file.originalSize
        if (declared > SKILL_LIMITS.maxTotalBytes * 4) throw new TeamError('invalid', 'archive expands too large')
        return !file.name.endsWith('/')
      },
    })
  } catch (error) {
    if (error instanceof TeamError) throw error
    throw new TeamError('invalid', `not a valid .skill/.zip archive: ${String(error)}`)
  }
  return new Map(Object.entries(raw))
}

/** Parsed skill ready to store. */
export interface ParsedSkill {
  readonly name: string
  readonly description: string
  readonly files: SkillFiles
}

/**
 * Turn a selected skill root into a stored skill shape.
 * @param files - Root-relative files (must include SKILL.md).
 * @param fallbackName - Directory or file stem used when front matter has no name.
 * @returns name, description, files.
 */
export function parseSkill(files: SkillFiles, fallbackName: string): ParsedSkill {
  const md = files['SKILL.md']
  if (md === undefined) throw new TeamError('invalid', 'A skill needs SKILL.md')
  const front = readFrontMatter(md)
  const name = normalizeSkillName(front['name'] ?? '') ?? normalizeSkillName(fallbackName)
  if (name === null) throw new TeamError('invalid', 'skill has no usable name (set `name:` in SKILL.md front matter)')
  return { name, description: (front['description'] ?? '').slice(0, 2000), files }
}

/** Where a skill URL points. */
export type SkillUrlSource =
  | { readonly kind: 'github'; readonly owner: string; readonly repo: string; readonly ref: string; readonly path: string; readonly skillName?: string }
  | { readonly kind: 'archive'; readonly url: string }
  | { readonly kind: 'skill-md'; readonly url: string }

/**
 * Classify an import URL.
 *
 * - `https://github.com/<o>/<r>[/tree|blob/<ref>/<path>]`
 * - `https://skills.sh/<o>/<r>/<skill>` (resolved as a GitHub repo search for that skill directory)
 * - any `https://…/*.zip|*.skill` (archive) or `https://…/SKILL.md` (single file)
 * @param url - User-provided URL.
 * @returns the classified source.
 */
export function classifyUrl(url: string): SkillUrlSource {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new TeamError('invalid', `invalid URL: ${url}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new TeamError('invalid', 'skill URL must be http(s)')
  const segs = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const [s0, s1, s2, s3] = segs
  if (parsed.hostname === 'github.com' && s0 !== undefined && s1 !== undefined) {
    const repo = s1.replace(/\.git$/, '')
    if (s3 !== undefined && (s2 === 'tree' || s2 === 'blob')) {
      let path = segs.slice(4).join('/')
      if (s2 === 'blob') path = path.replace(/(^|\/)SKILL\.md$/, '')
      return { kind: 'github', owner: s0, repo, ref: s3, path }
    }
    return { kind: 'github', owner: s0, repo, ref: 'HEAD', path: '' }
  }
  if ((parsed.hostname === 'skills.sh' || parsed.hostname === 'www.skills.sh') && s0 !== undefined && s1 !== undefined && s2 !== undefined) {
    return { kind: 'github', owner: s0, repo: s1, ref: 'HEAD', path: '', skillName: s2 }
  }
  if (/\.(zip|skill)$/i.test(parsed.pathname)) return { kind: 'archive', url }
  if (/(^|\/)SKILL\.md$/.test(parsed.pathname)) return { kind: 'skill-md', url }
  throw new TeamError('invalid', 'unsupported skill URL (use a GitHub link, skills.sh page, .zip/.skill, or SKILL.md URL)')
}

/** `fetch` signature the loader needs (injectable for tests). */
export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{
  ok: boolean
  status: number
  arrayBuffer(): Promise<ArrayBuffer>
}>

async function fetchBytes(fetchImpl: FetchLike, url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetchImpl(url, signal === undefined ? {} : { signal })
  if (!response.ok) throw new TeamError('unavailable', `fetch ${url} failed with HTTP ${response.status}`)
  const buf = new Uint8Array(await response.arrayBuffer())
  if (buf.byteLength > SKILL_LIMITS.maxArchiveBytes) throw new TeamError('invalid', `download exceeds ${SKILL_LIMITS.maxArchiveBytes} bytes`)
  return buf
}

/**
 * Download and parse one skill from a URL.
 * @param url - Import URL.
 * @param fetchImpl - Fetch implementation.
 * @param signal - Optional abort signal.
 * @returns the parsed skill.
 */
export async function loadSkillFromUrl(url: string, fetchImpl: FetchLike, signal?: AbortSignal): Promise<ParsedSkill> {
  const source = classifyUrl(url)
  switch (source.kind) {
    case 'skill-md': {
      const bytes = await fetchBytes(fetchImpl, source.url, signal)
      const files = { 'SKILL.md': new TextDecoder().decode(bytes) }
      const stem = new URL(source.url).pathname.split('/').filter(Boolean).slice(-2, -1)[0] ?? 'skill'
      return parseSkill(files, stem)
    }
    case 'archive': {
      const entries = unpackArchive(await fetchBytes(fetchImpl, source.url, signal))
      const { files, rootName } = selectSkillRoot(entries)
      const stem = (new URL(source.url).pathname.split('/').pop() ?? 'skill').replace(/\.(zip|skill)$/i, '')
      return parseSkill(files, rootName || stem)
    }
    case 'github': {
      const archiveUrl = `https://codeload.github.com/${source.owner}/${source.repo}/zip/${encodeURIComponent(source.ref)}`
      const entries = unpackArchive(await fetchBytes(fetchImpl, archiveUrl, signal))
      // GitHub archives wrap everything in one `<repo>-<ref>/` directory.
      const top = [...entries.keys()][0]?.split('/')[0] ?? ''
      const stripped = new Map<string, Uint8Array>()
      for (const [path, bytes] of entries) {
        if (path.startsWith(`${top}/`)) stripped.set(path.slice(top.length + 1), bytes)
      }
      let subdir = source.path
      if (source.skillName !== undefined) {
        const wanted = source.skillName
        const hit = [...stripped.keys()]
          .filter(p => p.endsWith('/SKILL.md') || p === 'SKILL.md')
          .map(p => p.slice(0, -'SKILL.md'.length).replace(/\/$/, ''))
          .find(dir => dir.split('/').pop() === wanted)
        if (hit === undefined) throw new TeamError('not_found', `skill '${wanted}' not found in ${source.owner}/${source.repo}`)
        subdir = hit
      }
      const { files, rootName } = selectSkillRoot(stripped, subdir)
      return parseSkill(files, rootName || source.repo)
    }
  }
}
