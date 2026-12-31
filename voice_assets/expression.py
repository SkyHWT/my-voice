"""Style controls for one chosen Parlando speaker. Affect only model inputs,
never substitute text, phonemes, lexical stress, or the voice identity."""
from math import log
from itertools import groupby
from .vendor.dizione.symbols import PHONE_SET, VOWEL_SET

# Style mixture, speed, semitones, pitch spread, gain in dB.
STYLES={
    'calm': ({'soft':.28},.98,-.3,.91,-.6),
    'happy': ({'happy':1.,'excited':.38},1.08,1.9,1.29,1.0),
    'playful': ({'excited':1.,'happy':.25},1.0,.75,1.48,.5),
    'gentle': ({'tender':.94,'soft':.4},.94,.9,.79,-2.7),
    'angry': ({'angry':1.,'loud':.36,'fast':.4},1.20,-1.55,1.18,3.),
    'sad': ({'sad':1.,'tired':.42,'soft':.35},.86,-2.15,.69,-3.75),
}
# Breathiness, spectral tilt (dB), final glide, bend (semitones), final
# vowel duration scale, syllabic stress length, inter-sentence pause (ms).
DYNAMICS={
 'calm': (0.,-.3,-.9,0.,1.01,1.,250),
 'happy': (.02,1.4,1.4,1.65,1.13,1.04,190),
 'gentle': (.25,-1.4,-.7,.58,1.10,1.04,320),
 'playful': (.035,.8,3.2,-2.,1.22,1.12,365),
 'sad': (.33,-2.5,-2.6,.1,1.20,1.07,510),
 'angry': (0.,2.4,-4.3,1.,.93,1.16,150),
}

# A tapped word stays audible even when the tone itself is turned down.
EMPHASIS = .5
# How far the vowel of a tapped word may grow, in a word of one syllable and in
# a longer one. Beyond this "parking" is heard as "par, king" and 15 as 50.
LONGEST = 2.1, 1.4

def word_groups(ph):
    return [list(it) for spoken, it in
            groupby(range(len(ph.ids)), lambda i: ph.symbols[i] in PHONE_SET) if spoken]


def _delivery(ph, words, focus, tone, strength, feeds, last_chunk, explicit):
    """Apply a single lexical accent and a separate boundary gesture."""
    amount = strength / .75
    slides = feeds["glides"][0]
    scales = feeds["duration_scale"][0]

    def offset(indices, pitch, energy):
        feeds["word_mask"][0, indices] = 1
        feeds["word_offsets"][0, indices] = amount * pitch, amount * energy

    if focus is not None:
        word = words[focus]
        # Change the length of a vowel, never stretch a plosive or sibilant.
        vowels = [i for i in word if ph.symbols[i] in VOWEL_SET]
        if vowels:
            nucleus = max(vowels, key=lambda i: (ph.stress[i] == 1, ph.stress[i] == 2))
            if explicit and tone != "playful":
                # Focused syllables take more time, especially in consonant-heavy
                # words. Retain the style's question rise or falling boundary.
                stretch, lift = {
                    "calm": (1.0,.19), "gentle": (.98,.15), "happy": (.82,.18),
                    "sad": (1.15,.10), "angry": (.91,.14),
                }[tone]
                scales[nucleus] *= 1 + amount * stretch * min(1.42,.7+.18*len(word))
                offset(word, lift, .12)
                if tone == "happy":
                    slides[word] = .05 * amount, -.38 * amount, 3
            elif tone == "happy":
                scales[nucleus] = 1 - .09 * amount
                slides[word] = .05 * amount, -.38 * amount, 3
                offset(word, .10, .16)
            elif tone == "playful":
                scales[nucleus] = 1 + 1.72 * amount
                slides[word] = 0, 0, 0
                # Negative curvature in this graph arches up then down.
                # Vowel-initial words need less bend to avoid a shrill peak.
                bow = -1.38 if nucleus == word[0] else -2.50
                slides[nucleus] = -.025 * amount, bow * amount, 3
                offset(word, .015, .14)
            else:
                offset(word, .035, .09)
            if explicit:
                scales[nucleus] = min(scales[nucleus], LONGEST[len(vowels) > 1])
            if explicit and tone != "playful":
                # Let the following unstressed words recede until the next sentence.
                for previous,following in zip(words[focus:],words[focus+1:]):
                    if any(s in ('.','!','?','…') for s in ph.symbols[previous[-1]+1:following[0]]):
                        break
                    offset(following, -.045, -.07)
                    for i in following:
                        if ph.symbols[i] in VOWEL_SET:
                            scales[i] *= 1 - amount * .065

    if not last_chunk or not words:
        return
    end = words[-1]
    if tone == "playful":
        if focus != len(words) - 1:
            slides[end] = -.18 * amount, 0, 4
            offset(end, -.025, -.20)
        else:
            # A final focus keeps its arch. Soften only its release.
            offset(end, .015, -.06)
    elif tone == "sad":
        slides[end] = -.30 * amount, 0, 4


def contour(ph,tone,strength,feeds,config,focus=None,last_chunk=True,explicit=False):
    if strength<=0:
        if explicit:_delivery(ph, word_groups(ph), focus, tone, EMPHASIS, feeds, last_chunk, explicit)
        return
    breath,tilt,down,bend,last,stress,ms=DYNAMICS[tone]
    semi=log(2)/12
    vowel_stress=ph.stress
    words=word_groups(ph)
    peaks=0
    for j,idx in enumerate(words):
        stop=idx[-1]+1
        end=ph.symbols[stop] if stop<len(ph.ids) else '<eos>'
        final=end in ('.','!','?','…','<eos>') or j==len(words)-1
        q=end=='?'
        quality=feeds['voice_quality'][0]
        for i in idx:
            quality[i,0]=strength*breath
            quality[i,1]=strength*tilt/config['expressive']['tilt_scale']
        accents=[i for i in idx if vowel_stress[i]==1] or [i for i in idx if vowel_stress[i]]
        if final and end in ('.','!','?') and j+1<len(words):
            # Blend with a neutral pause, never cut a word.
            frames=round((275+(ms-275)*strength)*config['sample_rate']/config['hop']/1000)
            feeds['pauses'][0,stop]=frames
        if not accents and not final:continue
        if accents:peaks+=1
        for i in accents:
            feeds['duration_scale'][0,i]=1+strength*((last if final else stress)-1)
        if final:
            change=(max(1.45,abs(down)*.65) if q else down)
            bow=.45 if q else bend
        elif tone in ('happy','playful'):
            change=(2.8 if peaks%2 else -1.6) * (1.18 if tone=='playful' else 1.)
            bow=1.0
        elif tone=='angry':
            change=-2.8 if peaks%2 else -1.75;bow=.9
        else:
            change=-.82 if tone=='sad' else .3;bow=.18
        for i in idx:
            feeds['glides'][0,i]=(strength*change*semi,4*strength*bow*semi,1+j%2)
    _delivery(ph, words, focus, tone, max(strength, EMPHASIS) if explicit else strength, feeds, last_chunk, explicit)
