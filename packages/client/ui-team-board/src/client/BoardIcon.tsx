/** Decorative occupant for the team board sidebar entry. */
import { IconDeliverDocRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function BoardIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconDeliverDocRegular size={size} />
}
