# eli5

Explains a topic from scratch in everyday words, then hands you the real
terminology so you can go deeper on your own terms.

```
/eli5 dmarc
/eli5 how do database indexes work
/eli5 what is a race condition
```

## Why

Most "explain it simply" answers either stay so vague you learn nothing, or
smuggle in the jargon they were meant to avoid. This one splits the job in
two.

The explanation itself uses **no technical words at all** — not even in
brackets. One analogy, carried the whole way through, and a line saying where
that analogy stops being true. Then the last thing you see is a short list of
the actual proper terms, each with what understanding it would buy you.

So you finish with a working mental model *and* the vocabulary to ask a better
question next.

## The shape of an answer

1. **In one line** — the whole thing in a sentence, no jargon
2. **Think of it like this** — one analogy, plus where it stops being true
3. **How it actually works** — the real mechanism, in the order it happens
4. **Why it works that way** — the problem it solves, and what the obvious
   simpler design gets wrong

Then a closing list of 2–4 sub-topics in **real terminology**, each with the
payoff for learning it. That list is the one place proper terms are allowed,
and it is usually seeded by whatever the analogy couldn't cover.

## Notes

- Ambiguous topics get one clarifying question, not a menu — `/eli5 caching`
  will ask whether you mean HTTP, CPU, or database.
- If the topic is in the repo you're working in, it reads the code first and
  cites `path:line`, because a confidently wrong explanation of your own
  system is worse than none.
- Small topics get short answers. It won't pad to fill four sections.

## Install just this skill

Paste into Claude Code:

```
Install just the eli5 skill from https://github.com/nils-e/agent-skills
into ~/.claude/skills/.
```

Or by hand:

```bash
git clone https://github.com/nils-e/agent-skills.git
cp -r agent-skills/skills/eli5 ~/.claude/skills/
```

## Changing it

The two knobs worth turning are in `SKILL.md`:

- **Voice** — currently "a five-year-old you like and are not in a hurry
  with". Raise it to a smart adult new to the topic if the register grates.
- **Length** — soft cap of 400 words before the deeper-dive list. The
  constraint is deliberate; an ELI5 that runs long has become a lecture.
