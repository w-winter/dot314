# Changelog

## [Unreleased]

### Changed
- Widened Pi compatibility to `@earendil-works/pi-coding-agent` `>=0.74.0`

## [0.3.1] - 2026-05-07

### Changed
- Deprecated `pi-repoprompt-cli` in favor of `pi-repoprompt-mcp`
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`^0.74.0`) and `@earendil-works/pi-tui`

## [0.3.0] - 2026-04-03

### Fixed
- Supported RepoPrompt 2.1.x context routing, allowing `tabs list` as an unbound bootstrap command and updating unbound guidance to discover windows and tab context IDs

## [0.2.10] - 2026-03-31

### Changed
- Pinned the Pi peer dependency to `@mariozechner/pi-coding-agent` `0.64.0` ahead of Pi 0.65 breaking changes

## [0.2.9] - 2026-03-12

### Added
- Configurable `collapsedMaxLines` setting to control the collapsed display height of `rp_exec` tool output

## [0.2.8] - 2026-02-22

### Added
- Auto-selection of files read via `read_file` into the bound RepoPrompt Chat/Oracle selection, with branch-safe replay across `/tree`, `/fork`, and reconnect

## [0.2.7] - 2026-02-20

### Added
- `delta`-based diff rendering for RepoPrompt edits with automatic fallback when `delta` is unavailable

## [0.2.6] - 2026-02-18

### Changed
- Set `readcacheReadFile` to `false` by default in `config.json.example` (opt-in)

### Fixed
- Stripped wrapper-only arguments such as `bypass_cache=true` from read commands even when readcache is disabled

## [0.2.5] - 2026-02-18

### Added
- Optional readcache for `rp_exec` file reads (`read`, `cat`, `read_file`) returning unchanged markers and diffs on repeat reads, with `/rpcli-readcache-status`, `/rpcli-readcache-refresh`, and `bypass_cache=true`

### Changed
- **Breaking for dot314 git bundle installs:** moved the extension from `extensions/repoprompt-cli.ts` to `extensions/repoprompt-cli/index.ts`. Update `settings.json` if it references the old path. npm installs need no change

## [0.2.0] - 2026-02-15

### Fixed
- Made window and tab bindings branch-safe by reconstructing bindings from the active branch, handling `session_fork`, and avoiding cross-branch binding leakage

### Changed
- Added `just-bash` (`^2.10.0`) for AST-based parsing of `rp_exec` commands in delete-command safety checks

## [0.1.1] - 2026-02-02

### Changed
- Updated extension compatibility for Pi 0.51.0 and set `@mariozechner/pi-coding-agent` peer dependency to `>=0.51.0`

## [0.1.0] - 2026-01-28

### Added
- Initial release: `rp_bind`, `rp_exec`, and `/rpbind` to route `rp-cli` commands against a bound RepoPrompt window and compose tab with safety guards and output truncation
