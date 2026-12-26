# Changelog

## [0.3.2] - 2026-11-11

### Added
- `--family` flag for `/move-session` to move a session together with its ancestors, sibling branches, and descendants across working directories, retaining session IDs and rewriting `parentSession` links to the relocated files (whereas single-session moves create a new session ID and clear `parentSession`), with a confirmation showing the session count and paths

### Changed
- **Breaking for dot314 git bundle installs:** moved the extension from `extensions/move-session.ts` to `extensions/move-session/index.ts`. Update `settings.json` if it references the old path. npm installs need no change
- Added `typebox` as a peer dependency

## [0.3.1] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`>=0.74.0`)

## [0.3.0] - 2026-04-26

### Added
- `$main-worktree` target alias to move a session back to the current Git repository's main worktree

## [0.2.4] - 2026-03-26

### Fixed
- Resolved relative target directories (such as `../foo`) to absolute paths before forking and relaunching Pi. Contributed by [@lajarre](https://github.com/lajarre)
- Warned before moving when branch selection would be lost and handled sessions whose active leaf is null
- Moved extension tests out of `extensions/` so Pi does not auto-load them, and moved target-directory normalization into `extensions/_shared/normalize-target-cwd.ts`

## [0.2.1] - 2026-02-25

### Changed
- Updated package README documentation

## [0.2.0] - 2026-02-25

### Fixed
- Cleared `parentSession` on forked sessions during a move to avoid dangling session lineage in the target working directory

## [0.1.0] - 2026-02-15

### Added
- Initial release: `/move-session <targetCwd>` moves the active Pi session to another working directory and relaunches Pi there without losing context
