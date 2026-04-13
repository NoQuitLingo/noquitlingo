import os
import sys
import logging
import asyncio
from lumoralingo_dictionary.factories import create_local_query_service

# Add project root to path
sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from lumoralingo_dictionary.parsers.collins import collins_parser
from lumoralingo_dictionary.parsers.ldoce import ldoce_parser

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


async def check_collins_unequivocal():
    logger.info("--- Checking Collins: unequivocal ---")
    service = create_local_query_service(base_dir=r"resources/dictionaries")
    result = await service.lookup_collins("unequivocal", include_raw_html=True)

    if not result.raw_html:
        logger.error("No Collins raw_html found for 'unequivocal'.")
        return

    parsed = collins_parser.parse(result.raw_html, "unequivocal")
    if parsed.found:
        logger.info(f"  Parsed successfully! Senses: {len(parsed.entry.senses)}")
        for i, sense in enumerate(parsed.entry.senses):
            logger.info(f"  Sense {i + 1}: {sense.definition}")
    else:
        logger.error("  Failed to parse Collins entry.")


async def check_ldoce_epicentre():
    logger.info("--- Checking LDOCE: epicentre ---")
    service = create_local_query_service(base_dir=r"resources/dictionaries")
    result = await service.lookup_ldoce("epicentre", include_raw_html=True)

    if not result.raw_html:
        logger.error("LDOCE dictionary not found or 'epicentre' not in it.")
        return

    parsed = ldoce_parser.parse(result.raw_html, "epicentre")

    if parsed.found:
        logger.info("Parsed successfully!")
        for entry in parsed.entries:
            logger.info(f"Entry POS: {entry.part_of_speech}")
            for sense in entry.senses:
                for ex in sense.examples:
                    logger.info(f"Example: '{ex.text}'")
    else:
        logger.error("Failed to parse 'epicentre'.")


async def main():
    await check_collins_unequivocal()
    await check_ldoce_epicentre()


if __name__ == "__main__":
    asyncio.run(main())
