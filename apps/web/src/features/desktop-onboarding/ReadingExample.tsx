import { useI18n } from "@lumoralingo/i18n/react";
import {
  getConsentPhraseExplanation,
  useWordExplainer,
  consentSampleChapter as chapter,
  consentSamplePhrase as phrase,
  consentSampleQuestion,
  consentSampleQuestions,
  type DictionaryLookupClient,
  type WordExplanationStreamer,
} from "@lumoralingo/shared";
import { SentenceBlock } from "../../components/content/shared/SentenceBlock";
import WordInspector from "../../components/reading/WordInspector";
import { useGlobalState } from "../../context/GlobalContext";

const passage = [
  chapter.opening,
  chapter.quoteStart + phrase + chapter.quoteEnd,
  chapter.ending,
];
const highlights = new Set([phrase]);
const sourceIds = ["lesson"];
const dictionary: DictionaryLookupClient = {
  async listSources() {
    return {
      items: [
        {
          source_id: "lesson",
          display_name: "English",
          status: "ready",
          capabilities: ["entry"],
          headword_language: "en",
        },
      ],
    };
  },
  async lookupSources(word) {
    const entry = {
      source_id: "lesson",
      word,
      headword: word,
      language: "en",
      senses: [
        {
          index: 1,
          part_of_speech: "idiom",
          definitions: [
            { text: "To reveal a secret or disclose something too soon." },
          ],
          examples: [{ text: "Nobody spilled the beans about the surprise." }],
        },
      ],
    };
    return {
      word,
      found: true,
      results: [{ source_id: "lesson", word, found: true, entry }],
    };
  },
};

function playText(
  text: string,
  chunk: (part: string) => void,
  done: () => void,
) {
  let offset = 0;
  const timer = setInterval(() => {
    chunk(text.slice(offset, offset + 10));
    offset += 10;
    if (offset >= text.length) {
      clearInterval(timer);
      done();
    }
  }, 38);
  return () => clearInterval(timer);
}
const streamExplanation: WordExplanationStreamer = (
  { style, explanation_locale },
  handlers,
) =>
  playText(
    getConsentPhraseExplanation(style, explanation_locale),
    handlers.onChunk,
    handlers.onDone,
  );

const example = { question: consentSampleQuestion };

export function ReadingExample({ dictation }: { dictation: boolean }) {
  const { t } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  // Explicitly supply every read and generation port. No live lookup, logging,
  // pronunciation, microphone or persistent learning actions in a lesson.
  const lookup = useWordExplainer({
    contentLanguage: "en",
    learningLanguage: "en",
    explanationLocale: settings.explanationLocale,
    logLookups: false,
    dictionarySourceIds: sourceIds,
    dictionaryLookupClient: dictionary,
    streamExplanation,
    contextualLookupStreamClient: consentSampleQuestions,
  });
  const open = () =>
    lookup.openLookup({
      text: phrase,
      sentence: passage[1],
      sceneKind: "reading",
    });
  return (
    <>
      <article
        lang="en"
        dir="ltr"
        className="mx-auto max-w-2xl font-serif text-xl leading-loose lg:text-2xl lg:leading-loose"
      >
        <p className="mb-2 font-sans text-sm font-semibold tracking-wide text-text-secondary">
          {chapter.number}
        </p>
        <h2 className="mb-10 text-4xl font-semibold">{chapter.heading}</h2>
        {passage.map((text, index) =>
          index === 1 ? (
            <button
              type="button"
              key={text}
              className="mb-6 block text-start focus-visible:outline-action-primary-bg"
              aria-label={phrase}
              onClick={open}
            >
              <SentenceBlock
                inline
                text={text}
                studyPhraseSet={highlights}
                interactiveLookupScope="highlighted"
              />
            </button>
          ) : (
            <SentenceBlock key={text} text={text} interactiveWords={false} />
          ),
        )}
      </article>
      <p className="mx-auto mt-8 max-w-2xl text-sm text-text-secondary">
        {t("settings:aiConsent.demo.phraseHint")}{" "}
        {dictation ? t("settings:aiConsent.dictation.summary") : null}
      </p>
      <WordInspector
        example={example}
        selectedWord={lookup.selectedWord}
        inspectorData={lookup.inspectorData}
        isInspecting={lookup.isInspecting}
        currentSentenceContext={lookup.currentSentenceContext}
        onClose={lookup.closeInspector}
        contextExplanation={lookup.contextExplanation}
        isExplaining={lookup.isExplaining}
        currentStyle={lookup.explainStyle}
        onExplainStyle={lookup.changeExplainStyle}
        explanationResponseId={lookup.explanationResponseId}
        contextualLookupSessionKey={lookup.contextualLookupSession?.key}
        conversation={lookup.conversation}
        showVocabularyActions={false}
        onMarkAsKnown={() => false}
      />
    </>
  );
}
