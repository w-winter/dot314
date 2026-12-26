# Changelog

## [0.1.6] - 2026-12-14

### Changed
- Widened Pi compatibility to `@earendil-works/pi-coding-agent` `>=0.74.0`

## [0.1.5] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`^0.74.0`)

## [0.1.4] - 2026-04-05

### Changed
- Widened the Pi peer dependency from `0.65.0` to `^0.65.0`

## [0.1.3] - 2026-04-03

### Fixed
- Updated session-switch cleanup and fork indicator clearing for Pi 0.65.0's `session_start` and `session_before_fork` lifecycle events

## [0.1.2] - 2026-03-31

### Changed
- Pinned the Pi peer dependency to `0.64.0` ahead of Pi 0.65 session-lifecycle changes

## [0.1.1] - 2026-02-15

### Fixed
- Made ephemeral mode branch-safe by restoring state from the active branch, clearing the status indicator before switching sessions, and deleting the previous ephemeral session file after a switch

## [0.1.0] - 2026-01-28

### Added
- Initial release: `/ephemeral` and `Alt+E` mark the current session for deletion on exit (via `trash` when available, otherwise direct removal)
