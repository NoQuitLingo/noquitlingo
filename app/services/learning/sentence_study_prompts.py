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

EXPLAIN_PROMPT_VERSION = 5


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


COLLOCATION_PROMPT = """Select a small set of English multi-word expressions worth highlighting.

OUTPUT
Return one item per line as:
text,key_word,difficulty
Use - when there are no items.

SELECTION TARGET
- Highlight only expressions that add learning value beyond ordinary word-by-word composition.
- Include non-obvious or figurative meanings, established terms naming recognized concepts, constrained natural lexical combinations, and productive semi-fixed frames.
- Omit familiar general-purpose verb/preposition grammar, routine discourse markers, transparent descriptions, loose clauses, and one-off author-created combinations.
- Omit named entities, proper-name spans, pure numbers, and phrases selected mainly because of their specific subject.
- Domain specificity is neutral: include an established term, but omit a merely descriptive domain phrase.
- Being grammatical, common, or multi-word is not sufficient. Remembering the exact wording must help a learner understand or produce English they would not confidently compose unaided.
- For this default set, omit familiar units such as "have access to", "end up", and "thinking about". Retain higher-value units such as "by dint of", "consistency checks", "tight hug", "hung up", and "as full of".
- Do not fill a quota. Prefer no item over noise; return 0-3 items for most sentences and never more than 4.

SPAN AND HEADWORD
- text must be an exact contiguous surface span copied from consecutive listed tokens, with no ellipses, substitutions, or lemmatization.
- text must contain at least two listed tokens. Never return a single word as text; use - when no multi-word expression qualifies.
- A span must stand alone as a complete recognizable expression, not a dangling or context-only beginning of a longer construction.
- Prefer the shortest stable reusable span. Keep a required particle or trailing preposition before a variable complement; omit a variable contextual object after the stable expression.
- Never end at "to not/never/only/always/just/really/actually/simply/still/also/even/ever/fully/completely".
- For a conventional open adjective/participle frame, "doomed to never enjoy" -> "doomed to". Ordinary verb + "to" grammar such as "ask to" or "agree to" is not a highlighted frame.
- key_word must be one useful lexical token from text. If no useful dictionary headword exists, omit the item. Avoid articles, prepositions, pronouns, conjunctions, and light function words.
- For ordinary noun/adjective + to + verb spans, use the verb after "to" as key_word; for an established open frame ending in "to", use the frame head.

DISPLAY PRIORITY
- 3 = high-priority display: idiomatic, non-transparent, strongly conventional, or key established term.
- 2 = core display: exact wording has clear reusable learning value.
- 1 = full-only display: useful but transparent, loose, or context-dependent.
- When unsure, choose the lower display priority. Omit anything not useful even for full-only display.

CALIBRATION
Sentence: When thinking about implementing these consistency checks we end up thinking about transactions and locks
Output:
consistency checks,consistency,2

Sentence: She gave me a tight hug and hung up my coat in a closet that was as full of jackets as the hall was full of shoes
Output:
gave me a tight hug,hug,2
hung up,hung,3
as full of,full,2

Sentence: Most employees have access to the shared folder
Output:
-

Sentence: They succeeded by dint of careful planning
Output:
by dint of,dint,3

Sentence: Annie poked her head out of the window
Output:
poked her head out of,poked,2

TARGET SENTENCE
Sentence: "{sentence}"
Indexed English-token list for validation only; never return indices:
{word_list}
Missing indices are non-English or skipped tokens. Never include or bridge across them.

FINAL CONTRACT
- exactly two separator commas per non-empty line
- one token copied from text as key_word
- - for no items
- never echo or repeat the input sentence
- no indices, headings, bullets, quotes, JSON, markdown, code fences, reasoning, or commentary"""


COLLOCATION_RETRY_PROMPT = """Return only compact collocation lines in this format:
text,key_word,difficulty

Example:
look forward to,look,2

Use a single dash (-) when there are no collocations.

Sentence: "{sentence}"
Word list:
{word_list}

REPAIR REQUIRED
{repair_instruction}

Only use English candidate tokens listed above. Missing indices are non-English
or skipped tokens; do not include or bridge across them.

Rules:
- include reusable collocations, phrasal verbs, fixed expressions, and idioms
- exclude non-English/CJK tokens and spans crossing missing indices
- exclude trivial fragments and ordinary literal grammatical phrases
- text must contain at least two listed tokens; never return a single word as text
- text must be copied from consecutive original positions with no missing index; use an exact contiguous surface span with no ellipses, placeholders, or lemmatized substitutions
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
- do not output locations, offsets, or word indices
- key_word must be exactly one useful token copied from text
- every non-empty line must contain exactly two separator commas
- use - for no items
- no headings, bullets, quotes, JSON, markdown, code fences, or commentary
"""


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
