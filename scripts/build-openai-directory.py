#!/usr/bin/env python3
"""Build the skills-only public OpenAI listing, without a runtime or MCP server."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "plugins/canonry"
LISTING = ROOT / "plugins/canonry-openai-directory"


def read(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Not a regular package file: {path}")
    return path.read_bytes()


def build(output, version):
    native = json.loads(read(SOURCE / "plugin.json"))
    manifest = json.loads(read(LISTING / "plugin.json"))
    version = version or native["version"]
    if not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version):
        raise ValueError("Marketplace version must be MAJOR.MINOR.PATCH")
    approved_version = manifest["version"]
    manifest["version"] = version
    extension = manifest["extensions"]["com.openai"]
    if (set(manifest["extensions"]) != {"com.openai"}
            or set(extension) != {"requires_local_executor", "interface", "review", "publication"}
            or extension["requires_local_executor"] is not True
            or extension["interface"]["category"] != "Data & Analytics"
            or set(manifest) != {"$schema", "name", "version", "description", "author",
                                 "homepage", "repository", "license", "keywords", "extensions"}):
        raise ValueError("Manifest must remain the desktop-only skills listing")
    if native["version"] != approved_version:
        extension["publication"]["release_notes"] = (
            "Refreshes the Canonry and Aero desktop skills to Canonry "
            f'{native["version"]}. The listing remains skills-only.'
        )
    files = {
        "plugin.json": (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode(),
        "LICENSE": read(SOURCE / "LICENSE"),
        "README.md": read(LISTING / "README.md").replace(
            approved_version.encode(), native["version"].encode()
        ),
    }
    for asset in ("logo.png", "logo-dark.png"):
        png = read(LISTING / "assets" / asset)
        if png[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack("!II", png[16:24]) != (512, 512):
            raise ValueError(f"Invalid 512x512 logo: {asset}")
        files[f"assets/{asset}"] = png
    safety = "\n" + read(LISTING / "desktop-safety.md").decode() + "\n"
    for name in ("aero", "canonry"):
        origin = SOURCE / "skills" / name
        if origin.is_symlink() or not origin.is_dir():
            raise ValueError(f"Invalid skill directory: {origin}")
        canonical = ROOT / "skills" / name
        if canonical.is_symlink() or any(p.is_symlink() for p in canonical.rglob("*")):
            raise ValueError(f"Unexpected canonical skill symlink: {name}")
        if ({p.relative_to(origin) for p in origin.rglob("*") if p.is_file()}
                != {p.relative_to(canonical) for p in canonical.rglob("*") if p.is_file()}):
            raise ValueError(f"Skill file inventory drift: {name}; run pnpm plugin:sync")
        for path in sorted(origin.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"Unexpected symlink: {path}")
            if path.is_dir():
                continue
            relative = path.relative_to(origin)
            if (not re.fullmatch(r"(?:references/)?[\w-]+\.md", relative.as_posix())
                    or any(part.startswith(".") for part in relative.parts)):
                raise ValueError(f"Unexpected skill file: {relative}")
            content = read(path)
            if content != read(canonical / relative):
                raise ValueError(f"Skill content drift: {name}/{relative}; run pnpm plugin:sync")
            if relative.as_posix() == "SKILL.md":
                skill = content.decode()
                if not skill.startswith(f"---\nname: {name}\ndescription: "):
                    raise ValueError(f"Invalid skill frontmatter: {name}")
                end = skill.index("\n", skill.index("\n# ") + 1)
                content = (skill[:end+1] + safety + skill[end+1:]).encode()
            files[f"skills/{name}/{relative.as_posix()}"] = content
        if f"skills/{name}/SKILL.md" not in files:
            raise ValueError(f"Missing entrypoint: {name}")

    output.mkdir(parents=True, exist_ok=True)
    dest = output / f"canonry-skills-{version}-data-analytics.zip"
    # Stable order, modes, timestamps, and stored bytes: no machine-specific ZIP metadata.
    with zipfile.ZipFile(dest, "w") as archive:
        for name, content in sorted(files.items()):
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, content)
    with zipfile.ZipFile(dest) as archive:
        if archive.testzip() is not None or sorted(archive.namelist()) != sorted(files):
            raise ValueError("Archive failed integrity check")
    print(f"{hashlib.sha256(dest.read_bytes()).hexdigest()}  {dest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--version", help="Optional explicit marketplace version")
    args = parser.parse_args()
    build(args.output_dir, args.version)
