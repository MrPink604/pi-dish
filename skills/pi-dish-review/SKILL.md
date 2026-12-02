---
name: pi-dish-review
description: Ask the user for design sign-off, visual picks or several decisions as a short deck of cards shown inline in this session's pi-dish transcript, one card at a time with your recommended answers preselected. Use instead of piling questions at the end of a document or message, or putting a form on a published page.
---

# Ask with a review deck

Use a deck whenever you need two or more decisions or any visual pick. Write
the deck as JSON and post it; by default the CLI waits and prints the answers:

```bash
node ~/.pi/agent/skills/pi-dish-review/scripts/pi-dish-review.js ask review.json
```

`--no-wait` posts and returns: end your turn; the answers arrive later in this
session as a `[review response: …]` message (also what happens if your wait is
cut off). Bots call the `request_review` tool instead. `--help` shows the
format; `answers <id>` prints a deck's answers as JSON (and looks across fleet
peers when the deck lives on another host; `--host <name>` or `<host>/<id>`
targets a host directly).

```json
{ "title": "Halden part looks", "companionPage": "/page/<token>",
  "cards": [{ "id": "mags", "title": "Magazines (2 of 4)",
    "context": "Pick one shape per magazine. Each shot shows the AR, Scout and standalone views.",
    "media": [{ "src": "renders/mag-tab.png", "label": "5.1 tab · 2.1k tris" }],
    "questions": [{ "id": "quick_mag", "type": "choice", "prompt": "Quick Magazine shape?",
      "options": [{ "value": "tab", "label": "5.1 tab", "description": "Steel box, side slot" }, "vial"],
      "default": "tab", "why": "Reads at a glance at ADS distance" }] }] }
```

Types: `choice`, `multi` (`default` is a list), `approve` (`default`
`"approve"`/`"revise"`), `text`. Hard limits, refused with a 400: 1-6 cards,
1-3 questions and 0-4 shots per card, `context` at most 500 characters. Shots
are image files this session can reach (its directory, files your tools
touched), `/page/<token>/…` paths or https URLs. `"priority": "blocking"`
marks a review that work has stopped on (both modes).

## Full reviews

Use `"mode": "full"` when the user has to look at work to decide: more than 4
exhibits, or a document. Never use it to ask more questions. A full review is
answered in pi-dish's review view, not inline in the chat, and needs a host
advertising `reviewsFullV1`; `ask` checks the target host and stops otherwise.

```json
{ "mode": "full", "title": "Spells pass 5 verdict",
  "summary": "Pass 5 reworks chain lightning after your pass-4 notes. I need a keep-or-fix on each spell.",
  "cards": [{ "id": "chain", "title": "Chain lightning",
    "context": "Arcs cut from 9 to 5 and each arc now forks once. Damage is unchanged.",
    "media": [{ "src": "/page/<token>/chain_p5.png", "label": "Pass 5", "id": "p5" },
              { "src": "/page/<token>/chain.md", "label": "Tuning notes", "kind": "doc" }],
    "questions": [{ "id": "chain_ok", "type": "approve", "prompt": "Ship chain lightning as in pass 5?",
      "default": "approve", "why": "It reads at 30 m and no longer hides the target." }] }] }
```

- One section (card) per thing being judged, its question in that section.
  Start with a `summary` (required, at most 600 characters): what changed
  since last time and what you need.
- Every exhibit needs a `label`; `id` defaults to `m1`…`mN`; `kind` is
  `image` or `doc` (from the extension when left out). Attach long text as a
  `.md`/`.txt` doc exhibit (a file this session can reach or under
  `/page/<token>/`, at most 256 KiB); do not paste it into a context.
- Hard limits: 1-12 sections; context at most 1,500 characters, summary plus
  contexts at most 9,000; 0-3 questions per section, 24 in all; 0-12 exhibits
  per section, 60 in all; at most 3 documents; at most 3 open full reviews per
  session. A section needs a question, or exhibits with `feedback` on (full
  mode only, and its default there): no reading-only sections. Per-exhibit
  verdicts are not collected yet; ask a question for anything you need answered.

## Rules for readable reviews

1. **Exhibits show; questions ask.** Work the user must see to decide goes in
   the review as exhibits. Publish a page only for things meant to be kept or
   shared (`companionPage`); every decision goes in a review.
2. **One idea per card, at most 3 questions.** Group by one coherent slice
   ("Barrels", "Sight ADS"); never one list of unrelated questions.
3. **Lead with the decision and restate context on each card.** One short
   paragraph: what is decided and what changes in the build, with the
   constraint or trade-off, so the user never has to scroll back.
4. **Show, don't tell.** Attach the 1-4 crops the decision depends on, labelled.
   Never mention bare host paths in prose.
5. **Simplify the axis before asking.** Fix one example and vary one thing; if
   breadth costs little, build them all instead of asking to prune.
6. **Preselect your recommendation on every question** with a one-line `why`.
   Agreeing should take one tap.
7. **Label model comparisons by model, never blind** (`Astra 6.2 (omp high) · 8.9k tris`).
8. **No duplication or ceremony.** Do not repeat the cards in chat, do not
   re-ask unanswered questions in status messages, no ledgers or self-scores.
9. **Leave room to punt.** Keep `allowOther` (on by default); if an answer
   raises one quick ambiguity, follow up with a one-card deck.

## Handling reject and dismiss

The user may also **Reject** or **Dismiss** a deck instead of answering it
(both carry no answers; `answers <id>` returns JSON with `status` and any
`reason`):

- **Rejected** (`status: "rejected"`, CLI exit `2`, fallback message
  `[review response: …, REJECTED by the user at …]`): the user said no to the
  whole proposal, with an optional `reason`. Stop and do not proceed with it as
  proposed; acknowledge the rejection or pivot based on the reason.
- **Dismissed** (`status: "dismissed"`, CLI exit `3`, fallback message
  `[review response: …, DISMISSED by the user (no answers) at …]`): the user
  declined to answer. Proceed on your own judgement or drop it — do not re-ask
  the same deck.
