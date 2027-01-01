#!/usr/bin/env python3
"""Build a native Antigravity package from the canonical local plugin."""
import argparse
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def build(output: Path) -> None:
    plugin = ROOT / "plugins/canonry"
    portable = json.loads((plugin / "plugin.json").read_text())
    servers = json.loads((plugin / "mcp.json").read_text())["mcpServers"]
    if servers != {"canonry": {"type": "stdio", "command": "canonry-mcp", "args": []}}:
        raise ValueError("Review the canonical MCP configuration before packaging.")
    files = {}
    for name in ("canonry", "aero"):
        source = ROOT / "skills" / name
        mirror = plugin / "skills" / name
        paths = sorted(source.rglob("*"))
        if any(p.is_symlink() for p in paths):
            raise ValueError(f"Symlink in {name} skill")
        for path in paths:
            if path.is_dir():
                continue
            relative = path.relative_to(source)
            if path.suffix != ".md" or path.read_bytes() != (mirror / relative).read_bytes():
                raise ValueError(f"Unexpected file or stale mirror: {path}")
            files[Path("skills") / name / relative] = path
        if not (source / "SKILL.md").is_file():
            raise ValueError(f"Missing {name} SKILL.md")
        if {p.relative_to(source) for p in paths if p.is_file()} != {
            p.relative_to(mirror) for p in mirror.rglob("*") if p.is_file()
        }:
            raise ValueError(f"Stale {name} mirror")
    files[Path("assets/logo.png")] = ROOT / "plugins/canonry-openai-directory/assets/logo.png"
    files[Path("README.md")] = ROOT / "plugins/canonry-antigravity-directory/README.md"
    files[Path("LICENSE")] = ROOT / "LICENSE"
    output.mkdir(parents=True, exist_ok=False)
    manifest = {
        "$schema": "https://antigravity.google/schemas/v1/plugin.json",
        **{key: portable[key] for key in ("name", "version", "author", "repository", "license")},
        "displayName": "Canonry",
        "description": "Open-source AI SEO and visibility. Track mentions, connect site traffic and search data, and run AEO operations with your agent.",
        "homepage": "https://docs.canonry.ai/",
        "keywords": ["ai-seo", "aeo", "geo", "ai-visibility", "brand-mentions", "mcp"],
        "logo": "assets/logo.png",
        "suggestedPrompts": [
            "Show my saved AI visibility results by engine and market.",
            "Compare AI mention changes with search and server-side traffic.",
            "Use saved audit evidence to propose improvements for my site.",
        ],
    }
    config = {"mcpServers": {"canonry": {"command": "canonry-mcp", "args": []}}}
    for filename, data in (("plugin.json", manifest), ("mcp_config.json", config)):
        (output / filename).write_text(json.dumps(data, indent=2) + "\n")
    for relative, source in files.items():
        if source.is_symlink():
            raise ValueError(f"Symlink not allowed: {source}")
        target = output / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory for the generated plugin")
    build(parser.parse_args().output)
