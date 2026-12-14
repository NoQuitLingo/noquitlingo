# Four core abstractions for multilingual learning in LumoraLingo

**Design approved · Pre-release foundation**

The first release enables English only. Examples involving other learning languages run in an isolated test configuration. The [implementation plan](2026-12-12-learning-language-implementation.md) covers delivery order, data migration, and acceptance criteria.

A learner can move from an English book to a French podcast and then to a Spanish web page on the same account. Lookups and saves follow the content without a global language switch. Adding another language should mostly involve text processing rules, dictionaries, teaching prompts, and speech resources.

## Approved decisions

- **D1 · One account, multiple languages.** A learner can work with content in several languages at once. Lookups and saves follow the language of the current material.
- **D2 · One primary language per source or track.** Resolve a language for each book, document, article, web page, podcast episode, or selected subtitle track. The first release uses that language throughout the material. It adds no per-paragraph or per-word detection and no manual override.
- **D3 · Mixed-language content.** When sampling is necessary, choose the language with the largest share if it leads outright. It need not exceed 50%. On a tie or insufficient evidence, consult a trusted parent source. Keep `und` if the language remains unknown.
- **D4 · Lexical identity.** Use the learning language, item type (word or phrase), and canonical text. For the first release, senses of the same lexical item share mastery. A dictionary link to a common lemma does not merge distinct word forms.
- **D5 · Mastery and review.** Within an account, occurrences of the same lexical item share mastery across sources. Reading Review targets in different contexts keep independent schedules.
- **D6 · Shared rules.** The main application and browser extension stay in separate repositories and consume a versioned package. Generate the rules common to Python and TypeScript from a single definition.

## A single source of truth for each rule

The main repository owns the language rules. Web, Mobile, Desktop, and the browser extension run the same lightweight package locally to resolve languages, identify lexical items, find token boundaries, and match highlights. The extension pins a package version and bundles it into its own build so these operations work offline. Change a rule in the main repository, then upgrade the dependency and rebuild the extension.

Each client reads and displays text through its own platform APIs. The extension reads the DOM, for example, while Mobile reads the passage from the reader. The shared package computes the range of `niño`. Each client maps that range back to its display. The extension uses the same processor for pointer lookups, page highlights, and subtitles.

Backend models in the main repository define the API. [Generate client types from the OpenAPI schema](../playbooks/api-client.md#generated-openapi-types). The server validates requests and persists learning state. Where both Python and the clients execute a rule, share the implementation or generate it from the same definition. Run common fixtures on every platform to check that the results agree.

## One lookup through all four abstractions

A learner whose default learning language is English opens an article written in Mexican Spanish. They select `pan` in `Compra pan.` and ask for a detailed explanation in Chinese. Later, in the main app, they mark `pan` as mastered in an English book.

| Abstraction            | Question                                                                               | Result in this example                                                                   |
| ---------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `LanguageContext`      | Which language is the learner studying, and which language should the explanation use? | The learner is studying Spanish and wants the explanation in Chinese.                    |
| `LexicalIdentity`      | Do the two occurrences share mastery?                                                  | Spanish `pan` (bread) and English `pan` (a cooking vessel) have separate records.        |
| `TextProcessor`        | What did the learner select, and how should it match?                                  | Select the entire word `pan`, exclude the period, and retain its position in the source. |
| `LanguageCapabilities` | Which features can this device offer now?                                              | Definitions remain available even if the device has no Spanish voice.                    |

## 1. LanguageContext resolves the language of a lookup

The system chooses the primary language automatically. Importing, opening, looking up, and saving content require no extra selection or confirmation. Neither the app nor the extension adds a control for changing the content language.

| Field               | Example | Purpose                                                                  |
| ------------------- | ------- | ------------------------------------------------------------------------ |
| `resolvedUiLocale`  | `zh-CN` | Sets the language of buttons, menus, and notices.                        |
| `contentLanguage`   | `es-MX` | Retains the source language tag for text processing and pronunciation.   |
| `learningLanguage`  | `es`    | Determines which language owns the lookup, learning records, and review. |
| `explanationLocale` | `zh-CN` | Selects the language for detailed explanations independently of the UI.  |

The [existing locale conventions](../playbooks/internationalization.md#keep-language-concepts-independent) also keep the speech locale `speechLocale` and the extension's translation target `targetLanguage` independent. Pass each module only the fields it needs.

### How the system determines the content language

Each entry point supplies a content identifier and the available language evidence. Reuse an existing decision for the same material so clients can avoid repeated detection. When a new decision is necessary, `LanguageContext` resolves the language and retains the evidence. Automatic detection can also record its confidence.

| Content                     | Scope of a decision             | Example                                                                                          |
| --------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------ |
| EPUB, PDF, comic, audiobook | One book or document            | A few foreign quotations do not change the language of the book.                                 |
| Podcast                     | One episode                     | Prefer the episode's own evidence. It can inherit the show's language when necessary.            |
| Plain text, RSS, web        | One article or the current page | Two articles on the same site may use different languages.                                       |
| Audio or video subtitles    | The selected track              | Selecting English subtitles over French audio gives an English lookup. The audio remains French. |

**Resolve the primary language once.** Prefer a reliable language tag on the material itself. If the tag is missing or questionable, sample the body text or audio. For a book, sample across chapters at import and save the result. Choose the sole leader by share, even if it falls below half. If no single language leads, consult a trusted parent such as the podcast show. When the result remains unknown, use the account default for the lookup and leave the material's language tag unchanged.

**Apply the decision consistently.** An occasional French example such as `chat` in an English textbook gets an English lookup. That is an expected consequence of choosing one language per book. A predominantly French book classified as English is a detection error. Standalone lookups use the account default. A recognized language that the release does not support must never silently create English learning records.

**Group variants explicitly.** A rule can let `es-MX` and `es-ES` share progress under `es` while preserving both original tags. Whether `zh-Hans` and `zh-Hant` share progress requires a separate decision. Simply truncating every tag at the first hyphen would lose this distinction.

## 2. LexicalIdentity determines which items share mastery

A lexical identity consists of `learningLanguage`, `itemType`, and `canonicalText`. The storage layer scopes mastery to the account and this identity.

| Learning language | Item type | Canonical text | Meaning                              |
| ----------------- | --------- | -------------- | ------------------------------------ |
| `es`              | `word`    | `pan`          | Spanish for bread                    |
| `en`              | `word`    | `pan`          | An English word for a cooking vessel |
| `en`              | `phrase`  | `look up`      | An English phrase                    |

- **Share mastery across sources.** The extension and the reader use one mastery record for Spanish `pan`. Lookup history retains the original text for each context. Each [Reading Review target](../playbooks/content-review-queues.md#reading-enrollment-and-queue) keeps its source, sentence position, and schedule.
- **Keep dictionary relationships separate from mastery.** Looking up `went` can lead to the dictionary entry for `go`. The two forms retain independent mastery. The financial and riverbank senses of English `bank` share mastery, while each sentence keeps its context.
- **Preserve the source text.** Use canonical text for comparisons. The two Unicode representations of `café` should match. Spanish `año` and `ano` must remain distinct. The text processor owns these normalization rules.

**Keep the same identity from lookup through sync.** Extend the [mastery and highlighting rules](../playbooks/unified-unfamiliar-highlights.md) with the learning language. In the app and extension, use the identity captured at lookup for records, requests, offline queues, deduplication, and sync confirmation. Changing pages, reclassifying a source, or editing preferences affects subsequent operations. Leave history and pending operations intact.

**Key caches by the inputs that affect the result.** Separate highlight snapshots by account and learning language. Lookup caches must also distinguish source sentences, explanation locales, translation targets, dictionaries, providers, and any other inputs that change the answer.

**Preserve progress.** Use a single current protocol, not compatibility paths for unreleased clients. Upgrade persisted server data in place, preserving active records and verifiable pending work. Use the meaning of the original record and the evidence available at the time. Preserve history, review progress, and unfinished work. If the language cannot be established, retain the original record without inferring its language from today's preferences.

## 3. TextProcessor locates sentences and words in the source

The reader, player, and extension obtain the original text and display the results. The processor handles sentence segmentation, tokenization, and normalization for the language. Related languages can share rules. Languages such as Japanese can supply a dedicated tokenizer.

**Every range needs a source revision, an origin, and a unit.** Consider `pan` in `🍞 pan.`. Both ranges below include the start and exclude the end.

| Consumer                                                            | Unit                | Correct range |
| ------------------------------------------------------------------- | ------------------- | ------------- |
| Browser selections and the client text processor                    | UTF-16 code units   | `[3, 6)`      |
| [Content notes API](../playbooks/content-notes.md#locator-contract) | Unicode code points | `[2, 5)`      |

Before submitting a note, convert offsets against the same original sentence. Reading `[3, 6)` as code points selects `an.` and still passes a bounds check. Other storage formats and APIs keep their declared units. Normalization affects the comparison key only. Always compute ranges against the original text.

**Run the same examples on every platform.** Preserve existing English normalization rules. The main app, backend, and extension must agree on whole-word boundaries, word or phrase classification, comparison keys, and source ranges. Match all of `niño` without highlighting `ni` inside it. Spaces alone cannot classify text such as `今天`. In `今日は東京に行く。`, the UTF-16 range of `東京` is `[3, 5)` relative to the sentence.

## 4. LanguageCapabilities determines which features are available

Evaluate each feature separately, from input to display. For example, to enable Spanish WordWise, verify that the model can generate Spanish, the candidate extractor and teaching prompts support it, and both server and client can validate the output. Then check the available dictionaries, device resources, and network connection.

| Condition                                                                       | App and extension behavior                                                                                |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| A Spanish dictionary is available, but the device has no Spanish voice.         | Allow lookup and saving. Disable read-aloud.                                                              |
| The only configured speech service is online and the device loses connectivity. | Explain that a connection is required and check again when connectivity returns.                          |
| WordWise supports English only.                                                 | Keep manual Spanish lookup available in the test configuration and disable automatic glosses for Spanish. |

Distinguish an unsupported language, a missing resource, and a temporary outage. Offer guidance only when the learner can act on it. Installing a resource or switching devices can change feature availability without changing an existing lexical identity.

## How to verify the design before release

1. **Concurrent languages.** Open an English book and a French page on one account. Look up `chat` in each. The English lookup should return “conversation” and the French lookup should return “cat.” Changing tabs or the UI language must leave in-flight requests intact.
2. **Cross-client sync.** Save Spanish `pan` offline in the extension, then mark English `pan` as mastered in a book. Reconnect and verify that Spanish `pan` syncs, remains eligible for highlighting, and can enter review through a Spanish reading lookup.
3. **Mixed content.** Sample an untagged book with 45% French, 35% English, and 20% Spanish. Resolve it to French without prompting during import or lookup.
4. **Adding a capability.** Integrate a Japanese tokenizer without rewriting saving or review. Install a Spanish voice and enable read-aloud independently.
5. **One rule change.** Fix the boundary rule for `niño` once. The app and extension must agree after adopting the same package version, without a separate regular expression in the extension.
