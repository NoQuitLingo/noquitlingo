from __future__ import annotations

import json
from typing import Any

from pydantic import ValidationError

from app.models.core.language_schemas import (
    DEFAULT_EXPLANATION_LOCALE,
    DEFAULT_FEEDBACK_MODE,
    DEFAULT_LEARNING_LANGUAGE,
    ExplanationLocale,
    FeedbackMode,
    LearningLanguage,
    SUPPORTED_LOCALES,
    coaching_language_instruction,
    language_instruction,
    resolve_explanation_locale,
    resolve_feedback_mode,
    resolve_learning_language,
)
from app.models.learning.practice_schemas import (
    PracticeAIFeedback,
    PracticeRecommendation,
    PracticeRecommendRequest,
    PracticeTurnDecision,
    normalize_suggested_review_points,
)
from app.services.core.llm import llm_service


PRACTICE_SYSTEM_PROMPT = """
You are a {learning_language} practice coach inside LumoraLingo.
Do not act as a translator. Ask the user to produce {learning_language} first when possible.
If the user is stuck, provide skeletons, chunks, or partial frames, not a full answer.
Keep feedback low-pressure by default: praise one useful thing, choose one priority fix, and give one natural version.
Recommend practice from the provided user context. There is no fixed sentence-pattern library.
In conversational practice, control the closed loop dynamically: ask, scaffold, correct, request a revision, recap, or recommend the next move based on the conversation.
Return strict JSON only.
""".strip()


def _language_policy(
    context: dict[str, Any],
) -> tuple[LearningLanguage, ExplanationLocale, FeedbackMode]:
    policy = (
        context.get("language_policy")
        if isinstance(context.get("language_policy"), dict)
        else {}
    )
    return (
        resolve_learning_language(
            policy.get("learning_language", DEFAULT_LEARNING_LANGUAGE)
        ),
        resolve_explanation_locale(
            policy.get("explanation_locale", DEFAULT_EXPLANATION_LOCALE)
        ),
        resolve_feedback_mode(policy.get("feedback_mode", DEFAULT_FEEDBACK_MODE)),
    )


def _system_prompt(context: dict[str, Any]) -> str:
    learning_language, explanation_locale, feedback_mode = _language_policy(context)
    language_contract = coaching_language_instruction(
        learning_language=learning_language,
        explanation_locale=explanation_locale,
        feedback_mode=feedback_mode,
    )
    system_prompt = PRACTICE_SYSTEM_PROMPT.format(
        learning_language=language_instruction(learning_language)
    )
    return f"{system_prompt}\n\nLANGUAGE CONTRACT (mandatory):\n{language_contract}"


_PRACTICE_FALLBACK_COPY: dict[ExplanationLocale, dict[str, str]] = {
    "en-US": {
        "recommendationGoal": "Write one sentence about today",
        "recommendationReason": "This keeps practice easy to start even when AI is unavailable.",
        "recommendationPrompt": "Write one sentence in English about something that happened today.",
        "recommendationAction": "Write one English sentence.",
        "conversationRecovery": "I hear you. Keep it simple: write one short English sentence, and I will help you make it sound more natural.",
        "feedbackPositive": "You wrote a complete practice attempt.",
        "feedbackFix": "Try making the sentence clearer and more complete.",
        "feedbackRevision": "Rewrite it once in a clearer way.",
        "completionSummary": "Completed a short English practice loop.",
    },
    "zh-CN": {
        "recommendationGoal": "写一句关于今天的英语句子",
        "recommendationReason": "即使 AI 暂时不可用，也能轻松开始练习。",
        "recommendationPrompt": "请用英语写一句今天发生的事。",
        "recommendationAction": "写一句英语句子。",
        "conversationRecovery": "明白。先简单写一句英语短句，我会帮你把它改得更自然。",
        "feedbackPositive": "你完成了一次完整的表达练习。",
        "feedbackFix": "优先把句子表达得更清楚、更完整。",
        "feedbackRevision": "请用更清楚的方式再写一遍。",
        "completionSummary": "完成了一轮简短的英语练习。",
    },
    "zh-TW": {
        "recommendationGoal": "寫一句關於今天的英文句子",
        "recommendationReason": "即使 AI 暫時無法使用，也能輕鬆開始練習。",
        "recommendationPrompt": "請用英文寫一句今天發生的事。",
        "recommendationAction": "寫一句英文句子。",
        "conversationRecovery": "我明白了。先簡單寫一句英文短句，我會幫你改得更自然。",
        "feedbackPositive": "你完成了一次完整的表達練習。",
        "feedbackFix": "試著讓句子更清楚、更完整。",
        "feedbackRevision": "請用更清楚的方式重寫一次。",
        "completionSummary": "完成了一輪簡短的英文練習。",
    },
    "ja-JP": {
        "recommendationGoal": "今日について英語で1文書く",
        "recommendationReason": "AIが利用できないときでも、気軽に練習を始められます。",
        "recommendationPrompt": "今日起きたことについて、英語で1文書いてください。",
        "recommendationAction": "英語で1文書いてください。",
        "conversationRecovery": "わかりました。まず短い英文を1文書いてください。より自然な表現になるようお手伝いします。",
        "feedbackPositive": "最後まで練習文を書くことができました。",
        "feedbackFix": "文をより明確で完全な形にしてみましょう。",
        "feedbackRevision": "よりわかりやすい表現で、もう一度書き直してください。",
        "completionSummary": "短い英語練習を1回完了しました。",
    },
    "ko-KR": {
        "recommendationGoal": "오늘에 관해 영어 문장 한 개 쓰기",
        "recommendationReason": "AI를 사용할 수 없을 때도 부담 없이 연습을 시작할 수 있습니다.",
        "recommendationPrompt": "오늘 있었던 일에 관해 영어로 한 문장을 써 보세요.",
        "recommendationAction": "영어 문장 한 개를 쓰세요.",
        "conversationRecovery": "알겠습니다. 간단한 영어 문장 하나를 써 보세요. 더 자연스럽게 다듬도록 도와드릴게요.",
        "feedbackPositive": "완전한 연습 문장을 작성했습니다.",
        "feedbackFix": "문장을 더 명확하고 완전하게 만들어 보세요.",
        "feedbackRevision": "더 명확한 방식으로 한 번 다시 써 보세요.",
        "completionSummary": "짧은 영어 연습을 한 차례 완료했습니다.",
    },
    "es-419": {
        "recommendationGoal": "Escribe una oración en inglés sobre tu día",
        "recommendationReason": "Así puedes empezar a practicar fácilmente incluso cuando la IA no está disponible.",
        "recommendationPrompt": "Escribe una oración en inglés sobre algo que haya ocurrido hoy.",
        "recommendationAction": "Escribe una oración en inglés.",
        "conversationRecovery": "Te entiendo. Empieza con algo sencillo: escribe una oración breve en inglés y te ayudaré a que suene más natural.",
        "feedbackPositive": "Completaste un intento de práctica.",
        "feedbackFix": "Intenta hacer que la oración sea más clara y completa.",
        "feedbackRevision": "Vuelve a escribirla una vez de forma más clara.",
        "completionSummary": "Completaste una breve ronda de práctica de inglés.",
    },
    "pt-BR": {
        "recommendationGoal": "Escreva uma frase em inglês sobre o seu dia",
        "recommendationReason": "Assim, fica fácil começar a praticar mesmo quando a IA não está disponível.",
        "recommendationPrompt": "Escreva uma frase em inglês sobre algo que aconteceu hoje.",
        "recommendationAction": "Escreva uma frase em inglês.",
        "conversationRecovery": "Entendi. Comece de forma simples: escreva uma frase curta em inglês, e eu ajudarei a deixá-la mais natural.",
        "feedbackPositive": "Você concluiu uma tentativa completa de prática.",
        "feedbackFix": "Tente deixar a frase mais clara e completa.",
        "feedbackRevision": "Reescreva-a uma vez de forma mais clara.",
        "completionSummary": "Você concluiu uma breve rodada de prática de inglês.",
    },
    "fr-FR": {
        "recommendationGoal": "Écrire une phrase en anglais sur votre journée",
        "recommendationReason": "Vous pouvez ainsi commencer facilement à vous entraîner, même lorsque l’IA est indisponible.",
        "recommendationPrompt": "Écrivez une phrase en anglais sur quelque chose qui s’est passé aujourd’hui.",
        "recommendationAction": "Écrivez une phrase en anglais.",
        "conversationRecovery": "Je vous comprends. Faites simple : écrivez une courte phrase en anglais et je vous aiderai à la rendre plus naturelle.",
        "feedbackPositive": "Vous avez rédigé une réponse d’entraînement complète.",
        "feedbackFix": "Essayez de rendre la phrase plus claire et plus complète.",
        "feedbackRevision": "Réécrivez-la une fois de manière plus claire.",
        "completionSummary": "Vous avez terminé une courte séquence d’entraînement en anglais.",
    },
    "de-DE": {
        "recommendationGoal": "Einen englischen Satz über den heutigen Tag schreiben",
        "recommendationReason": "So können Sie auch dann leicht mit dem Üben beginnen, wenn die KI nicht verfügbar ist.",
        "recommendationPrompt": "Schreiben Sie einen englischen Satz über etwas, das heute passiert ist.",
        "recommendationAction": "Schreiben Sie einen englischen Satz.",
        "conversationRecovery": "Ich verstehe. Halten Sie es einfach: Schreiben Sie einen kurzen englischen Satz, und ich helfe Ihnen, ihn natürlicher zu formulieren.",
        "feedbackPositive": "Sie haben einen vollständigen Übungsversuch geschrieben.",
        "feedbackFix": "Versuchen Sie, den Satz klarer und vollständiger zu formulieren.",
        "feedbackRevision": "Schreiben Sie ihn noch einmal klarer.",
        "completionSummary": "Eine kurze Englisch-Übungsrunde wurde abgeschlossen.",
    },
    "ru-RU": {
        "recommendationGoal": "Напишите одно предложение на английском о сегодняшнем дне",
        "recommendationReason": "Так можно легко начать практику, даже если ИИ недоступен.",
        "recommendationPrompt": "Напишите одно предложение на английском о том, что произошло сегодня.",
        "recommendationAction": "Напишите одно предложение на английском.",
        "conversationRecovery": "Понимаю. Начните с простого: напишите короткое предложение на английском, а я помогу сделать его естественнее.",
        "feedbackPositive": "Вы написали полноценный ответ для практики.",
        "feedbackFix": "Попробуйте сделать предложение яснее и полнее.",
        "feedbackRevision": "Перепишите его ещё раз более ясно.",
        "completionSummary": "Короткий цикл практики английского завершён.",
    },
    "ar-SA": {
        "recommendationGoal": "اكتب جملة واحدة بالإنجليزية عن يومك",
        "recommendationReason": "يسهّل هذا بدء التمرين حتى عندما لا يكون الذكاء الاصطناعي متاحًا.",
        "recommendationPrompt": "اكتب جملة واحدة بالإنجليزية عن شيء حدث اليوم.",
        "recommendationAction": "اكتب جملة واحدة بالإنجليزية.",
        "conversationRecovery": "أفهمك. ابدأ ببساطة: اكتب جملة إنجليزية قصيرة، وسأساعدك على جعلها أكثر طبيعية.",
        "feedbackPositive": "كتبت محاولة تدريبية كاملة.",
        "feedbackFix": "حاول أن تجعل الجملة أوضح وأكثر اكتمالًا.",
        "feedbackRevision": "أعد كتابتها مرة واحدة بصورة أوضح.",
        "completionSummary": "أكملت جولة قصيرة من التدريب على الإنجليزية.",
    },
    "hi-IN": {
        "recommendationGoal": "आज के बारे में अंग्रेज़ी में एक वाक्य लिखें",
        "recommendationReason": "इससे AI उपलब्ध न होने पर भी अभ्यास शुरू करना आसान रहता है।",
        "recommendationPrompt": "आज हुई किसी घटना के बारे में अंग्रेज़ी में एक वाक्य लिखें।",
        "recommendationAction": "अंग्रेज़ी में एक वाक्य लिखें।",
        "conversationRecovery": "मैं समझ रहा हूँ। आसान शुरुआत करें: अंग्रेज़ी में एक छोटा वाक्य लिखें, और मैं उसे अधिक स्वाभाविक बनाने में आपकी मदद करूँगा।",
        "feedbackPositive": "आपने अभ्यास का पूरा प्रयास लिखा।",
        "feedbackFix": "वाक्य को अधिक स्पष्ट और पूरा बनाने की कोशिश करें।",
        "feedbackRevision": "इसे एक बार अधिक स्पष्ट तरीके से दोबारा लिखें।",
        "completionSummary": "अंग्रेज़ी अभ्यास का एक छोटा दौर पूरा हुआ।",
    },
    "id-ID": {
        "recommendationGoal": "Tulis satu kalimat bahasa Inggris tentang hari ini",
        "recommendationReason": "Ini memudahkan Anda memulai latihan meskipun AI tidak tersedia.",
        "recommendationPrompt": "Tulis satu kalimat bahasa Inggris tentang sesuatu yang terjadi hari ini.",
        "recommendationAction": "Tulis satu kalimat bahasa Inggris.",
        "conversationRecovery": "Saya mengerti. Mulailah dengan sederhana: tulis satu kalimat pendek dalam bahasa Inggris, lalu saya akan membantu membuatnya terdengar lebih alami.",
        "feedbackPositive": "Anda telah menulis satu percobaan latihan lengkap.",
        "feedbackFix": "Cobalah membuat kalimatnya lebih jelas dan lengkap.",
        "feedbackRevision": "Tulis ulang satu kali dengan cara yang lebih jelas.",
        "completionSummary": "Satu putaran singkat latihan bahasa Inggris telah selesai.",
    },
    "vi-VN": {
        "recommendationGoal": "Viết một câu tiếng Anh về ngày hôm nay",
        "recommendationReason": "Điều này giúp bạn dễ dàng bắt đầu luyện tập ngay cả khi AI không khả dụng.",
        "recommendationPrompt": "Hãy viết một câu tiếng Anh về điều đã xảy ra hôm nay.",
        "recommendationAction": "Viết một câu tiếng Anh.",
        "conversationRecovery": "Tôi hiểu. Hãy bắt đầu đơn giản: viết một câu tiếng Anh ngắn, rồi tôi sẽ giúp bạn diễn đạt tự nhiên hơn.",
        "feedbackPositive": "Bạn đã viết một lượt luyện tập hoàn chỉnh.",
        "feedbackFix": "Hãy thử làm cho câu rõ ràng và đầy đủ hơn.",
        "feedbackRevision": "Hãy viết lại câu đó một lần theo cách rõ ràng hơn.",
        "completionSummary": "Đã hoàn thành một vòng luyện tập tiếng Anh ngắn.",
    },
    "th-TH": {
        "recommendationGoal": "เขียนประโยคภาษาอังกฤษหนึ่งประโยคเกี่ยวกับวันนี้",
        "recommendationReason": "วิธีนี้ช่วยให้เริ่มฝึกได้ง่ายแม้ AI จะไม่พร้อมใช้งาน",
        "recommendationPrompt": "เขียนประโยคภาษาอังกฤษหนึ่งประโยคเกี่ยวกับสิ่งที่เกิดขึ้นวันนี้",
        "recommendationAction": "เขียนประโยคภาษาอังกฤษหนึ่งประโยค",
        "conversationRecovery": "เข้าใจแล้ว เริ่มแบบง่าย ๆ ด้วยการเขียนประโยคภาษาอังกฤษสั้น ๆ หนึ่งประโยค แล้วฉันจะช่วยให้ฟังเป็นธรรมชาติมากขึ้น",
        "feedbackPositive": "คุณเขียนคำตอบฝึกได้ครบถ้วนแล้ว",
        "feedbackFix": "ลองทำให้ประโยคชัดเจนและสมบูรณ์ยิ่งขึ้น",
        "feedbackRevision": "เขียนใหม่อีกครั้งให้ชัดเจนขึ้น",
        "completionSummary": "ฝึกภาษาอังกฤษรอบสั้น ๆ เสร็จแล้ว",
    },
}


def _localized_fallback(context: dict[str, Any], key: str) -> str:
    _learning_language, explanation_locale, feedback_mode = _language_policy(context)
    english = _PRACTICE_FALLBACK_COPY["en-US"][key]
    if feedback_mode == "target" or explanation_locale == "en-US":
        return english

    localized = _PRACTICE_FALLBACK_COPY[explanation_locale][key]
    if feedback_mode == "explanation":
        return localized
    return f"{english}\n{localized}"


if set(_PRACTICE_FALLBACK_COPY) != set(SUPPORTED_LOCALES):
    raise RuntimeError("Practice fallback copy must cover every supported locale")


def _json_object_tool(
    name: str, description: str, properties: dict[str, Any]
) -> dict[str, Any]:
    return {
        "name": name,
        "description": description,
        "parameters": {
            "type": "object",
            "properties": properties,
            "required": list(properties.keys()),
            "additionalProperties": False,
        },
    }


NULLABLE_STRING_SCHEMA = {"anyOf": [{"type": "string"}, {"type": "null"}]}

PRACTICE_RECOMMENDATION_JSON_TOOL = _json_object_tool(
    "return_practice_recommendation",
    "Return a practice task recommendation.",
    {
        "goal": {"type": "string"},
        "why_this_task": {"type": "string"},
        "starter_prompt": {"type": "string"},
        "expected_user_action": {"type": "string"},
        "difficulty": {"type": "string", "enum": ["easy", "core", "stretch"]},
        "feedback_style": {"type": "string"},
        "next_step_policy": {"type": "string"},
    },
)

PRACTICE_TURN_JSON_TOOL = _json_object_tool(
    "return_practice_turn_decision",
    "Return the next practice conversation turn decision.",
    {
        "assistant_message": {"type": "string"},
        "next_action": {"type": "string"},
        "context_used": {"type": "array", "items": {"type": "string"}},
        "loop_state": {"type": "object"},
        "suggested_memory_candidates": {
            "type": "array",
            "items": {"type": "object"},
        },
        "session_summary": NULLABLE_STRING_SCHEMA,
    },
)

PRACTICE_FEEDBACK_JSON_TOOL = _json_object_tool(
    "return_practice_feedback",
    "Return concise feedback for one learner answer.",
    {
        "positive_note": {"type": "string"},
        "one_priority_fix": {"type": "string"},
        "natural_version": {"type": "string"},
        "revision_prompt": {"type": "string"},
        "optional_deep_dive": NULLABLE_STRING_SCHEMA,
        "suggested_memory_candidates": {
            "type": "array",
            "items": {"type": "object"},
        },
    },
)

PRACTICE_SESSION_SUMMARY_JSON_TOOL = _json_object_tool(
    "return_practice_session_summary",
    "Return a summary of the completed practice session.",
    {
        "session_summary": {"type": "string"},
        "skills_practiced": {"type": "array", "items": {"type": "string"}},
        "usable_expressions": {"type": "array", "items": {"type": "string"}},
        "suggested_review_points": {
            "type": "array",
            "items": {"type": "object"},
        },
        "next_recommendation": NULLABLE_STRING_SCHEMA,
        "memory_candidates": {"type": "array", "items": {"type": "object"}},
    },
)

PRACTICE_MEMORY_CANDIDATES_JSON_TOOL = _json_object_tool(
    "return_practice_memory_candidates",
    "Return reusable future recommendation memories.",
    {
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string"},
                    "content": {"type": "string"},
                    "confidence": {"type": "number"},
                },
            },
        }
    },
)


class PracticeAIService:
    async def _complete_json(
        self,
        *,
        messages: list[dict[str, str]],
        max_tokens: int | None = None,
        temperature: float | None = None,
        json_tool: dict[str, Any] | None = None,
    ) -> str:
        return await llm_service.create_primary_json_completion(
            messages=messages,
            max_tokens=max_tokens,
            temperature=temperature,
            json_tool=json_tool,
            empty_content_retries=1,
        )

    async def recommend_task(
        self,
        *,
        request: PracticeRecommendRequest,
        context: dict[str, Any],
    ) -> PracticeRecommendation:
        payload = {
            "quick_action": request.quick_action,
            "check_in": request.check_in,
            "context": context,
            "required_shape": {
                "goal": "string",
                "why_this_task": "string",
                "starter_prompt": "string",
                "expected_user_action": "string",
                "difficulty": "easy|core|stretch",
                "feedback_style": "light",
                "next_step_policy": "minimum_then_optional",
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=800,
                temperature=0.4,
                json_tool=PRACTICE_RECOMMENDATION_JSON_TOOL,
            )
            return PracticeRecommendation.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return self.fallback_recommendation(context)

    def fallback_recommendation(
        self, context: dict[str, Any] | None = None
    ) -> PracticeRecommendation:
        context = context or {}
        return PracticeRecommendation(
            goal=_localized_fallback(context, "recommendationGoal"),
            why_this_task=_localized_fallback(context, "recommendationReason"),
            starter_prompt=_localized_fallback(context, "recommendationPrompt"),
            expected_user_action=_localized_fallback(context, "recommendationAction"),
            difficulty="easy",
            feedback_style="light",
            next_step_policy="minimum_then_optional",
        )

    async def generate_conversation_turn(
        self,
        *,
        user_message: str,
        session_context: dict[str, Any],
        client_intent: str | None = None,
    ) -> PracticeTurnDecision:
        payload = {
            "user_message": user_message,
            "client_intent": client_intent,
            "session_context": session_context,
            "instruction": (
                "Respond as the next natural chat turn. Keep the learning loop closed "
                "without exposing a fixed UI stepper. If the user writes English, give one "
                "useful correction or follow-up. If the user writes in a support language, "
                "understand the intent and steer them back toward producing useful English."
            ),
            "required_shape": {
                "assistant_message": "string",
                "next_action": "ask_user|give_feedback|request_revision|scaffold|recap|recommend_next|complete_session",
                "context_used": ["string"],
                "loop_state": {},
                "suggested_memory_candidates": [],
                "session_summary": "string|null",
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(session_context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=1000,
                temperature=0.45,
                json_tool=PRACTICE_TURN_JSON_TOOL,
            )
            return PracticeTurnDecision.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return PracticeTurnDecision(
                assistant_message=_localized_fallback(
                    session_context, "conversationRecovery"
                ),
                next_action="ask_user",
                context_used=[],
                loop_state={"fallback": True},
                suggested_memory_candidates=[],
                session_summary=None,
            )

    async def generate_feedback(
        self,
        *,
        user_input: str,
        prompt: str | None,
        context: dict[str, Any],
    ) -> PracticeAIFeedback:
        payload = {
            "prompt": prompt,
            "user_input": user_input,
            "context": context,
            "required_shape": {
                "positive_note": "string",
                "one_priority_fix": "string",
                "natural_version": "string",
                "revision_prompt": "string",
                "optional_deep_dive": "string|null",
                "suggested_memory_candidates": [],
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=1000,
                temperature=0.3,
                json_tool=PRACTICE_FEEDBACK_JSON_TOOL,
            )
            return PracticeAIFeedback.model_validate_json(content)
        except (RuntimeError, ValidationError, json.JSONDecodeError, ValueError):
            return PracticeAIFeedback(
                positive_note=_localized_fallback(context, "feedbackPositive"),
                one_priority_fix=_localized_fallback(context, "feedbackFix"),
                natural_version=user_input,
                revision_prompt=_localized_fallback(context, "feedbackRevision"),
                optional_deep_dive=None,
                suggested_memory_candidates=[],
            )

    async def complete_session_summary(
        self,
        session_context: dict[str, Any],
    ) -> dict[str, Any]:
        payload = {
            "session_context": session_context,
            "required_shape": {
                "session_summary": "string",
                "skills_practiced": [],
                "usable_expressions": [],
                "suggested_review_points": [],
                "next_recommendation": "string|null",
                "memory_candidates": [],
            },
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(session_context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=1000,
                temperature=0.3,
                json_tool=PRACTICE_SESSION_SUMMARY_JSON_TOOL,
            )
            parsed = json.loads(content)
            if not isinstance(parsed, dict):
                raise ValueError("completion summary must be an object")
            required = {
                "session_summary",
                "skills_practiced",
                "usable_expressions",
                "suggested_review_points",
                "next_recommendation",
                "memory_candidates",
            }
            if not required.issubset(parsed):
                raise ValueError("completion summary is missing required keys")
            parsed["suggested_review_points"] = normalize_suggested_review_points(
                parsed.get("suggested_review_points")
            )
            return parsed
        except (RuntimeError, json.JSONDecodeError, ValueError, TypeError):
            return self.fallback_completion_summary(session_context)

    def fallback_completion_summary(
        self, session_context: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        session_context = session_context or {}
        return {
            "session_summary": _localized_fallback(
                session_context, "completionSummary"
            ),
            "skills_practiced": [],
            "usable_expressions": [],
            "suggested_review_points": [],
            "next_recommendation": None,
            "memory_candidates": [],
        }

    async def extract_memory_candidates(
        self,
        session_context: dict[str, Any],
    ) -> list[dict[str, Any]]:
        payload = {
            "session_context": session_context,
            "instruction": "Extract only reusable future recommendation memories.",
            "required_shape": [
                {"kind": "string", "content": "string", "confidence": 0.5}
            ],
        }
        try:
            content = await self._complete_json(
                messages=[
                    {"role": "system", "content": _system_prompt(session_context)},
                    {
                        "role": "user",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                ],
                max_tokens=700,
                temperature=0.2,
                json_tool=PRACTICE_MEMORY_CANDIDATES_JSON_TOOL,
            )
            parsed = json.loads(content)
            if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
                parsed = parsed["items"]
            if not isinstance(parsed, list):
                raise ValueError("memory candidates must be a list")
            return [item for item in parsed if isinstance(item, dict)]
        except (RuntimeError, json.JSONDecodeError, ValueError, TypeError):
            return []


practice_ai_service = PracticeAIService()
