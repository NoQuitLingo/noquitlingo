from fastapi import APIRouter, UploadFile, File, Form, WebSocket, HTTPException, Depends
from fastapi.responses import StreamingResponse
from app.services.voice.voice_lab import get_voice_lab_service
from app.core.utils import validate_input
from app.api.deps.auth import get_current_user_id
from app.api.security.websocket_auth import require_websocket_auth
import logging

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/voice-lab", tags=["voice-lab"])


@router.get("/config")
async def get_config(user_id: str = Depends(get_current_user_id)):
    """Get available providers, voices, and models."""
    _ = user_id
    try:
        return get_voice_lab_service().get_all_configs()
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Config Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal processing error")


@router.post("/tts")
async def tts_endpoint(
    provider: str = Form(...),
    text: str = Form(...),
    voice_id: str = Form(...),
    model: str = Form("default"),
    user_id: str = Depends(get_current_user_id),
):
    """Generate speech from text."""
    _ = user_id
    # Input validation
    validate_input(text, field_name="Text")
    validate_input(voice_id, field_name="Voice ID")

    try:
        logger.info(f"TTS Request: {provider} - {voice_id}")
        svc = get_voice_lab_service().get_provider(provider)

        async def audio_gen():
            try:
                async for chunk in svc.tts(text, voice_id, model):
                    yield chunk
            except Exception as e:
                logger.error(f"TTS Streaming Error: {e}")
                # We can't change HTTP status since stream started, but we stop yielding.

        # Return audio/mpeg as generic container, checking if wav needed for Google
        media_type = "audio/mpeg"
        if provider == "google":
            media_type = "audio/wav"

        return StreamingResponse(
            audio_gen(),
            media_type=media_type,
            headers={"X-Accel-Buffering": "no"},
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"TTS Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal processing error")


@router.post("/stt")
async def stt_endpoint(
    provider: str = Form(...),
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Transcribe audio file."""
    _ = user_id
    try:
        logger.info(f"STT Request: {provider}")
        svc = get_voice_lab_service().get_provider(provider)
        content = await file.read()
        text = await svc.stt(content)
        return {"text": text}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"STT Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal processing error")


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
        logger.info(f"Assessment Request: {provider}")
        svc = get_voice_lab_service().get_provider(provider)
        content = await file.read()

        # Call assess method

        result = await svc.assess(content, reference_text)
        return result
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Assessment Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal processing error")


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

        logger.info(f"LLM Loop Request: {text[:50]}...")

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
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"LLM Loop Error: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal processing error")
