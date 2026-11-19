/**
 * The `team` profile bundle: `dsh --profile team` = dsh-base + dsh-web-app + this layer.
 * The layer is split into one patch file per workstream so parallel work never
 * edits the same file. See docs/multica-alignment/PLAN.md.
 * @module @deepseek-ai/dsh-team-app
 */

/** Patch files in application order. */
export const TEAM_APP_PATCHES: readonly string[] = ['ws-a', 'ws-b', 'ws-c', 'ws-d', 'ws-e', 'ws-f']
