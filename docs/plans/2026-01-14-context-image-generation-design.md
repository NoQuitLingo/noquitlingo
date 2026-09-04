# Context-Aware Image Generation for Word Learning

Automatically generate learning-aid images for words and phrases that lack sufficient visual context.

## Design Decisions

| Decision       | Choice                                 | Rationale                                          |
| -------------- | -------------------------------------- | -------------------------------------------------- |
| Trigger        | LLM decides whether an image is useful | Generate only for suitably concrete concepts       |
| Decision point | Context Explanation flow               | Reuse context and reduce additional latency        |
| Image API      | Zhipu GLM-Image                        | Existing integration experience with the service   |
| Cache key      | `word + context_hash`                  | Reuse matching context; regenerate for new context |
| Image storage  | PostgreSQL `BYTEA`                     | Straightforward backup and Docker deployment       |

---

## End-to-End Flow

```text
user selects a word or collocation
                |
                v
       useWordExplainer starts
                |
                v
  ┌─────────────────────────────────────┐
  │ GET /api/dictionary/explain         │
  │ existing contextual explanation API│
  │                                     │
  │ New: LLM decides whether an image   │
  │ would help. Return:                 │
  │ { ..., needs_image: bool,           │
  │         image_prompt: string }      │
  └─────────────────────────────────────┘
                |
                v when needs_image=true
  ┌─────────────────────────────────────┐
  │ 1. Query cache by word/context hash │
  │ 2. Hit: return the existing image   │
  │ 3. Miss: call GLM-Image             │
  │ 4. Persist in PostgreSQL            │
  │ 5. Return the image URL             │
  └─────────────────────────────────────┘
                |
                v
 render beneath the explanation
```

---

## Proposed Changes

### Backend

#### [NEW] ORM model in `app/models/orm.py`

```python
class GeneratedImage(Base):
    __tablename__ = "generated_images"

    id = Column(UUID, primary_key=True, default=uuid.uuid4)
    word = Column(String(100), nullable=False, index=True)
    context_hash = Column(String(64), nullable=False, index=True)
    sentence = Column(Text, nullable=False)
    image_prompt = Column(Text, nullable=False)
    image_data = Column(LargeBinary, nullable=False)
    mime_type = Column(String(20), default="image/png")
    model = Column(String(50), default="cogview-4")
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index("ix_generated_images_word_context", "word", "context_hash"),
    )
```

---

#### [NEW] `app/services/image_generation.py`

```python
class ImageGenerationService:
    """Manage GLM-Image requests and cached generated images."""

    async def get_or_generate_image(
        self,
        word: str,
        sentence: str,
        image_prompt: str,
        db: AsyncSession,
    ) -> Optional[bytes]:
        """Return a cached image or generate and persist a new one."""
        context_hash = self._compute_hash(sentence)

        cached = await self._get_cached(word, context_hash, db)
        if cached:
            return cached.image_data

        image_bytes = await self._call_glm_image(image_prompt)

        await self._save_to_db(
            word,
            context_hash,
            sentence,
            image_prompt,
            image_bytes,
            db,
        )
        return image_bytes

    async def _call_glm_image(self, prompt: str) -> bytes:
        """Call the Zhipu GLM-Image API and download its result."""
        async with httpx.AsyncClient() as client:
            response = await client.post(
                "https://open.bigmodel.cn/api/paas/v4/images/generations",
                headers={"Authorization": f"Bearer {ZHIPU_API_KEY}"},
                json={
                    "model": "cogview-4",
                    "prompt": prompt,
                    "size": "1024x1024",
                    "quality": "standard",
                },
            )
            data = response.json()
            image_url = data["data"][0]["url"]

            image_response = await client.get(image_url)
            return image_response.content
```

---

#### [MODIFY] explanation API in `app/api/routers/sentence_study.py`

Add these fields to the contextual-explanation result:

- `needs_image: bool`
- `image_prompt: Optional[str]`

---

#### [NEW] Image API in `app/api/routers/images.py`

```python
@router.get("/generated-images/{word}")
async def get_generated_image(
    word: str,
    context_hash: str = Query(...),
    db: AsyncSession = Depends(get_db),
):
    """Return a cached generated image."""
    image = await image_service.get_cached(word, context_hash, db)
    if not image:
        raise HTTPException(404, "Image not found")
    return Response(content=image.image_data, media_type=image.mime_type)


@router.post("/generated-images/generate")
async def generate_image(
    request: GenerateImageRequest,
    db: AsyncSession = Depends(get_db),
):
    """Generate and cache an image."""
    image_bytes = await image_service.get_or_generate_image(
        request.word,
        request.sentence,
        request.image_prompt,
        db,
    )
    context_hash = image_service.compute_hash(request.sentence)
    return {
        "image_url": (
            f"/api/generated-images/{request.word}?context_hash={context_hash}"
        )
    }
```

---

### Frontend

#### [MODIFY] `frontend/src/hooks/useWordExplainer.js`

Add image-generation behavior:

1. When the explanation returns `needs_image=true`, call `/api/generated-images/generate`.
2. Expose the returned `imageUrl` for rendering.

---

#### [MODIFY] `frontend/src/components/reading/WordInspector.jsx`

Render the image below the explanation:

```jsx
{
  imageUrl && (
    <div className="mt-4">
      <img
        src={imageUrl}
        alt={`Illustration for ${word}`}
        className="rounded-lg"
      />
      <p className="text-xs text-text-muted mt-1">AI-generated learning aid</p>
    </div>
  );
}
```

---

## LLM Prompt Design

### Decide Whether an Image Helps and Produce a Prompt

```text
You are assisting an English learner. Analyze the meaning of the following
word in its sentence.

Word: {word}
Sentence: {sentence}

1. Provide a concise Chinese explanation.
2. Decide whether an image would materially improve understanding.
   Suitable: concrete nouns, action verbs, and adjectives describing appearance.
   Unsuitable: abstract concepts, function words, and common simple words.
3. If suitable, produce an English image prompt of no more than 50 words.

Return JSON:
{
  "explanation": "A concise Chinese explanation...",
  "needs_image": true,
  "image_prompt": "A dramatic aerial view of..."
}

Set image_prompt to null when needs_image is false.
```

---

## Environment Configuration

Add to `.env`:

```dotenv
ZHIPU_API_KEY=your_zhipu_api_key
```

---

## Verification Plan

### Automated Tests

```bash
uv run pytest tests/test_image_generation.py -v
uv run pytest tests/test_image_api.py -v
```

### Manual Verification

1. Start the server and select a concrete word such as `deforestation`.
2. Confirm that the LLM returns `needs_image: true`.
3. Confirm that an image is generated and displayed.
4. Select the same word in the same sentence again and confirm a cache hit.
5. Select an abstract word such as `democracy` and confirm that generation is not triggered.
