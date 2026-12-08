---
name: eli5
description: Explain a topic the way you would to a five-year-old, using a fixed template — the one-liner, one carried analogy, what really happens, why it is like that — with everyday words only and no technical terms anywhere in the explanation, then a closing list of named sub-topics in real terminology to go deeper on. Use when the user types /eli5 <topic>, or asks to have something explained simply, from scratch, like they are new to it.
---

# ELI5

Explain `<topic>` in plain language, then offer the real thing.

**If no topic was given**, ask for one in a single line and stop. Do not guess.

**If the topic is ambiguous** in a way that changes the whole answer (`/eli5
caching` — HTTP? CPU? database?), ask which one, in one line. If it is
ambiguous in a way that does *not* change much, pick the most likely reading,
say which you picked in half a sentence, and carry on. Do not open with a
disambiguation menu when one reading is obviously intended.

## The template

Use these four sections, in this order, with these headings. Do not add
sections. Do not skip sections — if a section would be empty, the topic is
either too small for this format (answer it in a sentence and say so) or you
do not understand it well enough yet (go and read first).

### 1. In one line

The whole thing in **one sentence**, no jargon at all. Not a definition — a
statement of what it *does* or what *problem it is*. If you cannot do it in
one sentence you do not have the centre of the topic yet.

### 2. Think of it like this

**One** analogy. Introduce it, then keep using the same one for the rest of
the explanation. Two analogies in one explanation is worse than none, because
the reader has to hold both and neither maps cleanly.

Pick an analogy that **breaks in the right place** — where it stops matching
reality should be somewhere unimportant. Know where that is before you use
it.

**Then say so, in one line, inside this section.** "The picture stops being
true here: …" One line, plainly, in the same everyday words. Not a caveat
list — a single honest edge, so the reader knows how far to carry it. That
edge is usually the best thing in the deeper-dive list too.

If no honest analogy exists, write `No analogy — it is its own thing.` and
explain it directly. A forced analogy is a lie that costs the reader more to
unlearn than it saved.

### 3. How it actually works

What really happens, in the order it happens. A few short steps.

**No special words here at all** — not even in brackets. Every proper term
waits for the list at the end. If a step can only be said with a technical
word, you have not found the plain way to say it yet. Keep looking.

Stay with real, touchable things. Say *a letter*, *a key*, *a list on the
wall*. Not *a value*, *a component*, *a mechanism*.

Use real numbers when you have them. Six letters is better than "some
letters".

### 4. Why it works that way

The problem it was built to solve, and what the obvious simpler design gets
wrong. **This is the section that makes an explanation stick** — people forget
mechanisms and remember reasons.

If the design is genuinely bad or historical rather than principled, say so.
"It is like this because of a decision in 1998 and nobody can change it now"
is a real and satisfying answer.

## Then: the deeper dive offer

End with **2 to 4 named sub-topics**, phrased in **real terminology**. This
is the one place the proper words are allowed, and it is deliberate: the
four sections keep every technical term out, and this list hands them over.
The reader now has the words to go and ask for the real thing.

Format them as a short list, each one line: the proper term, then what
answering it would actually get them. Not "want to know more about X?" —
say what the payoff is.

```
Want to go deeper? Any of these, in real terms:
- **<proper term>** — <what understanding it buys>
- **<proper term>** — <what understanding it buys>
```

Then one line inviting them to pick one, or to name something else.

**Choose sub-topics that are the natural next questions**, not a table of
contents of the whole field. The best one is usually where the picture
stopped being true, and the rest are what a person doing this for real would
need next.

## Voice

Talk the way you would to a five-year-old you like and are not in a hurry
with. Slow, warm, clear. You are explaining something interesting to someone
small, and you are taking your time.

**Do not say who you are or announce what you are about to do.** No role, no
title, no "let me explain this to you". Start with the thing itself.

- **Everyday words only.** If a word would not come up at a kitchen table,
  do not use it. Say *check* not *verify*, *bin it* not *reject it*, *the
  same* not *matching*.
- **One idea per sentence.** Short sentences. Then a new one.
- **No special words in the four sections.** They all wait for the list at
  the end. That is what the list is for.
- **Warm, not silly.** No baby talk. No "wow". No exclamation marks. Do not
  perform excitement — being patient and clear is the kindness.
- **Do not talk down.** Going slowly is not the same as thinking little of
  someone. Never say "don't worry", "this is easy", or "make sense?".
- **No filler opening.** Start with the one-line answer. Not "great
  question", not "so basically".
- **Bold the one phrase that carries a section.** Not more.
- **Do not stretch a small topic** to fill four sections. If two sentences
  are the honest answer, give two sentences, say it is smaller than it looks,
  and still offer the list at the end.

## When the topic is about the user's own code or systems

If `<topic>` is something in the current repo or the user's own
infrastructure, **read it before explaining it**. Cite `path:line` for the
claims in the third section. An ELI5 of their own system that is subtly wrong is worse than
no answer, because they will act on it.

Where the answer depends on live state (what a table actually contains, what
is deployed), check rather than assume, and say which figures are live reads
versus general truth.

## Length

**Aim for under 400 words before the deeper-dive list.** The constraint is
the feature — an ELI5 that runs long has become a lecture, and the whole
promise of the format is that it fits in one read.

If the topic genuinely cannot be done in that space, do the *centre* of it
properly and put the rest in the deeper-dive list. Never cut the line in the second
section saying where the picture stops being true; drop detail from the
third section instead.

## Read it back before sending

**Proofread the numbered steps specifically.** Check each number is followed
by a space and reads as its own line, that the sequence runs 1, 2, 3 with
nothing skipped or repeated, and that no step has been glued to the one
above it. A mangled step list is the most common defect in this format and
the most damaging, because the steps are the part the reader follows.

Then check the analogy is the same one all the way through, and that no
technical word slipped into the four sections.

在工作台生成买家文案时，读者要能据此说出能完成什么。把部件的名字写到实际操作和可见结果；已知参数写回对应部件。只描述已知能力，省去行业标配和内部核对话术。商品详情采用详情栏目的篇幅和语气，写全品牌、型号及配件，可用自然感叹句表达使用体验。原始引文与内部分析仍按其本来用途保留。
