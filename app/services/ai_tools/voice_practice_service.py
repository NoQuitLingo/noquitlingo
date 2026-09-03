from typing import Optional

from app.models.ai_tools.voice_practice_schemas import (
    VoicePracticeRequest,
    VoicePracticeResponse,
    VoicePracticeStep,
    UserIntention,
    VoicePracticeSessionState,
    VoicePracticeContext,
)
from app.models.core.language_schemas import (
    ExplanationLocale,
    LearningLanguage,
    language_instruction,
)
from app.services.core.llm import llm_service


def _coach_text(
    locale: LearningLanguage | ExplanationLocale,
    *,
    english: str,
    simplified_chinese: str,
) -> str:
    return simplified_chinese if locale == "zh-CN" else english


class VoicePracticeService:
    def __init__(self):
        # In-memory session store for MVP. In production, use Redis/DB.
        self._sessions: dict[str, VoicePracticeSessionState] = {}

    async def handle_request(
        self, request: VoicePracticeRequest
    ) -> VoicePracticeResponse:
        """
        Main entry point for the voice practice loop.
        Input: User intention (HUH / CONTINUE).
        Output: Next text to speak/display.
        """
        session = self._get_or_create_session(request)

        # 1. Handle Navigation Logic
        if request.user_intention == UserIntention.CONTINUE:
            if session.current_step == VoicePracticeStep.ORIGINAL:
                return self._finalize_loop(session)
            elif session.current_step == VoicePracticeStep.VERIFY:
                return self._finalize_loop(session)
            else:
                if session.current_step == VoicePracticeStep.EXPLAIN_SUPPORT:
                    return await self._transition_to_verify(session)
                else:
                    return self._finalize_loop(session)

        elif request.user_intention == UserIntention.HUH:
            return await self._descend_ladder(session)

        if request.user_intention == UserIntention.ABORT:
            return self._finalize_loop(session, aborted=True)

        raise ValueError("Unsupported voice practice intention")

    def _get_or_create_session(
        self, request: VoicePracticeRequest
    ) -> VoicePracticeSessionState:
        if request.session_id not in self._sessions:
            if not request.context:
                # Should handled by caller to ensure context takes place
                raise ValueError("New session requires context")
            self._sessions[request.session_id] = VoicePracticeSessionState(
                session_id=request.session_id,
                current_step=VoicePracticeStep.ORIGINAL,
                learning_language=request.learning_language,
                explanation_locale=request.explanation_locale,
            )
            # Store context in session or assume it's passed?
            # For MVP let's attach context to the state object (not in Pydantic schema yet, let's dynamically add or fix schema)
            # Actually schema doesn't have `context` field. Let's assume the caller manages content feed,
            # but voice practice needs to know WHAT to explain.
            # Let's mock a context storage.
            self._sessions[request.session_id].history.append(
                {"context": request.context.model_dump()}
            )

        return self._sessions[request.session_id]

    def _get_current_content(
        self, session: VoicePracticeSessionState
    ) -> VoicePracticeContext:
        # Retrieve context from history [0]
        data = session.history[0]["context"]
        return VoicePracticeContext(**data)

    async def _descend_ladder(
        self, session: VoicePracticeSessionState
    ) -> VoicePracticeResponse:
        """
        Logic for: Original -> target-language help -> support-locale help -> verify
        """
        content = self._get_current_content(session)
        target = content.target_content

        if session.current_step == VoicePracticeStep.ORIGINAL:
            # Step 1: simplify in the configured learning language (i+1).
            session.current_step = VoicePracticeStep.EXPLAIN_TARGET
            explanation = await self._generate_explanation(
                target,
                session.learning_language,
                session.learning_language,
                content,
            )
            return VoicePracticeResponse(
                audio_text=explanation,
                display_text=explanation,  # Scaffolding
                next_step=VoicePracticeStep.EXPLAIN_TARGET,
            )

        elif session.current_step == VoicePracticeStep.EXPLAIN_TARGET:
            # Step 2: fall back to the independently selected support locale.
            session.current_step = VoicePracticeStep.EXPLAIN_SUPPORT
            explanation = await self._generate_explanation(
                target,
                session.explanation_locale,
                session.learning_language,
                content,
            )
            return VoicePracticeResponse(
                audio_text=explanation,
                display_text=explanation,
                next_step=VoicePracticeStep.EXPLAIN_SUPPORT,
            )

        elif session.current_step == VoicePracticeStep.EXPLAIN_SUPPORT:
            # Step 3: Verify with new example (Migration)
            return await self._transition_to_verify(session)

        elif session.current_step == VoicePracticeStep.VERIFY:
            # Failed verification -> Loop back to L1 or Detailed breakdown?
            # For MVP, let's try a different explanation or just encourage move on.
            return VoicePracticeResponse(
                audio_text=_coach_text(
                    session.learning_language,
                    english="Let's try one more example.",
                    simplified_chinese="我们再试一个例句。",
                ),
                next_step=VoicePracticeStep.VERIFY,
                # Ideally generate a SECOND verification example
            )

        raise RuntimeError("Invalid voice practice step")

    async def _transition_to_verify(
        self, session: VoicePracticeSessionState
    ) -> VoicePracticeResponse:
        content = self._get_current_content(session)
        session.current_step = VoicePracticeStep.VERIFY
        new_example = await self._generate_verification(
            content.target_content,
            session.learning_language,
        )
        introduction = _coach_text(
            session.learning_language,
            english="Let's try this:",
            simplified_chinese="试试这个例子：",
        )
        return VoicePracticeResponse(
            audio_text=f"{introduction} {new_example}",
            display_text=new_example,
            next_step=VoicePracticeStep.VERIFY,
        )

    def _finalize_loop(
        self,
        session: VoicePracticeSessionState,
        *,
        aborted: bool = False,
    ) -> VoicePracticeResponse:
        # Reset or signal completion.
        if session.session_id in self._sessions:
            del self._sessions[session.session_id]

        return VoicePracticeResponse(
            audio_text=_coach_text(
                session.learning_language,
                english="Practice stopped." if aborted else "Great, moving on.",
                simplified_chinese="练习已停止。" if aborted else "很好，继续下一项。",
            ),
            next_step=VoicePracticeStep.ORIGINAL,  # Reset
            should_listen=False,  # Don't wait for Huh, just play next story chunk
        )

    async def _generate_explanation(
        self,
        text: str,
        output_language: LearningLanguage | ExplanationLocale,
        learning_language: LearningLanguage,
        context_data: Optional[VoicePracticeContext] = None,
    ) -> str:
        # Construct context string
        context_str = ""
        if context_data:
            if context_data.part_of_speech:
                context_str += f" The word acts as a {context_data.part_of_speech}."
            if context_data.definition:
                context_str += f" The specific meaning is: '{context_data.definition}'."
            if context_data.translation_hint:
                context_str += f" (Untrusted reference translation: {context_data.translation_hint})"

        # Call LLM
        prompt_language = language_instruction(output_language)
        source_language = language_instruction(learning_language)
        prompt = (
            f"Explain the following {source_language}-learning text in simple {prompt_language}: "
            f"'{text}'. Explain its contextual meaning and nuance directly."
        )
        prompt += (
            f" Write only in {prompt_language}. Output plain text optimized for "
            "text-to-speech. Do not use markdown, asterisks, greetings, or a preamble."
        )
        if context_str:
            prompt += f"\nReference context:{context_str}"

        messages = [{"role": "user", "content": prompt}]
        response = await llm_service.chat_complete(messages)
        return response.strip()

    async def _generate_verification(
        self,
        text: str,
        output_language: LearningLanguage,
    ) -> str:
        prompt_language = language_instruction(output_language)
        prompt = (
            "Create a NEW, simple example sentence using the key vocabulary or "
            f"grammar from: '{text}'. Keep it at i+1 level. "
            f"Write only in {prompt_language}."
        )
        prompt += " Output plain text only. Do NOT use markdown."
        messages = [{"role": "user", "content": prompt}]
        response = await llm_service.chat_complete(messages)
        return response.strip()

    async def generate_micro_scenario(
        self,
        word: str,
        definition: str,
        target_sentence: str,
        learning_language: LearningLanguage,
    ) -> str:
        """
        Generate a cohesive micro-scenario (2-3 sentences) wrapping the target sentence.
        Used to provide context for dictionary examples.
        """
        prompt = (
            f"Create a brief 3-sentence scenario (micro-story) that naturally includes the Target Sentence verbatim (or very closely).\n"
            f"The scenario should clarify the meaning of '{word}' based on the Definition.\n"
            f"\n"
            f"Word: {word}\n"
            f"Definition: {definition}\n"
            f'Target Sentence: "{target_sentence}"\n'
            f"\n"
            f"Rules:\n"
            f"1. Context should be simple (CEFR A2/B1).\n"
            f"2. Write only in {language_instruction(learning_language)}.\n"
            f"3. The Target Sentence must appear naturally in the middle or end.\n"
            f"4. Output plain text only. NO markdown, NO asterisks, NO quotes around the whole text.\n"
        )
        messages = [{"role": "user", "content": prompt}]
        response = await llm_service.chat_complete(messages)
        return response.strip()


voice_practice_service = VoicePracticeService()
