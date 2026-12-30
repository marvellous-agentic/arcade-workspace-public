---
name: ux-design
description: Use when designing or reviewing a screen, form, list or flow before it is coded, writing the words on it, or answering how something should look or work for its users.
---

# UX and design

Design with the person, in this conversation. Say what you recommend and why. A design here is a proposal: it settles no business rule and gives no permission to code.

1. **Start from the person.** Say who uses the screen, what they came to do, how often, and on which device. If nobody knows, ask that one question first.
2. **Look at what exists.** Open the app's current screens and components. Reuse their layout, words and behavior. A new pattern needs a reason.
3. **Draw the flow before the screen.** List the steps from start to done. Remove each step, field and choice the person does not need. Offer two versions only when they truly differ, and recommend one.
4. **One main action per screen.** Put what matters most first. Show a list with its search and filters, and details when asked for.
5. **Design every state:** loading, empty, no result, error, no permission, very long text, very many rows, slow or lost connection. An empty screen says what to do next. An error says what happened and how to fix it, and keeps what was typed.
6. **Forms.** A visible label for each field, the right keyboard and input type, sensible defaults, and the check beside its field. Ask to confirm only what cannot be undone, and name what will be lost.
7. **Words.** Short and plain, the same word for the same thing everywhere, buttons that name the action ("Save supplier", not "OK"). Check the longest text in each language the app uses; Burmese needs more line height.
8. **Everyone can use it.** Everything works by keyboard in a sensible order with visible focus. Normal text has a contrast of 4.5 to 1. Color is never the only sign. Touch targets are at least 44 by 44 points. It still works at 200% zoom and on a narrow phone.
9. **Show it.** Give a simple picture or a small static page with real field names and clearly marked example data. Then walk through one real task on it and say where a person could get stuck.

**Finish with:** the flow, each screen with its states, the words, what is reused, what is still open, and one checkable result for each important behavior. Offer those results for the story's requirements.

**Company standards decide when they differ from this guide.** Get them from Arcade with `context_retrieve`: names and words in ENG-04, private data in ENG-08, mobile screens in ENG-12. A question about a business rule goes to the business lead or decision owner.
