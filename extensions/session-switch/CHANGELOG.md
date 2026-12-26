# Changelog

## [0.4.3] - 2026-12-14

### Fixed
- The npm package now includes the preview timestamp from 0.3.0, the streaming session picker from 0.4.0, the search-selection reset from 0.4.1, and the Pi 1.6 readonly render-output fix from 0.4.2

## [0.4.2] - 2026-11-20

### Fixed
- Accepted Pi 1.6's readonly render output arrays in the session picker overlay (available on npm starting in 0.4.3)

## [0.4.1] - 2026-10-23

### Fixed
- Reset search selection to the top matching result whenever the search query in the picker changes (available on npm starting in 0.4.3)

### Changed
- Added `typebox` as a peer dependency

## [0.4.0] - 2026-07-31

### Added
- Streaming session scanning and incremental picker updates for faster session-list loading (available on npm starting in 0.4.3)

### Changed
- Widened Pi compatibility to `@earendil-works/pi-coding-agent` `>=0.74.0`

## [0.3.0] - 2026-05-15

### Added
- Creation timestamp of each session's last message in the live session preview (available on npm starting in 0.4.3)

## [0.2.1] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`^0.74.0`) and `@earendil-works/pi-tui`

## [0.2.0] - 2026-04-07

### Fixed
- Mirrored Pi's native `/resume` cancellation behavior when dismissing the `pi --switch-session` startup picker

## [0.1.1] - 2026-04-06

### Added
- Startup relaunch flow for the session picker via `pi --switch-session`

### Changed
- **Breaking for dot314 git bundle installs:** moved the extension from `extensions/session-switch.ts` to `extensions/session-switch/index.ts`. Update `settings.json` if it references the old path. npm installs need no change
- Changed preview paging shortcuts from `Shift+Left` / `Shift+Right` to `Shift+PageUp` / `Shift+PageDown`
- Updated the Pi peer dependency to `@mariozechner/pi-coding-agent` `^0.65.0`

## [0.1.0] - 2026-03-29

### Added
- Initial release: `/switch-session` picker matching Pi's `/resume` layout with a live preview of the highlighted session beneath the list
