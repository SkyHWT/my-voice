# Your agent

Tell My Voice once what you need to get done. An agent makes a plan, follows the captions and works out your next line by itself. You choose what is spoken.

**The agent proposes. Code checks. You approve.**

Try it without a partner: **Plan with my agent → Watch it at a repair shop**. The shop assistant is made up and has a computer voice. The captions and the agent are the real ones.

## What it decides

```mermaid
flowchart LR
  G[Your goal] --> P[Plan: to-do list, first lines, likely questions]
  P --> L[Partner speaks, Deepgram captions it]
  L --> D{Agent: what now?}
  D -->|It can answer| R[Two or three replies, each with a tone]
  D -->|It is missing a fact| Q[Asks you]
  D -->|Nothing to answer| W[Waits]
  Q --> D
  R --> C{Code checks every line}
  C -->|A number, name or day nobody gave| D
  C -->|Passes| Y[You pick, edit, sign or type your own]
  Y --> S[Speak]
  S --> L
```

- **It starts by itself.** Each finished caption starts the next step. Nobody presses a button for it.
- **It asks instead of guessing.** When the shop wants a name you never gave, it asks you and then goes on.
- **It remembers the goal.** Told "text me, don't call" at the start, it brings that up when the shop says nobody answered the phone.
- **It keeps a list.** It ticks an item only when it is sure. When the talk ends, the page says how many are still open, and you settle the rest. You can change any tick.
- **It never speaks.** A reply goes to the editor with a suggested tone. You can hear the same words in three feelings. Only **Speak** says them.

## What the code checks

The model's answers must fit a fixed JSON form. Then [helper.py](helper.py) leaves out every line with

- a number, weekday, month or name that is in neither your goal, your answers nor the conversation
- a mention of deafness or disability you did not make yourself
- web addresses, placeholders, tone labels or instruction-like text.

If nothing is left, the model gets one more try with the reasons. If that fails too, the agent asks you. These checks catch invented facts. They cannot catch every wrong meaning, so read a line before you speak it.

## What goes where

- The agent lives on a [Fly.io Sprite](https://sprites.dev). It uses two managed connectors: **Deepgram** for the captions and **OpenRouter** for planning and replies. The Sprite never holds either key.
- Your goal, its plan and your answers are stored on the Sprite's disk for one day, so a reload or a sleeping Sprite does not lose them. **New goal** deletes them at once. The other person's words are never written there.
- Your goal, your answers, the captions and what you speak go to OpenRouter's free models. Their providers may keep the text and train on it. The page says so, and the other person is asked again once an agent is on. Phone, card and account numbers are replaced before anything is sent, and the agent does not ask for them.
- Free models have a daily limit. The agent may use 30 calls a day. After that signing, typing, captions and speech go on as before. Only the repair shop sample reuses saved answers, and the page says when it does.

The agent runs the model without its long reasoning step. In one side-by-side try that took a step from 9.4 to 1.9 seconds. In three made-up visits on January 1, 2027, plans took 1 to 1.5 seconds and steps 1 to 4 seconds.

## Whole sentences on the agent's address

The agent's address also offers **Whole sentence** and **Double-check signs with IRIS**, without an invitation. Both use Sign-Speak IRIS and ask for consent before a clip leaves the device. This server sends at most 10 minutes of video a day (`--iris-daily 600`). After that, single signs, typing, captions and speech go on as before.

Not for emergencies, medical interpretation or legal matters.

## Tests

```sh
python3 -B -m unittest tests/test_helper.py
python3 -B tests/browser_helper.py
```

Both run offline with a scripted model. They check the page, the server and the checks, not how good a live model's replies are.
