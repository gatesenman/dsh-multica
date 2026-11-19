# @deepseek-ai/dsh-team-runs

Durable run queue and run state machine (`ctx.teamRuns`).

Owner: workstream **WS-B**. See the [PLAN](../../../docs/multica-alignment/PLAN.md).

## Use this package

The default export, `TeamRunQueueService`, implements the contract `TeamRunQueue`. It injects `storageDomain`, `teamAgents`, and `teamAccess`, and reads `teamRuntimes` and `teamBoard` through `ctx.get`.

- **State machine:** every status change is checked against the contract `RUN_TRANSITIONS` table, and an illegal move throws `TeamError('conflict')`.
- **Single writer:** all mutations run through one in-process lock. `team/run-changed` (and `team/run-events`) are emitted only after the write is durable.
- **Enqueue / dedup:** there is at most one waiting (`queued`/`deferred`) run per agent + issue. A later trigger for the same pair coalesces into it, and comment ids are unioned. An `assignment` that absorbs comments becomes a `reply` so the new comments are highlighted. Chat runs never coalesce. A future `notBefore` creates a `deferred` run. Runs inherit the agent's pinned runtime.
- **Claim:** atomic and FIFO (creation stamps are strictly increasing). It honours the agent's `maxConcurrentRuns` and the runtime's `maxConcurrentRuns` (20 when the registry doesn't know the runtime). A pinned run is claimable only by its runtime. An unpinned run needs a registry-known runtime in the same workspace, with the same provider, that is not offline, and that is either public or owned by the agent's owner.
- **Auto-retry:** a failure whose reason is in `AUTO_RETRYABLE_REASONS` creates a new attempt (same trigger, `attempt + 1`) while `attempt < maxAttempts`. The new attempt is `deferred` for `retryDelayMs`. Retries after `runtime_offline`/`runtime_recovery` are unpinned unless the agent pins a runtime.
- **Housekeeping (`sweep`, timer):** promotes due deferred runs. Fails queued runs older than `queuedExpiryMs` with `queued_expired`. Fails dispatched runs not started within `dispatchedTimeoutMs` with `runtime_offline`, which is retried.
- **Issue hand-back:** a run that fails for good moves its issue `in_progress → todo` when no other run is active on it. The update goes through `teamBoard.updateIssue` as the run's agent principal.
- **User operations:** `cancel`, `retry` (a new run with a `retry` trigger; the original issue is resolved by following `previousRunId`), and `steer` (only `running` runs, forwarded as `run.steer`). Each requires `canRunAgent` or `canEditAgent`; the run's own run token may also cancel or steer it. `cancel` of a slot-holding run sends `run.cancel` to its runtime.
- **Push:** a newly claimable run sends `runs.available` to its eligible runtimes.

Storage: domain `team_runs` (tables `runs`, `logs`; one execution log per run, capped at `maxEventsPerRun`).

## Model Experience

### Run queue

#### What the model sees

Nothing. Queue state and the execution log are host-side records.

#### Token effect

Zero.

#### KV Cache effect

Independent.

## Known Limitations and Deferred Work

- One host process is the single writer. The lock is in-process, so a multi-host deployment needs a backend with row-level claims.
- `list` scans the in-memory table and uses offset cursors. That is fine for single-workspace scale; secondary indexes are deferred together with storage-domain indexes.
- Failures that are cancellations do not hand the issue back. Only a failure that will not be retried does.
