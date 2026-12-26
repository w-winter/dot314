# Changelog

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
