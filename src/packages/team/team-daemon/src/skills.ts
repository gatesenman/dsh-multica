/** Skill materialization into each backend's skill directory. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import type { AgentProviderKind, Skill } from '@deepseek-ai/dsh-team-contracts'

/**
 * Default skill directory, relative to the run workdir, per provider. `dsh`
 * reads `.dsh/skills` and `.agents/skills`; product CLIs use their own
 * project-level directories, and generic ACP agents use the shared
 * `.agents/skills` convention. A backend may override its directory.
 */
export const DEFAULT_SKILL_DIRECTORIES: Readonly<Record<AgentProviderKind, string>> = {
  'dsh': '.dsh/skills',
  'claude-code': '.claude/skills',
  'codex': '.agents/skills',
  'cursor-agent': '.cursor/skills',
  'copilot': '.github/skills',
  'gemini': '.gemini/skills',
  'opencode': '.opencode/skills',
  'kimi': '.agents/skills',
  'qwen': '.qwen/skills',
  'grok': '.agents/skills',
  'acp': '.agents/skills',
}

/** Marker file identifying a skill directory this daemon owns (and may replace). */
export const SKILL_MARKER = '.dsh-team-skill'

/** Resolve one skill-relative file path, rejecting traversal and absolute paths. */
function safeRelative(path: string): string {
  const normalized = normalize(path)
  if (normalized === '' || isAbsolute(normalized) || normalized === '..' || normalized.startsWith(`..${sep}`)) {
    throw new Error(`skill file path ${JSON.stringify(path)} escapes the skill directory`)
  }
  return normalized
}

/**
 * Write each skill into `<workdir>/<skillDirectory>/<name>/`. A same-named
 * directory not created by this daemon (no marker) is left untouched.
 * `.b64`-suffixed files are decoded to bytes under the unsuffixed name.
 * @param workdir - absolute run working directory.
 * @param skillDirectory - backend skill directory relative to the workdir.
 * @param skills - workspace skills attached to the agent.
 * @returns names written and names skipped because a foreign directory exists.
 */
export async function materializeSkills(
  workdir: string,
  skillDirectory: string,
  skills: readonly Skill[],
): Promise<{ readonly written: string[]; readonly skipped: string[] }> {
  const written: string[] = []
  const skipped: string[] = []
  const root = join(workdir, safeRelative(skillDirectory))
  for (const skill of skills) {
    const target = join(root, skill.name)
    let owned = true
    try {
      await readFile(join(target, SKILL_MARKER), 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      owned = false
    }
    if (!owned) {
      try {
        await readFile(join(target, 'SKILL.md'))
        skipped.push(skill.name)
        continue
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    await rm(target, { recursive: true, force: true })
    for (const [path, content] of Object.entries(skill.files)) {
      const relative = safeRelative(path)
      const isBinary = relative.endsWith('.b64')
      const file = join(target, isBinary ? relative.slice(0, -'.b64'.length) : relative)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, isBinary ? Buffer.from(content, 'base64') : content)
    }
    await writeFile(join(target, SKILL_MARKER), `${skill.id}\n`)
    written.push(skill.name)
  }
  return { written, skipped }
}
