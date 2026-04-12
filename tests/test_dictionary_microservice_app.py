def test_dictionary_microservice_app_factory_exists():
    from dictionary_service.app_factory import create_app

    assert create_app is not None


def test_dictionary_microservice_app_imports_without_manual_sys_path_mutation():
    from dictionary_service.app_factory import create_app

    assert create_app is not None


def test_dictionary_microservice_settings_have_required_fields():
    from dictionary_service.config import Settings

    settings = Settings()
    assert hasattr(settings, "DICTIONARY_BASE_DIR")
    assert hasattr(settings, "DICTIONARY_SERVICE_API_KEY")
    assert hasattr(settings, "HOST")
    assert hasattr(settings, "PORT")
