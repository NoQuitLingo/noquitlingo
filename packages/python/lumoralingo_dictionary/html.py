from __future__ import annotations

from bs4 import BeautifulSoup


def decode_dictionary_definition(definition_bytes: bytes) -> str | None:
    try:
        return definition_bytes.decode("utf-8").strip()
    except UnicodeDecodeError:
        try:
            return definition_bytes.decode("gbk").strip()
        except UnicodeDecodeError:
            return None


def process_dictionary_html(html_content: str, dict_name: str, subdir: str) -> str:
    soup = BeautifulSoup(html_content, "lxml")
    asset_base = f"/dict-assets/{subdir}/" if subdir else "/dict-assets/"

    for tag in soup.find_all(["img", "script", "input", "embed"], src=True):
        src = tag["src"]
        if src.startswith(("http", "https", "data:")):
            continue
        if src.lower().endswith(
            (".jpg", ".jpeg", ".png", ".gif", ".bmp", ".wav", ".mp3", ".spx")
        ):
            tag["src"] = f"/dict/resource?path={src}"
        else:
            clean_src = src.lstrip("/\\")
            tag["src"] = f"{asset_base}{clean_src}"

    for tag in soup.find_all("link", href=True):
        href = tag["href"]
        if href.startswith(("http", "https", "data:", "#", "javascript:")):
            continue
        if href.startswith("sound://"):
            tag["href"] = f"/dict/resource?path={href.replace('sound://', '')}"
            continue
        if href.startswith("entry://"):
            continue
        clean_href = href.lstrip("/\\")
        tag["href"] = f"{asset_base}{clean_href}"

    if "Collins" in dict_name and soup.head:
        if not soup.find("link", href=lambda h: h and "colcobuildstyle.css" in h):
            new_css = soup.new_tag(
                "link", rel="stylesheet", href=f"{asset_base}colcobuildstyle.css"
            )
            soup.head.append(new_css)
        new_js = soup.new_tag("script", src=f"{asset_base}colcobuildoverhaul_switch.js")
        soup.head.append(new_js)

    return str(soup)
