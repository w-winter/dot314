# Changelog

## [0.1.7] - 2026-12-14

### Fixed
- The npm package now includes the `enableSkillCommands` setting check from 0.1.6

## [0.1.6] - 2026-08-08

### Fixed
- Respected Pi's `enableSkillCommands` setting by hiding the `SKILLS` section when skill commands are disabled (available on npm starting in 0.1.7). Contributed by [@AdamsGH](https://github.com/AdamsGH)

### Changed
- Raised the Pi peer dependency to `@earendil-works/pi-coding-agent` `>=0.84.0`

## [0.1.5] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`>=0.74.0`) and `@earendil-works/pi-tui`

## [0.1.4] - 2026-03-24

### Changed
- Updated default keybindings to `ctrl+/` to toggle and `shift+up` / `shift+down` to scroll (replacing `ctrl+shift+/` and `ctrl+shift+up` / `ctrl+shift+down`)

## [0.1.3] - 2026-03-03

### Changed
- Updated the package preview image to the animated demo GIF

## [0.1.2] - 2026-02-10

### Changed
- Sorted commands alphabetically within each category

## [0.1.1] - 2026-02-04

### Added
- Preview image metadata for the Pi package gallery

## [0.1.0] - 2026-02-04

### Added
- Initial release: scrollable widget above the editor listing available extension commands, prompt templates, and skills, configurable via `config.json`
