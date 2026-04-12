from pathlib import Path
import sys


SERVICE_ROOT = (
    Path(__file__).resolve().parents[1] / "apps" / "services" / "dictionary-service"
)
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))


def test_dictionary_microservice_app_factory_exists():
    from dictionary_service.app_factory import create_app

    assert create_app is not None


def test_dictionary_microservice_settings_have_required_fields():
    from dictionary_service.config import Settings

    settings = Settings()
    assert hasattr(settings, "DICTIONARY_BASE_DIR")
    assert hasattr(settings, "DICTIONARY_SERVICE_API_KEY")
    assert hasattr(settings, "HOST")
    assert hasattr(settings, "PORT")
