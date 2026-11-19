/** Live Telegram smoke test (long polling); see README "Live smoke test". */
import { runLiveSmoke } from '../../team-channels/scripts/live-smoke-runner.ts'
import { TelegramChannelProvider } from '../src/index.ts'

await runLiveSmoke({
  provider: 'telegram',
  secrets: { botToken: 'DSH_SMOKE_TELEGRAM_BOT_TOKEN' },
  settings: {},
  optionalSettings: { apiBaseUrl: 'DSH_SMOKE_TELEGRAM_API_BASE_URL' },
  create: secret => new TelegramChannelProvider({ secret, logger: console }),
})
