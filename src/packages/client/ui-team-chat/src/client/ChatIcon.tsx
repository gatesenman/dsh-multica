/** Decorative occupant for the team chat sidebar entry. */
import { IconNewChatOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function ChatIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconNewChatOutlineRegular size={size} />
}
