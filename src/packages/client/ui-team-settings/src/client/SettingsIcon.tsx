/** Decorative occupant for the team settings sidebar entry. */
import { IconSettingsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function SettingsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconSettingsOutlineRegular size={size} />
}
