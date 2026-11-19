/** Live Feishu/Lark smoke test; see README "Live smoke test". */
import { runLiveSmoke } from '../../team-channels/scripts/live-smoke-runner.ts'
import { LarkChannelProvider } from '../src/index.ts'

await runLiveSmoke({
  provider: 'lark',
  secrets: { appSecret: 'DSH_SMOKE_LARK_APP_SECRET' },
  settings: { appId: 'DSH_SMOKE_LARK_APP_ID' },
  optionalSettings: { domain: 'DSH_SMOKE_LARK_DOMAIN' },
  create: secret => new LarkChannelProvider({ secret, logger: console }),
})
