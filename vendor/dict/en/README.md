# @langle/en

English word data for the Langle browser extension: English base forms, frequency ranks, IPA, parts of speech, vocabulary, phrase patterns, names, contractions and a part-of-speech tagger.

The files are JSON data that the extension downloads, checks against the SHA-256 values it ships with and reads. They contain no code.

## Sources

- [EJDict-hand](https://github.com/kujirahand/EJDict): vocabulary, phrase list. By kujirahand. License: public domain.
- [English Wiktionary, English entries](https://kaikki.org/dictionary/English/), extracted by wiktextract and published by kaikki.org: vocabulary beyond EJDict's and its capital-only words, inflections, US IPA, parts of speech, phrase patterns, names, contractions and what they are short for, frequency ranks of words the list lacks. By the contributors to Wiktionary, listed in each page's history. License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- [Wiktionary:Frequency lists/TV/2006](https://en.wiktionary.org/wiki/Wiktionary:Frequency_lists/TV/2006): frequency ranks (what people say). By the contributors to Wiktionary, listed in each page's history. License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- [Leipzig Corpora Collection, English news 2024 (eng_news_2024_1M), word frequencies](https://wortschatz.uni-leipzig.de/en/download/English): frequency ranks (what people write). By the Leipzig Corpora Collection, Leipzig University (D. Goldhahn, T. Eckart and U. Quasthoff, 2012: Building Large Monolingual Dictionaries at the Leipzig Corpora Collection: From 100 to 200 Languages, LREC 2012). License: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Wikidata](https://www.wikidata.org/), queried through QLever (https://qlever.dev/, University of Freiburg): capital-only words that name one notable thing (Nvidia, AirPods, Shinkansen). By the contributors to Wikidata. License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- [Universal Dependencies English Web Treebank (UD_English-EWT)](https://github.com/UniversalDependencies/UD_English-EWT): the part-of-speech tagger's model (trained on it), how a form's frequency is shared among its base forms. By The Board of Trustees of The Leland Stanford Junior University and the treebank's contributors (Silveira, Dozat, Manning, Schuster, Chi, Bauer, Connor, de Marneffe, Schneider, Bowman, Zhu, Galbraith), over the texts of the LDC English Web Treebank (LDC2012T13). License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

## License

[Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/). The files were changed from the sources: entries were selected, filtered and reformatted. See `LICENSE`.
