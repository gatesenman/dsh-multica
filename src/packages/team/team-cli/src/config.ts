/** Persisted CLI settings (server, token, default workspace) and their env/flag overrides. */
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface CliConfig {
  server?: string
  token?: string
  workspace?: string
}

/** `DSH_TEAM_CONFIG`, else `$DSH_HOME/team-cli.json`, else `~/.dsh/team-cli.json`. */
export function configPath(env: Readonly<Record<string, string | undefined>>): string {
  if (env['DSH_TEAM_CONFIG'] !== undefined && env['DSH_TEAM_CONFIG'] !== '') return env['DSH_TEAM_CONFIG']
  const home = env['DSH_HOME'] !== undefined && env['DSH_HOME'] !== '' ? env['DSH_HOME'] : join(homedir(), '.dsh')
  return join(home, 'team-cli.json')
}

export async function readConfig(path: string): Promise<CliConfig> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

/** Write with mode 0600: the file holds a bearer token. */
export async function writeConfig(path: string, config: CliConfig): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  await chmod(path, 0o600)
}
