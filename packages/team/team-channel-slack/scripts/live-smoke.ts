/** Live Slack smoke test; see README "Live smoke test". */
import { runLiveSmoke } from '../../team-channels/scripts/live-smoke-runner.ts'
import { SlackChannelProvider } from '../src/index.ts'

await runLiveSmoke({
  provider: 'slack',
  secrets: { botToken: 'DSH_SMOKE_SLACK_BOT_TOKEN', appToken: 'DSH_SMOKE_SLACK_APP_TOKEN' },
  settings: {},
  create: secret => new SlackChannelProvider({ secret, logger: console }),
})
