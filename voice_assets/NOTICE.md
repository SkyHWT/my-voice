# Speech resources

The My Voice renderer uses the EN_F1, EN_F2 and EN_M1 voices from [Parlando 5M](https://huggingface.co/DanielSuncost/parlando-5m/tree/6345a2e78f4df8a623f30456e2e8169a99bd51c4) by DanielSuncost. The FP16 ONNX model, configuration and phonemizer data in `assets/` are local copies from that revision. The [Parlando project](https://github.com/DanielSuncost/parlando) and model are available under the [Apache License 2.0](vendor/LICENSE).

The English frontend in `vendor/dizione/` is the runtime subset of [Dizione](https://github.com/n4ze3m/dizione/tree/8cd889e4de7be6bd1dd2e6891344a0729fa14dd4) by n4ze3m, under the [Apache License 2.0](vendor/LICENSE). The original runtime files, rule tables and model assets are unchanged. Their checksums are recorded in [SHA256SUMS](SHA256SUMS).

- CMU Pronouncing Dictionary, copyright © 1993–2015 Carnegie Mellon University. See [CMUdict license and acknowledgements](assets/phonemizer/LICENSE.cmudict).
- Wikipedia Homograph Data. See [homograph data license](assets/phonemizer/LICENSE.homograph-data).

My Voice supplies the Python renderer, expression controls, text and number checks, and request isolation. This build keeps only the Expressive path. A message keeps one voice and one English frontend across tones. EN_F1 and 75% strength are the defaults. Optional settings select another voice or change strength, speed and pitch within fixed limits. The renderer clears temporary word pronunciations after each request. It never needs to fetch a model or read a visitor's voice recording.

An optional zero-based keyword index controls the delivery of one written word. Happy gives its vowel a short, bright accent. Playful stretches the vowel, adds a rising and falling pitch contour and softens the ending. Sad uses a slower tempo and a low ending. When the index is omitted, Happy and Playful choose a likely emphasis from the normalized words. Ambiguous alignment can leave the word unaccented. The speaker, phoneme sequence and lexical stress remain unchanged.
