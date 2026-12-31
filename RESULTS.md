# How we tested My Voice

My Voice reads 250 single ASL signs in your browser. In its author's published test, the sign model put the right sign first 72.1% of the time, on people it was not trained on. We have not tested My Voice with Deaf signers yet, and that is the test that matters most. Each number below says who measured it.

## Check it yourself

You don't need an account or any signing experience.

1. **Try a sample.** Pick one of seven scenes. They use five recordings. *Hello* and *blue* each open two of them. The three feelings offered for each sentence come from the scene, not from the signer's face, which these clips don't show clearly. The clips hold body points only, and your browser makes the prediction while you wait. Then the page tells you which sign the signer was asked for, so you can compare. We chose these recordings because the model reads them reliably, so they show how My Voice works and don't measure its accuracy. We had six clips and changed each one 26 times, with fewer frames, cut ends, small shakes and other speeds. The model put the right sign first every time for the five. For the sixth, *smile*, it did so in 13 of 27 runs, so we left it out.
2. **Copy a sign.** Your camera images stay on your device.
3. **Teach it your own.** Make up a gesture, record it three times and give it a sentence. We can't have prepared for a gesture you just invented.
4. **Hear it three ways.** The words stay the same. Only the tone changes.

## Reading single signs

Measured by the model's author. My Voice uses GestureSign, an open model (MIT) that knows 250 ASL signs. Its author kept three signers out of training and published the results on their 14,396 clips.

- The first choice is right 72.1% of the time.
- The right sign is in the first three 85.3% of the time. The page shows its closest matches, so you can tap the right one.
- It depends on the sign. For 100 of the 250 signs the first choice is right at least 80% of the time. For 32 signs it is right less than half the time. The model did best on sad and nose, and worst on awake and there. The list of all 250 signs in the app shows how each one did.

We first offered only 20 signs, partly because they did well in this test: 89.7% first choice. People need more than 20 words, so we opened all 250. The model is the same, and the lower average comes from the harder signs.

The list has words such as doll and zebra but not help or doctor. You can teach those yourself.

These numbers measure the model alone, not the whole path from your camera to a sentence.

**When a hand rests in view.** Measured by us. A hand on the desk or in the lap is visible, but it is not signing. Our first version often read it anyway.

- We replayed 200 public recordings of signers, 53 minutes in all. While both hands were down and still, the old version took them for raised hands 95% of the time. The new one does so 10% of the time, nearly always in the first second. It made one stray reading in those pauses. The old one made 17.
- Resting hands are ignored only if real signing still gets through. In 27 minutes of clear signing the new version lost the hands for 0.2 seconds or more 10 times, the old one 2 times, never for longer than a third of a second. It noticed a sign that started from rest after about 70 milliseconds.
- The first version of these rules found 181 pauses of 1.5 seconds or more in these recordings. We looked at the video for all of them. Each time the signer was resting or not in the picture.
- We also took six recorded signs and added resting hands by computer. Out of 144 signs the right one came first 49 times in the old version and 124 times in the new one. It is among the first three 141 times. Of the 20 that did not come first, 17 are our one recording of *smile*, which the model mixes up with *home*. These hands are made up. We have not tried this with people at their own desks.

**When the phone moves.** Measured by us, with a computer moving the picture. If you hold the phone in one hand, the picture moves and a resting hand seems to move with it.

- In 576 scenes with a resting hand and no sign, our earlier version started recording in 276 and put a word in the draft in 77. My Voice now also looks at where the hand is relative to the shoulders. It started in none.
- In 576 scenes with a sign, the right word came first 494 times before and 500 times now. Nothing was read in 30 scenes before and 38 now.
- Before reading a sign, My Voice also levels the shoulders and keeps them in one place if the picture moved or was tilted. We put 227 dictionary signs in front of a drifting, tilted camera. The right word came first for 97 before and 107 now. With a still camera it was 102 and 108.

**Reading the middle of a sign.** Measured by us, on a computer. A recording also holds the hands coming up and going down, and that can look like another word. My Voice now reads the whole recording and its middle, and each counts for half. Recordings under a second are read whole.

- The 227 signs above come from a research dictionary, one recording each. We did not pick them by how well they went. A computer turned their body points into a full recording with a borrowed face. So 108 of 227, or 48%, shows the change and not what to expect from a camera. The right word was among the first three for 131 before and 137 now. A wrong word without a question mark came up 36 times before and 30 now.
- 94 signs cut from public recordings, with the rise and fall added by a computer, went from 65 right to 83. We had picked these because the model knew them when cut tightly, so this only shows how much the rise and fall used to cost.
- *Smile* is the price. In longer recordings our sample of it now comes second to *home*.

**On a slow device.** With the same 94 signs, the right word came first for 83 at 30 pictures a second, 73 at 10 and 60 at 5. The page suggests signing more slowly below 10.

We also ran the whole page with a public signing video as its camera and slowed a fast laptop (Apple M5 Pro) down in steps. It read 22 pictures a second at full speed, 11 at half speed, 6 at a quarter and 4 at a sixth. At a quarter of the speed a button usually reacted within 0.2 seconds, at a sixth within half a second. Slowing down a fast computer is not the same as using an old one.

Below 10 pictures a second the page offers **Read faster**, which moves the hand tracking to the graphics chip. In the same test it went from 6 pictures a second to 21 at a quarter of the speed, and from 4 to 18 at a sixth. We only slowed the processor, not the graphics chip, so an old computer will gain less. The page first lets both read the same pictures and changes nothing unless the new way is clearly faster and sees the same. We tried it in Chrome on one Mac. It is not offered in Safari, where the page froze for 17 seconds the first time.

Source: [the author's published test results](https://github.com/shashank11yadav/GestureSign/blob/cfe3345beb7567129409977356aaeabe7931f31a/pipeline/reports/metrics.json).

## Teaching a new gesture

Measured by us, on a computer, with public recordings.

We searched the 200 recordings for signs that one person makes several times and checked every one by eye. That gave 121 recordings of 25 signs by five people. We taught My Voice with three recordings of a sign and let it read the others. With 8 gestures taught:

| | First version | Now |
|---|---|---|
| The right gesture comes first | 54% | 84% |
| It is among the choices you see | 56% | 90% |
| Something else comes first, without a question mark | 5% | 2% |

The first version compared whole recordings and hid every gesture below a fixed limit. About half the time your own gesture did not show up at all. My Voice now compares the middle of the movement, and it lists a gesture that is fairly close even when it isn't sure.

This has a price. When you make some other movement, one of your gestures now comes first 13% of the time, up from 3%. Most of those carry a question mark. Words that were read correctly still come first 97% of the time.

The signs are cut from running sentences, and in half of the tests a computer added the hands coming up and going down. We set the limits on these same recordings, so expect a little less from your own. We have not yet tried it with people teaching their own gestures.

The model's author did a similar test with 8 gestures, three recordings of each and three people the model was not trained on. The closest gesture was the right one 88.7% of the time.

## Finding one of your lines

Measured by us, on a computer, with public recordings.

You can write lines before a conversation. When you sign or type, My Voice shows the closest ones. To test the search we used rough English drafts of 58 public ASL clips, each one sentence. Two free research models wrote them, and only one of the 58 was fully right. We put each true sentence at a random place in a list with 29 others.

- The right line was offered 83% of the time. A wrong line came out on top in fewer than 1 in 100 tries.
- When the right line was missing from the list, another line was still offered 2% of the time.
- With 90 clips of short sentences it did worse. The right line was offered 65% of the time and a wrong one came out on top 4% of the time. When the right line was missing, another was still offered 16% of the time.
- Adding one word from the line brought it up every time in both tests. A program typed that word, and it knew the answer. We have not tested which word a person would pick.

We also searched for 88 made-up lines with times, prices, temperatures, doses, dates, phone numbers, addresses and ages. A short query brought up the right line in 392 of 392 tries, and a line with a different number in none of 152. We fixed the search on these same lines, where it first found 280, so expect some misses with your own.

A line is only ever a suggestion. The page adds a note when it sees a "not" or a number that differs, or two facts that seem to have changed places, as in "at 8, not at 9" and "at 9, not at 8". We built the last check on 32 sentences with such a change and 64 without one, 16 of them left as they were. All 32 get the note and none of the 64 do. New sentences can still slip through, so read the line before you use it.

## Hearing the tones

Measured by us, with AI listeners. An AI listener is not a person, and these tests are small.

- **Praise, teasing or disappointment.** We made two sentences in three tones each. Three separate AI listeners heard the six recordings in different orders, without knowing the answers. All three got all six right. In our first version one of two listeners kept mixing up praise and teasing, so we stretched the key word and softened the ending for teasing.
- **Which word is stressed.** Two other AI listeners heard 24 recordings each and named the stressed word. They were right 48 times out of 48. Then we made stressed words shorter. Two new AI listeners heard 24 new recordings, and both got all 24. The stressed word was the loudest one in 420 of 432 newer recordings.
- **Is a stressed word still clear?** We stressed one word in 72 everyday sentences, in six tones each. A speech-to-text program wrote down 414 of the 432 recordings word for word. With no word stressed it was 406. Look-alike numbers are harder, so we also stressed one number in sentences like "I said 15, not 50". The program got 191 of 192 recordings right. Before we shortened the stress it was 167, and nine times one number turned into the other.
- **Voice settings.** We made 540 recordings with three voices and different slider positions. A speech-to-text program wrote down 537 of them word for word. One of the three mistakes changed the meaning: "didn't order" came out as "did an order". That was at a speed we have since taken out.

## What your face and hands can suggest

A held smile can suggest a softer or a stronger reading. We set the levels on 200 photos and do not know yet whether they match what people mean. We also tried to guess the stressed word from how long a sign is held. It spoke up wrongly for 9 of 15 pairs of plain signs, so we left it out. You tap the word yourself.

A head shake often goes with a negative sentence in ASL, so we tried to use it to catch a missing *not*. In our 200 recordings we found one in 18 of 32 clearly negative sentences, but also in 22 of 149 ordinary ones, where it was mostly emphasis. Most warnings would have been wrong. We left that out too, so please read the English before you press Speak.

## Whole sentences

Whole-sentence mode is optional and off on the public page. It sends your clip to IRIS 5, a service by Sign-Speak, which writes an English sentence. Any translation can be wrong, sometimes in one small word that turns the meaning around. My Voice puts the sentence in a draft you can edit, and stays silent until you tell it to speak.

## In Safari

We walked through the page in the engine of Safari 27.2 on a Mac, at desktop size and at iPhone size, with a public signing video in place of the camera. Reading signs, teaching a gesture, the three readings, giving a speech, a Chinese line and recording a sentence all worked. For the recorded sentence, a stand-in on the same computer played the translation service.

Safari and Chrome read the same video almost alike. On 24 short pieces they picked the same first word 20 times. The other four were weak guesses in both. Each picture took about 47 ms in either one, with both running side by side.

This turned up one fault. An iPhone on silent also mutes the kind of sound we use. The page now asks for normal playback when you press Speak. We checked that it asks, but have not listened on a real iPhone.

## What we have not tested

- Deaf signers and people with speech disabilities using My Voice in daily life.
- Whether people hear the tones as intended, and which of the three voices they like.
- Whether people keep a list of lines, and whether it helps them in a real conversation.
- Real phones in a real hand, dim rooms and busy backgrounds.
- Giving a speech by raising a hand, in front of a real camera and real people. We tested it with simulated hands.
- How the Chinese voices on different devices sound. We only checked that the right one is picked and that tones change its speed and pitch.

A facial expression can suggest a tone, but it can't choose one or change your words. In ASL the face is also part of the grammar, so the signer always decides.
