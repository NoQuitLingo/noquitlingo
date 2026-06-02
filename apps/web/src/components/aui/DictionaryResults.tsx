/**
 * DictionaryResults - AUI Component for displaying parsed dictionary data
 *
 * Displays structured LDOCE/Collins dictionary entries with:
 * - Headword, pronunciation, part of speech
 * - Senses with definitions and examples
 * - Phrasal verbs
 * - Word Origin (Etymology)
 * - Verb Table (Conjugations)
 * - Thesaurus (Related words)
 * - Collocations
 * - Extra Examples (from corpus)
 */

import { useState } from "react";
import { Languages } from "lucide-react";

interface RevealableTranslationProps {
  text?: string;
}

interface DictionaryResultsProps {
  word: string;
  source: string;
  entries?: DictionaryEntry[];
}

interface DictionaryInflection {
  form?: string;
  label?: string;
}

interface DictionaryExample {
  text?: string;
  translation?: string;
  source?: string;
  grammar_pattern?: string;
}

interface DictionaryAudio {
  api_url?: string;
  original_path?: string;
}

interface DictionarySense {
  index?: number | string;
  grammar?: string;
  part_of_speech?: string;
  domain?: string;
  definition?: string;
  definition_cn?: string;
  examples?: DictionaryExample[];
  synonyms?: string[];
  note?: string;
  note_examples?: DictionaryExample[];
}

type DictionaryPhrasalVerb =
  | string
  | {
      phrase?: string;
      definition?: string;
      definition_cn?: string;
    };

interface DictionaryVerbForm {
  tense?: string;
  auxiliary?: string;
  form?: string;
}

interface DictionaryThesaurusEntry {
  word?: string;
  definition?: string;
  examples?: string[];
}

interface DictionaryCollocation {
  pattern?: string;
  part_of_speech?: string;
  examples?: DictionaryExample[];
}

interface DictionaryEntry {
  headword?: string;
  homnum?: string | number;
  part_of_speech?: string;
  pronunciation?: string;
  pronunciation_uk?: string;
  pronunciation_us?: string;
  audio_uk?: DictionaryAudio;
  audio_us?: DictionaryAudio;
  frequency?: number;
  inflections?: DictionaryInflection[] | string;
  senses?: DictionarySense[];
  phrasal_verbs?: DictionaryPhrasalVerb[];
  etymology?: {
    century?: string;
    origin?: string;
    meaning?: string;
    note?: string;
  };
  verb_table?: {
    lemma?: string;
    simple_forms?: DictionaryVerbForm[];
    continuous_forms?: DictionaryVerbForm[];
  };
  thesaurus?: {
    topic?: string;
    entries?: DictionaryThesaurusEntry[];
    word_sets?: string[];
  };
  collocations?: DictionaryCollocation[];
  extra_examples?: DictionaryExample[];
}

const RevealableTranslation = ({ text }: RevealableTranslationProps) => {
  const [isVisible, setIsVisible] = useState(false);

  if (!text) return null;

  if (isVisible) {
    return (
      <p
        className="text-text-muted text-xs mt-1 cursor-pointer hover:text-text-secondary transition-colors"
        onClick={(e) => {
          e.stopPropagation();
          setIsVisible(false);
        }}
        title="Click to hide"
      >
        {text}
      </p>
    );
  }

  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        setIsVisible(true);
      }}
      className="flex items-center gap-1.5 text-xs text-text-muted hover:text-action-primary-bg transition-colors mt-1"
    >
      <Languages size={12} />
      <span>Translate</span>
    </button>
  );
};

const DictionaryResults = ({
  word,
  source,
  entries = [],
}: DictionaryResultsProps) => {
  const [expandedSections, setExpandedSections] = useState<
    Record<string, boolean>
  >({});

  const toggleSection = (entryIdx: number, section: string) => {
    const key = `${entryIdx}-${section}`;
    setExpandedSections((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const isSectionExpanded = (entryIdx: number, section: string) => {
    return expandedSections[`${entryIdx}-${section}`];
  };

  if (!entries || entries.length === 0) {
    return (
      <div className="p-4 bg-surface-raised border border-border rounded">
        <p className="text-text-muted">
          Loading dictionary data for{" "}
          <span className="text-text-primary font-bold">{word}</span>...
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
        <div className="flex items-center gap-3">
          <span className="text-2xl font-serif font-bold text-text-primary">
            {word}
          </span>
          <span className="px-2 py-0.5 text-xs bg-category-sentenceStudy-bg/20 text-category-sentenceStudy-fg border border-category-sentenceStudy-border/30 rounded">
            {source}
          </span>
        </div>
      </div>

      {/* Entries */}
      {entries.map((entry, idx: number) => (
        <div
          key={idx}
          className="bg-surface-card border border-border rounded-lg overflow-hidden"
        >
          {/* Entry Header */}
          <div className="px-4 py-3 bg-surface-raised border-b border-border flex items-center gap-3 flex-wrap">
            <span className="font-bold text-text-primary">
              {entry.headword}
            </span>
            {entry.homnum && (
              <span className="text-xs text-text-muted">#{entry.homnum}</span>
            )}
            {entry.frequency && (
              <span className="px-2 py-0.5 text-xs bg-status-warning-fg/20 text-status-warning-fg rounded">
                Frequency {entry.frequency}/5
              </span>
            )}
            {entry.part_of_speech && (
              <span className="px-2 py-0.5 text-xs bg-category-review-bg/20 text-category-review-bg rounded">
                {entry.part_of_speech}
              </span>
            )}
            {/* LDOCE Style Pronunciation */}
            {entry.pronunciation && (
              <span className="text-text-secondary text-sm font-mono">
                /{entry.pronunciation}/
              </span>
            )}
            {/* Collins Style Pronunciation */}
            {(entry.pronunciation_uk || entry.pronunciation_us) && (
              <div className="flex gap-2 text-sm font-mono text-text-secondary">
                {entry.pronunciation_uk && (
                  <span>UK: /{entry.pronunciation_uk}/</span>
                )}
                {entry.pronunciation_us && (
                  <span>US: /{entry.pronunciation_us}/</span>
                )}
              </div>
            )}
            {entry.audio_uk?.api_url && (
              <a
                href={entry.audio_uk.api_url}
                className="text-xs text-action-primary-bg hover:underline"
              >
                UK audio
              </a>
            )}
            {entry.audio_us?.api_url && (
              <a
                href={entry.audio_us.api_url}
                className="text-xs text-action-primary-bg hover:underline"
              >
                US audio
              </a>
            )}
            {/* Inflections (e.g. plural form) */}
            {entry.inflections && (
              <span className="text-sm text-text-muted italic font-serif">
                {Array.isArray(entry.inflections)
                  ? entry.inflections.map(
                      (inf: DictionaryInflection, i: number) => (
                        <span key={i} className="mr-2">
                          {inf.form}
                          {inf.label && (
                            <span className="ml-1 text-xs not-italic text-text-secondary">
                              ({inf.label})
                            </span>
                          )}
                          {i < (entry.inflections?.length || 0) - 1 ? "," : ""}
                        </span>
                      ),
                    )
                  : entry.inflections}
              </span>
            )}
          </div>

          {/* Senses */}
          <div className="p-4 space-y-4">
            {entry.senses?.map((sense: DictionarySense, sIdx: number) => (
              <div key={sIdx} className="space-y-2">
                {/* Sense Header */}
                <div className="flex items-start gap-2">
                  <span className="flex-shrink-0 w-6 h-6 rounded-full bg-action-primary-bg/20 text-action-primary-bg text-xs flex items-center justify-center font-bold">
                    {sense.index}
                  </span>
                  <div className="flex-1">
                    {(sense.part_of_speech || sense.grammar) && (
                      <span className="text-xs text-text-secondary mr-2">
                        {sense.part_of_speech || sense.grammar}
                      </span>
                    )}
                    {sense.domain && (
                      <span className="text-xs text-text-muted mr-2">
                        {sense.domain}
                      </span>
                    )}
                    <span className="text-text-primary">
                      {sense.definition}
                    </span>
                    <RevealableTranslation text={sense.definition_cn} />
                    {(sense.synonyms?.length || 0) > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(sense.synonyms || []).map((synonym) => (
                          <span
                            key={synonym}
                            className="px-1.5 py-0.5 text-xs rounded bg-surface-raised text-text-secondary"
                          >
                            {synonym}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Examples */}
                {(sense.examples?.length || 0) > 0 && (
                  <div className="ml-8 space-y-2">
                    {(sense.examples || []).map(
                      (ex: DictionaryExample, exIdx: number) => (
                        <div
                          key={exIdx}
                          className="pl-3 border-l-2 border-border"
                        >
                          {ex.grammar_pattern && (
                            <p className="text-text-muted text-xs font-mono mb-1">
                              {ex.grammar_pattern}
                            </p>
                          )}
                          <p className="text-text-primary italic text-sm">
                            {ex.text}
                          </p>
                          <RevealableTranslation text={ex.translation} />
                        </div>
                      ),
                    )}
                  </div>
                )}
                {sense.note && (
                  <div className="ml-8 p-3 rounded bg-surface-raised text-sm">
                    <span className="text-xs uppercase tracking-wider text-text-muted">
                      Note
                    </span>
                    <p className="text-text-secondary mt-1">{sense.note}</p>
                    {(sense.note_examples?.length || 0) > 0 && (
                      <div className="mt-2 space-y-2">
                        {(sense.note_examples || []).map((ex, exIdx) => (
                          <div key={exIdx} className="pl-3 border-l-2 border-border">
                            {ex.grammar_pattern && (
                              <p className="text-text-muted text-xs font-mono mb-1">
                                {ex.grammar_pattern}
                              </p>
                            )}
                            <p className="text-text-primary italic text-sm">
                              {ex.text}
                            </p>
                            <RevealableTranslation text={ex.translation} />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}

            {/* Phrasal Verbs */}
            {(entry.phrasal_verbs?.length || 0) > 0 && (
              <div className="mt-4 pt-4 border-t border-border">
                <span className="text-xs uppercase text-text-muted tracking-wider">
                  Phrasal Verbs
                </span>
                <div className="mt-2 space-y-2">
                  {(entry.phrasal_verbs || []).map(
                    (pv: DictionaryPhrasalVerb, pvIdx: number) => {
                      const phrase = typeof pv === "string" ? pv : pv.phrase;
                      const definition = typeof pv === "string" ? undefined : pv.definition;
                      const definitionCn =
                        typeof pv === "string" ? undefined : pv.definition_cn;

                      if (!phrase && !definition && !definitionCn) {
                        return null;
                      }

                      return (
                        <div key={pvIdx} className="p-2 bg-surface-raised rounded">
                          {phrase && (
                            <span className="font-bold text-action-primary-bg">
                              {phrase}
                            </span>
                          )}
                          {definition && (
                            <span className="ml-2 text-text-primary">
                              {definition}
                            </span>
                          )}
                          <RevealableTranslation text={definitionCn} />
                        </div>
                      );
                    },
                  )}
                </div>
              </div>
            )}

            {/* ========== EXTENDED DATA SECTIONS ========== */}

            {/* Etymology (Word Origin) */}
            {entry.etymology && (
              <div className="mt-4 pt-4 border-t border-border">
                <button
                  onClick={() => toggleSection(idx, "etymology")}
                  className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                >
                  <span>{isSectionExpanded(idx, "etymology") ? "▼" : "▶"}</span>
                  <span>📜 Word Origin</span>
                </button>
                {isSectionExpanded(idx, "etymology") && (
                  <div className="mt-2 p-3 bg-surface-raised rounded text-sm">
                    <div className="flex flex-wrap gap-3">
                      {entry.etymology.century && (
                        <span className="px-2 py-1 bg-status-warning-fg/20 text-status-warning-fg rounded text-xs">
                          {entry.etymology.century}
                        </span>
                      )}
                      {entry.etymology.origin && (
                        <span className="text-text-primary">
                          from{" "}
                          <span className="font-italic text-status-info-fg">
                            {entry.etymology.origin}
                          </span>
                        </span>
                      )}
                      {entry.etymology.meaning && (
                        <span className="text-text-secondary">
                          {entry.etymology.meaning}
                        </span>
                      )}
                    </div>
                    {entry.etymology.note && (
                      <p className="mt-2 text-text-muted text-xs">
                        {entry.etymology.note}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Verb Table */}
            {entry.verb_table && (
              <div className="mt-4 pt-4 border-t border-border">
                <button
                  onClick={() => toggleSection(idx, "verb_table")}
                  className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                >
                  <span>
                    {isSectionExpanded(idx, "verb_table") ? "▼" : "▶"}
                  </span>
                  <span>📝 Verb Table</span>
                </button>
                {isSectionExpanded(idx, "verb_table") && (
                  <div className="mt-2 p-3 bg-surface-raised rounded">
                    <div className="mb-3 pb-2 border-b border-border/50">
                      <span className="text-xs text-text-muted mr-2">
                        Base Form (Prototype):
                      </span>
                      <span className="text-sm font-bold text-action-primary-bg font-serif">
                        {entry.verb_table.lemma}
                      </span>
                    </div>
                    <div className="text-xs font-mono">
                      {(entry.verb_table.simple_forms?.length || 0) > 0 && (
                        <div className="mb-3">
                          <span className="text-text-secondary block mb-1">
                            Simple Forms
                          </span>
                          <div className="grid grid-cols-2 gap-1">
                            {(entry.verb_table.simple_forms || [])
                              .slice(0, 6)
                              .map((f: DictionaryVerbForm, fIdx: number) => (
                                <div key={fIdx} className="flex gap-2">
                                  <span className="text-text-muted w-20 truncate">
                                    {f.tense}
                                  </span>
                                  <span className="text-action-primary-bg">
                                    {f.auxiliary && (
                                      <span className="text-text-secondary">
                                        {f.auxiliary}{" "}
                                      </span>
                                    )}
                                    {f.form}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}
                      {(entry.verb_table.continuous_forms?.length || 0) > 0 && (
                        <div>
                          <span className="text-text-secondary block mb-1">
                            Continuous Forms
                          </span>
                          <div className="grid grid-cols-2 gap-1">
                            {(entry.verb_table.continuous_forms || [])
                              .slice(0, 4)
                              .map((f: DictionaryVerbForm, fIdx: number) => (
                                <div key={fIdx} className="flex gap-2">
                                  <span className="text-text-muted w-20 truncate">
                                    {f.tense}
                                  </span>
                                  <span className="text-action-primary-bg">
                                    {f.auxiliary && (
                                      <span className="text-text-secondary">
                                        {f.auxiliary}{" "}
                                      </span>
                                    )}
                                    {f.form}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Thesaurus */}
            {entry.thesaurus &&
              ((entry.thesaurus.entries?.length || 0) > 0 ||
                (entry.thesaurus.word_sets?.length || 0) > 0) && (
                <div className="mt-4 pt-4 border-t border-border">
                  <button
                    onClick={() => toggleSection(idx, "thesaurus")}
                    className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                  >
                    <span>
                      {isSectionExpanded(idx, "thesaurus") ? "▼" : "▶"}
                    </span>
                    <span>📚 Thesaurus</span>
                    {entry.thesaurus.topic && (
                      <span className="text-text-secondary normal-case">
                        ({entry.thesaurus.topic})
                      </span>
                    )}
                  </button>
                  {isSectionExpanded(idx, "thesaurus") && (
                    <div className="mt-2 p-3 bg-surface-raised rounded space-y-3">
                      {(entry.thesaurus.entries?.length || 0) > 0 && (
                        <div className="space-y-2">
                          {(entry.thesaurus.entries || [])
                            .slice(0, 8)
                            .map(
                              (te: DictionaryThesaurusEntry, teIdx: number) => (
                                <div
                                  key={teIdx}
                                  className="border-l-2 border-border pl-3"
                                >
                                  <button
                                    onClick={() =>
                                      toggleSection(idx, `thes_${teIdx}`)
                                    }
                                    className="flex items-start gap-2 w-full text-left hover:bg-surface-raisedHover p-1 -ml-1 rounded transition-colors"
                                  >
                                    <span className="text-text-muted text-xs mt-0.5">
                                      {isSectionExpanded(idx, `thes_${teIdx}`)
                                        ? "▼"
                                        : "▶"}
                                    </span>
                                    <span className="text-status-info-fg font-medium">
                                      {te.word}
                                    </span>
                                    {te.definition && (
                                      <span className="text-text-secondary text-sm">
                                        - {te.definition}
                                      </span>
                                    )}
                                  </button>
                                  {isSectionExpanded(idx, `thes_${teIdx}`) &&
                                    (te.examples?.length || 0) > 0 && (
                                      <div className="ml-6 mt-1 space-y-1">
                                        {(te.examples || []).map(
                                          (ex: string, exIdx: number) => (
                                            <p
                                              key={exIdx}
                                              className="text-text-secondary text-sm italic"
                                            >
                                              • {ex}
                                            </p>
                                          ),
                                        )}
                                      </div>
                                    )}
                                </div>
                              ),
                            )}
                        </div>
                      )}
                      {(entry.thesaurus.word_sets?.length || 0) > 0 && (
                        <div>
                          <span className="text-text-muted text-xs block mb-2">
                            Word Sets:
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {(entry.thesaurus.word_sets || [])
                              .slice(0, 20)
                              .map((ws: string, wsIdx: number) => (
                                <span
                                  key={wsIdx}
                                  className="px-2 py-0.5 text-xs bg-surface-card text-text-secondary rounded hover:text-text-primary transition-colors"
                                >
                                  {ws}
                                </span>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

            {/* Collocations */}
            {(entry.collocations?.length || 0) > 0 && (
              <div className="mt-4 pt-4 border-t border-border">
                <button
                  onClick={() => toggleSection(idx, "collocations")}
                  className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                >
                  <span>
                    {isSectionExpanded(idx, "collocations") ? "▼" : "▶"}
                  </span>
                  <span>🔗 Collocations</span>
                  <span className="text-text-secondary">
                    ({entry.collocations?.length || 0})
                  </span>
                </button>
                {isSectionExpanded(idx, "collocations") && (
                  <div className="mt-2 p-3 bg-surface-raised rounded space-y-2">
                    {(entry.collocations || []).map(
                      (col: DictionaryCollocation, colIdx: number) => (
                        <div
                          key={colIdx}
                          className="border-l-2 border-action-primary-bg/30 pl-3"
                        >
                          <button
                            onClick={() => toggleSection(idx, `col_${colIdx}`)}
                            className="flex items-center gap-2 w-full text-left hover:bg-surface-raisedHover p-1 -ml-1 rounded transition-colors"
                          >
                            <span className="text-text-muted text-xs">
                              {isSectionExpanded(idx, `col_${colIdx}`)
                                ? "▼"
                                : "▶"}
                            </span>
                            <span className="px-2 py-0.5 bg-action-primary-bg/20 text-action-primary-bg rounded text-sm">
                              {col.pattern}
                            </span>
                            {col.part_of_speech && (
                              <span className="text-text-muted text-xs">
                                {col.part_of_speech}
                              </span>
                            )}
                            {(col.examples?.length || 0) > 0 && (
                              <span className="text-text-secondary text-xs">
                                ({col.examples?.length || 0} examples)
                              </span>
                            )}
                          </button>
                          {isSectionExpanded(idx, `col_${colIdx}`) &&
                            (col.examples?.length || 0) > 0 && (
                              <div className="ml-6 mt-2 space-y-2">
                                {(col.examples || []).map(
                                  (ex: DictionaryExample, exIdx: number) => (
                                    <div
                                      key={exIdx}
                                      className="pl-3 border-l-2 border-border"
                                    >
                                      <p className="text-text-primary text-sm italic">
                                        {ex.text}
                                      </p>
                                      <RevealableTranslation
                                        text={ex.translation}
                                      />
                                    </div>
                                  ),
                                )}
                              </div>
                            )}
                        </div>
                      ),
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Extra Examples */}
            {(entry.extra_examples?.length || 0) > 0 && (
              <div className="mt-4 pt-4 border-t border-border">
                <button
                  onClick={() => toggleSection(idx, "extra_examples")}
                  className="flex items-center gap-2 text-xs uppercase text-text-muted tracking-wider hover:text-text-primary transition-colors"
                >
                  <span>
                    {isSectionExpanded(idx, "extra_examples") ? "▼" : "▶"}
                  </span>
                  <span>💬 Extra Examples</span>
                  <span className="text-text-secondary">
                    ({entry.extra_examples?.length || 0})
                  </span>
                </button>
                {isSectionExpanded(idx, "extra_examples") && (
                  <div className="mt-2 p-3 bg-surface-raised rounded space-y-2">
                    {(entry.extra_examples || [])
                      .slice(0, 8)
                      .map((ex: DictionaryExample, exIdx: number) => (
                        <div key={exIdx} className="flex items-start gap-2">
                          <span
                            className={`text-xs px-1 rounded ${
                              ex.source === "CORPUS"
                                ? "bg-status-info-fg/20 text-status-info-fg"
                                : "bg-status-warning-fg/20 text-status-warning-fg"
                            }`}
                          >
                            {ex.source === "CORPUS" ? "C" : "D"}
                          </span>
                          <span className="text-text-primary text-sm italic">
                            {ex.text}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

export default DictionaryResults;
