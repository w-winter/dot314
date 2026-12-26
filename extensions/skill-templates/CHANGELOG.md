# Changelog

Install 0.1.7 or later from npm. Releases 0.1.3 through 0.1.6 were published before the npm package included the extension files.

## [0.1.7] - 2026-12-14

### Fixed
- The npm package now includes the extension source files and license, delivering all updates from 0.1.3 through 0.1.6

## [0.1.6] - 2026-11-25

### Added
- `user_text` Nunjucks filter and prompt-expansion metadata so `pi-grounded-compaction` can deduplicate repeated template instructions while keeping each invocation's user text and raw arguments
- Prompt-expansion recording for standard `/prompt-name` prompt templates, including positional arguments, defaults, and argument slices

### Changed
- Added `typebox` as a peer dependency

## [0.1.5] - 2026-10-20

### Fixed
- Unquoted invocation arguments split on any whitespace, including newlines, so multiline skill calls parse correctly

## [0.1.4] - 2026-07-22

### Changed
- Removed the duplicate manifest at `extensions/skill-templates/package.json` and hoisted runtime dependencies to the standalone package manifest

## [0.1.3] - 2026-07-22

### Added
- Initial standalone npm release for Nunjucks-rendered `SKILL.template.md` skills with positional arguments, named options, flags, and cross-skill template composition
