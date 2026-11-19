/** Decorative occupant for the team inbox sidebar entry. */
import { IconQueueOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function InboxIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconQueueOutlineRegular size={size} />
}
