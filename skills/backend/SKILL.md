---
name: backend
description: Use when building, changing or fixing server code, such as an API, business rule, database table or query, background job, or a call to another system, or when finding out why one is slow or wrong.
---

# Backend

Use this after Arcade permits the change. It says how to do the work well; the assignment says what to build.

1. **Read the neighbors first.** Find the closest existing feature and follow it: folders, names, errors, transactions, tests. Look up who calls what you will change before changing it.
2. **Put the rule in one place.** Business rules live in the domain code, not in the controller, the query or the screen. Name things as the business does.
3. **Check at the door.** Validate type, length, range and allowed values of everything that arrives. Then check who is asking and whether this record is theirs, on every route, not only the list.
4. **Let the database protect the data.** Use keys, unique and not-null rules and checks, not only code. Save together what belongs together. Decide what happens when two people save at once.
5. **Change tables safely.** Add a new migration, never edit an old one. It must work with rows that already exist and with the version still running. Try it on realistic data and time it.
6. **Expect repeats and failures.** A request may arrive twice: make the second harmless. Give every outside call a time limit, retry only what is safe to repeat, and never hold a transaction open while waiting for one.
7. **Answer clearly.** Same shape and codes as the other routes. Say what is wrong and how to fix it, without inner details. Do not break a field that others already read.
8. **Leave a trail.** Log what happened with an id to follow, never passwords, keys or personal data. Count what someone must notice.
9. **Speed.** Measure first. Look for a query inside a loop, a missing index, and lists without a limit.
10. **Test what can break.** The rule, its edges, no permission, a repeat, two at once, and the real database for queries. For a bug, first write the test that fails.

**Finish with:** what changed, routes and tables touched, how old data and old callers are treated, which checks ran with their results, and what you did not check.

**Company standards decide when they differ from this guide.** Read what the assignment requires from Arcade first, usually the Java or Go parts of ENG-02, 04, 05, 07 and 08, ENG-03 for borders, and ENG-06 for tests. Changes to servers or pipelines follow ENG-13.
