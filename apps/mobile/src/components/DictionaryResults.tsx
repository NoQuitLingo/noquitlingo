import React, { memo, useState } from "react";
import { View, Text, TouchableOpacity, ScrollView } from "react-native";
import { Image } from "expo-image";
import { Volume2, ChevronDown, ChevronRight } from "lucide-react-native";
import type {
  DictionaryDisplayAsset,
  DictionaryDisplayPhrase,
  DictionaryDisplayRelatedTerm,
} from "@lumoralingo/shared";
import { nativeWindFallbacks } from "../styles/nativeWindFallbacks";
import { colorTokens } from "../styles/tokens";

type DictionaryPhrasalVerb =
  | string
  | {
      phrase?: string;
      definition?: string;
      definition_cn?: string;
      definitions?: Array<{ text?: string; translation?: string }>;
      translations?: string[];
      examples?: Array<{ text?: string; translation?: string }>;
      labels?: string[];
    };

const labelText = (value?: string) => (value || "").replace(/_/g, " ");

const uniqueLabels = (values: Array<string | undefined>) =>
  Array.from(new Set(values.filter(Boolean) as string[]));

const getPhraseDefinition = (phrase: DictionaryPhrasalVerb) => {
  if (typeof phrase === "string") return undefined;
  return phrase.definition || phrase.definitions?.find((item) => item.text)?.text;
};

const getPhraseTranslation = (phrase: DictionaryPhrasalVerb) => {
  if (typeof phrase === "string") return undefined;
  return (
    phrase.definition_cn ||
    phrase.translations?.find(Boolean) ||
    phrase.definitions?.find((item) => item.translation)?.translation
  );
};

const getCollocationPattern = (collocation: any) =>
  collocation?.pattern || collocation?.phrase;

const isImageAsset = (asset: DictionaryDisplayAsset) =>
  asset.type === "image" || asset.media_type?.startsWith("image/");

const AUDIO_RESOURCE_EXTENSIONS = /\.(aac|flac|m4a|mp3|oga|ogg|opus|wav)(?:$|[?#])/i;

const isAudioAsset = (asset: DictionaryDisplayAsset) => {
  const type = asset.type?.toLowerCase();
  const mediaType = asset.media_type?.toLowerCase();
  const role = asset.role?.toLowerCase();
  return (
    type === "audio" ||
    mediaType?.startsWith("audio/") === true ||
    role === "audio" ||
    AUDIO_RESOURCE_EXTENSIONS.test(asset.api_url || "") ||
    AUDIO_RESOURCE_EXTENSIONS.test(asset.original_path || "")
  );
};

const audioKey = (audio: any) =>
  `${audio?.api_url || ""}|${audio?.original_path || ""}`;

const getEntryAudio = (entry: any) => {
  const explicitAudio: any[] = [];
  if (entry.audio_uk?.api_url || entry.audio_uk?.original_path) {
    explicitAudio.push({ ...entry.audio_uk, label: entry.audio_uk.label || "UK audio" });
  }
  if (entry.audio_us?.api_url || entry.audio_us?.original_path) {
    explicitAudio.push({ ...entry.audio_us, label: entry.audio_us.label || "US audio" });
  }
  explicitAudio.push(...(entry.audio || []));

  const seen = new Set<string>();
  return explicitAudio.filter((audio) => {
    const key = audioKey(audio);
    if ((!audio.api_url && !audio.original_path) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const assetImageStyle = { width: "100%", height: 120 } as const;

const FieldChips = memo(function FieldChips({
  values,
}: {
  values: Array<string | undefined>;
}) {
  const labels = uniqueLabels(values);
  if (labels.length === 0) return null;
  return (
    <View className="flex-row flex-wrap gap-1.5 mt-2">
      {labels.map((label) => (
        <View key={label} className="px-1.5 py-0.5 bg-surface-raised rounded">
          <Text className="text-text-secondary text-xs">{labelText(label)}</Text>
        </View>
      ))}
    </View>
  );
});

const RelatedTerms = memo(function RelatedTerms({
  terms,
}: {
  terms?: DictionaryDisplayRelatedTerm[];
}) {
  if (!terms || terms.length === 0) return null;
  return (
    <View className="flex-row flex-wrap gap-1.5 mt-2">
      {terms.slice(0, 18).map((term, idx) => (
        <View
          key={`${term.relation || "related"}-${term.term}-${idx}`}
          className="px-1.5 py-0.5 bg-surface-raised rounded border border-border-subtle"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-secondary text-xs">
            {term.relation ? `${labelText(term.relation)}: ` : ""}
            {term.term}
          </Text>
        </View>
      ))}
    </View>
  );
});

const PhraseList = memo(function PhraseList({
  title,
  phrases,
}: {
  title: string;
  phrases?: DictionaryDisplayPhrase[];
}) {
  if (!phrases || phrases.length === 0) return null;
  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        {title}
      </Text>
      <View className="space-y-2">
        {phrases.slice(0, 12).map((phrase, idx) => (
          <View
            key={`${phrase.phrase || title}-${idx}`}
            className="p-2 bg-surface-raised rounded"
          >
            {phrase.phrase ? (
              <Text className="font-bold text-action-primary-bg">
                {phrase.phrase}
              </Text>
            ) : null}
            {getPhraseDefinition(phrase) ? (
              <Text className="text-text-primary mt-1">
                {getPhraseDefinition(phrase)}
              </Text>
            ) : null}
            <RevealableTranslation text={getPhraseTranslation(phrase)} />
            <FieldChips values={phrase.labels || []} />
            {(phrase.examples?.length || 0) > 0 ? (
              <View
                className="mt-2 pl-3 border-l-2 border-border"
                style={nativeWindFallbacks.borderLeftDefault}
              >
                {(phrase.examples || []).slice(0, 3).map((example, exIdx) => (
                  <Text
                    key={exIdx}
                    className="text-text-secondary text-sm italic mt-1"
                  >
                    {example.text}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
});

const LinksSection = memo(function LinksSection({ links }: { links?: any[] }) {
  if (!links || links.length === 0) return null;
  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        Cross References
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {links.slice(0, 20).map((link, idx) => {
          const text = link.label || link.source_text || link.target || link.href;
          if (!text) return null;
          return (
            <View
              key={`${text}-${idx}`}
              className="px-2 py-1 bg-surface-raised rounded border border-border-subtle"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-secondary text-xs">
                {link.relation ? `${labelText(link.relation)}: ` : ""}
                {text}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
});

const MediaSection = memo(function MediaSection({
  assets,
}: {
  assets?: DictionaryDisplayAsset[];
}) {
  const mediaAssets = (assets || []).filter((asset) => !isAudioAsset(asset));
  if (mediaAssets.length === 0) return null;
  return (
    <View
      className="p-3 bg-surface-raised rounded border border-border-subtle"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        Media
      </Text>
      <View className="space-y-2">
        {mediaAssets.slice(0, 8).map((asset, idx) => {
          const label =
            asset.caption ||
            asset.role ||
            asset.original_path ||
            asset.api_url ||
            "Resource";
          return (
            <View
              key={`${label}-${idx}`}
              className="p-2 bg-surface-raised rounded border border-border-subtle"
              style={nativeWindFallbacks.borderDefault}
            >
              {isImageAsset(asset) && asset.api_url ? (
                <Image
                  source={{ uri: asset.api_url }}
                  contentFit="contain"
                  style={assetImageStyle}
                />
              ) : null}
              <Text className="text-action-primary-bg text-xs mt-1">
                {label}
              </Text>
              <FieldChips
                values={[asset.type, asset.media_type, ...(asset.labels || [])]}
              />
            </View>
          );
        })}
      </View>
    </View>
  );
});

function RevealableTranslation({
  text,
}: {
  text?: string;
}) {
  const [isVisible, setIsVisible] = useState(false);

  if (!text) return null;

  if (isVisible) {
    return (
      <Text
        className="text-text-muted text-xs mt-1"
        onPress={() => setIsVisible(false)}
      >
        {text}
      </Text>
    );
  }

  return (
    <TouchableOpacity
      className="flex-row items-center gap-1.5 mt-1"
      onPress={() => setIsVisible(true)}
    >
      <Text className="text-text-muted text-xs">Translate</Text>
    </TouchableOpacity>
  );
}

const EntryHeader = memo(function EntryHeader({
  entry,
  source,
}: {
  entry: any;
  source: string;
}) {
  const audioItems = getEntryAudio(entry);

  return (
  <View
    className="px-4 py-3 bg-surface-raised border-b border-border flex-row items-center gap-3 flex-wrap"
    style={nativeWindFallbacks.borderBottomDefault}
  >
    <Text className="font-bold text-text-primary">{entry.headword}</Text>
    {entry.homnum && (
      <Text className="text-xs text-text-muted">#{entry.homnum}</Text>
    )}
    {entry.frequency && (
      <Text className="text-status-warning-fg text-xs">
        Frequency {entry.frequency}/5
      </Text>
    )}
    {entry.part_of_speech && (
      <View className="px-2 py-0.5 bg-action-info-bg/15 rounded">
        <Text className="text-action-info-bg text-xs">{entry.part_of_speech}</Text>
      </View>
    )}
    {entry.pronunciation && (
      <Text className="text-text-secondary text-sm font-mono">
        /{entry.pronunciation}/
      </Text>
    )}
    {(entry.pronunciation_uk || entry.pronunciation_us) && (
      <View className="flex-row gap-2 text-sm">
        {entry.pronunciation_uk && (
          <Text className="text-text-secondary font-mono">
            UK: /{entry.pronunciation_uk}/
          </Text>
        )}
        {entry.pronunciation_us && (
          <Text className="text-text-secondary font-mono">
            US: /{entry.pronunciation_us}/
          </Text>
        )}
      </View>
    )}
    {audioItems.map((audio: any, audioIdx: number) => (
      <View
        key={`${audioKey(audio)}-${audioIdx}`}
        className="flex-row items-center gap-1 px-2 py-0.5 bg-action-primary-bg/10 rounded border border-action-primary-bg/20"
        style={nativeWindFallbacks.borderDefault}
      >
        <Volume2 size={12} color={colorTokens.action.primaryBg} />
        <Text className="text-action-primary-bg text-xs">
          {audio.label || `Audio ${audioIdx + 1}`}
        </Text>
      </View>
    ))}
    <FieldChips values={[...(entry.labels || []), ...(entry.tags || [])]} />
  </View>
  );
});

const SenseItem = memo(function SenseItem({
  sense,
  index,
}: {
  sense: any;
  index: number;
}) {
  const senseLabel = sense.part_of_speech || sense.grammar;

  return (
  <View className="space-y-2">
    <View className="flex-row items-start gap-2">
      <View className="w-6 h-6 rounded-full bg-action-primary-bg/20 items-center justify-center">
        <Text className="text-action-primary-bg text-xs font-bold">{index}</Text>
      </View>
      <View className="flex-1">
        {senseLabel && (
          <Text className="text-text-secondary text-xs mr-2">
            {senseLabel}
          </Text>
        )}
        {sense.domain && (
          <Text className="text-text-muted text-xs mr-2">{sense.domain}</Text>
        )}
        <Text className="text-text-primary">{sense.definition}</Text>
        <RevealableTranslation text={sense.definition_cn} />
        <FieldChips values={[...(sense.labels || []), ...(sense.tags || [])]} />
        {sense.definitions && sense.definitions.length > 1 && (
          <View className="mt-2 space-y-1">
            {sense.definitions
              .filter((definition: any) => definition.text !== sense.definition)
              .slice(0, 4)
              .map((definition: any, definitionIdx: number) => (
                <Text
                  key={`${definition.text}-${definitionIdx}`}
                  className="text-text-secondary text-sm"
                >
                  {definition.text}
                </Text>
              ))}
          </View>
        )}
        {sense.synonyms && sense.synonyms.length > 0 && (
          <View className="flex-row flex-wrap gap-1.5 mt-2">
            {sense.synonyms.map((synonym: string) => (
              <View key={synonym} className="px-1.5 py-0.5 bg-surface-raised rounded">
                <Text className="text-text-secondary text-xs">{synonym}</Text>
              </View>
            ))}
          </View>
        )}
        <RelatedTerms
          terms={(sense.related_terms || []).filter(
            (term: DictionaryDisplayRelatedTerm) => term.relation !== "synonym",
          )}
        />
      </View>
    </View>
    {sense.examples && sense.examples.length > 0 && (
      <View className="ml-8 space-y-2">
        {sense.examples.map((ex: any, exIdx: number) => (
          <View
            key={exIdx}
            className="pl-3 border-l-2 border-border"
            style={nativeWindFallbacks.borderLeftDefault}
          >
            {ex.grammar_pattern && (
              <Text className="text-text-muted text-xs font-mono mb-1">
                {ex.grammar_pattern}
              </Text>
            )}
            <Text className="text-text-primary italic text-sm">{ex.text}</Text>
            <RevealableTranslation text={ex.translation} />
          </View>
        ))}
      </View>
    )}
    {sense.note && (
      <View className="ml-8 p-3 bg-surface-raised rounded">
        <Text className="text-text-muted text-xs uppercase tracking-wider">Note</Text>
        <Text className="text-text-secondary text-sm mt-1">{sense.note}</Text>
        {sense.note_examples && sense.note_examples.length > 0 && (
          <View className="mt-2 space-y-2">
            {sense.note_examples.map((ex: any, exIdx: number) => (
              <View
                key={exIdx}
                className="pl-3 border-l-2 border-border"
                style={nativeWindFallbacks.borderLeftDefault}
              >
                {ex.grammar_pattern && (
                  <Text className="text-text-muted text-xs font-mono mb-1">
                    {ex.grammar_pattern}
                  </Text>
                )}
                <Text className="text-text-primary italic text-sm">{ex.text}</Text>
                <RevealableTranslation text={ex.translation} />
              </View>
            ))}
          </View>
        )}
      </View>
    )}
    {sense.collocations && sense.collocations.length > 0 && (
      <View className="ml-8 p-3 bg-surface-raised rounded">
        <Text className="text-text-muted text-xs uppercase tracking-wider mb-2">
          Sense Collocations
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {sense.collocations.slice(0, 8).map((phrase: any, phraseIdx: number) => (
            <View
              key={`${phrase.phrase}-${phraseIdx}`}
              className="px-2 py-1 bg-action-primary-bg/20 rounded"
            >
              <Text className="text-action-primary-bg text-xs">
                {phrase.phrase}
              </Text>
            </View>
          ))}
        </View>
      </View>
    )}
  </View>
  );
});

const PhrasalVerbs = memo(function PhrasalVerbs({
  phrasalVerbs,
}: {
  phrasalVerbs: DictionaryPhrasalVerb[];
}) {
  return (
  <View
    className="mt-4 pt-4 border-t border-border"
    style={nativeWindFallbacks.borderTopDefault}
  >
    <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
      Phrasal Verbs
    </Text>
    <View className="space-y-2">
      {phrasalVerbs.map((pv, pvIdx) => {
        const phrase = typeof pv === "string" ? pv : pv.phrase;
        const definition = getPhraseDefinition(pv);
        const definitionCn = getPhraseTranslation(pv);

        if (!phrase && !definition && !definitionCn) {
          return null;
        }

        return (
          <View key={pvIdx} className="p-2 bg-surface-raised rounded">
            {phrase && (
              <Text className="font-bold text-action-primary-bg">{phrase}</Text>
            )}
            {definition && <Text className="text-text-primary ml-2">{definition}</Text>}
            <RevealableTranslation text={definitionCn} />
          </View>
        );
      })}
    </View>
  </View>
  );
});

const Collocations = memo(function Collocations({
  collocations,
}: {
  collocations: any[];
}) {
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
        Collocations ({collocations.length})
      </Text>
      <View className="space-y-2">
        {collocations.slice(0, 10).map((col, colIdx) => (
          <View
            key={colIdx}
            className="border-l-2 border-action-primary-bg/30 pl-3"
            style={nativeWindFallbacks.primaryLeftBorder30}
          >
            <TouchableOpacity
              className="flex-row items-center gap-2 w-full"
              onPress={() =>
                setExpandedIdx(expandedIdx === colIdx ? null : colIdx)
              }
            >
              <Text className="text-xs">
                {expandedIdx === colIdx ? "▼" : "▶"}
              </Text>
              <View className="flex-1 px-2 py-0.5 bg-action-primary-bg/20 rounded">
                <Text className="text-action-primary-bg text-sm">
                  {getCollocationPattern(col)}
                </Text>
              </View>
              {col.part_of_speech && (
                <Text className="text-text-muted text-xs">
                  {col.part_of_speech}
                </Text>
              )}
            </TouchableOpacity>
            {expandedIdx === colIdx &&
              col.examples &&
              col.examples.length > 0 && (
                <View className="ml-4 mt-2 space-y-2">
                  {col.examples.map((ex: any, exIdx: number) => (
                    <View
                      key={exIdx}
                      className="pl-3 border-l-2 border-border"
                      style={nativeWindFallbacks.borderLeftDefault}
                    >
                      <Text className="text-text-primary text-sm italic">
                        {ex.text}
                      </Text>
                      <RevealableTranslation text={ex.translation} />
                    </View>
                  ))}
                </View>
              )}
          </View>
        ))}
      </View>
    </View>
  );
});

const VerbTable = ({ verbTable }: { verbTable: any }) => {
  const [expanded, setExpanded] = useState(false);

  if (!verbTable) return null;

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <TouchableOpacity
        className="flex-row items-center gap-2"
        onPress={() => setExpanded(!expanded)}
      >
        <Text className="text-xs">{expanded ? "▼" : "▶"}</Text>
        <Text className="text-xs uppercase text-text-muted tracking-wider">
          Verb Table
        </Text>
      </TouchableOpacity>
      {expanded && (
        <View className="mt-2 p-3 bg-surface-raised rounded">
          {verbTable.simple_forms && verbTable.simple_forms.length > 0 && (
            <View className="mb-3">
              <Text className="text-text-secondary text-xs mb-1">
                Simple Forms
              </Text>
              <View className="grid grid-cols-2 gap-1">
                {verbTable.simple_forms
                  .slice(0, 6)
                  .map((f: any, fIdx: number) => (
                    <View key={fIdx} className="flex-row gap-2">
                      <Text className="text-text-muted w-20 text-xs">
                        {f.tense}
                      </Text>
                      <Text className="text-action-primary-bg text-xs">
                        {f.auxiliary && (
                          <Text className="text-text-secondary">
                            {f.auxiliary}{" "}
                          </Text>
                        )}
                        {f.form}
                      </Text>
                    </View>
                  ))}
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  );
};

const ThesaurusSection = memo(function ThesaurusSection({
  thesaurus,
}: {
  thesaurus: any;
}) {
  const [expanded, setExpanded] = useState(false);

  if (!thesaurus) return null;

  return (
    <View
      className="mt-4 pt-4 border-t border-border"
      style={nativeWindFallbacks.borderTopDefault}
    >
      <TouchableOpacity
        className="flex-row items-center gap-2"
        onPress={() => setExpanded(!expanded)}
      >
        <Text className="text-xs">{expanded ? "▼" : "▶"}</Text>
        <Text className="text-xs uppercase text-text-muted tracking-wider">
          Thesaurus
        </Text>
        {thesaurus.topic && (
          <Text className="text-text-secondary normal-case">
            ({thesaurus.topic})
          </Text>
        )}
      </TouchableOpacity>
      {expanded && (
        <View className="mt-2 p-3 bg-surface-raised rounded space-y-3">
          {thesaurus.entries && thesaurus.entries.length > 0 && (
            <View className="space-y-2">
              {thesaurus.entries.slice(0, 8).map((te: any, teIdx: number) => (
                <View
                  key={teIdx}
                  className="border-l-2 border-border pl-3"
                  style={nativeWindFallbacks.borderLeftDefault}
                >
                  <Text className="text-action-info-bg font-medium">
                    {te.word}
                  </Text>
                  {te.definition && (
                    <Text className="text-text-secondary text-sm">
                      - {te.definition}
                    </Text>
                  )}
                </View>
              ))}
            </View>
          )}
          {thesaurus.word_sets && thesaurus.word_sets.length > 0 && (
            <View className="flex-row flex-wrap gap-1 mt-2">
              {thesaurus.word_sets
                .slice(0, 20)
                .map((ws: string, wsIdx: number) => (
                  <View
                    key={wsIdx}
                    className="px-2 py-0.5 bg-surface-card rounded"
                  >
                    <Text className="text-text-secondary text-xs">{ws}</Text>
                  </View>
                ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
});

const DictionaryResults = memo(function DictionaryResults({
  word,
  source,
  entries = [],
}: {
  word: string;
  source: string;
  entries: any[];
}) {
  if (!entries || entries.length === 0) {
    return (
      <View
        className="p-4 bg-surface-raised border border-border rounded"
        style={nativeWindFallbacks.borderDefault}
      >
        <Text className="text-text-muted">
          Loading dictionary data for{" "}
          <Text className="text-text-primary font-bold">{word}</Text>...
        </Text>
      </View>
    );
  }

  return (
    <View className="space-y-4">
      {entries.map((entry, idx) => (
        <View
          key={idx}
          className="bg-surface-card border border-border rounded-lg overflow-hidden"
          style={nativeWindFallbacks.borderDefault}
        >
          <EntryHeader entry={entry} source={source} />

          <View className="p-4 space-y-4">
            <MediaSection assets={entry.assets || []} />

            {entry.senses &&
              entry.senses.map((sense: any, sIdx: number) => (
                <SenseItem key={sIdx} sense={sense} index={sIdx + 1} />
              ))}

            {entry.phrasal_verbs && entry.phrasal_verbs.length > 0 && (
              <PhrasalVerbs phrasalVerbs={entry.phrasal_verbs} />
            )}

            <PhraseList title="Phrases" phrases={entry.phrases || []} />
            <PhraseList title="Idioms" phrases={entry.idioms || []} />

            {entry.related_terms && entry.related_terms.length > 0 && (
              <View
                className="mt-4 pt-4 border-t border-border"
                style={nativeWindFallbacks.borderTopDefault}
              >
                <Text className="text-xs uppercase text-text-muted tracking-wider mb-2">
                  Related Terms
                </Text>
                <RelatedTerms terms={entry.related_terms} />
              </View>
            )}

            <LinksSection links={entry.links || []} />

            {entry.collocations && entry.collocations.length > 0 && (
              <Collocations collocations={entry.collocations || []} />
            )}
            <VerbTable verbTable={entry.verb_table} />
            <ThesaurusSection thesaurus={entry.thesaurus} />
          </View>
        </View>
      ))}
    </View>
  );
});

export default DictionaryResults;
