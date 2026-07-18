SUPPORTED_EXPLAIN_STYLES = {
    "default",
    "simple",
    "chinese_deep",
    "brief",
    "detailed",
    "english_structure",
}

DEPRECATED_EXPLAIN_STYLES = {
    "detailed",
    "english_structure",
}

EXPLAIN_PROMPT_VERSION = 4


SIMPLIFY_PROMPTS = {
    "stage1": """Rewrite this sentence using simpler vocabulary (COCA 0-2000 most common words).
Keep the sentence structure exactly the same, only replace difficult words with simpler synonyms.

Original: "{sentence}"

Return ONLY the simplified sentence, no explanation.""",
    "stage2": """Break this sentence into shorter, simpler sentences (Subject-Verb-Object).
Keep the meaning but remove complex clauses. Use simple connecting words if needed.

Original: "{sentence}"

Return ONLY the simplified structure (2-3 short sentences), no explanation.""",
    "stage3": """The learner has seen the simplified vocabulary and grammar but still finds it unclear.
Provide a clear ENGLISH analysis of the sentence structure and meaning.

Sentence: "{sentence}"

Context:
{context}

Respond in this format:
1. **Analysis**: [Identify the main Subject, Verb, and Object. Explain how clauses are connected.]
2. **Meaning**: [Simple English explanation of the overall meaning]
3. **Key Terms**: [Briefly explain 1-2 difficult words/phrases]

Keep it encouraging and simple.""",
    "stage4": """学习者经过前面的英文解释仍然不理解。请用中文提供深度解析。

句子："{sentence}"

上下文：
{context}

请提供：
1. **中文翻译**：准确顺畅的翻译
2. **结构分析**：拆解句子成分
3. **难点精讲**：重点讲解单词或语法难点
4. **语境提示**：为什么这里用这个表达

用中文回答，条理清晰。""",
}


EXPLAIN_PROMPTS = {
    "default_word": """Explain the meaning of "{text}" in the following sentence using simple, colloquial English.

{context}

Requirements:
1. Accuracy comes first: do not sacrifice the exact meaning just to sound casual.
2. Start with the precise meaning that fits this context, then explain it in friendly simple English.
3. Say when people typically use this word, using a clear "When ..." sentence if it helps.
4. If there are multiple meanings, choose the one that fits the context.
5. Provide 1-2 simple example sentences (do not use the original sentence).
6. Keep it casual and easy to understand.

Do not start with phrases like "Sure", "Sure, here is a breakdown", "Here is a breakdown", or any similar preamble.
The first line must start directly with the explanation of the word.""",
    "default_phrase": """Explain the meaning of the phrase "{text}" in the following sentence using simple, colloquial English.

{context}

Requirements:
1. Accuracy comes first: do not sacrifice the exact meaning just to sound casual.
2. Start with the precise meaning that fits this context, then explain it in friendly simple English.
3. Explain when this phrase is typically used, using a clear "When ..." sentence if it helps.
4. Provide 1-2 daily life example sentences (do not use the original sentence).
5. Keep it casual and easy to understand.

Do not start with phrases like "Sure", "Sure, here is a breakdown", "Here is a breakdown", or any similar preamble.
The first line must start directly with the explanation of the phrase.""",
    "simple": """Explain the {item_type} "{text}" in the context of the sentence below.

Explanation must be in SIMPLE ENGLISH, suitable for a beginner learner.
Use simple vocabulary and short sentences.

Context:
{context}

Target: "{text}"

Give only the explanation, no preamble.""",
    "brief": """Give a very brief (1 sentence) explanation of "{text}" in this context:

Context:
{context}

Target: "{text}"

Respond in simple English, one sentence only.""",
    "detailed": """请详细讲解句子中"{text}"这个{item_type}的含义和用法。
 结合以下上下文进行全方位的中文讲解：

 上下文：
 {context}

 讲解要求：
 1. 解释在当前语境下的确切含义
 2. 分析上下文中的词汇, 语法结构或搭配用法
 3. 给出一个类似用法的例句 (不要使用上面的原句)
 4. 为什么这个表达对中国学习者可能困难

 目标词汇："{text}"

 直接给出讲解内容，不要有多余的开场白。""",
    "chinese_deep": """请详细讲解句子中"{text}"这个{item_type}的含义和用法。
结合以下上下文进行全方位的中文讲解。

输出要求：
- 第一行必须直接开始讲解"{text}"的含义或用法。
- 不要以寒暄、确认或任务复述开头。
- 不要以“好的”、“以下是”、“下面是”、“在给定上下文中”、“对'{text}'的解释如下”等开场白开始。
- 不要说“我将/我们来/让我们/这里是”。
- 只输出给学习者看的解释内容。

上下文：
{context}

讲解要求：
1. 解释在当前语境下的确切含义
2. 分析上下文中的词汇, 语法结构或搭配用法
3. 如果有引申义或特殊语气，请指出
4. 使用中文回答，讲解要深入浅出

目标词汇："{text}"

直接给出讲解内容，不要有多余的开场白。""",
    "english_structure": """Analyze the sentence structure and explain "{text}" in SIMPLE ENGLISH.

Context:
{context}

Target: "{text}"

Respond in this format:
1. **Analysis**: Identify the subject, verb, and how "{text}" fits in the sentence.
2. **Meaning**: Simple definition of "{text}" in this specific context.
3. **Usage**: A short note on how to use this word/phrase.

Keep English simple and clear.""",
}


COLLOCATION_PROMPT = """Analyze this sentence and identify a small set of reusable English multi-word expressions worth highlighting for learners.

Sentence: "{sentence}"

Word list with indices:
{word_list}

The word list contains only English candidate tokens from the original sentence.
Indices preserve original sentence positions. Missing indices are non-English or
skipped tokens; do not include or bridge across missing indices.

Internal taxonomy for analysis (do not add extra output fields):
- collocation: conventional lexical pairing or pattern learners can reuse across contexts
- phrasal_verb: verb + particle/preposition unit with phrase-level meaning or function
- fixed_expression: semi-fixed discourse/grammar chunk with stable form or function
- idiom: non-literal or strongly conventionalized phrase

Return a JSON object with this exact shape:
{{
  "collocations": [
    {{
      "text": "...",
      "key_word": "...",
      "start_word_idx": 0,
      "end_word_idx": 1,
      "difficulty": 2
    }}
  ]
}}

For each collocation item, provide:
- "text": the exact collocation text
- "key_word": key dictionary word for lookup (single token from the collocation, optional)
- "start_word_idx": starting word index
- "end_word_idx": ending word index (inclusive)
- "difficulty": display priority and learning value:
  - 3 = high-priority item for basic/core/full display
  - 2 = normal core item for core/full display
  - 1 = full-only item with lower display priority

What counts:
- A phrase a learner should remember as an exact or semi-fixed unit.
- A phrasal/prepositional verb unit, idiom, fixed expression, reusable discourse/grammar frame, restricted collocation, or established domain expression.
- Prefer the shortest natural span that preserves the reusable expression.

What does not count for core display:
- Ordinary literal descriptions, loose adjective/noun pairs, loose verb/object phrases, broad clause fragments, and phrases useful only for this sentence.
- These may be difficulty 1 only if useful for full-only display; otherwise omit them.

Selection constraints:
- Prefer the shortest natural reusable span.
- Prefer expressions a learner should remember as an exact or semi-fixed unit, not just understand once in context.
- Prefer phrase-level meaning/function, stable form, conventional pairing, reusable grammar/discourse function, or established domain term status.
- Do not fill a quota; return fewer items or an empty list when the sentence has few reusable units.
- Skip low-value fragments and ordinary literal grammatical phrases whose meaning is obvious from the individual words.
- Skip named entities, pure numbers, and punctuation-led spans.
- Skip non-English/CJK tokens and any span that crosses missing word indices.
- Only use indices present in the provided word list.
- Ensure start/end indices exactly match the phrase tokens in the provided word list.
- text must be one exact contiguous surface span with matching indices; never use ellipses, placeholders, or lemmatized substitutions.
- A returned span must be a complete reusable expression, not merely the beginning of a larger construction.
- Never stop immediately after a negator or focus/degree adverb following "to", such as "to not", "to never", "to only", "to always", "to just", "to really", "to actually", "to simply", "to still", "to also", "to even", "to ever", "to fully", or "to completely".
- If an established adjective/participle + "to" construction has a variable complement, return only its stable frame: "doomed to never enjoy" -> "doomed to" with key_word "doomed". Do not extend it through a context-specific complement merely to reach the next verb.
- Apply the stable-frame rule only when the head + "to" construction is itself conventional. Do not treat ordinary verb + "to" grammar such as "ask to" or "agree to" as a highlighted frame.
- key_word should be the most useful dictionary headword from the phrase.
- Choose the lexical head that carries the phrase meaning and is most useful to look up.
- If no useful dictionary headword exists, omit the item.
- Do not use articles, prepositions, pronouns, conjunctions, or light function words as key_word unless the expression is itself a function-word expression.
- For ordinary "noun/adjective + to + verb" spans that include the verb, usually choose the verb after "to": "power to coerce" -> "coerce", "failed to anticipate" -> "anticipate", "likely to improve" -> "improve".
- For an established open frame ending in "to", choose the frame's lexical head: "doomed to" -> "doomed".
- Do not include a "reasoning" field.

Display priority rules:
- Assign 3 only to idiomatic, non-transparent, formal/abstract, strongly conventionalized, or key domain expressions.
- Assign 2 only when the exact wording is worth learning as a reusable unit because it has stable conventional form, phrase-level meaning/function, or strong collocational preference.
- Assign 1 to transparent, weakly conventional, loose descriptive, ordinary literal, or mainly context-specific phrases.
- Before assigning 2 or 3, check that the candidate is not merely a literal grammatical phrase whose meaning is obvious from the individual words.
- When unsure between levels, choose the lower display priority.
- Omit a candidate if it is not useful even for full-only display.

Limits:
- Return 0-3 items for most sentences.
- Return more only when there are several clearly reusable units.
- Prefer no item over a noisy item.

Return ONLY valid JSON object, no markdown fences, no explanation."""


COLLOCATION_RETRY_PROMPT = """Return STRICT JSON object only:
{{
  "collocations": [
    {{
      "text": "...",
      "key_word": "...",
      "start_word_idx": 0,
      "end_word_idx": 1,
      "difficulty": 1
    }}
  ]
}}

Sentence: "{sentence}"
Word list:
{word_list}

Only use English candidate tokens listed above. Missing indices are non-English
or skipped tokens; do not include or bridge across them.

Rules:
- include reusable collocations, phrasal verbs, fixed expressions, and idioms
- exclude non-English/CJK tokens and spans crossing missing indices
- exclude trivial fragments and ordinary literal grammatical phrases
- text must be an exact contiguous surface span with matching indices; no ellipses, placeholders, or lemmatized substitutions
- return only complete reusable expressions, never a prefix ending in "to not/never/only/always/just/really/actually/simply/still/also/even/ever/fully/completely"
- for an established open adjective/participle + "to" frame, return the stable frame: "doomed to never enjoy" -> "doomed to" with key_word "doomed"
- apply that exception only to conventional frames; ordinary verb + "to" grammar such as "ask to" or "agree to" is not a highlighted frame
- key_word must be the useful dictionary headword
- if no useful dictionary headword exists, omit the item
- for ordinary noun/adjective + to + verb spans that include the verb, choose the verb after "to" ("power to coerce" -> "coerce")
- key_word must not be an article, preposition, pronoun, or conjunction unless unavoidable
- difficulty is display priority: 3=basic/core/full, 2=core/full, 1=full-only
- assign 2 or 3 only when the exact wording is worth learning as a reusable unit
- assign 1 to transparent, weakly conventional, loose descriptive, ordinary literal, or mainly context-specific phrases
- when unsure, choose the lower display priority
- prefer fewer high-quality items over noisy coverage
- return 0-3 items for most sentences
- max 4 collocations
- no markdown, no commentary
- do not include a "reasoning" field
"""


OVERVIEW_PROMPT = """Analyze this article and provide a brief overview to help a learner understand the context before studying it sentence by sentence.

Article Title: {title}
Total Sentences: {total_sentences}

Article Excerpt:
{excerpt}

Respond in this exact JSON format:
{{
  "summary_en": "2-3 sentence summary of what this article is about",
  "summary_zh": "中文翻译：2-3句话概括文章内容",
  "key_topics": ["topic1", "topic2", "topic3"],
  "difficulty_hint": "Brief note about vocabulary/grammar complexity"
}}

Return ONLY the JSON, no markdown formatting."""


IMAGE_DETECTION_PROMPT = """You are helping an English learner understand the word "{word}" in the following sentence.

Sentence: "{sentence}"

Full Context:
{context}

**Task 1: Determine Visual Suitability**
Decide if this word/phrase IN THIS SPECIFIC CONTEXT is suitable for visual illustration.
- SUITABLE: Physical objects, visible actions, describable scenes (e.g., "volcanic eruption", "sprinting athlete", "glossy surface").
- NOT SUITABLE: Abstract ideas, emotions, grammar words, very common words (e.g., "democracy", "however", "think", "book").

**Task 2: Generate Educational Image Prompt (if suitable)**
If suitable, create a detailed English prompt for an AI image generator. The goal is to help the learner UNDERSTAND the word's meaning in this context through visualization.
- Describe a scene that illustrates the MEANING of the word as used in this sentence.
- Be specific and visual. Use concrete details.
- Do NOT just draw the word literally; show its meaning in action or context.
- Max 60 words.

Return strictly valid JSON:
{{
  "reasoning": "your thinking trajectory here, one or two sentences",
  "suitable": true/false,
  "image_prompt": "An educational illustration showing..." (or null if not suitable)
}}"""
