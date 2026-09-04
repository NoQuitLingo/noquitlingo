import json
import re
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[1]
MOBILE_ROOT = REPO_ROOT / "apps" / "mobile"


def _mobile_package_scripts() -> dict[str, str]:
    package_json = json.loads(
        (MOBILE_ROOT / "package.json").read_text(encoding="utf-8")
    )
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
        flow_paths = _maestro_flow_paths(command)
        assert flow_paths, f"{name} should invoke at least one concrete Maestro flow"
        for flow_path in flow_paths:
            assert flow_path.exists(), f"{name} references missing flow {flow_path}"


def test_mobile_e2e_package_scripts_prepare_android_input_method():
    scripts = _mobile_package_scripts()
    e2e_scripts = {
        name: command
        for name, command in scripts.items()
        if name == "test:e2e" or name.startswith("test:e2e:")
    }

    assert (
        scripts["maestro:prepare-device"]
        == "adb shell settings put secure stylus_handwriting_enabled 0"
    )
    for name, command in e2e_scripts.items():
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
    assert "tcp:8000" not in default_command

    for flow_path in default_flows:
        flow_text = flow_path.read_text(encoding="utf-8")
        assert "launchApp" in flow_text, f"{flow_path.name} should foreground the app"
        assert "clearState" not in flow_text, (
            f"{flow_path.name} must remain state-independent"
        )

    smoke_text = (MOBILE_ROOT / "maestro" / "smoke.yaml").read_text(encoding="utf-8")
    startup_wait = 'visible: "Welcome|Home|Sources|Review|Stats|Settings"'
    add_account_link = 'openLink: "lumoralingo://auth/add-account"'
    assert startup_wait in smoke_text
    assert smoke_text.index(startup_wait) < smoke_text.index(add_account_link)
    assert "Welcome back|Sign in|Sign-in options|Sources|Review|Stats" not in smoke_text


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
    ]
    assert "tcp:8000" in authenticated_command
    assert not any("-real-" in flow for flow in authenticated_flows)

    seeded_command = scripts["test:e2e:seeded-regression"]
    seeded_flows = [path.name for path in _maestro_flow_paths(seeded_command)]
    assert seeded_flows == [
        "authenticated-real-content-smoke.yaml",
        "authenticated-real-learning-smoke.yaml",
        "authenticated-real-sources-smoke.yaml",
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
        ]
        for path in _maestro_flow_paths(scripts[script_name])
    }

    assert flow_names == bundled_flow_names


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
        "Home|Sources|Review|Stats|Settings",
        "Back to account manager",
    ]:
        assert expected_signal in flow_text

    assert '- tapOn:\n    text: "Create Account"' not in flow_text


def test_authenticated_maestro_login_uses_dev_only_prefill_and_submit_id():
    login_screen = (MOBILE_ROOT / "app" / "auth" / "login.tsx").read_text(
        encoding="utf-8"
    )
    login_surface = (
        MOBILE_ROOT / "src" / "features" / "auth" / "LoginSurface.tsx"
    ).read_text(encoding="utf-8")
    expected_login_sequence = '''- openLink: "lumoralingo://auth/add-account?maestroLogin=dev-admin"
- extendedWaitUntil:
    visible: "Welcome|Welcome back"
    timeout: 30000
- extendedWaitUntil:
    visible: "admin@test.com"
    timeout: 10000
- tapOn:
    id: "login-submit-button"'''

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

    for flow_path in sorted((MOBILE_ROOT / "maestro").glob("authenticated*.yaml")):
        flow_text = flow_path.read_text(encoding="utf-8")
        assert expected_login_sequence in flow_text, flow_path.name
        assert (
            flow_text.count(
                'openLink: "lumoralingo://auth/add-account?maestroLogin=dev-admin"'
            )
            >= 2
        ), flow_path.name
        startup_prefix = flow_text.split(expected_login_sequence, 1)[0]
        assert (
            "Continue|Close|Welcome back|Sign in|LumoraLingo" not in startup_prefix
        ), flow_path.name
        assert "Welcome back|Sign in|Sign-in options" not in startup_prefix, (
            flow_path.name
        )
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
        "lumoralingo://settings",
        'text: "Log out"',
        "Welcome back|Sign in|Sign-in options",
        'text: "Welcome back"',
        'text: "Sign in"',
    ]:
        assert expected_signal in flow_text


def test_authenticated_stats_smoke_covers_granularity_and_debug_links():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-stats-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-stats"]
    assert "clearState" in flow_text
    assert "tcp:8000" in scripts["test:e2e:authenticated-stats"]

    for expected_signal in [
        "lumoralingo://stats",
        'text: "Day"',
        'text: "Week"',
        'text: "Month"',
        'text: "Algo"',
        'text: "Curve"',
        'text: "Events"',
        "Review Debug|Raw Output|Failed to load debug data",
        "Memory Curve Debug|Raw Output|Failed to load memory debug",
        "Analytics Debug|Tracker State|Sample|Flush|Clear",
    ]:
        assert expected_signal in flow_text

    assert "Export Learning Trends" not in flow_text


def test_authenticated_learning_smoke_scrolls_to_voice_lab_action_controls():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-learning-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-learning"]
    assert 'text: "Connect Probe"' in flow_text
    assert 'text: "Run LLM Test"' in flow_text

    assert 'element:\n      text: "Run LLM Test"\n    direction: DOWN' in flow_text
    assert 'element:\n      text: "LLM Loop Test"\n    direction: DOWN' not in flow_text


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
        "lumoralingo://sources",
        "lumoralingo://nav",
        "lumoralingo://audiobook",
        "lumoralingo://audiobook/mobile-e2e-audiobook",
        "lumoralingo://comic",
        "lumoralingo://comic/mobile-e2e-comic",
        "lumoralingo://pdf/mobile-e2e-pdf",
        "lumoralingo://pdf-visual/mobile-e2e-pdf",
        "lumoralingo://performance/analytics-debug",
        "lumoralingo://performance",
        "lumoralingo://debug/design-system",
        "lumoralingo://player/podcast/mobile-e2e-episode",
        "lumoralingo://player/audiobook/mobile-e2e-audiobook",
    ]

    for link in protected_links:
        assert link in flow_text


def test_authenticated_navigation_smoke_covers_bottom_tabs():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-navigation-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-navigation"]

    for tab_label in ["Home", "Sources", "Review", "Stats", "Settings"]:
        assert f'text: "{tab_label}"' in flow_text

    for destination_signal in [
        "Reading Sources",
        "Local Library",
        "All caught up",
        "Learning Trends",
        "Log out",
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
        'text: "Session tools"',
        'text: "Replay after Mark"',
        'text: "Reveal context on final replay"',
        "No transcript segments available",
        "lumoralingo://player/audiobook/mobile-e2e-missing-audiobook",
        "Failed to load player|Audiobook",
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
    assert 'inputText: "example"' in flow_text
    assert "pressKey: Enter" in flow_text
    assert 'text: "Cancel"' in flow_text

    for expected_signal in [
        "Enter a word to see definitions from active dictionaries.",
        "Local Collins",
        "Free ECDICT",
        "Wiktextract",
    ]:
        assert expected_signal in flow_text

    assert "AI Context Analysis" not in flow_text


def test_authenticated_real_sources_smoke_covers_seeded_study_modes_only():
    scripts = _mobile_package_scripts()
    flow_name = "authenticated-real-sources-smoke.yaml"
    flow_text = (MOBILE_ROOT / "maestro" / flow_name).read_text(encoding="utf-8")

    assert flow_name in scripts["test:e2e:authenticated-real-sources"]

    for expected_signal in [
        "mobile-e2e-reading",
        "Mobile E2E Audiobook",
        "Study Modes",
        "Sentence Study",
        "Casual",
        "Timeline",
    ]:
        assert expected_signal in flow_text

    for mode_label in ["Reading", "Sentence Study", "Casual", "Timeline"]:
        assert f'- tapOn:\n    text: "{mode_label}"' not in flow_text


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
