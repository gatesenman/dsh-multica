/**
 * Node half of the team data service plugin. The browser half in
 * `src/client/` provides `ctx.teamClient`; this entry exists so the package
 * appears as an ordinary Loader row.
 * @module @deepseek-ai/dsh-client-ui-team-client
 */

/** Loader-visible no-op body; the browser half carries the feature. */
export function apply(): void {}
