from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from .models import PodcastDiscoveryCategoryRef


@dataclass(frozen=True, slots=True)
class ProductPodcastCategory:
    slug: str
    name: str
    apple_genre_id: str
    podcast_index_category: str
    aliases: tuple[str, ...] = ()


PRODUCT_PODCAST_CATEGORIES: tuple[ProductPodcastCategory, ...] = (
    ProductPodcastCategory(
        "arts",
        "Arts",
        "1301",
        "Arts",
        (
            "books",
            "design",
            "fashion & beauty",
            "food",
            "performing arts",
            "visual arts",
        ),
    ),
    ProductPodcastCategory(
        "comedy",
        "Comedy",
        "1303",
        "Comedy",
        ("comedy interviews", "improv", "stand-up"),
    ),
    ProductPodcastCategory(
        "education",
        "Education",
        "1304",
        "Education",
        (
            "courses",
            "how to",
            "language learning",
            "self-improvement",
            "education for kids",
        ),
    ),
    ProductPodcastCategory(
        "kids-family",
        "Kids & Family",
        "1305",
        "Kids & Family",
        ("parenting", "pets & animals", "stories for kids"),
    ),
    ProductPodcastCategory(
        "tv-film",
        "TV & Film",
        "1309",
        "TV & Film",
        (
            "after shows",
            "film history",
            "film interviews",
            "film reviews",
            "tv reviews",
        ),
    ),
    ProductPodcastCategory(
        "music",
        "Music",
        "1310",
        "Music",
        ("music commentary", "music history", "music interviews"),
    ),
    ProductPodcastCategory(
        "news",
        "News",
        "1311",
        "News",
        (
            "business news",
            "daily news",
            "entertainment news",
            "news commentary",
            "politics",
            "sports news",
            "tech news",
        ),
    ),
    ProductPodcastCategory(
        "religion-spirituality",
        "Religion & Spirituality",
        "1314",
        "Religion & Spirituality",
        (
            "buddhism",
            "christianity",
            "hinduism",
            "islam",
            "judaism",
            "religion",
            "spirituality",
        ),
    ),
    ProductPodcastCategory(
        "science",
        "Science",
        "1315",
        "Science",
        (
            "astronomy",
            "chemistry",
            "earth sciences",
            "life sciences",
            "mathematics",
            "natural sciences",
            "nature",
            "physics",
            "social sciences",
        ),
    ),
    ProductPodcastCategory(
        "sports",
        "Sports",
        "1316",
        "Sports",
        (
            "baseball",
            "basketball",
            "cricket",
            "fantasy sports",
            "football",
            "golf",
            "hockey",
            "rugby",
            "running",
            "soccer",
            "swimming",
            "tennis",
            "volleyball",
            "wilderness",
            "wrestling",
        ),
    ),
    ProductPodcastCategory(
        "technology", "Technology", "1318", "Technology", ("tech news",)
    ),
    ProductPodcastCategory(
        "business",
        "Business",
        "1321",
        "Business",
        (
            "careers",
            "entrepreneurship",
            "investing",
            "management",
            "marketing",
            "non-profit",
        ),
    ),
    ProductPodcastCategory(
        "games", "Games", "1323", "Video Games", ("games", "video games")
    ),
    ProductPodcastCategory(
        "society-culture",
        "Society & Culture",
        "1324",
        "Society & Culture",
        (
            "documentary",
            "personal journals",
            "philosophy",
            "places & travel",
            "relationships",
        ),
    ),
    ProductPodcastCategory("government", "Government", "1325", "Government"),
    ProductPodcastCategory(
        "health-fitness",
        "Health & Fitness",
        "1482",
        "Health & Fitness",
        (
            "alternative health",
            "fitness",
            "medicine",
            "mental health",
            "nutrition",
            "sexuality",
        ),
    ),
    ProductPodcastCategory(
        "fiction", "Fiction", "1483", "Fiction", ("comedy fiction",)
    ),
    ProductPodcastCategory("history", "History", "1484", "History"),
    ProductPodcastCategory("true-crime", "True Crime", "1486", "True Crime"),
    ProductPodcastCategory(
        "leisure",
        "Leisure",
        "1487",
        "Leisure",
        (
            "animation & manga",
            "automotive",
            "aviation",
            "crafts",
            "hobbies",
            "home & garden",
        ),
    ),
    ProductPodcastCategory(
        "science-fiction", "Science Fiction", "1488", "Science Fiction"
    ),
    ProductPodcastCategory("drama", "Drama", "1489", "Drama"),
)

_BY_SLUG = {category.slug: category for category in PRODUCT_PODCAST_CATEGORIES}
_BY_APPLE_ID = {
    category.apple_genre_id: category for category in PRODUCT_PODCAST_CATEGORIES
}


def _normalized_name(value: str) -> str:
    return " ".join(value.strip().lower().replace("&amp;", "&").split())


_BY_VENDOR_NAME: dict[str, ProductPodcastCategory] = {}
for _category in PRODUCT_PODCAST_CATEGORIES:
    for _name in (
        _category.name,
        _category.podcast_index_category,
        *_category.aliases,
    ):
        _BY_VENDOR_NAME.setdefault(_normalized_name(_name), _category)


def normalize_category_slug(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip().lower()
    if not normalized:
        return None
    if normalized in _BY_SLUG:
        return normalized
    legacy = _BY_APPLE_ID.get(normalized)
    if legacy is not None:
        return legacy.slug
    raise ValueError(f"Unknown podcast category: {value}")


def get_product_category(slug: str | None) -> ProductPodcastCategory | None:
    if slug is None:
        return None
    return _BY_SLUG.get(slug)


def map_provider_categories(
    values: Iterable[object],
) -> tuple[PodcastDiscoveryCategoryRef, ...]:
    mapped: list[PodcastDiscoveryCategoryRef] = []
    seen: set[str] = set()
    for raw_value in values:
        if not isinstance(raw_value, str):
            continue
        category = _BY_VENDOR_NAME.get(_normalized_name(raw_value))
        if category is None or category.slug in seen:
            continue
        seen.add(category.slug)
        mapped.append(
            PodcastDiscoveryCategoryRef(slug=category.slug, name=category.name)
        )
    return tuple(mapped)


def category_refs_for_slug(slug: str | None) -> tuple[PodcastDiscoveryCategoryRef, ...]:
    category = get_product_category(slug)
    if category is None:
        return ()
    return (PodcastDiscoveryCategoryRef(slug=category.slug, name=category.name),)


def entry_matches_category(
    categories: tuple[PodcastDiscoveryCategoryRef, ...],
    category_slug: str | None,
) -> bool:
    if category_slug is None:
        return True
    return any(category.slug == category_slug for category in categories)
