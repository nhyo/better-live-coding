# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.18.0] - 2026-12-27

### Added

- A *Get Started* walkthrough shows how to record, play and present. VS Code opens it after the installation; it is also under
  *Welcome: Open Walkthrough…*.
- Releases can be published to the VS Code Marketplace.

## [1.17.0] - 2026-12-27

### Added

- The presenter view compares your run with the last complete one: time so far, slower or faster, and how long you spent on the
  coming step.

## [1.16.0] - 2026-12-27

### Added

- Speaker notes: write what you want to say about a step in *Edit Steps*. *Open Presenter View* shows the notes, the next step and
  the time left in a window of its own, for a screen that the audience does not see.

## [1.15.1] - 2026-12-27

### Fixed

- Saving a change of the steps or a recorded step no longer fails on Windows when another program, such as a virus scanner,
  reads the file at that moment.

## [1.15.0] - 2026-12-27

### Added

- *Edit Steps* can record new steps after any step, or before the first one. They are added to the presentation, and the steps
  after them are adapted.

### Fixed

- A file that another program changed just before *Run Next Step* is read with that change. The step stopped with an error
  before, and undoing it put the old code back.

## [1.14.0] - 2026-12-27

### Added

- *Edit Steps* can move a step up or down within its chapter. The finished code stays the same.
- *Edit Steps* can remove a step together with its code. Later steps are adapted.

## [1.13.0] - 2026-12-27

### Added

- *Correct the starting files* in *Edit Steps*: fix a mistake that was there before the first step. The steps are adapted, as with
  *Correct the code*.

## [1.12.0] - 2026-12-27

### Added

- After correcting a name with *Correct the code*, one click renames it in all later steps too.

## [1.11.0] - 2026-12-27

### Added

- *Split the step* also divides new files and large pieces of code, block by block: functions, the methods of a class and other
  sections between blank lines.

## [1.10.0] - 2026-12-27

### Added

- *Split the step* in *Edit Steps*: choose which changes come first; the others become the next step. Join them again to
  change only the order in which they are typed.

## [1.9.0] - 2026-12-27

### Added

- *Correct the code* in *Edit Steps*: fix a mistake in a recorded step by editing and saving it. Later steps are adapted, and
  steps that still use a renamed variable are pointed out.

## [1.8.0] - 2026-12-27

### Added

- *Set Playback Speed*, *Play Faster* (`Ctrl+Alt+.`) and *Play Slower* (`Ctrl+Alt+,`): from 0.5× to 3×, also while a step
  is being typed. The Steps panel shows how much typing time is left.

### Changed

- Typing keeps the configured rhythm more exactly. Delays of timers and the editor are made up for, so presentations may
  play faster than before with the same settings.

## [1.7.0] - 2026-12-27

### Added

- *Export Handout*: saves a presentation as Markdown with the description and code changes of every step.
- *Edit Steps* can undo the edits made since the window was opened.

## [1.6.0] - 2026-12-27

### Added

- *Edit Steps*: change titles, describe objectives, join steps and group them into chapters without editing JSON. The
  presented code always stays the same.

## [1.5.0] - 2026-12-27

### Added

- *Practice mode*: learners write the steps of a presentation themselves. Every step is checked while they type, with hints
  in two levels, a comparison with the solution and the option to have a step written for them.

## [1.4.0] - 2026-12-26

### Added

- *Create Presentation from Git Commits*: check commits in a list and each becomes a step, without recording. Commits in
  between join the next checked one. Also available as a button in the Recording panel.

## [1.3.0] - 2026-12-26

### Added

- Improvisation: edit the presented files between two steps and press Enter. The next steps are adapted to your edits
  instead of asking to discard them. When an edit and a step change the same place, you choose which version stays.
- *Start Presentation Mode* offers *Keep My Edits* after a window reload.

### Changed

- *Restart Current Step*, *Skip* and undoing a failed step keep the edits you made before that step.

### Fixed

- A step reports an error when VS Code cannot save the file, instead of continuing with unsaved text.
- Replaying a step that creates a file right after a restore no longer stops because VS Code still shows the deleted text.

## [1.2.0] - 2026-12-26

### Added

- Recording panel in the side bar: live list of unrecorded changes, content of every recorded step, files that cannot be
  recorded, before/after comparison, and buttons to record, undo, finish and rename.
- *Play from the Beginning* and *Continue from the Current State* buttons in the panel when the folder has a presentation.
- Simplified Chinese interface: commands, settings, panels, prompts and validation messages follow the display language of
  VS Code.

## [1.1.0] - 2026-12-26

### Added

- Recording mode: *Start Recording*, *Record Step*, *Undo Last Recorded Step*, *Finish Recording* and *Discard Recording*
  create a playable presentation from code you write normally.
- Setting `betterLiveCoding.recordingExclude`.

### Changed

- Candidate operations insert code between repeated lines without retyping the existing lines.

## [1.0.1] - 2026-12-26

### Fixed

- Files with a UTF-8 byte order mark can be presented; the mark is preserved.
- A read or storage failure before a step starts no longer leaves the session stuck in the running state.
- *Restart Current Step* replays the step that was just played instead of running the next one, and asks before
  discarding manual edits.
- Different spellings of one path (`./src/a.ts`, `src\a.ts`) refer to the same file.
- *Generate Candidate Operations* rejects directories on another Windows drive and skips binary and non-UTF-8 files.

## [1.0.0] - 2026-11-17

### Added

- Configurable presentations in `.better-live-coding/presentation.json` with chapters, semantic steps and a JSON Schema
  (completion, descriptions, enum suggestions, type and path checks).
- Operation types `insertBefore`, `insertAfter`, `replace`, `delete`, `createFile`, `deleteFile`, `moveCursor`,
  `selectRange`, `openFile` and a restricted, transient-only `replaceFile`.
- Text, regex, line-restricted and line/column anchors; missing or ambiguous anchors stop the step.
- Deterministic Human Mode with fast (12–25 ms) and slow (35–60 ms) pace, automatic pace classification,
  punctuation/line/blank-line/block pauses, thinking and file-switch pauses.
- IntelliSense and parameter-hint trigger points that are shown and closed automatically.
- Multi-file, non-linear steps executed as one checkpoint transaction.
- Checkpoints: initial snapshot, per-step states, SHA-256 manifest, recognition after reload, unexpected-edit detection,
  Skip, Restart Current Step, Restart from Initial Checkpoint and Restore Checkpoint that only touch declared files.
- LF and CRLF support using line/column positions; saving without formatting.
- Commands: Initialize Presentation, Start Presentation Mode, Run Next Step, Pause or Resume, Skip Current Animation,
  Restart Current Step, Restart from Initial Checkpoint, Restore Checkpoint, Validate Presentation, Preview Steps,
  Generate Checkpoints, Generate Candidate Operations from Two Directories, Exit Presentation Mode.
- Read-only sidebar preview of the presentation.
- Candidate operation generator that compares two directories and produces a reviewable draft.
- Example: Basic TypeScript.
- Unit, headless replay and VS Code integration tests; CI on Windows and Linux; tag-based VSIX releases.

[1.18.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.18.0
[1.17.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.17.0
[1.16.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.16.0
[1.15.1]: https://github.com/nhyo/better-live-coding/releases/tag/v1.15.1
[1.15.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.15.0
[1.14.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.14.0
[1.13.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.13.0
[1.12.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.12.0
[1.11.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.11.0
[1.10.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.10.0
[1.9.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.9.0
[1.8.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.8.0
[1.7.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.7.0
[1.6.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.6.0
[1.5.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.5.0
[1.4.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.4.0
[1.3.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.3.0
[1.2.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.2.0
[1.1.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.1.0
[1.0.1]: https://github.com/nhyo/better-live-coding/releases/tag/v1.0.1
[1.0.0]: https://github.com/nhyo/better-live-coding/releases/tag/v1.0.0
