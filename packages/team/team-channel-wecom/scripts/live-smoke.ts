/** Live WeCom smart-bot smoke test; see README "Live smoke test". */
import { runLiveSmoke } from '../../team-channels/scripts/live-smoke-runner.ts'
import { WeComChannelProvider } from '../src/index.ts'

await runLiveSmoke({
  provider: 'wecom',
  secrets: { secret: 'DSH_SMOKE_WECOM_SECRET' },
  settings: { botId: 'DSH_SMOKE_WECOM_BOT_ID' },
  optionalSettings: { wsUrl: 'DSH_SMOKE_WECOM_WS_URL', botName: 'DSH_SMOKE_WECOM_BOT_NAME' },
  create: secret => new WeComChannelProvider({ secret, logger: console }),
})
