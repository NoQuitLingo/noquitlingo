# Adaptive Sentence Learning (ASL) Design

> **Core idea:** Combine behavioral inference with diagnostic simplification to identify the exact obstacle preventing sentence comprehension.

---

## 1. Problem Statement

### Current State

- Reading Mode presents the complete text for passive browsing.
- Calibration records only Clear or Confused, producing a single-dimensional signal.
- The system cannot distinguish vocabulary problems from grammar problems or broader comprehension problems.

### Goals

- Support active, sentence-by-sentence study.
- Combine implicit behavioral inference with explicit diagnostic confirmation.
- Build a multidimensional learner profile that drives personalization.

---

## 2. Interaction Flow

```text
┌─────────────────────────────────────────────────────────┐
│  Sentence Study Mode                      [Exit]         │
├─────────────────────────────────────────────────────────┤
│  Progress: ████████░░░░░░░░ 23/127                      │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  "The unprecedented [surge] in renewable energy         │
│   investment has [catalyzed] a paradigm shift           │
│   in global markets."                                   │
│                                                         │
│  [highlighted words are clickable]                      │
│                                                         │
├─────────────────────────────────────────────────────────┤
│  ┌─────────┐  ┌─────────────┐  ┌─────────────┐          │
│  │ Clear   │  │ Unclear     │  │ Next        │          │
│  └─────────┘  └─────────────┘  └─────────────┘          │
└─────────────────────────────────────────────────────────┘
```

### 2.1 Primary Flow

```mermaid
stateDiagram-v2
    [*] --> ShowSentence: Load sentence
    ShowSentence --> Clear: User selects Clear
    ShowSentence --> WordClick: User selects a word
    ShowSentence --> Unclear: User selects Unclear

    WordClick --> ShowSentence: Return after viewing definition
    WordClick --> Clear: Mark as understood
    WordClick --> Unclear: Still unclear

    Clear --> NextSentence: Record mastery
    NextSentence --> ShowSentence: More sentences remain
    NextSentence --> [*]: Study complete

    Unclear --> ChooseDifficulty: Choose difficulty category
    ChooseDifficulty --> VocabSimplify: Choose Vocabulary
    ChooseDifficulty --> StructSimplify: Choose Grammar
    ChooseDifficulty --> BothSimplify: Choose Both / Not Sure

    VocabSimplify --> DiagnoseResult: Generate vocabulary simplification
    StructSimplify --> DiagnoseResult: Generate structure simplification
    BothSimplify --> ContextMode: Show context and full simplification

    DiagnoseResult --> RecordGap: Record gap from feedback
    ContextMode --> RecordGap: Combine with historical gap analysis
    RecordGap --> ScheduleReview: Add to spaced review
    ScheduleReview --> NextSentence
```

### 2.2 Diagnose Mode

After the user selects `Unclear`, ask which kind of difficulty they experienced:

```text
┌─────────────────────────────────────────────────────────┐
│  What's making this sentence tricky?                    │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  ┌─────────────────┐  ┌─────────────────┐               │
│  │ Vocabulary      │  │ Grammar         │               │
│  │ Hard words      │  │ Sentence struct │               │
│  └─────────────────┘  └─────────────────┘               │
│                                                         │
│  ┌─────────────────────────────────────────┐            │
│  │ Both / Not Sure                         │            │
│  │ I don't understand anything             │            │
│  └─────────────────────────────────────────┘            │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

#### 2.2.1 Vocabulary -> Vocabulary Simplification

```text
┌─────────────────────────────────────────────────────────┐
│  Version with Simpler Words:                            │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  "The big increase in clean energy investment           │
│   has caused a major change in world markets."          │
│                                                         │
│  ┌─────────────┐  ┌─────────────────┐                   │
│  │ Got it!     │  │ Still Unclear   │                   │
│  └─────────────┘  └─────────────────┘                   │
├─────────────────────────────────────────────────────────┤
│  Got it: confirm a vocabulary obstacle and record it.   │
│  Still Unclear: continue with structure simplification. │
└─────────────────────────────────────────────────────────┘
```

#### 2.2.2 Grammar -> Structure Simplification

```text
┌─────────────────────────────────────────────────────────┐
│  Version with Simpler Structure:                        │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  "Renewable energy investment increased a lot.          │
│   This changed global markets."                         │
│                                                         │
│  ┌─────────────┐  ┌─────────────────┐                   │
│  │ Got it!     │  │ Still Unclear   │                   │
│  └─────────────┘  └─────────────────┘                   │
├─────────────────────────────────────────────────────────┤
│  Got it: confirm a structure obstacle and record it.    │
│  Still Unclear: continue with vocabulary simplification.│
└─────────────────────────────────────────────────────────┘
```

#### 2.2.3 Both / Not Sure -> Context Mode

```text
┌─────────────────────────────────────────────────────────┐
│  Let's break it down with context:                      │
├─────────────────────────────────────────────────────────┤
│  Previous: "Climate change has become a global          │
│            priority for governments worldwide."        │
│                                                         │
│  Current (simplified):                                  │
│  "Because of this, people are putting a lot of money    │
│   into clean energy. This is changing how the world     │
│   does business."                                       │
│                                                         │
│  Next: "Major corporations are now committing to        │
│        carbon neutrality by 2050."                      │
├─────────────────────────────────────────────────────────┤
│  Based on your history, you may struggle with:          │
│  • Complex noun phrases ("unprecedented surge")        │
│  • Causative verbs ("catalyzed")                        │
│                                                         │
│  ┌─────────────────────────────────┐                    │
│  │ I understand now               │                    │
│  └─────────────────────────────────┘                    │
└─────────────────────────────────────────────────────────┘
```

---

## 3. Behavioral Inference Matrix

| Behavior sequence                                   | Inference                        | Confidence | Follow-up                                   |
| --------------------------------------------------- | -------------------------------- | ---------- | ------------------------------------------- |
| Clear without word lookup                           | Full comprehension               | High       | Record mastery                              |
| Clear after word lookup                             | Understood after vocabulary help | High       | Record vocabulary gap                       |
| Unclear -> Vocabulary -> Got it                     | Vocabulary obstacle              | High       | Record vocabulary gap and schedule review   |
| Unclear -> Grammar -> Got it                        | Structure obstacle               | High       | Record grammar pattern and schedule review  |
| Unclear -> Vocabulary -> Still -> Grammar -> Got it | Mixed obstacle                   | High       | Record both gaps and schedule review        |
| Unclear -> Both / Not Sure                          | Broad comprehension obstacle     | Medium     | Context mode and historical analysis        |
| Long dwell time followed by Clear                   | Difficult but comprehended       | Medium     | Mark as near the learner's ability boundary |

---

## 4. Simplification Generation Strategy

### 4.1 LLM Prompt Templates

**Vocabulary simplification:**

```text
Rewrite this sentence using simpler vocabulary (COCA 0-3000),
but keep the exact grammatical structure unchanged:
"{original_sentence}"
```

**Structure simplification:**

```text
Break this sentence into 2-3 shorter, simpler sentences
while keeping the same vocabulary words:
"{original_sentence}"
```

**Complete contextual simplification for Both / Not Sure:**

```text
Given this sentence and its context, explain it in the simplest English (A1 level).
Also identify which vocabulary and grammar patterns might be causing difficulty
for a learner at COCA band {user_vocab_band} with these weak patterns: {weak_patterns}.

Previous sentence: "{prev_sentence}"
Current sentence: "{original_sentence}"
Next sentence: "{next_sentence}"

Respond in JSON:
{
  "simplified": "...",
  "likely_vocab_issues": ["word1", "word2"],
  "likely_grammar_issues": ["pattern1", "pattern2"]
}
```

### 4.2 Simplification Levels

```text
Level 0: Original sentence
Level 1: Vocabulary or structure simplification selected by the user
Level 2: Vocabulary and structure both simplified after Still Unclear
Level 3: Context mode plus extraction of the central meaning
```

---

## 5. Diagnostic Algorithm

```python
def diagnose_comprehension(
    user_choice: str,  # "vocabulary", "grammar", or "both"
    simplified_response: str,  # "got_it" or "still_unclear"
    word_clicks: List[str],
    user_profile: UserComprehensionProfile,
) -> DiagnosisResult:
    """Diagnose the comprehension obstacle from explicit and implicit signals."""

    if user_choice == "vocabulary":
        if simplified_response == "got_it":
            # Vocabulary was selected and simplification resolved the problem.
            return DiagnosisResult(
                gap_type="vocabulary",
                words=extract_difficult_words(original, word_clicks),
                confidence=0.9,
                needs_review=True,
            )

        # A remaining problem may be structural; continue with that variant.
        return DiagnosisResult(
            gap_type="vocabulary",
            continue_to="grammar",
            confidence=0.6,
        )

    if user_choice == "grammar":
        if simplified_response == "got_it":
            # Grammar was selected and structure simplification resolved it.
            return DiagnosisResult(
                gap_type="structure",
                pattern=detect_grammar_pattern(original),
                confidence=0.9,
                needs_review=True,
            )

        # A remaining problem may involve vocabulary.
        return DiagnosisResult(
            gap_type="structure",
            continue_to="vocabulary",
            confidence=0.6,
        )

    # A broad problem needs context plus historical analysis.
    historical_gaps = analyze_user_history(user_profile)
    return DiagnosisResult(
        gap_type="fundamental",
        likely_vocab_issues=historical_gaps.common_vocab_gaps,
        likely_grammar_issues=historical_gaps.common_structure_gaps,
        context_provided=True,
        needs_review=True,
        confidence=0.7,
    )


def analyze_user_history(
    profile: UserComprehensionProfile,
) -> HistoricalAnalysis:
    """Find recurring patterns in the learner's recent unclear sentences."""
    recent_unclear = get_recent_unclear_sentences(profile.user_id, limit=20)

    vocab_gaps = Counter()
    for record in recent_unclear:
        vocab_gaps.update(record.word_clicks)

    grammar_gaps = Counter()
    for record in recent_unclear:
        if record.diagnosed_gap_type == "structure":
            grammar_gaps.update(record.diagnosed_patterns)

    return HistoricalAnalysis(
        common_vocab_gaps=vocab_gaps.most_common(5),
        common_structure_gaps=grammar_gaps.most_common(3),
    )
```

---

## 6. Data Model

### 6.1 Sentence Learning Record

```python
class SentenceLearningRecord(Base):
    __tablename__ = "sentence_learning_records"

    id: int
    user_id: str

    # Sentence locator; retrieve source text on demand instead of storing it.
    source_type: str  # epub or rss
    source_id: str
    sentence_index: int

    # User interaction
    initial_response: str  # clear or unclear
    unclear_choice: str  # vocabulary, grammar, or both; nullable
    simplified_response: str  # got_it or still_unclear; nullable
    word_clicks: List[str]
    dwell_time_ms: int

    # Final diagnosis
    diagnosed_gap_type: str  # vocabulary, structure, or fundamental
    diagnosed_patterns: List[str]
    confidence: float

    # Spaced review
    scheduled_review: datetime
    review_count: int
    last_review_result: str  # clear or unclear

    created_at: datetime
    updated_at: datetime
```

### 6.2 Learner Comprehension Profile

```python
class UserComprehensionProfile(Base):
    __tablename__ = "user_comprehension_profiles"

    id: int
    user_id: str

    # Vocabulary dimension
    vocab_comfort_band: int  # Highest comfortable COCA band
    vocab_gap_words: JSON  # Explicitly unknown words

    # Structure dimension
    structure_weak_patterns: JSON
    structure_strong_patterns: JSON

    # Processing dimension
    avg_processing_speed: float  # Seconds per word
    max_comfortable_length: int  # Longest comfortable sentence

    # Aggregate statistics
    total_sentences_studied: int
    clear_rate: float
    vocabulary_gap_count: int
    structure_gap_count: int
    fundamental_gap_count: int

    updated_at: datetime
```

---

## 7. Integration with Existing Systems

### 7.1 Entry Points

| Entry point       | Behavior                                 |
| ----------------- | ---------------------------------------- |
| Reading Mode      | Add a Study This Article action          |
| Navigation        | Add a Sentence Study mode entry          |
| After Calibration | Recommend continuing into Sentence Study |

### 7.2 Learning Flow

1. The user selects an EPUB or RSS article.
2. The system presents its sentences in order.
3. The user studies each sentence and selects Clear or Unclear.
4. Progress is persisted and can resume from the previous position.
5. A learning report appears after completion.

### 7.3 Shared Data

- **Vocabulary highlights:** ASL vocabulary diagnoses adjust the learner's COCA-band highlight range.
- **Learner profile:** ASL structure diagnoses influence future sentence-difficulty estimates.
- **Sweep:** Words in Clear sentences can be marked mastered automatically.
- **Spaced review:** Unclear sentences enter the review queue automatically.

---

## 8. Implementation Priority

### Phase 1: MVP — Completed 2026-01-01

- [x] Basic sentence display and Clear/Unclear interaction.
- [x] Difficulty-category UI for Vocabulary, Grammar, and Both / Not Sure.
- [x] Vocabulary-simplified generation.
- [x] Basic behavioral recording.
- [x] Learning-progress persistence.
- [x] **Article Overview:** article context overview plus Chinese translation.

### Phase 2: Improved Diagnosis

- [x] Structure-simplified generation.
- [x] Context mode for Both / Not Sure.
- [ ] Complete the diagnostic algorithm.
- [ ] Add historical analysis.

### Phase 3: Spaced Review and Personalization

- [ ] Review scheduling.
- [ ] Learner-profile construction and updates.
- [ ] Reading Mode integration.
- [ ] Learning-report generation.

---

## 9. Technical Considerations

### 9.1 LLM Optimization

- **Generate on demand:** Request a variant only after the user chooses it.
- **Stream output:** Reduce perceived latency through streaming generation.
- **Cache variants:** Reuse previously generated simplifications.

### 9.2 Performance

- Preload metadata for the current sentence and the next two sentences.
- Cache progress locally and synchronize it periodically.

### 9.3 Storage

- Persist sentence-locator references rather than source text.
- Retrieve content from the Content Provider when needed.

---

## 10. Success Metrics

| Metric                   | Target                                        | Measurement        |
| ------------------------ | --------------------------------------------- | ------------------ |
| Learning completion rate | More than 60% of started articles completed   | Direct aggregation |
| Sentences per session    | Average greater than 15                       | Direct aggregation |
| Clear rate               | Increases with continued use                  | Trend analysis     |
| Diagnosis trigger rate   | 20-40%; lower is too easy, higher is too hard | Direct aggregation |
| Review pass rate         | Clear on more than 70% of scheduled reviews   | Direct aggregation |
