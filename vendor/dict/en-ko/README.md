# @langle/en-ko

English–Korean dictionary for the Langle browser extension: Korean meanings of English words and phrases.

The files are JSON data that the extension downloads, checks against the SHA-256 values it ships with and reads. They contain no code.

## Sources

- [English Wiktionary, English entries](https://kaikki.org/dictionary/English/), extracted by wiktextract and published by kaikki.org: Korean translations (translation tables). By the contributors to Wiktionary, listed in each page's history. License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- [Korean Wiktionary (위키낱말사전), English entries](https://ko.wiktionary.org/), extracted by wiktextract and published by kaikki.org: Korean definitions of the terms the translation tables lack. By the contributors to the Korean Wiktionary, listed in each page's history. License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- [English Wiktionary, Korean entries](https://kaikki.org/dictionary/Korean/), extracted by wiktextract and published by kaikki.org: Korean words whose English gloss is the English word, for the terms no other source has. By the contributors to Wiktionary, listed in each page's history. License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- [Wikidata](https://www.wikidata.org/), queried through QLever (https://qlever.dev/, University of Freiburg): Korean labels and descriptions of the capital-only words that name one notable thing (Nvidia, Shinkansen). By the contributors to Wikidata. License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- [AI-written meanings and sense order](https://github.com/stkhat/langle/tree/main/data/llm/en-ko): Korean meanings of common English words the other sources lack or do not give in their main sense, and the order of common words' senses (most common first, some wrong or repeated senses left out). By Claude (Anthropic), run for Langle. License: no third-party license (written by AI).

## License

[Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/). The files were changed from the sources: entries were selected, filtered and reformatted; some meanings were written by AI, and AI put common words' senses in order and left out some wrong ones. See `LICENSE`.
