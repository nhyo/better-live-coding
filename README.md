# Better Live Coding

**English** · [简体中文](README.zh-CN.md)

**Live coding without typos.** Write the code once while recording. In your talk, lesson or video, every **Enter** types the
next step into real VS Code editors, at a human pace, with syntax highlighting and IntelliSense, across as many files as you
need. You talk; the code is right every time.

It works with any language or framework, and everything stays on your computer.

![Better Live Coding demo: each Enter types the next semantic step, with IntelliSense and parameter hints, while the output panel logs every verified step](docs/images/demo.gif)

## Try it in two minutes

1. Open a project and run **Better Live Coding: Start Recording** from the Command Palette.
2. Write some code, press `Ctrl+Alt+N` (`Cmd+Alt+N`) and give the step a title. Repeat for each step.
3. Run **Finish Recording**, choose *Play from the Beginning* and press **Enter**.

Is the code already in Git? [Turn commits into steps](#create-a-presentation-from-git-commits) instead. If something goes wrong
during the talk, you can skip, restart or restore any step.

## Features

- **Recording mode** – write the code once, mark each finished step, and get a playable presentation without editing JSON.
- **From Git commits** – check a few commits and each one becomes a step.
- **Semantic steps** – one Enter = one meaningful unit (a state group, a UI block, a function, an endpoint), even when
  it touches several files. Chapters and steps show as `Stage 2 · Step 3/6`.
- **Ten operation types** – `insertBefore`, `insertAfter`, `replace`, `delete`, `createFile`, `deleteFile`,
  `moveCursor`, `selectRange`, `openFile`, plus a restricted `replaceFile` for declared instant changes.
- **Strict anchors** – text, regex or line/column. A missing or ambiguous anchor stops the step with an actionable
  error; the engine never guesses a position.
- **Deterministic Human Mode** – per-character variation, punctuation/line/blank-line/block pauses, thinking pauses
  and file-switch pauses. The same configuration produces the same rhythm in every rehearsal.
- **Fast and slow pace** – 12–25 ms/char for state, types, HTML and CSS; 35–60 ms/char for imports, functions and
  endpoints. Chosen automatically or set per step/operation.
- **Native VS Code effects** – IntelliSense after `request.`, parameter hints after `handleUpload(`, selections before
  replacements, auto-scroll, cursor placement; widgets close before typing continues.
- **Non-linear order** – write the button before its handler, jump to the backend and come back.
- **Improvise** – change the code between two steps; the remaining steps continue on top of your edits.
- **Speaker notes** – what you want to say about each step, in a separate window for your own screen.
- **Practice mode** – learners write the steps themselves; each one is checked, with hints and the solution on request.
- **Checkpoints** – initial state plus one checkpoint per step, recognised after a crash or reload; Skip, Restart and
  Restore write only declared files.
- **Validation** – schema rules, unique ids, path safety, anchor existence and uniqueness, a full dry run of every step
  and comparison with an expected final directory.
- **Candidate diff generator** – proposes anchored operations between two directories as a *draft* you organise into
  semantic steps yourself.
- **Private by design** – no network, no telemetry, never reads `.env*` or credentials.

## Installation

Search for **Better Live Coding** in the Extensions view of VS Code. If it is not listed in your editor, download
`better-live-coding-1.17.0.vsix` from the [latest release](https://github.com/nhyo/better-live-coding/releases/latest), then:

```bash
code --install-extension better-live-coding-1.17.0.vsix
```

or use *Extensions → … → Install from VSIX…*. Requires VS Code 1.90 or newer.

## Record a presentation

The fastest way to create a presentation is to write the code once:

1. Open your project and run **Better Live Coding: Start Recording**.
2. Write code as usual, in as many files as you like.
3. When a step is finished, run **Record Step** (`Ctrl+Alt+N` / `Cmd+Alt+N`, or click the status bar item) and give it a
   title. **Undo Last Recorded Step** removes the last mark without touching your files.
4. Repeat, then run **Finish Recording** and choose *Play from the Beginning*.

The **Recording** panel in the Better Live Coding side bar shows what is going on while you write:

- **Now: step N** – the files you changed since the last mark, with added and removed lines, updated as you type.
- **Recorded steps** – what each step contains; the pencil renames a step.
- **Not recorded** – files that cannot be recorded, such as images.

Select a file to compare it before and after the step. *Record this step…* and *Finish recording…* are in the list; the
toolbar also has undo and discard. When you are not recording and the folder has a presentation, the panel offers
*Play from the Beginning* and *Continue from the Current State*.

Each step replays the *result* of your edits, not typos and detours. Within a step, new files come first, then edits from
top to bottom, then deletions; adjust `presentation.json` if you want to explain it in another order. An existing
presentation is renamed to a backup, never overwritten; to add steps to it instead, see [Record more steps](#record-more-steps). A recording survives a window reload.

Recording saves and reads the text files of the chosen folder and stores a copy in `.better-live-coding/recording.json`
until you finish or discard it. Environment files, credentials, `node_modules` and VCS folders are never recorded;
build output and lock files are ignored through `betterLiveCoding.recordingExclude`. Binary files, non-UTF-8 files and
files over 512 KB are skipped and listed in the output panel.

## Create a presentation from Git commits

If the code already exists in Git, you do not have to write it again:

1. Open the project and run **Better Live Coding: Create Presentation from Git Commits**, or use the button in the
   Recording panel.
2. Check the commits to present and enter a title. Each checked commit becomes a step named after the first line of its
   message. Commits in between that you do not check join the next checked one.
3. Choose *Play from the Beginning*.

The list shows the latest 200 commits of the current branch; merged branches appear as their merge commit. The first commit
of a repository is only a starting point. Small commits make good steps: a commit with hundreds of new lines is typed line
by line. If the workspace is a subfolder of the repository, only files in that subfolder are used.

Playing rewrites the presented files with their older versions, so **commit or stash your work first**; you are warned if one
of these files has uncommitted changes when you create the presentation. If you did not check the latest commit, the files
stay at the last checked one after the presentation; discard the changes in the Source Control view to get your current code back.

The same files are left out as in a recording: environment files, credentials, build output, lock files, binary files and
files over 512 KB, plus links, submodules and Git LFS files. The history is read through VS Code's built-in Git extension;
your branches, commits and staged changes are not changed.

## Edit the steps

Recorded and imported steps only have a title. Run **Better Live Coding: Edit Steps** (also in the Recording panel) to:

- change the title of a step, or describe its objective, which is shown in the Steps panel and to learners in practice mode;
- write speaker notes for a step, see [Speaker notes](#speaker-notes);
- join a step with the next one, for example after importing very small commits;
- split a step in two: check the changes that come first, and the others become the next step. Checking a later change also
  lets you explain it first; join the steps again to change only the order;
- move a step before or after its neighbour in the same chapter. The finished code stays the same; steps that change the same
  lines cannot change places;
- start a new chapter at a step, rename a chapter or join it with the previous one.

These changes never alter the finished code. Like corrections, they count as a new version of the presentation: progress saved in the
middle of a presentation or practice session starts over. *Undo the last edit* in the list takes back edits made since the
window was opened.

Large pieces of code and new files are listed block by block when you split a step: functions, the methods of a class and other
sections between blank lines. A method always brings the frame of its class. Code without blank lines in between stays in one
piece, and changes that build on each other cannot be separated.

### Record more steps

You do not have to start over to add something. Choose a step and *Record new steps after this one* (for the first step also
*before this one*):

1. Your files switch to the state after that step. The files that will be rewritten are listed first; code that is not part of the
   presentation would be lost, so commit or copy it before you confirm.
2. Write code and use **Record Step** as in any recording, as often as you like.
3. **Finish Recording** puts the new steps into place and adapts the steps after them. If a later step changes the same place, a
   dialog shows both versions and you decide. *Undo the last edit* takes all new steps back.

The other entries of *Edit Steps* wait until the recording is finished or discarded. Discarding leaves the presentation as it was;
your files keep what you wrote. With `workspace.initialDirectory`, a file that the presentation did not use before must be in that
folder too, as it was before the new steps.

### Remove a step

*Remove the step* takes out a step you do not want to show, together with the code it wrote. Later steps are adapted, so nothing
has to be recorded again.

- If a later step changes code of the removed step, a dialog shows both versions and you decide whether that step keeps the code.
- Steps with nothing left to do are removed too, for example one that only took back the removed code. You are told which.
- You are also told if later steps still use a variable, function or class that the removed step declared.
- Your working files are not changed. If you use `workspace.finalDirectory`, update it yourself.

### Correct the code of a step

If you find a typo after recording, choose *Correct the code* for the step that writes it. The file opens before and after
the step: edit the right side and save. The correction is carried through all later steps, so you do not have to record again.

- If a later step changes the same words, a dialog shows both versions and you decide which one that step ends with.
- After a rename you are told which later steps still write the old name, and *Rename … There Too* changes them all. It replaces
  the whole word everywhere in the code of later steps, also in strings, comments and other files; titles and objectives stay as
  they are. It is offered only if the new name was not used before.
- Your working files are not changed. If they contain the old version, the next start offers to restore a checkpoint.
- Only files that the step already creates or edits can be corrected. If you use `workspace.finalDirectory`, update it yourself.

If the mistake was there before the first step, choose *Correct the starting files* at the top of the list, edit the file and save.
The same rules apply. The recorded start is changed in `.better-live-coding/checkpoints/initial.json`; with
`workspace.initialDirectory`, the file in that folder is changed. Only files that belong to the presentation are listed.

## Speaker notes

Choose a step in *Edit Steps* and *Write speaker notes*. Put ` / ` between the points; each one becomes a line. Then run
**Better Live Coding: Open Presenter View** (also in the toolbar of the Steps panel). It opens in a window of its own:

- the notes of the step you have just shown, and of the next one;
- the title of the step after that, your progress and the typing time left;
- the time so far, compared with your last complete run.

Move the window to a screen that the audience does not see and share only the window with the code. Click into the code before
you press Enter. Code is never opened in the window with the notes.

The notes are stored in `presentation.json` as `notes`, so everyone who gets that file can read them. They do not appear in the
Steps panel, the handout or practice mode.

### Rehearse your timing

Typing is only part of a talk, so the extension measures the whole run, explanations and pauses included. Present once from the
first step to the last. The next time, the presenter view shows whether you are slower or faster than in that run, how long it
took in total, and how long you spent on the coming step.

- A run counts only if it starts with the first step, leaves out none and does not go back to an earlier one. Each complete run
  replaces the times of the one before. The time after the last step is not included.
- The times belong to the steps: they are kept when you correct code or move steps. After you add steps, rehearse once more.
- They are stored on your computer by VS Code, not in the project, and never sent anywhere. Practice mode is not measured.

## Export a handout

Run **Better Live Coding: Export Handout** (also in the Recording panel) to save the presentation as a Markdown file that
learners can keep. It contains the starting files, every step with its objective and code changes, and the finished files.
Nothing is uploaded. The handout is not updated when the presentation changes; export it again.

## Quick start by hand (3 minutes)

1. Open your project folder in VS Code.
2. Run **Better Live Coding: Initialize Presentation**. It creates `.better-live-coding/` with a runnable starter
   presentation, the JSON Schema and a short README. Existing files are never overwritten.
3. Edit `.better-live-coding/presentation.json`: set `workspace.workingDirectory` and replace the starter chapter with
   your own steps (completion and hover docs come from the schema).
4. Put the files into their starting state and run **Better Live Coding: Generate Checkpoints**
   (or point `workspace.initialDirectory` at a pristine copy).
5. Run **Better Live Coding: Validate Presentation** until it reports 0 errors.
6. Run **Better Live Coding: Start Presentation Mode**, click into an editor and press **Enter**.

To try it without writing anything, open [`examples/basic-typescript`](examples/basic-typescript) as a folder and run
*Start Presentation Mode*; it offers to create the `practice/` working copy from `initial/`.

## Configuration format

```jsonc
{
  "$schema": "./presentation.schema.json",
  "version": 1,
  "title": "My Live Coding Demo",
  "workspace": {
    "workingDirectory": "practice",   // where typing happens (relative to the workspace folder)
    "initialDirectory": "starter",    // optional pristine start state
    "finalDirectory": "solution",     // optional expected end state (validation)
    "newFileEol": "lf"                // line ending for createFile
  },
  "humanMode": { "enabled": true, "seed": "my-presentation" },
  "chapters": [
    {
      "id": "upload",
      "title": "Upload a file",
      "steps": [
        {
          "id": "upload-function",
          "title": "Implement upload function",
          "objective": "Upload a selected file and display the returned URL",
          "operations": [
            {
              "type": "insertBefore",
              "file": "src/app.ts",
              "anchor": { "text": "// upload" },
              "pace": "slow",
              "effects": { "suggestAfter": ["response."] },
              "text": [
                "async function upload(file: File) {",
                "  const response = await fetch('/api/upload', { method: 'POST', body: file });",
                "  url = (await response.json()).url;",
                "}",
                ""
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

Every `file` is relative to `workspace.workingDirectory`; absolute paths, `..` segments and sensitive paths
(`.env*`, keys, `node_modules`, `.git`, …) are rejected. The full reference is in
[docs/configuration.md](docs/configuration.md).

### Operation fields

| Field | Meaning |
| --- | --- |
| `type` | One of the ten operation types. |
| `file` | Target file (relative). |
| `anchor` | `{ "text" }`, `{ "regex", "flags" }`, `{ "line", "column" }`, `{ "line", "column", "endLine", "endColumn" }`, or `text`/`regex` restricted to a `line`. |
| `text` | String, or array of lines joined with `\n` (typed with the document's own EOL). |
| `expectBefore` / `expectAfter` | Text that must exist before/after the operation. |
| `pace` | `fast`, `slow` or `auto` (default). |
| `thinking` | Shown as `Thinking · …` while the location is revealed. |
| `effects` | `auto`, `suggestAfter`, `parameterHintsAfter`. |
| `scroll` | `center`, `centerIfOutside` (default), `top`, `minimal`, `none`. |
| `cursor` | `start`/`end` for `moveCursor`. |
| `transient` | Required (`true`) for `replaceFile`. |

## JSON Schema

`schemas/presentation.schema.json` ships with the extension and is associated automatically with every
`.better-live-coding/presentation.json` (completion, descriptions, enum suggestions, type and path-format checks,
missing-field warnings). *Initialize Presentation* also copies it next to your configuration so that it works in other
editors.

## Semantic steps

A step is a **unit a viewer can name**: "define the selection state", "create the Upload button", "implement the POST
endpoint". Group the operations that make up that unit — even across files — into one step. Do **not** split a
function head from its body, a button's tags from its label, or an endpoint's validation from its return value just
to get more Enter presses. All operations of a step run as one checkpoint transaction: if any of them cannot run, the
step stops and nothing is guessed.

## Human Mode

Human Mode is on by default and is fully deterministic (a hash of seed, step, operation and character — no
`Math.random`). It adds punctuation, line, blank-line and block-end pauses, a pause after switching files, and a
*thinking* pause after the edit location is revealed (status bar: `Thinking · Implement upload function`). Before a
replacement the old text is selected; before an insertion the cursor is placed; after the step the cursor stays at the
end of the typed code. No deliberate typos are ever introduced. Turn it off with `betterLiveCoding.humanMode: false` or
`"humanMode": { "enabled": false }` to type at `betterLiveCoding.fixedTypingDelayMs`.

### Fast and slow pace

| Pace | Default | Used for |
| --- | --- | --- |
| fast | `betterLiveCoding.fastTypingDelayMinMs` 12 – `fastTypingDelayMaxMs` 25 ms/char | state, types, HTML, CSS, simple UI, plain objects |
| slow | `betterLiveCoding.slowTypingDelayMinMs` 35 – `slowTypingDelayMaxMs` 60 ms/char | imports, complete functions, GET/POST/DELETE endpoints, core logic |

With `"pace": "auto"` (the default) imports, function definitions and endpoint definitions are slow and everything else
is fast. Set `pace` on a step or an operation to override.

### Speed and duration

`Ctrl+Alt+.` plays faster and `Ctrl+Alt+,` slower (`Cmd` on macOS), from 0.5× to 3×. It works while a step is being typed and
is remembered for the workspace. **Better Live Coding: Set Playback Speed**, also in the title of the Steps panel, lists how
long the typing takes at each speed. The Steps panel shows the time for the current step and for the rest of the
presentation. Your own pauses between the steps are not included. VS Code needs a few milliseconds per character, so code
that is typed at the fast pace can take longer than shown at 3×.

## Native VS Code hints

While typing, the extension calls `editor.action.triggerSuggest` after `identifier.` and
`editor.action.triggerParameterHints` after `identifier(`; add more trigger points with `effects.suggestAfter` (e.g.
`"request."`, `"Resp"`) and `effects.parameterHintsAfter`. Suggestions are only *shown* — the typed text never depends
on what your language server proposes — and they are closed before typing continues and before the step completes.
Disable with `betterLiveCoding.editorEffects: false` or `"effects": { "auto": false }`.

## Commands

| Command | Default key |
| --- | --- |
| Better Live Coding: Initialize Presentation | |
| Better Live Coding: Start Recording | |
| Better Live Coding: Create Presentation from Git Commits | |
| Better Live Coding: Record Step | `Ctrl+Alt+N` / `Cmd+Alt+N` (while recording) |
| Better Live Coding: Undo Last Recorded Step | |
| Better Live Coding: Finish Recording | |
| Better Live Coding: Discard Recording | |
| Better Live Coding: Start Presentation Mode | |
| Better Live Coding: Run Next Step | `Enter` (presentation mode, editor focused) |
| Better Live Coding: Pause or Resume | `Ctrl+Alt+P` / `Cmd+Alt+P` |
| Better Live Coding: Set Playback Speed | |
| Better Live Coding: Play Faster | `Ctrl+Alt+.` / `Cmd+Alt+.` |
| Better Live Coding: Play Slower | `Ctrl+Alt+,` / `Cmd+Alt+,` |
| Better Live Coding: Skip Current Animation | `Ctrl+Alt+S` / `Cmd+Alt+S` |
| Better Live Coding: Restart Current Step | `Ctrl+Alt+R` / `Cmd+Alt+R` |
| Better Live Coding: Restart from Initial Checkpoint | |
| Better Live Coding: Restore Checkpoint | |
| Better Live Coding: Validate Presentation | |
| Better Live Coding: Preview Steps | |
| Better Live Coding: Open Presenter View | |
| Better Live Coding: Generate Checkpoints | |
| Better Live Coding: Generate Candidate Operations from Two Directories | |
| Better Live Coding: Edit Steps | |
| Better Live Coding: Export Handout | |
| Better Live Coding: Start Practice Mode | |
| Better Live Coding: Practice: Show a Hint | `Ctrl+Alt+H` / `Cmd+Alt+H` (while practicing) |
| Better Live Coding: Practice: Compare with the Solution | |
| Better Live Coding: Practice: Write This Step for Me | |
| Better Live Coding: Exit Presentation Mode | `Ctrl+Alt+Q` / `Cmd+Alt+Q` |

**Enter** is bound only while presentation mode is on *and* a text editor has focus; it never fires in the terminal,
in the suggest widget, rename box or find widget. While a step runs, further Enter presses are swallowed and ignored.
After *Exit Presentation Mode* Enter behaves normally again. Clicking the status bar item also runs the next step.

## Improvise

Someone asks "what if you wrote it like this?" – just change the code between two steps, then press **Enter**. The
remaining steps are placed into your version of the files:

- Edits anywhere else in a file are kept, even if they move the code that the next step works on.
- Code of the next step that you already typed exactly as scripted is not typed again.
- If you and the next step changed the same place, a dialog shows both versions: *Keep Mine* leaves out that part of the
  step, *Use the Script* replaces that part of your edit.

The merge is textual: it does not check that the result still compiles, for example after you rename a variable that later
steps use. Edit between steps, not while a step is typing or paused; that stops the step. To drop your edits, use *Restore
Checkpoint*. Only files the presentation declares take part; other files are never touched.

## Practice mode

After the demo, let your audience write the same code themselves. Give them the folder with its `.better-live-coding`
directory and run **Better Live Coding: Start Practice Mode**, or use *Practice* in the Recording panel. Enter types a normal
new line here.

- The **Steps** panel shows what to write and which files are not right yet. A step counts as soon as the code is right,
  without saving, and the next one appears.
- **Hint** (`Ctrl+Alt+H` / `Cmd+Alt+H`) first tells where something is missing, then shows the code.
- **Compare with the solution** opens a comparison; **Write this step for me** types the step as in a presentation; **Start
  this step again** resets it. The last two ask before they replace code you wrote.
- You can leave and continue later. If the files already contain the finished code, practice offers to start over.

The code has to match the presentation line by line, names included; a different but equally good solution is not recognized.
Blank lines, trailing spaces and indentation width are ignored, and in many languages also spaces around operators and
the kind of quotes. Nesting counts in languages such as Python and YAML.

## Checkpoints and recovery

- **Checkpoint 0** is the initial state (from `workspace.initialDirectory` or
  `.better-live-coding/checkpoints/initial.json`); checkpoint *N* is the state after step *N*.
- `checkpoints/manifest.json` stores SHA-256 hashes (line endings normalised) of every checkpoint.
- On start, the current files are matched against all checkpoints. After a crash or *Reload Window* mid-step, no
  checkpoint matches; the extension proposes the last saved one and lists exactly which files it will rewrite.
- Before each step the files are compared with the expected start checkpoint; if you edited them, the step is
  [adapted to your edits](#improvise).
- **Skip** writes the complete end checkpoint of the running step. **Restart Current Step** rolls back to the start of the
  running step (or, when idle, of the step just played) and runs it again; it asks first if you edited declared files in
  the meantime; edits from before that step are kept. **Restore Checkpoint** / **Restart from Initial Checkpoint** show the files to be changed
  first.
- Only declared files (operation targets and `workspace.files`) are ever written. `.env*`, credentials, dependency
  folders and anything undeclared are never modified.
- Saves use *Save without Formatting*, so format-on-save, trim-whitespace and final-newline participants cannot change a
  checkpoint. Both LF and CRLF files are supported; positions are always line/column, never raw offsets.

## Preview panel

**Preview Steps** opens the *Better Live Coding* view in its own activity-bar container (never over the editor). It is
read-only and shows the title, current chapter and step, objective, files involved, operation count, pace, the step
after, the current checkpoint, the outline and the shortcuts.

## Candidate operations

**Generate Candidate Operations from Two Directories** compares a start and an end directory and writes
`.better-live-coding/candidates.json`: created/deleted files and anchored insert/replace/delete operations, grouped by
heuristic category (state/markup/style, function, import, endpoint, removal) and file. The result is explicitly a
**draft** — it never turns each changed line into a step and never decides the teaching order. Merge candidates into
semantic steps and order them yourself. Binary and non-UTF-8 files are skipped and listed under `skipped`.

## Examples

| Example | Shows |
| --- | --- |
| [`examples/basic-typescript`](examples/basic-typescript) | variables, functions, multiple files, a created and a deleted file, error handling added last, a CRLF file, Human Mode, checkpoint restore |

## FAQ

**Enter inserts a newline instead of running a step.** Presentation mode is off, the editor does not have focus, or a
suggest/rename/find widget is open. Click into the editor or the status bar item.

**"Anchor is not unique".** Extend the anchor text, add `"line"`, or use a regex. The engine refuses to guess.

**"The presentation files do not match any checkpoint".** Someone edited a declared file, or a step was interrupted.
Accept the proposed restore (the dialog lists every file it rewrites), or choose *Keep My Edits* if you improvised between
two steps.

**Can I keep the timing but make it faster?** Lower the `betterLiveCoding.*` delays; the rhythm stays deterministic.

**Does it work with any language?** Yes. It edits text; language features come from whatever extensions you have.

## Development

```bash
npm ci
npm run compile
npm test                      # unit tests (node:test)
npm run validate:schema       # Ajv strict compile + examples against the schema
npm run validate:examples     # full Validate Presentation on every example
npm run replay -- examples/basic-typescript --scenario   # headless full replay with Human Mode timing
npm run test:integration      # real VS Code extension host (downloads VS Code unless VSCODE_EXECUTABLE is set)
npm run test:ui               # keys and clicks in a real VS Code window, including the dialogs
npm run scan                  # secret / local-path scan
npm run package               # build the VSIX
```

## Testing

The unit suite covers configuration parsing, the JSON Schema, invalid JSON, missing fields, duplicate ids, path
escapes, missing and ambiguous anchors, every operation type, multi-operation transactions, non-linear file order, the
state machine, double-Enter protection, pause/resume, skip, restart, checkpoint restore, unexpected-modification
detection, LF/CRLF, save-without-formatting, own-edit suppression, deterministic Human Mode, both paces and their
automatic classification, final-directory validation, untouched undeclared files and `.env.local` isolation. The
integration suites drive the example, a recording, a Git import and a practice session end-to-end in a real VS Code with aggressive save participants enabled. The
window test answers the dialogs like a user and checks the files afterwards. CI runs
everything on Windows and Linux.

## Architecture

```
src/
├── config/        presentation model + dependency-free validator (mirrors the JSON Schema)
├── engine/        anchors, pure operation planning, pacing, state machine, step runner, host interface
├── checkpoints/   checkpoint building/identification/manifest, safe file access, generation
├── presentation/  session orchestration, project loading + validation, preview model, candidate diff, init template
├── extension/     VS Code adapter: host implementation, controller (commands/UI), preview webview
├── testing/       in-memory and disk editor hosts + virtual clock (tests and headless replay)
└── utilities/     text/EOL/position helpers, path safety
```

The engine never imports `vscode`; the same code runs in tests, in headless replays and in the extension. See
[docs/architecture.md](docs/architecture.md).

## Privacy

Better Live Coding works offline. It has no telemetry, makes no network requests, does not upload or share source code,
does not run shell commands, never reads `.env*` files or credentials, never writes files that the
presentation does not declare (and reads them only when you record, compare folders or import commits), never logs environment variables, and rejects paths that escape the workspace. See
[SECURITY.md](SECURITY.md).

## Known limitations

- Typing goes through `TextEditor.edit`, so editor auto-closing brackets, auto-indent and snippet expansion do not run
  (the result is exactly the configured text).
- Language-server diagnostics may flicker while code is half typed; that is real editor behaviour.
- IntelliSense content depends on the user's language extensions; it is shown but never relied on.
- Files can only be edited inside the first workspace folder that contains the presentation; multi-root presentations
  spanning several folders are not supported.
- Binary files are not supported as presentation files.
- The keyboard shortcuts `Ctrl+Alt+P/S/R/Q` may collide with other extensions; rebind them in Keyboard Shortcuts.

## License

[MIT](LICENSE)
