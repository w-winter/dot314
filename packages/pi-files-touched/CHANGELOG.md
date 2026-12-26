# Changelog

## [0.2.7] - 2026-12-18

### Fixed
- Tracked file tools invoked inside notebook code cells

## [0.2.6] - 2026-10-15

### Fixed
- Stopped printing live-tracking coverage gaps to the console

## [0.2.5] - 2026-10-12

### Fixed
- The npm package now includes the nested Code and Notebook tool-tracking modules from 0.2.4
- Ignored shell file-descriptor redirections such as `2>&1` instead of recording them as files
- Resolved relative shell paths against earlier literal `cd` commands in the same shell call
- Tracked file tools called from `codemode` scripts using Pi's saved call records
- Expanded a leading `~` in shell words and Pi file-tool paths

## [0.2.4] - 2026-09-07

### Added
- Tracking for tools called through `exec` and `wait` in `pi-codex-conversion` Code and Notebook modes, including Pi's own tools, `apply_patch`, `exec_command`, `rp`, and `rp_exec` (available on npm starting in 0.2.5)

### Changed
- Added `typebox` (`^1.3.7`) as a peer dependency

## [0.2.3] - 2026-08-17

### Changed
- Updated the package description to include shell commands and Codex `apply_patch` tracking alongside native and RepoPrompt tools

## [0.2.2] - 2026-08-17

### Added
- File-activity tracking for Codex `exec_command` and `apply_patch` tool calls, including completed operations from partial patches

## [0.2.1] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`>=0.74.0`) and `@earendil-works/pi-tui`

## [0.2.0] - 2026-05-01

### Fixed
- Reduced false-positive file detections from shell syntax in bash command tracking

## [0.1.0] - 2026-03-24

### Added
- Initial release: `/files-touched` interactive picker and reusable `collectFilesTouched` core tracking native Pi file tools, RepoPrompt tools, and bash commands (including moves and deletes)
