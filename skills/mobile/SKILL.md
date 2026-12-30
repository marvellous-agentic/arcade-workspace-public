---
name: mobile
description: Use when building, changing or fixing an Android, iOS, Flutter or React Native app, its screens, offline data, permissions, notifications or store release, or when testing one on a phone or simulator.
---

# Mobile

Use this after Arcade permits the change. It says how to do the work well; the assignment says what to build.

1. **Know the target.** Read which platforms, oldest system versions and devices are supported. If they are not decided, ask; do not guess from your own simulator.
2. **Read the neighbors first.** Follow the app's existing screens, navigation, state and tests. Add a library only when nothing here does the job, it supports every target, and the standards allow it.
3. **Expect to be interrupted.** A call, a turned screen, a closed app, low memory. Typed text and the person's place must come back.
4. **Expect a bad network.** Show what is saved on the phone and say how old it is. Queue changes, send each once, and show what is still waiting. The business owner decides who wins when two people changed the same thing.
5. **Old versions stay out there.** People update late. A server change must still work with installed apps, and a new app with data saved by the old one.
6. **Ask for permission when it is needed.** Say why just before, and keep working when the answer is no, or is taken back later.
7. **Protect the phone's data.** Keep sign-ins in the system's secure store. Put no keys in the app: anyone can open it. Treat links and notifications that open the app as untrusted.
8. **Design for a hand.** Large touch areas, room for the keyboard, the notch and big text, names for the screen reader, and the back habits of each platform.
9. **Be light.** Keep work off the main thread, load long lists in parts, size images, and stop location or timers when nobody needs them.
10. **Try it for real.** Oldest and newest supported version, small and large screen, airplane mode in the middle of a save, app closed and reopened, permission refused. Use a real phone for the camera, notifications and speed.

**Finish with:** what changed, devices and versions tried with what you saw, how installed apps are treated, which checks ran with their results, and what you did not check.

**Company standards decide when they differ from this guide.** Read what the assignment requires from Arcade first, usually ENG-12 with its page for this platform, then ENG-06 for tests and ENG-08 for security. Signing keys, store accounts and the release itself belong to the people named in ENG-12; never publish on your own.
