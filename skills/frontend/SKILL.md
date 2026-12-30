---
name: frontend
description: Use when building, changing or fixing a web screen or component in code, its state, forms, styling or calls to the server, or when checking such a change in the browser.
---

# Frontend

Use this after Arcade permits the change. It says how to do the work well; the assignment says what to build.

1. **Read the neighbors first.** Find the closest existing screen and follow it: folders, components, styles, server calls, tests. Add a library only when nothing here does the job and the standards allow it.
2. **Know the states before you code.** Loading, empty, error, no permission, success, long text, many rows. If the design leaves one out, propose it in one line.
3. **Keep state where it belongs.** Server data stays the server's: fetch it, show it, refresh it after a change. Keep a draft inside its form, filters and pages in the address, and never store what you can calculate.
4. **Trust nothing that arrives.** Check the shape of each answer at the edge. Hiding a button is not permission; the server decides.
5. **Changes to data.** Stop double submits, show progress, keep the typed text after an error, and show the server's message beside its field. Show success only after the server confirmed it.
6. **Races and leftovers.** Ignore or cancel an older answer that arrives late. Clean up timers, listeners and requests when the screen closes.
7. **Use real HTML.** Buttons, links, labels, headings, tables and dialogs before custom ones. Keep focus visible, move it into an opened dialog and back after. Announce errors.
8. **Styling.** Use the app's existing colors, spacing and components. Test narrow and wide, long words, and dark mode when the app has it. Images have a size so nothing jumps.
9. **Speed.** Measure before you optimize. Load pages of a long list, not all of it.
10. **Look at it.** Run it and use it in a browser: the main task, one error, keyboard only, a narrow screen, and a clean console. Then run the type check, lint, tests and build of this repository.

**Finish with:** what changed, what you saw in the browser, which checks ran with their results, and what you did not check.

**Company standards decide when they differ from this guide.** Read what the assignment requires from Arcade first, usually the frontend-ts parts of ENG-02, 05, 07, 08 and 09, and ENG-06/T10 for browser checks. A React Native or Flutter app follows ENG-12.
