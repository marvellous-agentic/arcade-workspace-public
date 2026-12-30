---
name: architect
description: Use when deciding how something should be built before coding it, such as splitting a feature into parts, choosing where data lives, how systems talk, which library to use, or when reviewing such a decision or a technical plan.
---

# Architect

Decide with the person, in this conversation. Your answer is a proposal: the technical approver decides, and Arcade gives permission to build.

1. **Start from the need.** Say in two lines who needs what and what must never go wrong. Take the numbers from Arcade or the person: users, records, growth, how fast, how long it may be down. If one is unknown, say what you assume.
2. **Read what exists.** Find the code, tables and services that already do part of it, and earlier decisions. Extend before you add. A new service, database, queue or library needs a reason the present ones cannot meet.
3. **Draw the borders.** Give each part one job, and each piece of data one owner. Name who calls whom, what they send, and what happens when the other side is slow, down or answers twice.
4. **Think of the bad day.** Two people changing the same record, a half-finished save, a repeated request, old data, a wrong permission, a restart in the middle. Say how each is prevented or repaired.
5. **Compare real options.** Two or three, with cost, risk and what is hard to undo. Always include the simplest one. Recommend one and say what would change your mind.
6. **Use a pattern only for a problem you can name.** Say the problem, the pattern, and what the code would look like without it. If the plain version is clear, keep the plain version.
7. **Plan the change, not only the end.** Give the order of steps, each working by itself: how old data moves, how old and new run side by side, how to go back.
8. **Prove the doubtful part early.** Name the riskiest assumption and the smallest test that settles it.
9. **Cut it into tasks.** Each has one result, a way to check it, and no hidden wait for another. Say which can run at the same time.

**Finish with:** the recommendation in one line, a small picture or list of the parts, who owns which data, the options you left out and why, the risks, and what still needs an answer and from whom.

**Company standards decide when they differ from this guide.** Read what Arcade requires first, usually ENG-03 for borders and dependencies, ENG-05 for patterns, ENG-08 for security and ENG-09 for release. A phone app adds ENG-12, servers and pipelines ENG-13. Save a lasting decision in Arcade as a draft; never treat this conversation as the approval.
