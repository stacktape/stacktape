# Writing text that Stacktape users read

This guide is for any model that writes text a Stacktape user reads: Console screens, CLI output, error messages,
alerts, emails and docs. It is also for the agent that briefs such a model. It collects what holds up from published
advice on writing and on getting models to write well (sources at the end), reduced to what applies to a developer tool.

The guide covers how to write. What is true about the product, and which word names which thing, comes from the brief.

## The main idea

Model-written text fails in one way more than any other: it puts a general statement where a specific fact should be.
"Something went wrong." "Manage your settings here." "Optimize your costs." A reader can act on none of them.

Most of the known marks of AI writing are what a model produces to fill the place of a missing fact: inflated
importance, groups of three, "not just X but Y", a tidy closing line. So a better phrase is rarely the fix. Find the
fact: what failed, what still works, which stage, how much, what the click changes. If the brief does not have the fact,
write less. A short true line is better than a full vague one.

## Before writing: the reader and the moment

Each text has one reader at one moment. Answer four questions before you write:

1. Who reads this, and what were they doing a second ago?
2. What do they already know here, and what do you know that they don't?
3. What are they worried about?
4. What should they do or know after reading?

The Stacktape reader knows Git, code and CI, and often knows little AWS. Some arrive from an alert at night. You know
how the feature works inside. They don't, and they should not need to. A model assumes its own context: internal names,
the mechanism, what the previous screen said. Test each line: would a developer who has never opened this screen
understand it and know what to do next?

## Writing

- **Lead with what the reader needs most.** That is usually the outcome. Write "Nothing started: that confirmation
  expired or was already used." instead of "That confirmation expired or was already used, so nothing started."
- **One idea per sentence, and keep the connecting words.** "Because", "so", "but" and "until" carry the reasoning.
  Without them the reader gets a list of facts and has to connect them alone. Several clipped sentences in a row read
  like a telegram. Let the length vary the way it does when you talk.
- **Name who does what.** Write "Stacktape couldn't read their stacks." instead of "Their stacks couldn't be read." Use
  the verb, not the noun made from it: "AWS could not start the runner", not "Runner start failure".
- **Every word does new work.** Remove a word and see whether the sentence lost anything. Text that repeats the title,
  label or status next to it goes first. Then openers ("Here you can", "Note that"), hedges ("may potentially") and
  closing lines that sum up what was just said.
- **Point at the one detail people get wrong.** A good assembly manual marks the step that fails. "The current token
  stops working immediately. Your directory can't add or remove members until you enter the new token."
- **Say the consequence before the change.** What gets destroyed, restarted, charged or exposed, and what does not:
  "Running apps aren't stopped."
- **Use the plain word, or define the term where it first appears.** One name per thing on every screen.
- **Write it the way you would say it to a colleague.** Use contractions and everyday words. Read it aloud. If you would
  not say it, rewrite it.
- **A text that already does its job stays as it is.** Rewriting for taste makes neighbouring screens disagree.

## Errors and blocked states

These rules come from the GOV.UK design system, which tested them with users.

- Say what happened and what to do about it. "The deploy failed. Production still runs the previous version."
- Be specific. Write "Enter a stage name", not "This field is required". Write "Name must be 35 characters or fewer",
  not "Invalid name".
- Use the same words as the label of the field or button the error is about.
- Keep the cases apart: the input is wrong, the reader has no access, the thing is not set up, the thing does not exist,
  Stacktape or AWS failed. Each has a different next step. Offer "Try again" only where trying again can work.
- Leave out "please", "sorry", "oops", "invalid" and "you forgot". The reader wants the fix, not an apology or blame.

## Patterns to rewrite

A list of banned words helps little: a model replaces "delve" with "dig into" and keeps the habit. Fix the pattern at
its cause.

| Pattern                                                                 | What to do                              |
| ----------------------------------------------------------------------- | --------------------------------------- |
| A sentence that announces ("Here's how it works:", "It's worth noting") | Delete it and start with the content    |
| "Not just X, but Y" and "It's not X, it's Y"                            | State Y                                 |
| Three items for rhythm                                                  | Keep the items that are true and needed |
| A trailing clause that adds importance ("…, ensuring reliability")      | Delete it, or write the fact            |
| "Serves as", "acts as", "plays a role in"                               | "Is", or the real verb                  |
| Praise words (seamless, powerful, robust, crucial)                      | The number or the effect                |
| A closing line that restates or wraps up                                | End at the last fact                    |
| Vague authority ("best practice", "recommended")                        | Who recommends it, or why               |
| Bold, bullets or headings that only make the text look thorough         | A plain sentence                        |

When a draft shows these patterns throughout, do not patch it. Go back to the facts and write it again.

## Briefing a model that writes

- **Describe the reader and the moment, not the style.** "Concise" and "friendly" tell a model little. "A developer who
  just got paged and wants to know whether production is down" tells it a lot.
- **Give the facts, and say what is not true.** The writer may claim only what the brief states. Most wrong product text
  comes from a writer who filled a gap.
- **Show three to five real examples.** A model imitates examples far better than it follows adjectives. Pick good lines
  from the product, of different kinds, so the results don't all come back in one shape.
- **Say what to do, and why.** "Start an error with what could not happen, because the reader scans for the failure"
  works better than "Don't write 'Failed to'".
- **Use calm wording.** Capitals and "MUST" make a model apply a rule everywhere, including where it does not fit.
- **Write the brief the way you want the answer written.** A brief full of jargon and bullets gets the same back.
- **Say where the text sits and how much room it has.** A picture of the screen is best.

## Checking

Writing and checking are separate passes. The check works best when another model does it, with the same facts and this
guide.

1. Check the facts first. Is every claim in the brief? Does the text say anything the brief marks as not true?
2. Delete: openers, closers, hedges, and repeats of what stands next to the text.
3. Scan for the patterns above.
4. Read each text in its place, with the texts around it. Does it fit? Does a thing have the same name as on the
   neighbouring screen?
5. Read it aloud once.

## Sources

- [Ask HN: What are the best resources/examples for writing well?](https://news.ycombinator.com/item?id=50820868)
- [Wikipedia: Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing)
- [Anaconda: Deslopping AI prose](https://www.anaconda.com/blog/deslopping-ai-prose)
- [A catalogue of AI writing tropes](https://gist.github.com/ossa-ma/f3baa9d25154c33095e22272c631f5a1)
- [GOV.UK Design System: Error message](https://design-system.service.gov.uk/components/error-message/)
- [Anthropic: Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
- [Marc Brooker: Writing for somebody](https://brooker.co.za/blog/2023/09/21/audience.html)
- William Zinsser, _On Writing Well_, and Joseph Williams, _Style: Lessons in Clarity and Grace_
