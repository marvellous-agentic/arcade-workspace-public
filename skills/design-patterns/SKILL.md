---
name: design-patterns
description: Use when choosing, explaining, adding, reviewing or removing a design pattern, such as strategy, adapter, factory, observer or repository, or when code is hard to change and the person asks how to structure it better.
---

# Design patterns

A pattern answers a problem that is already there. Most tasks need none, and "none" is a good answer.

1. **Name the pain first.** Show the real place in the code: what breaks, repeats or is unsafe to change. If you cannot point to it, write the plain version.
2. **Say what varies today.** Two real cases that exist now, or one approved requirement. "We may need it later" is not a reason.
3. **Match the problem, then open only that page.**

   | The pain | Look at |
   |---|---|
   | Building an object has rules, steps or families | Named function, Factory, Builder |
   | An outside system speaks differently | Adapter; for a whole provider, Anti-corruption layer |
   | Callers need five calls for one job | Facade |
   | Add logging, caching or checks around something | Decorator, Proxy |
   | One of several ways to calculate | Strategy |
   | What is allowed depends on the status | A switch first, then State |
   | Several listeners react to one fact | Observer, Domain event |
   | Work is queued, repeated or undone | Command, Idempotency receipt |
   | Save and send a message must agree | Transactional outbox |
   | Storage rules leak into business code | Repository with narrow operations |
   | Screens share state or behavior | Component with clear props, custom hook, reducer |

4. **Try the plain version beside it.** A function, a switch or a direct call, tested on the same cases. Choose the smaller one that keeps the rule safe.
5. **Use the shape of the language.** In Go a small function or interface, in Java a record, enum or functional interface, in TypeScript a union or a callback. Do not copy a class diagram.
6. **Keep it small.** Only the types needed now. No empty folders, no interface with one twin class, no pattern name in a class name when a business name exists.
7. **Prove the reason.** One test that fails without the pattern, such as a second provider, a repeat or a refused step.
8. **Removing is also a design.** If deleting it changes no rule, caller or test, delete it.

**Explaining one to a person?** Use their own code: the pain, the plain version, the pattern, what it costs. At most ten lines, then ask if they want more.

**Finish with:** the problem, the simpler way you compared, the pattern or "none", what varies today, its cost, and when to remove it. These are the same facts Arcade keeps with a task as its design choice, so save them in the plan when Arcade asks.

**Company standards decide when they differ from this guide.** Ask Arcade for the ENG-05 pattern page of this problem before you choose. A pattern that moves a border between modules also needs ENG-03 and its approver.
