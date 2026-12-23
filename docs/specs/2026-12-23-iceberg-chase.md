# Iceberg chase execution v0.1.0

## Goal
Deliver a Node 20+ ESM library and CLI for bounded, one-clip-at-a-time spot and linear futures execution across six pinned Siebly SDKs. Default to keyless simulation.

## Decisions
Use venue-native order quantities and quote notional = price × quantity × contract multiplier. Keep decimals as strings at I/O boundaries. Freeze the initial anchor, rounded schedule, risk settings and execution mode per run. Keep a single writer lock through each reconciliation and its associated side effects, releasing it between polls so a separate cancel command can act. Persist intents before side effects, query the final cumulative fill after cancellation, and fail closed on ambiguous order ownership or exchange responses. Provide offline fixtures and injected SDK clients.

## Acceptance criteria
All twelve market paths expose rules and top of book. Clips obey tick, lot, minimum, post-only, price, chase and exposure constraints. Partial fills survive replacement and restart. Dry runs use public data only. Private actions require explicit confirmation and journaled run ownership. Package and Git installations expose the CLI and typed API.

## Test plan
Use network-blocked node:test suites with SDK-shaped doubles, deterministic fixtures, temporary journals and CLI subprocesses. Run typecheck, build, tests and isolated package/Git installs. Supply a separate opt-in keyless public smoke script. Do not execute against production services during development.
