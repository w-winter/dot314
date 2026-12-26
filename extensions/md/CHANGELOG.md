# Changelog

This changelog starts at 0.5.0.

## [0.5.0] - 2026-12-26

### Changed
- **Breaking for dot314 git bundle installs:** the extension moved from `extensions/md.ts` to `extensions/md/index.ts`. If your `settings.json` lists the old path, update it. npm installs need no change
- Exports separate messages with `---` and put each label on its own line: `user:` and `assistant:` replace `USER:` and `ASSISTANT:`
- With `/md tc`, tool results are labeled `bash output:` or `bash output (error):`, followed by the command and its output

### Added
- `showModelNames` config option: when `true`, assistant messages are labeled with the model selected for each reply, such as `claude-opus-4-6:`
