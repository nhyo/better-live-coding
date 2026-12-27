# Manual verification checklist

Automated coverage: unit tests (engine, checkpoints, configuration, pacing, session behaviour), headless full replays
of the example, and integration suites that drive the example, a recording, a Git import and a practice session through the real extension commands inside a VS
Code extension host. A window test (`npm run test:ui`) presses the keys and buttons of the main dialogs in English. The following behaviours involve real keyboard focus or visual judgement and should be checked by
a person before presenting:

- [ ] Pressing **Enter** in an editor runs the next step only while presentation mode is on.
- [ ] Pressing Enter in the **integrated terminal** sends a newline to the shell and does not run a step.
- [ ] While IntelliSense is open during typing, pressing Enter does not accept a completion.
- [ ] Pressing Enter in the rename box, find widget and Quick Open behaves normally.
- [ ] After *Exit Presentation Mode*, Enter inserts a newline again.
- [ ] Human Mode *feels* natural; adjust the `betterLiveCoding.*` delays if not.
- [ ] IntelliSense and parameter hints appear briefly with your language extensions installed.
- [ ] The status bar shows `Stage x · Step y/z`, `Thinking · …`, `Switching file · …` and `Paused`.
- [ ] The *Better Live Coding* sidebar preview stays out of the editor area and updates after each step.
- [ ] *Reload Window* in the middle of a step, then *Start Presentation Mode*: the restore dialog lists only declared
      files.
- [ ] Recording: the title prompts, *Finish Recording* › *Play from the Beginning* and the discard confirmation work;
      after *Reload Window* the status bar and the Recording panel show the recording again.
- [ ] *Create Presentation from Git Commits*: check commits in the list, enter a title and play; with an uncommitted change in
      one of the files the warning lists it.
- [ ] *Edit Steps*: every entry of the menu works, and after a change the list opens again at the same step.
- [ ] *Correct the code*: correct a line that a later step changes too and save; the dialog shows both versions, both answers do
      what they say, and Escape leaves the file unsaved.
- [ ] *Record new steps after this one*: the dialog lists the files and warns about code outside the presentation; after
      *Finish Recording*, *Continue from Here* plays the next step. The Recording panel says where the steps go. If a later step
      changes the same place, both answers do what they say and Escape goes on recording.
- [ ] *Remove the step*: remove a step whose code a later step changes; both answers of the dialog do what they say, and Escape
      removes nothing.
- [ ] *Correct the starting files*: the tab says *Starting file*, saving changes the steps, and *Undo the last edit* restores both.
- [ ] `Ctrl+Alt+.` and `Ctrl+Alt+,` change the speed while a step is being typed; the panel shows the new time.
- [ ] *Open Presenter View* with a second screen: the window can be moved there and follows the presentation; it stays in place while
      code is typed.
- [ ] *Export Handout*: the save dialog suggests `handout.md`, and the preview opens after saving.
- [ ] Practice: write a step by hand; the links in the Steps panel work; *Write this step for me* and *Start this step again*
      ask before replacing your code; Enter, suggestions and Tab behave normally.
- [ ] Improvise: change the line that the next step edits and press Enter; the dialog shows both versions, and *Keep Mine*
      and *Use the Script* do what they say. After *Reload Window*, *Keep My Edits* continues with your edits.
- [ ] With the Chinese language pack installed, commands, panels and prompts are Chinese; the play buttons appear in the
      Recording panel after finishing.
- [ ] `Ctrl+Alt+P/S/R/Q` do not collide with your other keybindings.
