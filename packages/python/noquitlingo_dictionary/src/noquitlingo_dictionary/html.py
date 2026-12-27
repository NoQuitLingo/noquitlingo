from __future__ import annotations

from bs4 import BeautifulSoup


def _default_resource_url_builder(path: str) -> str:
    return f"/dict/resource?path={path}"


def _default_asset_url_builder(path: str, subdir: str) -> str:
    asset_base = f"/dict-assets/{subdir}/" if subdir else "/dict-assets/"
    clean_path = path.lstrip("/\\")
    return f"{asset_base}{clean_path}"


def decode_dictionary_definition(definition_bytes: bytes) -> str | None:
    try:
        return definition_bytes.decode("utf-8").strip()
    except UnicodeDecodeError:
        try:
            return definition_bytes.decode("gbk").strip()
        except UnicodeDecodeError:
            return None


def process_dictionary_html(
    html_content: str,
    dict_name: str,
    subdir: str,
    resource_url_builder=None,
    asset_url_builder=None,
) -> str:
    soup = BeautifulSoup(html_content, "lxml")
    resource_url_builder = resource_url_builder or _default_resource_url_builder
    asset_url_builder = asset_url_builder or _default_asset_url_builder

    for tag in soup.find_all(["img", "script", "input", "embed"], src=True):
        src = tag["src"]
        if src.startswith(("http", "https", "data:")):
            continue
        if src.lower().endswith(
            (".jpg", ".jpeg", ".png", ".gif", ".bmp", ".wav", ".mp3", ".spx")
        ):
            tag["src"] = resource_url_builder(src)
        else:
            tag["src"] = asset_url_builder(src, subdir)

    for tag in soup.find_all("link", href=True):
        href = tag["href"]
        if href.startswith(("http", "https", "data:", "#", "javascript:")):
            continue
        if href.startswith("sound://"):
            tag["href"] = resource_url_builder(href.replace("sound://", ""))
            continue
        if href.startswith("entry://"):
            continue
        tag["href"] = asset_url_builder(href, subdir)

    if "Collins" in dict_name and soup.head:
        if not soup.find("link", href=lambda h: h and "colcobuildstyle.css" in h):
            new_css = soup.new_tag(
                "link",
                rel="stylesheet",
                href=asset_url_builder("colcobuildstyle.css", subdir),
            )
            soup.head.append(new_css)
        new_js = soup.new_tag(
            "script",
            src=asset_url_builder("colcobuildoverhaul_switch.js", subdir),
        )
        soup.head.append(new_js)

    return str(soup)
