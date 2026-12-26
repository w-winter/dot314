# Changelog

## [0.2.3] - 2026-12-17

### Changed
- The session history picker starts in Pi's configured `treeFilterMode`, matching `/tree`

## [0.2.2] - 2026-12-14

### Added
- Rex terminal backend (`REX_BLOCK`) with split panes, new tabs, and rotating layout policies (`clockwise` and `counterclockwise`)

## [0.2.1] - 2026-12-10

### Changed
- Forked child sessions copy the full session tree, including side branches, and open at the chosen fork point so `/tree` can switch to any branch

## [0.2.0] - 2026-11-27

### Added
- `/branch-tree` (alias for `/branch --tree`) interactive picker for session history with live message previews (Markdown rendering, syntax-highlighted Bash and `read` results, and attachment placeholders) to fork from any earlier point in the tree without navigating the parent session. Selecting a text-only user message forks before it and restores its prompt in the child editor, while messages with attachments stay intact and other entries fork through that entry. Contributed by [@armingx](https://github.com/armingx)

### Changed
- Raised the Pi peer dependency to `@earendil-works/pi-coding-agent` `>=0.87.1`

## [0.1.11] - 2026-11-27

### Changed
- Added packaging and publishing instructions to the package README

## [0.1.10] - 2026-11-25

### Fixed
- Mapped Orca split directions correctly. Contributed by [@armingx](https://github.com/armingx)
- The npm package now includes the Orca backend, mid-turn branching, Warp backend, and active-session snapshot updates from 0.1.5 through 0.1.9

## [0.1.9] - 2026-11-23

### Fixed
- Snapshotted the active session file path before launching the fork (available on npm starting in 0.1.10). Contributed by [@martinremy](https://github.com/martinremy)

## [0.1.8] - 2026-10-24

### Added
- Warp terminal backend (`TERM_PROGRAM=WarpTerminal`) supporting new tabs via temporary Tab Configs on macOS and Linux, kept last in automatic backend routing (available on npm starting in 0.1.10). Contributed by [@martinremy](https://github.com/martinremy)

### Fixed
- Escaped TOML strings properly in generated Warp tab configs and rejected paths containing Warp's reserved template variable (available on npm starting in 0.1.10)

## [0.1.7] - 2026-10-11

### Added
- Support for branching mid-turn while an agent run is still in progress (available on npm starting in 0.1.10)

## [0.1.6] - 2026-09-14

### Fixed
- Supported Orca terminal handles (`ORCA_TERMINAL_HANDLE`) and preserved the current working directory when opening forked Orca panes (available on npm starting in 0.1.10). Contributed by [@pstanton237](https://github.com/pstanton237)

## [0.1.5] - 2026-07-25

### Added
- Orca terminal backend defaulting to horizontal splits (available on npm starting in 0.1.10)

### Changed
- Widened Pi compatibility to `@earendil-works/pi-coding-agent` `>=0.74.0`

## [0.1.3] - 2026-05-07

### Changed
- Migrated Pi runtime dependencies to `@earendil-works/pi-coding-agent` (`^0.74.0`)

## [0.1.2] - 2026-04-05

### Fixed
- Adapted session-lifecycle handling for Pi 0.65.0 and updated the peer dependency to `^0.65.0`

## [0.1.1] - 2026-03-31

### Changed
- Pinned the Pi peer dependency to `0.64.0` ahead of Pi 0.65 session-lifecycle changes

## [0.1.0] - 2026-03-25

### Added
- Initial release: fork the current Pi session into a split terminal pane or new tab across cmux, tmux, iTerm2, Terminal.app, and Ghostty, with rotating split policies, optional model selection, and queued follow-up messages
