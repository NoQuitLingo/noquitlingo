import json
import re
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
MOBILE_ROOT = REPO_ROOT / "apps" / "mobile"
NATIVE_E2E_SCRIPTS = {"test:e2e:cache": "scripts/cache-first-paint.e2e.mjs"}


def _mobile_package_scripts() -> dict[str, str]:
    package_json = json.loads(
        (MOBILE_ROOT / "package.json").read_text(encoding="utf-8")
    )
    return package_json["scripts"]


def _root_package_scripts() -> dict[str, str]:
    package_json = json.loads((REPO_ROOT / "package.json").read_text(encoding="utf-8"))
    return package_json["scripts"]


def _maestro_flow_paths(command: str) -> list[Path]:
    return [
        MOBILE_ROOT / match for match in re.findall(r"maestro/[^\s&]+\.yaml", command)
    ]


def test_mobile_e2e_package_scripts_reference_existing_maestro_flows():
    scripts = _mobile_package_scripts()
    e2e_scripts = {
        name: command
        for name, command in scripts.items()
        if name == "test:e2e" or name.startswith("test:e2e:")
    }

    assert e2e_scripts
    for name, command in e2e_scripts.items():
        if name in NATIVE_E2E_SCRIPTS:
            script = NATIVE_E2E_SCRIPTS[name]
            assert command == f"node {script}"
            assert (MOBILE_ROOT / script).is_file()
            continue
        flow_paths = _maestro_flow_paths(command)
        assert flow_paths, f"{name} should invoke at least one concrete Maestro flow"
        for flow_path in flow_paths:
            assert flow_path.exists(), f"{name} references missing flow {flow_path}"


def test_mobile_e2e_package_scripts_prepare_android_input_method_when_needed():
    scripts = _mobile_package_scripts()
    e2e_scripts = {
        name: command
        for name, command in scripts.items()
        if name == "test:e2e" or name.startswith("test:e2e:")
    }
    click_only_scripts = {
        "test:e2e:learning-mutation",
        "test:e2e:mutation-regression",
    }

    assert scripts["maestro:prepare-device"] == (
        "adb shell settings put secure stylus_handwriting_enabled 0 && "
        "adb shell ime set com.android.inputmethod.latin/.LatinIME"
    )
    for name, command in e2e_scripts.items():
        if name in NATIVE_E2E_SCRIPTS:
            continue  # Node/Argent owns input; it does not invoke Maestro.
        if name in click_only_scripts:
            assert "maestro:prepare-device" not in command
            for flow_path in _maestro_flow_paths(command):
                assert "inputText" not in flow_path.read_text(encoding="utf-8")
            continue
        assert command.startswith("pnpm run -s maestro:prepare-device && "), (
            f"{name} should disable Android handwriting before Maestro text input"
        )


def test_default_mobile_e2e_stays_state_independent():
    scripts = _mobile_package_scripts()
    default_command = scripts["test:e2e"]
    default_flows = _maestro_flow_paths(default_command)

    assert [path.name for path in default_flows] == [
        "smoke.yaml",
        "auth-smoke.yaml",
        "reading-smoke.yaml",
    ]
    assert "register-smoke.yaml" not in [path.name for path in default_flows]
    assert default_command.count("maestro test ") == 1
    assert "tcp:8000" not in default_command

    for flow_path in default_flows:
        flow_text = flow_path.read_text(encoding="utf-8")
        assert "- runFlow: flows/open-dev-client.yaml" in flow_text, (
            f"{flow_path.name} should use the single-launch native entry"
        )
        assert "- launchApp" not in flow_text, (
            f"{flow_path.name} must not launch a remembered project before reopening it"
        )
        assert "clearState" not in flow_text, (
            f"{flow_path.name} must remain state-independent"
        )

    smoke_text = (MOBILE_ROOT / "maestro" / "smoke.yaml").read_text(encoding="utf-8")
    startup_wait = 'id: "mobile-tab-home|login-submit-button"'
    add_account_link = 'openLink: "lumoralingo://auth/add-account"'
    assert startup_wait in smoke_text
    assert smoke_text.index(startup_wait) < smoke_text.index(add_account_link)
    assert "Welcome back|Sign in|Sign-in options|Library|Review|Stats" not in smoke_text


def test_mobile_maestro_regression_bundles_keep_dependency_boundaries():
    scripts = _mobile_package_scripts()

    anonymous_command = scripts["test:e2e:anonymous-regression"]
    anonymous_flows = [path.name for path in _maestro_flow_paths(anonymous_command)]
    assert anonymous_flows == [
        "smoke.yaml",
        "auth-smoke.yaml",
        "reading-smoke.yaml",
        "register-smoke.yaml",
        "route-guard-smoke.yaml",
    ]
    assert "tcp:8000" not in anonymous_command

    authenticated_command = scripts["test:e2e:authenticated-regression"]
    authenticated_flows = [
        path.name for path in _maestro_flow_paths(authenticated_command)
    ]
    assert authenticated_flows == [
        "authenticated-smoke.yaml",
        "authenticated-auth-routes-smoke.yaml",
        "authenticated-content-smoke.yaml",
        "authenticated-dictionary-lookup-smoke.yaml",
        "authenticated-diagnostics-smoke.yaml",
        "authenticated-interactions-smoke.yaml",
        "authenticated-learning-smoke.yaml",
        "authenticated-logout-smoke.yaml",
        "authenticated-navigation-smoke.yaml",
        "authenticated-player-smoke.yaml",
        "authenticated-settings-smoke.yaml",
        "authenticated-stats-smoke.yaml",
        "authenticated-i18n-rtl-smoke.yaml",
    ]
    assert "tcp:8000" in authenticated_command
    assert not any("-real-" in flow for flow in authenticated_flows)

    seeded_command = scripts["test:e2e:seeded-regression"]
    seeded_flows = [path.name for path in _maestro_flow_paths(seeded_command)]
    assert seeded_flows == [
        "authenticated-real-content-smoke.yaml",
        "authenticated-real-learning-smoke.yaml",
        "authenticated-real-library-smoke.yaml",
        "authenticated-epub-css-semantics.yaml",
    ]
    assert "tcp:8000" in seeded_command
    assert "verify_mobile_epub_css_semantics.mjs" in seeded_command
    assert all(
        "-real-" in flow or flow == "authenticated-epub-css-semantics.yaml"
        for flow in seeded_flows
    )


def test_every_maestro_flow_belongs_to_a_regression_bundle():
    scripts = _mobile_package_scripts()
    flow_names = {
        path.name for path in sorted((MOBILE_ROOT / "maestro").glob("*.yaml"))
    }
    bundled_flow_names = {
        path.name
        for script_name in [
            "test:e2e:anonymous-regression",
            "test:e2e:authenticated-regression",
            "test:e2e:seeded-regression",
            "test:e2e:mutation-regression",
        ]
        for path in _maestro_flow_paths(scripts[script_name])
    }

    assert flow_names == bundled_flow_names


def test_learning_mutation_flow_has_an_isolated_lifecycle_owner():
    mobile_scripts = _mobile_package_scripts()
    root_scripts = _root_package_scripts()
    flow_name = "authenticated-learning-mutation.yaml"
    flow_path = MOBILE_ROOT / "maestro" / flow_name

    assert flow_name in mobile_scripts["test:e2e:learning-mutation"]
    assert flow_name in mobile_scripts["test:e2e:mutation-regression"]
    assert "tcp:8000" in mobile_scripts["test:e2e:learning-mutation"]
    assert root_scripts["test:mobile:learning-mutation-e2e"] == (
        "uv run python scripts/run_mobile_learning_mutation_e2e.py"
    )

    flow_text = flow_path.read_text(encoding="utf-8")
    for expected_signal in [
        "clearState",
        "flows/open-dev-client.yaml",
        "flows/login-dev-admin.yaml",
        "flows/set-ui-locale-english.yaml",
        'text: "Mobile E2E Reading Fixture"',
        'id: "sentence-study-position"',
        'id: "sentence-study-clear"',
        'text: "Sentence 1 / [0-9]+"',
        'text: "Sentence 2 / [0-9]+"',
    ]:
        assert expected_signal in flow_text

    assert flow_text.count('id: "sentence-study-clear"') >= 2
    assert 'id: "sentence-study-unclear"' not in flow_text
    assert "inputText" not in flow_text
    for script_name in [
        "test:e2e:learning-mutation",
        "test:e2e:mutation-regression",
    ]:
        assert mobile_scripts[script_name].startswith("adb reverse tcp:8081 tcp:8081")
        assert (
            "com.android.inputmethod.latin/.LatinIME" not in mobile_scripts[script_name]
        )

    controller = (
        REPO_ROOT / "scripts" / "run_mobile_learning_mutation_e2e.py"
    ).read_text(encoding="utf-8")
    assert "com.android.inputmethod.latin/.LatinIME" not in controller

    study_screen = (MOBILE_ROOT / "app" / "study" / "[id].tsx").read_text(
        encoding="utf-8"
    )
    for test_id in [
        "sentence-study-screen",
        "sentence-study-position",
        "sentence-study-unclear",
        "sentence-study-clear",
    ]:
        assert f'testID="{test_id}"' in study_screen


def test_register_smoke_covers_anonymous_shell_without_submitting():
    scripts = _mobile_package_scripts()
    flow_name = "register-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:register"]
    assert "clearState" in flow_text

    for expected_signal in [
        "lumoralingo://auth/register",
        "Create Account",
        "EMAIL \\\\*",
        "USERNAME \\\\(OPTIONAL\\\\)",
        "CONFIRM PASSWORD \\\\*",
        "lumoralingo://auth/login",
    ]:
        assert expected_signal in flow_text

    assert "inputText" not in flow_text
    assert '- tapOn:\n    text: "Create Account"' not in flow_text


def test_authenticated_auth_routes_smoke_covers_signed_in_auth_guard():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-auth-routes-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-auth-routes"]
    assert "clearState" in flow_text
    assert "tcp:8000" in scripts["test:e2e:authenticated-auth-routes"]

    for expected_signal in [
        "lumoralingo://auth/login",
        "lumoralingo://auth/register",
        "lumoralingo://auth/login?mode=add-account",
        "lumoralingo://auth/add-account",
        "Home|Library|Review|Stats|Settings",
        "Back to account manager",
    ]:
        assert expected_signal in flow_text

    assert '- tapOn:\n    text: "Create Account"' not in flow_text


def test_maestro_flows_share_dev_client_startup():
    startup_flow_path = MOBILE_ROOT / "maestro" / "flows" / "open-dev-client.yaml"
    assert startup_flow_path.exists()
    startup_text = startup_flow_path.read_text(encoding="utf-8")
    assert startup_text.count("- stopApp") == 1
    assert startup_text.count("- openLink:") == 1
    assert startup_text.index("- stopApp") < startup_text.index("- openLink:")
    assert "platform: Android\n    commands:\n      - launchApp" in startup_text
    assert "clearState" not in startup_text
    assert "- runFlow: accept-ios-open-link.yaml" in startup_text

    ios_prompt = (startup_flow_path.parent / "accept-ios-open-link.yaml").read_text(
        encoding="utf-8"
    )
    assert "platform: iOS" in ios_prompt
    assert 'text: "^Open$"' in ios_prompt
    assert '- assertNotVisible: "Open in.*LumoraLingo.*"' in ios_prompt

    assert (
        'openLink: "exp+lumoralingo-mobile://expo-development-client/'
        '?url=http%3A%2F%2F127.0.0.1%3A8081"' in startup_text
    )
    for optional_prompt in ["Continue", "Wait", "Close"]:
        assert f'text: "{optional_prompt}"\n    optional: true' in startup_text

    for flow_path in sorted((MOBILE_ROOT / "maestro").glob("*.yaml")):
        flow_text = flow_path.read_text(encoding="utf-8")
        assert "- runFlow: flows/open-dev-client.yaml" in flow_text, flow_path.name
        assert "expo-development-client" not in flow_text, flow_path.name


def test_authenticated_maestro_login_uses_shared_dev_only_prefill_flow():
    login_screen = (MOBILE_ROOT / "app" / "auth" / "login.tsx").read_text(
        encoding="utf-8"
    )
    login_surface = (
        MOBILE_ROOT / "src" / "features" / "auth" / "LoginSurface.tsx"
    ).read_text(encoding="utf-8")
    login_flow_path = MOBILE_ROOT / "maestro" / "flows" / "login-dev-admin.yaml"
    assert login_flow_path.exists()
    login_flow_text = login_flow_path.read_text(encoding="utf-8")
    expected_submit_sequence = """- extendedWaitUntil:
    visible:
      id: "login-submit-button"
    timeout: 30000
- extendedWaitUntil:
    visible: "admin@test.com"
    timeout: 10000
- tapOn:
    id: "login-submit-button"
- extendedWaitUntil:
    visible:
      id: "mobile-tab-home"
    timeout: 60000
- runFlow: hide-expo-tools-button.yaml"""

    assert "<LoginSurface" in login_screen
    for expected_test_id in [
        'testID="login-email-input"',
        'testID="login-password-input"',
        'testID="login-submit-button"',
    ]:
        assert expected_test_id in login_surface
    assert "globalThis" in login_screen
    assert "__DEV__" in login_screen
    assert "maestroLogin" in login_screen
    assert expected_submit_sequence in login_flow_text
    assert "Welcome|Welcome back" not in login_flow_text
    hide_tools_flow_path = (
        MOBILE_ROOT / "maestro" / "flows" / "hide-expo-tools-button.yaml"
    )
    hide_tools_flow_text = hide_tools_flow_path.read_text(encoding="utf-8")
    assert 'visible: "^Tools$"' in hide_tools_flow_text
    assert 'text: "^Tools button$"' in hide_tools_flow_text
    assert 'text: "^Close$"' in hide_tools_flow_text
    assert (
        login_flow_text.count(
            'openLink: "lumoralingo://auth/add-account?maestroLogin=dev-admin"'
        )
        == 2
    )

    tabs_layout = (MOBILE_ROOT / "app" / "(tabs)" / "_layout.tsx").read_text(
        encoding="utf-8"
    )
    for tab_id in ["home", "library", "review", "stats", "settings"]:
        assert f'tabBarButtonTestID: "mobile-tab-{tab_id}"' in tabs_layout

    locale_flow_path = MOBILE_ROOT / "maestro" / "flows" / "set-ui-locale-english.yaml"
    assert locale_flow_path.exists()
    locale_flow_text = locale_flow_path.read_text(encoding="utf-8")
    for expected_signal in [
        "lumoralingo://settings/preferences",
        'id: "settings-screen-preferences"',
        'id: "settings-ui-locale-picker"',
        'text: "English \\\\(United States\\\\)"',
        'id: "mobile-tab-home"',
    ]:
        assert expected_signal in locale_flow_text

    for flow_path in sorted((MOBILE_ROOT / "maestro").glob("authenticated*.yaml")):
        flow_text = flow_path.read_text(encoding="utf-8")
        login_call = "- runFlow: flows/login-dev-admin.yaml"
        locale_call = "- runFlow: flows/set-ui-locale-english.yaml"
        assert login_call in flow_text, flow_path.name
        assert locale_call in flow_text, flow_path.name
        assert flow_text.index(login_call) < flow_text.index(locale_call), (
            flow_path.name
        )
        assert "maestroLogin=dev-admin" not in flow_text, flow_path.name
        startup_prefix = flow_text.split(login_call, 1)[0]
        assert "- clearState" in startup_prefix, flow_path.name
        assert "- runFlow: flows/open-dev-client.yaml" in startup_prefix, flow_path.name
        assert 'id: "login-email-input"' not in flow_text, flow_path.name
        assert 'id: "login-password-input"' not in flow_text, flow_path.name
        assert 'text: "your@email.com"' not in flow_text, flow_path.name
        assert 'inputText: "admin"' not in flow_text, flow_path.name
        assert 'inputText: "admin@test.com"' not in flow_text, flow_path.name
        assert 'inputText: "111admin"' not in flow_text, flow_path.name
        assert 'inputText: "111admin@test.com"' not in flow_text, flow_path.name


def test_authenticated_logout_smoke_covers_local_session_exit():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-logout-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-logout"]
    assert "clearState" in flow_text
    assert "tcp:8000" in scripts["test:e2e:authenticated-logout"]

    for expected_signal in [
        "lumoralingo://settings/account",
        'id: "settings-screen-account"',
        'id: "settings-account-logout"',
        "Welcome back|Sign in|Sign-in options",
        'text: "Welcome back"',
        'text: "Sign in"',
    ]:
        assert expected_signal in flow_text


def test_authenticated_i18n_rtl_smoke_switches_arabic_and_restores_system():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-i18n-rtl-smoke.yaml"
    flow_path = MOBILE_ROOT / "maestro" / flow_name

    assert flow_name in scripts["test:e2e:authenticated-i18n"]
    assert flow_name in scripts["test:e2e:authenticated-regression"]
    flow_text = flow_path.read_text(encoding="utf-8")
    for expected_signal in [
        "clearState",
        "flows/open-dev-client.yaml",
        "flows/login-dev-admin.yaml",
        "flows/set-ui-locale-english.yaml",
        'id: "settings-screen-preferences"',
        'id: "settings-ui-locale-picker"',
        'text: "العربية"',
        'text: "الرئيسية"',
        'text: "التفضيلات"',
        'text: "لغة التطبيق"',
        'text: "اتباع لغة النظام"',
        'text: "Home"',
        'text: "Preferences"',
        'text: "Follow system"',
    ]:
        assert expected_signal in flow_text

    arabic_index = flow_text.index('text: "العربية"')
    restore_index = flow_text.index('text: "اتباع لغة النظام"')
    english_index = flow_text.index('text: "Follow system"')
    assert arabic_index < restore_index < english_index
    assert "http://" not in flow_text
    assert "https://" not in flow_text


def test_authenticated_settings_smoke_covers_split_routes_with_stable_ids():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-settings-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-settings"]
    expected_routes = {
        "lumoralingo://settings": "settings-screen-index",
        "lumoralingo://settings/account": "settings-screen-account",
        "lumoralingo://settings/preferences": "settings-screen-preferences",
        "lumoralingo://settings/learning": "settings-screen-learning",
        "lumoralingo://settings/wordbooks": "settings-screen-wordbooks",
        "lumoralingo://settings/dictionaries": "settings-screen-dictionaries",
        "lumoralingo://settings/podcast": "settings-screen-podcast",
        "lumoralingo://settings/backend": "settings-screen-backend",
    }
    for route, screen_id in expected_routes.items():
        assert f'openLink: "{route}"' in flow_text
        assert f'id: "{screen_id}"' in flow_text

    assert 'id: "settings-ui-locale-picker"' in flow_text
    assert "scrollUntilVisible" not in flow_text


def test_authenticated_stats_smoke_covers_granularity_and_debug_links():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-stats-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-stats"]
    assert "clearState" in flow_text
    assert "tcp:8000" in scripts["test:e2e:authenticated-stats"]

    for expected_signal in [
        "lumoralingo://stats",
        'id: "stats-screen"',
        'id: "stats-granularity-day"',
        'id: "stats-granularity-week"',
        'id: "stats-granularity-month"',
        'id: "stats-debug-events"',
        "Analytics Debug|Tracker State|Sample|Flush|Clear",
    ]:
        assert expected_signal in flow_text

    assert "Export Learning Trends" not in flow_text


def test_authenticated_learning_smoke_uses_current_safe_voice_lab_controls():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-learning-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-learning"]
    for selector in [
        "weak-points-type-word",
        "weak-points-type-phrase",
        "weak-points-type-all",
        "weak-points-sort-count",
        "weak-points-sort-recent",
        "voice-lab-screen",
        "voice-lab-tab-loop",
        "voice-lab-tab-google",
        "voice-lab-tab-deepgram",
        "voice-lab-conversation-loop",
        "voice-lab-stt-check",
        "voice-lab-request-tts",
    ]:
        assert f'id: "{selector}"' in flow_text

    for unsafe_action in [
        "Start Microphone",
        "Generate & Play",
        "Run Captured Turn",
        "Connect",
        "Send Test",
    ]:
        assert f'- tapOn:\n    text: "{unsafe_action}"' not in flow_text
    assert "Difficulty" not in flow_text


def test_authenticated_smokes_use_stable_native_control_selectors():
    flow_expectations = {
        "authenticated-smoke.yaml": [
            'id: "settings-screen-account"',
            'id: "settings-account-logout"',
            'id: "settings-category-backend"',
        ],
        "authenticated-diagnostics-smoke.yaml": [
            'id: "podcast-opml-screen"',
            'id: "podcast-opml-import-action"',
            'id: "podcast-opml-export-action"',
        ],
        "authenticated-interactions-smoke.yaml": [
            'id: "podcast-tab-search"',
            'id: "podcast-tab-downloads"',
            'openLink: "lumoralingo://podcast?tab=favorites"',
            'id: "settings-account-add"',
        ],
    }
    for flow_name, selectors in flow_expectations.items():
        flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")
        for selector in selectors:
            assert selector in flow_text, f"{flow_name} is missing {selector}"

    source_expectations = {
        "app/(tabs)/dictionary.tsx": [
            'testID="dictionary-screen"',
            'testID="dictionary-search-input"',
            'testID="dictionary-search-submit"',
        ],
        "app/podcast/opml.tsx": [
            'testID="podcast-opml-screen"',
            'testID="podcast-opml-import-action"',
            'testID="podcast-opml-export-action"',
        ],
        "app/player/[sourceType]/[contentId].tsx": [
            'testID="player-session-tools-toggle"',
            'testID="player-unavailable-screen"',
        ],
        "app/weak-points.tsx": [
            'testID="weak-points-screen"',
            "testID={`weak-points-type-${type}`}",
            "testID={`weak-points-sort-${opt.key}`}",
        ],
        "app/(tabs)/stats.tsx": [
            'testID="stats-screen"',
            "testID={`stats-granularity-${option.value}`}",
            'testID="stats-debug-events"',
        ],
        "src/features/settings/SettingsScreens.tsx": [
            'testID="settings-account-add"',
            'testID="settings-account-logout"',
        ],
        "src/features/podcast/PodcastTabPager.tsx": [
            "<MobileTopTabPager",
            'testIDPrefix="podcast"',
        ],
        "src/components/ui/MobileTopTabPager.tsx": [
            "testID={`${testIDPrefix}-tab-${key}`}",
        ],
        "src/features/voice/screens/VoiceLabScreen.tsx": [
            'testID="voice-lab-screen"',
        ],
    }
    for relative_path, selectors in source_expectations.items():
        source_text = (MOBILE_ROOT / relative_path).read_text(encoding="utf-8")
        for selector in selectors:
            assert selector in source_text, f"{relative_path} is missing {selector}"


def test_route_guard_covers_core_protected_mobile_deep_links():
    flow_text = (MOBILE_ROOT / "maestro" / "route-guard-smoke.yaml").read_text(
        encoding="utf-8"
    )

    protected_links = [
        "lumoralingo://podcast",
        "lumoralingo://podcast/downloads",
        "lumoralingo://podcast/favorites",
        "lumoralingo://podcast/playlists",
        "lumoralingo://podcast/playlist/mobile-e2e-playlist",
        "lumoralingo://podcast/opml",
        "lumoralingo://podcast/mobile-e2e-feed",
        "lumoralingo://podcast/preview?rss_url=https%3A%2F%2Fexample.com%2Ffeed.xml",
        "lumoralingo://podcast/player?episodeId=42",
        "lumoralingo://review-queue",
        "lumoralingo://review/podcast/mobile-e2e-review",
        "lumoralingo://dictionary",
        "lumoralingo://reading",
        "lumoralingo://reading/mobile-e2e-reading",
        "lumoralingo://sentence-study",
        "lumoralingo://study/mobile-e2e-reading",
        "lumoralingo://weak-points",
        "lumoralingo://settings",
        "lumoralingo://voice",
        "lumoralingo://voice-lab",
        "lumoralingo://stats",
        "lumoralingo://library",
        "lumoralingo://nav",
        "lumoralingo://audiobook",
        "lumoralingo://audiobook/mobile-e2e-audiobook",
        "lumoralingo://comic",
        "lumoralingo://comic/mobile-e2e-comic",
        "lumoralingo://pdf/mobile-e2e-pdf",
        "lumoralingo://pdf-visual/mobile-e2e-pdf",
        "lumoralingo://books",
        "lumoralingo://books/some-file",
        "lumoralingo://performance/analytics-debug",
        "lumoralingo://performance",
        "lumoralingo://debug/design-system",
        "lumoralingo://player/podcast/mobile-e2e-episode",
        "lumoralingo://player/audiobook/mobile-e2e-audiobook",
    ]

    guarded_links = re.findall(r'PROTECTED_LINK: "([^"]+)"', flow_text)
    assert guarded_links == protected_links
    assert flow_text.count("file: flows/assert-protected-route.yaml") == len(
        protected_links
    )
    assert '- assertVisible:\n    text: "Welcome back|Sign in"' not in flow_text

    helper_path = MOBILE_ROOT / "maestro" / "flows" / "assert-protected-route.yaml"
    helper_text = helper_path.read_text(encoding="utf-8")
    assert 'openLink: "lumoralingo://auth/add-account"' in helper_text
    assert 'visible: "^Welcome$"' in helper_text
    assert 'openLink: "${PROTECTED_LINK}"' in helper_text
    assert 'visible: "^Welcome back$"' in helper_text
    assert "- assertNotVisible:" in helper_text
    assert 'text: "Render Error"' in helper_text


def test_authenticated_navigation_smoke_covers_bottom_tabs():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-navigation-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-navigation"]

    for tab_label in ["Home", "Library", "Review", "Stats", "Settings"]:
        assert f'id: "mobile-tab-{tab_label.lower()}"' in flow_text

    for destination_signal in [
        'id: "mobile-home-collections"',
        'id: "source-shelf-pager"',
        'id: "review-mode-pager"',
        'id: "stats-screen"',
        'id: "settings-screen-index"',
    ]:
        assert destination_signal in flow_text


def test_authenticated_player_smoke_covers_unified_player_shells_without_playback():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-player-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-player"]
    assert flow_name in scripts["test:e2e:authenticated-regression"]
    assert "clearState" in flow_text
    assert "tcp:8000" in scripts["test:e2e:authenticated-player"]

    for expected_signal in [
        "lumoralingo://player/podcast/mobile-e2e-episode",
        "Podcast",
        'text: "Show"',
        'text: "Mask"',
        'id: "player-session-tools-toggle"',
        'text: "Replay after Mark"',
        'text: "Reveal context on final replay"',
        "No transcript segments available",
        "lumoralingo://player/audiobook/mobile-e2e-missing-audiobook",
        'id: "player-unavailable-screen"',
        'text: "Player unavailable"',
    ]:
        assert expected_signal in flow_text

    assert 'text: "Play"' not in flow_text
    assert 'text: "Pause"' not in flow_text
    assert "mobile-e2e-audiobook" not in flow_text


def test_authenticated_dictionary_smoke_covers_lookup_without_ai_context():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-dictionary-lookup-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-dictionary"]
    assert 'id: "dictionary-screen"' in flow_text
    assert flow_text.count('id: "dictionary-search-input"') == 2
    assert 'id: "dictionary-search-submit"' in flow_text
    assert 'inputText: "example"' in flow_text
    assert "pressKey: Enter" not in flow_text
    assert 'text: "Cancel"' in flow_text
    assert 'text: "Type a word..."' not in flow_text

    for expected_signal in [
        "Enter a word to see definitions from active dictionaries.",
        "Local Collins",
        "Free ECDICT",
        "Wiktextract",
    ]:
        assert expected_signal in flow_text

    assert "AI Context Analysis" not in flow_text


def test_epub_css_semantics_accepts_phrase_scoped_native_token_ids():
    flow_text = (
        MOBILE_ROOT / "maestro" / "authenticated-epub-css-semantics.yaml"
    ).read_text(encoding="utf-8")
    for token_id in ["italic", "bold", "underline", "strike"]:
        assert f'id: "token-3-{token_id}.*"' in flow_text

    verifier_text = (
        REPO_ROOT / "scripts" / "verify_mobile_epub_css_semantics.mjs"
    ).read_text(encoding="utf-8")
    assert "candidate.testID.startsWith(`${testIDPrefix} `)" in verifier_text
    assert "description.includes('id=\"token-4-h2o')" in verifier_text


def test_authenticated_real_library_smoke_covers_seeded_category_hubs():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-real-library-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-real-library"]

    for expected_signal in [
        "lumoralingo://library",
        "mobile-e2e-reading",
        "Mobile E2E Audiobook",
        "mobile-library-category-books",
        "mobile-library-category-audiobooks",
        "mobile-library-category-podcasts",
        "mobile-library-category-comics",
    ]:
        assert expected_signal in flow_text

    assert "Sources" not in flow_text


def test_authenticated_real_content_uses_visible_reader_back_control():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-real-content-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-real-content"]
    assert 'text: "BACK|Back"' in flow_text
    assert (
        '- back\n- extendedWaitUntil:\n    visible: "Mobile E2E Reading'
        not in flow_text
    )
