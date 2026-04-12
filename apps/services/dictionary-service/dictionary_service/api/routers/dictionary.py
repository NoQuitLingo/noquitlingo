from fastapi import APIRouter, Depends, Query

from packages.python.lumoralingo_dictionary.schemas.collins import CollinsWord
from packages.python.lumoralingo_dictionary.schemas.ldoce import LDOCEWord

from ...config import settings
from ...security import require_dictionary_service_key
from ...services.query_service import dictionary_query_service


router = APIRouter(
    prefix="/api/dictionary",
    tags=["dictionary-service"],
    dependencies=[Depends(require_dictionary_service_key)],
)


@router.get("/collins/{word}", response_model=CollinsWord)
async def get_collins_word(
    word: str, include_raw_html: bool = Query(default=False)
) -> CollinsWord:
    return await dictionary_query_service.lookup_collins(
        word, include_raw_html=include_raw_html
    )


@router.get("/ldoce/{word}", response_model=LDOCEWord)
async def get_ldoce_word(
    word: str, include_raw_html: bool = Query(default=False)
) -> LDOCEWord:
    return await dictionary_query_service.lookup_ldoce(
        word, include_raw_html=include_raw_html
    )
