import importlib
import pickle

import pytest


@pytest.mark.parametrize(
    ("module_name", "class_name"),
    [
        ("content_publication_schemas", "ZipMemberDelivery"),
        ("content_schemas", "ContentBlock"),
        ("cover_variant_schemas", "PreparedCoverVariants"),
        ("epub_core_context_schemas", "EpubCoreContextV1"),
        ("pdf_load_policy", "PdfVerifiedFlatLoadPolicy"),
    ],
)
def test_legacy_contract_imports_and_pickle_globals_keep_identity(
    module_name, class_name
):
    legacy_path = f"app.models.content.{module_name}"
    legacy = importlib.import_module(legacy_path)
    owner = importlib.import_module(f"app.content_contracts.{module_name}")

    # Module identity also preserves existing module-global monkeypatch seams.
    assert legacy is owner
    # Use the old module path explicitly: dumping the current class would only
    # test its new defining module, not an existing serialized lookup.
    legacy_global = f"c{legacy_path}\n{class_name}\n.".encode()
    assert pickle.loads(legacy_global) is getattr(owner, class_name)
