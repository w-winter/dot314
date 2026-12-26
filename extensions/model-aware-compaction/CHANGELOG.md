# Changelog

## [0.1.8] - 2026-12-14

### Changed
- Returned to triggering Pi's native auto-compaction pipeline on `agent_end` instead of calling `ctx.compact()` on `agent_settled`
- Reloaded `config.json` on each turn, left Pi's native compaction untouched when `config.json` is absent, and ignored aborted or retry-pending runs

### Removed
- Removed `/compaction-fallback` and automatic fallback model handoff

## [0.1.7] - 2026-08-17

### Added
- `/compaction-fallback` command and optional `fallback` model-handoff configuration before compaction

### Changed
- Triggered compaction through `ctx.compact()` on `agent_settled`, skipping runs with no older history behind `keepRecentTokens`
- Validated `config.json` strictly while using a default 85% threshold when `config.json` is absent
- Widened Pi compatibility to `@earendil-works/pi-coding-agent` `>=0.74.0`

## [0.1.5] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`^0.74.0`)

## [0.1.4] - 2026-04-05

### Changed
- Widened the Pi peer dependency from `0.65.0` to `^0.65.0`

## [0.1.3] - 2026-04-03

### Fixed
- Adapted session-lifecycle state resets for Pi 0.65.0 (stopped relying on the removed `session_switch` event) and updated the peer dependency to `0.65.0`

## [0.1.2] - 2026-03-31

### Changed
- Pinned the Pi peer dependency to `0.64.0` ahead of Pi 0.65 session-lifecycle changes

## [0.1.1] - 2026-03-24

### Changed
- Documented interoperability between `pi-model-aware-compaction` and other compaction extensions in the README

## [0.1.0] - 2026-02-15

### Added
- Initial release: per-model context-usage thresholds (`config.json` with `global` and `models` wildcard rules) that trigger Pi's built-in auto-compaction pipeline
