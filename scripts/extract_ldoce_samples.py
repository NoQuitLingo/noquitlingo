"""
Extract LDOCE HTML samples for parser development.

This script extracts raw HTML from the LDOCE dictionary for analysis.
Run with: uv run python scripts/extract_ldoce_samples.py
"""

import os
import sys
import asyncio

# Add project root to path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from lumoralingo_dictionary.factories import create_local_query_service

# Sample words to extract
SAMPLE_WORDS = ["run", "beautiful", "simmer", "hello", "work"]

OUTPUT_DIR = "tests/fixtures"


async def main():
    service = create_local_query_service(base_dir=r"resources/dictionaries")

    os.makedirs(OUTPUT_DIR, exist_ok=True)

    for word in SAMPLE_WORDS:
        print(f"\nLooking up: {word}")
        result = await service.lookup_ldoce(word, include_raw_html=True)
        html = result.raw_html or ""
        if not html:
            continue

        filename = f"ldoce_{word}.html"
        filepath = os.path.join(OUTPUT_DIR, filename)

        with open(filepath, "w", encoding="utf-8") as f:
            f.write(html)

        print(f"  Saved: {filepath} ({len(html)} bytes)")
        print(f"  Preview: {html[:500]}...")


if __name__ == "__main__":
    asyncio.run(main())
