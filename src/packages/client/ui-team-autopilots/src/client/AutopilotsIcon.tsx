/** Decorative occupant for the team autopilots sidebar entry. */
import { IconAlarmClockOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function AutopilotsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconAlarmClockOutlineRegular size={size} />
}
