# Company skills

A skill is one folder with a `SKILL.md`: how to do one kind of job well. Everyone gets the skills in this folder with the workspace updates; the workspace owner adds and approves them. There are none yet.

Your own skills go in `my-skills`, beside this folder. They stay on this computer: updates never touch them and they are never sent to Arcade. Keep company data, passwords and keys out of them.

```text
my-skills/
  pricing-talk/
    SKILL.md        short main guide
    examples.md     optional; SKILL.md says when to read it
```

`SKILL.md` starts with its name, the same as its folder, and one line that says when to use it. Agents choose by that line, so make it exact:

```text
---
name: pricing-talk
description: Use when discussing prices, discounts or packages with the business.
---

1. ...
```

Keep `SKILL.md` short and put details in other files. A skill says how to do something well; it never replaces a company standard or procedure, so point to those instead of copying them. When a personal skill has the same name as a company skill, the company skill is used.

After adding, changing or removing one, run `node tools/setup.mjs skills`. New conversations then see it.
