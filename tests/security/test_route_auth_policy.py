from pathlib import Path

from scripts.security.route_auth_audit import analyze_source


def test_sensitive_router_paths_require_auth_dependencies():
    source = """
from fastapi import APIRouter

router = APIRouter(prefix=\"/api/voice-lab\")

@router.post(\"/tts\")
async def tts_endpoint(payload: dict):
    return {\"ok\": True}
"""
    violations = analyze_source(source, Path("/tmp/test_router.py"))

    assert len(violations) == 1
    assert violations[0].route == "/api/voice-lab/tts"


def test_sensitive_router_paths_pass_with_auth_dependency():
    source = """
from fastapi import APIRouter, Depends
from app.api.security.auth_deps import require_current_user

router = APIRouter(prefix=\"/api/voice-practice\")

@router.get(\"/word-examples\")
async def get_examples(current_user=Depends(require_current_user)):
    return {\"ok\": True}
"""
    violations = analyze_source(source, Path("/tmp/test_router.py"))
    assert violations == []


def test_sensitive_websocket_paths_require_websocket_guard():
    source = """
from fastapi import APIRouter, WebSocket

router = APIRouter(prefix=\"/api/aui/ws\")

@router.websocket(\"/story\")
async def ws_story(websocket: WebSocket):
    await websocket.accept()
"""
    violations = analyze_source(source, Path("/tmp/test_router.py"))

    assert len(violations) == 1
    assert violations[0].route == "/api/aui/ws/story"
