# Changelog

## [0.2.0] - 2026-12-28

### Changed
- Moved configuration from `model-sysprompt-appendix.json` to `config.json` in the same folder, and renamed the per-model `exact` key to `models`
- `models` keys accept `*` patterns matched against `provider/model-id`. An exact key wins over any pattern, and among matching patterns the one with the most characters other than `*` wins
- `/model-sysprompt-appendix status` reports the matching key and the config file in use

### Deprecated
- `model-sysprompt-appendix.json` with an `exact` key is still read when `config.json` does not exist. Support for it ends in 1.0.0

## [0.1.3] - 2026-12-14

### Fixed
- The npm package now includes the fix from 0.1.2 that adds model instructions as a `model_context` section of the system prompt

## [0.1.2] - 2026-11-02

### Fixed
- Added model-specific instructions as a `model_context` system prompt section instead of replacing the full system prompt and dropping other extensions' sections (available on npm starting in 0.1.3)

## [0.1.1] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to the `@earendil-works` package scope

## [0.1.0] - 2026-01-28

### Added
- Initial release: appends per-model (`exact`) or fallback (`default`) instructions and an optional `Active model:` line to Pi's system prompt, with `/model-sysprompt-appendix reload` and `/model-sysprompt-appendix status`
