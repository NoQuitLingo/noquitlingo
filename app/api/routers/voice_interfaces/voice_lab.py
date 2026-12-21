import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, WebSocket

from app.api.deps.auth import get_current_user_id
from app.api.security.websocket_auth import require_websocket_auth
from app.core.utils import validate_input
from app.language_core import DEFAULT_LEARNING_LANGUAGE, resolve_capability
from app.services.core.observability import ApplicationError, log_event
from app.services.voice.voice_lab import get_voice_lab_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/voice-lab", tags=["voice-lab"])


def _internal_error(operation: str) -> ApplicationError:
    return ApplicationError(
        code="VOICE_LAB_INTERNAL_ERROR",
        status_code=500,
        safe_message="Internal processing error",
        diagnostic_fields={"operation": operation},
    )


@router.get("/config")
async def get_config(user_id: str = Depends(get_current_user_id)):
    """Get available providers, voices, and models."""
    _ = user_id
    try:
        return get_voice_lab_service().get_all_configs()
    except (ApplicationError, HTTPException):
        raise
    except Exception as exc:
        raise _internal_error("config") from exc


@router.post("/stt")
async def stt_endpoint(
    provider: str = Form(...),
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Transcribe audio file."""
    _ = user_id
    try:
        log_event(
            logger,
            "voice_lab.stt.requested",
            fields={"provider": provider},
        )
        svc = get_voice_lab_service().get_provider(provider)
        content = await file.read()
        text = await svc.stt(content)
        return {"text": text}
    except (ApplicationError, HTTPException):
        raise
    except Exception as exc:
        raise _internal_error("stt") from exc


@router.post("/assess")
async def assess_endpoint(
    provider: str = Form("mock"),
    reference_text: str = Form(...),
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Assess pronunciation quality."""
    _ = user_id
    # Input validation
    validate_input(reference_text, field_name="Reference Text")

    try:
        log_event(
            logger,
            "voice_lab.assessment.requested",
            fields={"provider": provider},
        )
        svc = get_voice_lab_service().get_provider(provider)
        # This diagnostic route has no language selector. No production
        # provider currently declares a scorer for the legacy English task.
        reason = resolve_capability(
            "scoring",
            DEFAULT_LEARNING_LANGUAGE,
            {"scorer"} if DEFAULT_LEARNING_LANGUAGE in svc.scoring_languages else set(),
        )
        if reason:
            raise HTTPException(status_code=501, detail=reason)
        return await svc.assess(await file.read(), reference_text)
    except (ApplicationError, HTTPException):
        raise
    except Exception as exc:
        raise _internal_error("assessment") from exc


@router.websocket("/live/{provider}")
async def websocket_live(websocket: WebSocket, provider: str):
    """
    Experimental Live Proxy.
    Currently just establishes connection to verify routing.
    Full implementation requires robust bidirectional WS proxying.
    """
    user_id = await require_websocket_auth(websocket)
    if not user_id:
        return

    await websocket.accept()
    await websocket.send_json(
        {"type": "status", "content": f"Connected to {provider} Lab Proxy (Echo Mode)"}
    )

    try:
        while True:
            # Simple Echo for connectivity test
            data = await websocket.receive_text()  # Or bytes
            await websocket.send_json(
                {"type": "transcript", "content": f"Echo: {data}"}
            )
    except Exception as e:
        logger.warning(f"WS Error: {e}")
    finally:
        await websocket.close()


@router.post("/llm")
async def llm_endpoint(
    text: str = Form(...),
    model: str = Form(None),
    user_id: str = Depends(get_current_user_id),
):
    """
    Simple LLM wrapper for Voice Lab Conversation Loop.
    """
    # Input validation
    _ = user_id
    validate_input(text, field_name="Input Text")

    try:
        from app.services.core.llm import llm_service

        log_event(
            logger,
            "voice_lab.llm.requested",
            fields={"model": model, "text_chars": len(text)},
        )

        # Simple prompt
        messages = [
            {
                "role": "system",
                "content": "You are a helpful AI assistant in a voice lab test. Keep responses concise and conversational.",
            },
            {"role": "user", "content": text},
        ]

        response = await llm_service.chat_complete(messages, model=model)
        return {"text": response}
    except (ApplicationError, HTTPException):
        raise
    except Exception as exc:
        raise _internal_error("llm") from exc
