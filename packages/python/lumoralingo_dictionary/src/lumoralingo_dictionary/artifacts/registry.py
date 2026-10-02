from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable, Mapping, TypeVar
from urllib.parse import urlparse

from lumoralingo_dictionary.artifacts.reader import DictionaryArtifactReader
from lumoralingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION
from lumoralingo_dictionary.runtime.cache import BoundedResultCache
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryResourceLookupResponse,
    DictionarySourceDetail,
    DictionarySourceListResponse,
    DictionarySourceSummary,
    validate_source_id,
)


class DictionarySourceNotFoundError(KeyError):
    pass


class DictionarySourceCapabilityError(LookupError):
    pass


LOCAL_HTML_SOURCE_KINDS = {"local", "custom"}
T = TypeVar("T")


@dataclass(frozen=True)
class _SourceState:
    manifest: DictionaryArtifactManifest
    manifest_path: Path
    db_path: Path
    status: str
    status_detail: str | None = None

    @property
    def reader(self) -> DictionaryArtifactReader | None:
        if self.status != "ready":
            return None
        return DictionaryArtifactReader(self.manifest, self.db_path)


class DictionarySourceRegistry:
    def __init__(
        self,
        artifact_dir: str | Path,
        cache_max_size: int = 500,
        source_concurrency_limit: int = 0,
        source_concurrency_limits: Mapping[str, int] | None = None,
        require_registry: bool = False,
    ):
        self.artifact_dir = Path(artifact_dir)
        self.require_registry = bool(require_registry)
        self.source_concurrency_limit = max(0, int(source_concurrency_limit or 0))
        self.source_concurrency_limits = {
            validate_source_id(source_id): int(limit)
            for source_id, limit in (source_concurrency_limits or {}).items()
            if int(limit) > 0
        }
        self._sources: dict[str, _SourceState] = {}
        self._cache: BoundedResultCache[tuple[str, str], DictionaryLookupResponse] = (
            BoundedResultCache(max_size=cache_max_size)
        )
        self._html_cache: BoundedResultCache[
            tuple[str, str], DictionaryHtmlLookupResponse
        ] = BoundedResultCache(max_size=cache_max_size)
        self._json_cache: BoundedResultCache[tuple[str, str], bytes] = (
            BoundedResultCache(max_size=cache_max_size)
        )
        self._inflight: dict[
            tuple[str, str], asyncio.Task[DictionaryLookupResponse]
        ] = {}
        self._html_inflight: dict[
            tuple[str, str], asyncio.Task[DictionaryHtmlLookupResponse]
        ] = {}
        self._json_inflight: dict[tuple[str, str], asyncio.Task[bytes]] = {}
        self._source_semaphores: dict[str, asyncio.Semaphore] = {}
        self._load_lock = asyncio.Lock()
        self._loaded = False

    async def load(self) -> None:
        if self._loaded:
            return
        async with self._load_lock:
            if self._loaded:
                return
            self._sources = await asyncio.to_thread(self._load_sources)
            self._loaded = True

    def _load_sources(self) -> dict[str, _SourceState]:
        sources: dict[str, _SourceState] = {}
        for manifest_path in self._discover_manifest_paths():
            state = self._load_manifest_state(manifest_path)
            sources[state.manifest.source_id] = state
        return sources

    async def reload(self) -> None:
        async with self._load_lock:
            self.invalidate()
            self._sources = await asyncio.to_thread(self._load_sources)
            self._loaded = True

    def invalidate(self) -> None:
        self._loaded = False
        self._sources = {}
        self._cache.clear()
        self._html_cache.clear()
        self._json_cache.clear()
        self._inflight.clear()
        self._html_inflight.clear()
        self._json_inflight.clear()
        self._source_semaphores.clear()

    async def list_sources(self) -> DictionarySourceListResponse:
        await self.load()
        return DictionarySourceListResponse(
            items=[self._summary(state) for state in self._sources.values()]
        )

    async def get_source(self, source_id: str) -> DictionarySourceDetail:
        await self.load()
        state = self._get_state(source_id)
        summary = self._summary(state)
        return DictionarySourceDetail(
            **summary.model_dump(),
            source_hash=state.manifest.source_hash,
            compiler_version=state.manifest.compiler_version,
            parser_version=state.manifest.parser_version,
            metadata=state.manifest.metadata,
            status_detail=state.status_detail,
        )

    async def get_artifact_path(self, source_id: str) -> Path:
        """Resolve a local artifact for offline tooling, never an HTTP payload.

        Tooling must share registry discovery, including nested bundles and
        manifest filenames, instead of assuming root/source_id/dictionary.db.
        The returned path may be missing; callers must fail validation then.
        """
        await self.load()
        return self._get_state(source_id).db_path

    async def lookup(self, source_id: str, word: str) -> DictionaryLookupResponse:
        await self.load()
        state = self._get_state(source_id)
        if state.status != "ready" or state.reader is None:
            return DictionaryLookupResponse(
                source_id=state.manifest.source_id,
                word=word,
                found=False,
                artifact_version=state.manifest.artifact_version,
            )

        key = (source_id, _lookup_cache_word(word))
        cached = self._cache.get(key)
        if cached is not None:
            return cached

        existing = self._inflight.get(key)
        if existing is not None:
            return await existing

        task = asyncio.create_task(
            self._run_source_operation(
                source_id,
                lambda: state.reader.lookup(word),
            )
        )
        self._inflight[key] = task
        try:
            result = await task
        finally:
            self._inflight.pop(key, None)
        result = await self._resolve_empty_cross_reference(source_id, word, result)
        self._cache.set(key, result)
        return result

    async def lookup_response_json_bytes(self, source_id: str, word: str) -> bytes:
        await self.load()
        state = self._get_state(source_id)
        if state.status != "ready" or state.reader is None:
            return (
                DictionaryLookupResponse(
                    source_id=state.manifest.source_id,
                    word=word,
                    found=False,
                    artifact_version=state.manifest.artifact_version,
                )
                .model_dump_json()
                .encode("utf-8")
            )

        key = (source_id, _lookup_cache_word(word))
        cached = self._json_cache.get(key)
        if cached is not None:
            return cached

        existing = self._json_inflight.get(key)
        if existing is not None:
            return await existing

        task = asyncio.create_task(
            self._run_source_operation(
                source_id,
                lambda: state.reader.lookup_response_json_bytes(word),
            )
        )
        self._json_inflight[key] = task
        try:
            result = await task
        finally:
            self._json_inflight.pop(key, None)
        if _lookup_response_needs_cross_reference_resolution(result):
            result = (
                (await self.lookup(source_id, word)).model_dump_json().encode("utf-8")
            )
        self._json_cache.set(key, result)
        return result

    async def warmup_entry_cache(
        self,
        words: list[str],
        *,
        source_ids: list[str] | None = None,
        concurrency: int = 8,
    ) -> dict[str, Any]:
        await self.load()
        warmup_words = _normalize_warmup_words(words)
        selected_sources = self._warmup_source_ids(source_ids)
        result: dict[str, Any] = {
            "requested_word_count": len(warmup_words),
            "source_count": len(selected_sources),
            "attempt_count": len(warmup_words) * len(selected_sources),
            "warmed_count": 0,
            "found_count": 0,
            "miss_count": 0,
            "error_count": 0,
            "sources": {
                source_id: {
                    "attempt_count": len(warmup_words),
                    "warmed_count": 0,
                    "found_count": 0,
                    "miss_count": 0,
                    "error_count": 0,
                    "errors": [],
                }
                for source_id in selected_sources
            },
        }
        if not warmup_words or not selected_sources:
            return result

        semaphore = asyncio.Semaphore(max(1, int(concurrency or 1)))

        async def _warm_one(source_id: str, word: str) -> dict[str, Any]:
            async with semaphore:
                try:
                    payload = await self.lookup_response_json_bytes(source_id, word)
                    data = json.loads(payload)
                    return {
                        "source_id": source_id,
                        "word": word,
                        "ok": True,
                        "found": bool(data.get("found")),
                    }
                except Exception as exc:
                    return {
                        "source_id": source_id,
                        "word": word,
                        "ok": False,
                        "error": str(exc),
                    }

        outcomes = await asyncio.gather(
            *(
                _warm_one(source_id, word)
                for source_id in selected_sources
                for word in warmup_words
            )
        )
        for outcome in outcomes:
            source = result["sources"][outcome["source_id"]]
            if not outcome["ok"]:
                result["error_count"] += 1
                source["error_count"] += 1
                source["errors"].append(
                    {"word": outcome["word"], "error": outcome["error"]}
                )
                continue
            result["warmed_count"] += 1
            source["warmed_count"] += 1
            if outcome["found"]:
                result["found_count"] += 1
                source["found_count"] += 1
            else:
                result["miss_count"] += 1
                source["miss_count"] += 1
        return result

    async def lookup_html(
        self, source_id: str, word: str
    ) -> DictionaryHtmlLookupResponse:
        await self.load()
        state = self._get_state(source_id)
        if not self._allows_local_html_lookup(state.manifest):
            raise DictionarySourceCapabilityError(source_id)
        if state.status != "ready" or state.reader is None:
            return DictionaryHtmlLookupResponse(
                source_id=state.manifest.source_id,
                word=word,
                found=False,
                artifact_version=state.manifest.artifact_version,
            )

        key = (source_id, _lookup_cache_word(word))
        cached = self._html_cache.get(key)
        if cached is not None:
            return cached

        existing = self._html_inflight.get(key)
        if existing is not None:
            return await existing

        task = asyncio.create_task(
            self._run_source_operation(
                source_id,
                lambda: state.reader.lookup_html(word),
            )
        )
        self._html_inflight[key] = task
        try:
            result = await task
        finally:
            self._html_inflight.pop(key, None)
        self._html_cache.set(key, result)
        return result

    async def lookup_resource(
        self, source_id: str, path: str
    ) -> DictionaryResourceLookupResponse:
        await self.load()
        state = self._get_state(source_id)
        if not self._allows_local_resource_lookup(state.manifest):
            raise DictionarySourceCapabilityError(source_id)
        if state.status != "ready" or state.reader is None:
            return DictionaryResourceLookupResponse(
                source_id=state.manifest.source_id,
                path=path,
                found=False,
            )
        return await self._run_source_operation(
            source_id,
            lambda: state.reader.lookup_resource(path),
        )

    async def _run_source_operation(
        self,
        source_id: str,
        operation: Callable[[], Awaitable[T]],
    ) -> T:
        semaphore = self._source_semaphore(source_id)
        if semaphore is None:
            return await operation()
        async with semaphore:
            return await operation()

    async def _resolve_empty_cross_reference(
        self,
        source_id: str,
        word: str,
        result: DictionaryLookupResponse,
    ) -> DictionaryLookupResponse:
        if not _entry_needs_cross_reference_resolution(result):
            return result

        link = result.entry.links[0]  # type: ignore[union-attr]
        target_word = _cross_reference_target_word(link)
        target_sense_index = _cross_reference_target_sense_index(link)
        if not target_word or _lookup_cache_word(target_word) == _lookup_cache_word(
            word
        ):
            return result

        target_result = await self.lookup(source_id, target_word)
        if not target_result.found or target_result.entry is None:
            return result

        target_entry = target_result.entry
        resolved_senses = target_entry.senses
        if target_sense_index is not None:
            resolved_senses = [
                sense
                for sense in target_entry.senses
                if sense.index == target_sense_index
            ]
        if not resolved_senses:
            return result

        resolved_entry = result.entry.model_copy(deep=True)  # type: ignore[union-attr]
        resolved_entry.senses = resolved_senses
        resolved_entry.definitions = [
            definition for sense in resolved_senses for definition in sense.definitions
        ]
        resolved_entry.translations = [
            translation
            for sense in resolved_senses
            for translation in sense.translations
        ]
        resolved_entry.examples = [
            example for sense in resolved_senses for example in sense.examples
        ]
        resolved_entry.metadata = {
            **resolved_entry.metadata,
            "resolved_cross_reference": {
                "target": target_word,
                **(
                    {"sense_index": target_sense_index}
                    if target_sense_index is not None
                    else {}
                ),
            },
        }
        return result.model_copy(update={"entry": resolved_entry}, deep=True)

    def _source_semaphore(self, source_id: str) -> asyncio.Semaphore | None:
        limit = self.source_concurrency_limits.get(
            source_id,
            self.source_concurrency_limit,
        )
        if limit <= 0:
            return None
        semaphore = self._source_semaphores.get(source_id)
        if semaphore is None:
            semaphore = asyncio.Semaphore(limit)
            self._source_semaphores[source_id] = semaphore
        return semaphore

    def _warmup_source_ids(self, source_ids: list[str] | None) -> list[str]:
        if source_ids is not None:
            candidates = [validate_source_id(source_id) for source_id in source_ids]
        else:
            candidates = list(self._sources)
        result = []
        for source_id in candidates:
            state = self._sources.get(source_id)
            if state is None:
                continue
            if state.status != "ready":
                continue
            if "entry" not in state.manifest.capabilities:
                continue
            result.append(source_id)
        return result

    @staticmethod
    def _allows_local_html_lookup(manifest: DictionaryArtifactManifest) -> bool:
        return (
            manifest.kind in LOCAL_HTML_SOURCE_KINDS and "html" in manifest.capabilities
        )

    @staticmethod
    def _allows_local_resource_lookup(manifest: DictionaryArtifactManifest) -> bool:
        return manifest.kind in LOCAL_HTML_SOURCE_KINDS and (
            "html" in manifest.capabilities or "assets" in manifest.capabilities
        )

    def _get_state(self, source_id: str) -> _SourceState:
        validate_source_id(source_id)
        state = self._sources.get(source_id)
        if state is None:
            raise DictionarySourceNotFoundError(source_id)
        return state

    def _discover_manifest_paths(self) -> list[Path]:
        root = self.artifact_dir
        if not root.exists():
            return []

        registry_path = root / "registry.json"
        if registry_path.exists():
            return self._manifest_paths_from_registry(registry_path)

        if self.require_registry and any(root.iterdir()):
            raise ValueError(
                "dictionary registry.json is required for a non-empty artifact directory"
            )

        paths = [path for path in root.glob("*/manifest.json") if path.is_file()]
        for child_registry_path in root.glob("*/registry.json"):
            if child_registry_path.is_file():
                paths.extend(self._manifest_paths_from_registry(child_registry_path))
        if (root / "manifest.json").is_file():
            paths.append(root / "manifest.json")
        return sorted(dict.fromkeys(paths))

    def _manifest_paths_from_registry(self, registry_path: Path) -> list[Path]:
        data = json.loads(registry_path.read_text(encoding="utf-8"))
        entries = data.get("sources", data) if isinstance(data, dict) else data
        if not isinstance(entries, list):
            raise ValueError("dictionary registry.json must contain a sources list")

        paths: list[Path] = []
        for item in entries:
            manifest_ref = self._registry_manifest_ref(item)
            manifest_path = (registry_path.parent / manifest_ref).resolve()
            manifest_path.relative_to(registry_path.parent.resolve())
            paths.append(manifest_path)
        return paths

    @staticmethod
    def _registry_manifest_ref(item: Any) -> str:
        if isinstance(item, str):
            return item
        if isinstance(item, dict):
            if isinstance(item.get("manifest_path"), str):
                return item["manifest_path"]
            if isinstance(item.get("path"), str):
                return item["path"]
            if isinstance(item.get("source_id"), str):
                return f"{item['source_id']}/manifest.json"
        raise ValueError("registry source entries must reference a manifest path")

    def _load_manifest_state(self, manifest_path: Path) -> _SourceState:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest = DictionaryArtifactManifest.model_validate(raw)
        db_path = (manifest_path.parent / manifest.artifact_file).resolve()
        if db_path.exists() and db_path.is_file():
            if (
                "entry" in manifest.capabilities
                and (raw.get("metadata") or {}).get("entry_schema_version")
                != ENTRY_SCHEMA_VERSION
            ):
                return _SourceState(
                    manifest=manifest,
                    manifest_path=manifest_path,
                    db_path=db_path,
                    status="error",
                    status_detail="unsupported dictionary entry schema",
                )
            return _SourceState(
                manifest=manifest,
                manifest_path=manifest_path,
                db_path=db_path,
                status="ready",
            )
        return _SourceState(
            manifest=manifest,
            manifest_path=manifest_path,
            db_path=db_path,
            status="missing",
            status_detail=f"artifact file not found: {manifest.artifact_file}",
        )

    @staticmethod
    def _summary(state: _SourceState) -> DictionarySourceSummary:
        return DictionarySourceSummary(
            source_id=state.manifest.source_id,
            display_name=state.manifest.display_name,
            kind=state.manifest.kind,
            format=state.manifest.format,
            capabilities=state.manifest.capabilities,
            status=state.status,  # type: ignore[arg-type]
            entry_count=state.manifest.entry_count,
            artifact_version=state.manifest.artifact_version,
            license=state.manifest.license,
            translation_languages=state.manifest.translation_languages,
            is_synthetic=state.manifest.is_synthetic,
        )


def parse_source_concurrency_limits(value: str | None) -> dict[str, int]:
    result: dict[str, int] = {}
    for raw_item in (value or "").split(","):
        item = raw_item.strip()
        if not item:
            continue
        if "=" not in item:
            raise ValueError(
                "source concurrency limit entries must use source_id=limit"
            )
        source_id, raw_limit = [part.strip() for part in item.split("=", 1)]
        source_id = validate_source_id(source_id)
        try:
            limit = int(raw_limit)
        except ValueError as exc:
            raise ValueError(
                f"invalid source concurrency limit for {source_id}: {raw_limit}"
            ) from exc
        if limit > 0:
            result[source_id] = limit
    return result


def _normalize_warmup_words(words: list[str]) -> list[str]:
    result = []
    seen = set()
    for word in words:
        normalized = " ".join((word or "").strip().split())
        key = normalized.lower()
        if not normalized or key in seen:
            continue
        seen.add(key)
        result.append(normalized)
    return result


def _lookup_cache_word(word: str) -> str:
    return " ".join((word or "").strip().split())


def _lookup_response_needs_cross_reference_resolution(payload: bytes) -> bool:
    try:
        data = json.loads(payload)
    except Exception:
        return False
    entry = data.get("entry") if isinstance(data, dict) else None
    if not isinstance(entry, dict) or not data.get("found"):
        return False
    return _entry_dict_needs_cross_reference_resolution(entry)


def _entry_needs_cross_reference_resolution(result: DictionaryLookupResponse) -> bool:
    if not result.found or result.entry is None:
        return False
    entry = result.entry
    if any(
        (
            entry.senses,
            entry.definitions,
            entry.translations,
            entry.examples,
            entry.phrases,
            entry.idioms,
            entry.collocations,
            entry.related_terms,
        )
    ):
        return False
    return len(entry.links) == 1 and entry.links[0].type == "cross_reference"


def _entry_dict_needs_cross_reference_resolution(entry: dict[str, Any]) -> bool:
    if any(
        entry.get(key)
        for key in (
            "senses",
            "definitions",
            "translations",
            "examples",
            "phrases",
            "idioms",
            "collocations",
            "related_terms",
        )
    ):
        return False
    links = entry.get("links")
    return (
        isinstance(links, list)
        and len(links) == 1
        and isinstance(links[0], dict)
        and links[0].get("type") == "cross_reference"
    )


def _cross_reference_target_word(link: Any) -> str | None:
    target = getattr(link, "target", None)
    if isinstance(target, str) and target.strip():
        return _lookup_cache_word(target)

    href = getattr(link, "href", None)
    if not isinstance(href, str) or not href.strip():
        return None
    parsed = urlparse(href.strip())
    if parsed.scheme != "entry":
        return None
    return _lookup_cache_word(f"{parsed.netloc}{parsed.path}".replace("_", " ")) or None


def _cross_reference_target_sense_index(link: Any) -> int | None:
    href = getattr(link, "href", None)
    if not isinstance(href, str) or not href.strip():
        return None
    parsed = urlparse(href.strip())
    if parsed.scheme != "entry" or not parsed.fragment:
        return None
    suffix = parsed.fragment.rsplit("_", 1)[-1]
    try:
        return int(suffix)
    except ValueError:
        return None
