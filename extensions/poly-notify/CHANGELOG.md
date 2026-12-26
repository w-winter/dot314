# Changelog

## [0.1.4] - 2026-10-11

### Added
- Opt-in wait-for-all mode (`waitForAll` in `notify.json` or `/notify all`): notifies on finished runs only once no other Pi session on the machine is still working, with a `∀` indicator in the footer
- Notifications when an agent run pauses to wait on a dialog such as a permission prompt

### Changed
- Requires Pi 0.84.4 or newer
- Notifications fire once a run settles (`agent_settled`, after retries, compaction, and queued follow-ups) instead of on `agent_end`
- macOS desktop popups spawn asynchronously without blocking Pi and pass notification text as script arguments

### Fixed
- Skipped notifications for runs cancelled by the user (requires Pi 1.1.0 or newer)
- Treated dismissed `/notify` menu dialogs as cancellations instead of invalid input

## [0.1.3] - 2026-05-07

### Added
- `interactiveOnly` config option (default `true`) to skip notifications in non-interactive print and JSON sessions such as subagents. Contributed by [@Karrq](https://github.com/Karrq)

### Changed
- Migrated Pi runtime dependencies to the `@earendil-works` package scope

## [0.1.2] - 2026-02-03

### Added
- Initial `pi-poly-notify` release (renamed from `pi-notify`), with configurable macOS desktop popups, `afplay` sounds, optional Pushover alerts, duration thresholds, `/notify` controls, and the `Alt+N` toggle
