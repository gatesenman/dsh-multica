import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { startMockLlmServer, type MockLlmServer } from '@deepseek-ai/dsh-llm-mock-server'

/**
 * Keyless REAL-composition coverage for WS-C: the shipped `team` profile with
 * the embedded daemon claims a queued `dsh`-provider run, executes it as a
 * dsh Agent session against `@deepseek-ai/dsh-llm-mock-server`, streams run
 * events, and completes. See fixtures/team-e2e-driver.ts.
 */

const driver = fileURLToPath(new URL('./fixtures/team-e2e-driver.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/team-e2e.patch.yml', import.meta.url))
const repoTsconfig = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url))

let server: MockLlmServer | undefined
afterEach(async () => {
  await server?.close()
  server = undefined
})

interface DriverResult {
  readonly run: { readonly status: string; readonly resultSummary: string | null; readonly failureMessage?: string | null }
  readonly events: ReadonlyArray<{ readonly type: string }>
}

it('dsh --profile team runs a dsh-provider agent to completed through the embedded daemon', async () => {
  server = await startMockLlmServer({ sequence: ['success'], repeatLast: true, successText: 'WSC_E2E_DONE' })
  const { stdout, stderr } = await runLoaderSmoke({
    label: 'ws-c team embedded daemon e2e',
    tempDirPrefix: 'wsc-team-e2e-',
    binScript: driver,
    libBinScript: driver,
    configPath,
    tsconfigPath: repoTsconfig,
    env: {
      DSH_TEST_MOCK_LLM_URL: server.baseURL,
      DEEPSEEK_API_KEY: 'wsc-e2e-key',
      DSH_TELEMETRY_DISABLED: '1',
    },
  })
  expect(stderr).not.toContain('UNHANDLED')
  const line = stdout.split('\n').find(entry => entry.startsWith('WSC_E2E_RESULT '))
  expect(line, `stdout:\n${stdout}\nstderr:\n${stderr}`).toBeDefined()
  const result = JSON.parse(line!.slice('WSC_E2E_RESULT '.length)) as DriverResult
  expect(result.run, JSON.stringify(result.run)).toMatchObject({ status: 'completed' })
  expect(result.run.resultSummary ?? '').toContain('WSC_E2E_DONE')
  const types = result.events.map(event => event.type)
  expect(types).toContain('assistant-text')
  expect(server.requests.length).toBeGreaterThan(0)
}, LOADER_SMOKE_TEST_TIMEOUT_MS)
