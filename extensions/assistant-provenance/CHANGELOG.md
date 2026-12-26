# Changelog

## [0.1.2] - 2026-12-14

### Fixed
- The npm package now includes the tool-result continuation fix from 0.1.1

## [0.1.1] - 2026-11-23

### Fixed
- Kept model-handoff notes on tool-result continuations within a turn so providers see an unchanged prefix across the turn (available on npm starting in 0.1.2)

## [0.1.0] - 2026-05-11

### Added
- Initial release: inserts non-persistent handoff notes before assistant replies written by a different model after mid-session model switches, configurable via `config.json`
