/** Live DingTalk smoke test; see README "Live smoke test". */
import { runLiveSmoke } from '../../team-channels/scripts/live-smoke-runner.ts'
import { DingTalkChannelProvider } from '../src/index.ts'

await runLiveSmoke({
  provider: 'dingtalk',
  secrets: { clientSecret: 'DSH_SMOKE_DINGTALK_CLIENT_SECRET' },
  settings: { clientId: 'DSH_SMOKE_DINGTALK_CLIENT_ID' },
  optionalSettings: { robotCode: 'DSH_SMOKE_DINGTALK_ROBOT_CODE' },
  create: secret => new DingTalkChannelProvider({ secret, logger: console }),
})
