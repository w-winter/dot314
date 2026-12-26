# Changelog

## [0.1.4] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`>=0.74.0`)

## [0.1.3] - 2026-04-24

### Changed
- Updated `/fork-from-first` for Pi 0.69's session replacement API (`withSession`) and raised the peer dependency to `>=0.69.0`

## [0.1.2] - 2026-04-16

### Fixed
- Preserved parent-child session lineage when forking and carried forward pending `pi-rewind-hook` snapshot state into the forked session

## [0.1.1] - 2026-02-17

### Fixed
- Detected `pi-rewind-hook` across TypeScript, JavaScript, `dist`, `build`, and `package.json` layouts so conversation-only forks work for all install styles

## [0.1.0] - 2026-02-15

### Added
- Initial release: `/fork-from-first` forks the current session from its first user message, switches into the new session immediately, and requests a conversation-only fork when `pi-rewind-hook` is installed
