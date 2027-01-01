"""Exercise the actual privileged workflow shell with no network or credentials.

Run: python3 scripts/test-mcp-registry-publish.py (requires Bash and jq).
"""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = (ROOT / ".github/workflows/publish-mcp-registry.yml").read_text()
SCRIPT = textwrap.dedent(WORKFLOW.split("        run: |\n", 1)[1])
VERSION = "7.218.0"
OLDER = "7.211.0"
NEWER = "7.219.0"

# Substitute only external commands in PATH, not the production shell itself.
# Every unexpected URL or executable invocation fails. Fake publisher's state
# is visible to subsequent mocked reads; no production Registry can be called.
CURL = r'''
import json, os, pathlib, sys
args = sys.argv[1:]
fixture = json.loads(os.environ["FIXTURE"])
state = pathlib.Path(os.environ["STATE"])
calls = state / "calls"
url = next(a for a in args if a.startswith("https://"))
prefix = "https://registry.npmjs.org/@canonry%2Fcanonry/"
registry = "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Canonry%2Fcanonry/versions/"
target = os.environ["VERSION"]
published = (state / "published").exists()
def package(version):
    return dict(name="@canonry/canonry", version=version, mcpName="io.github.Canonry/canonry",
                license="MIT", bin={"canonry-mcp": "bin/canonry-mcp.mjs"},
                dist={"tarball": f"https://registry.npmjs.org/@canonry/canonry/-/canonry-{version}.tgz"})
def registry_entry(version):
    manifest = json.loads(pathlib.Path("server.json").read_text()) if pathlib.Path("server.json").exists() else {}
    manifest.update(name="io.github.Canonry/canonry", version=version)
    return {"server": manifest, "_meta": {"io.modelcontextprotocol.registry/official": {
        "status": "active", "isLatest": True}}}
def take(key, default):
    path = state / key
    count = int(path.read_text()) if path.exists() else 0
    path.write_text(str(count + 1))
    values = fixture.get(key, [default])
    return values[min(count, len(values)-1)]
if url == prefix + "latest":
    ver = take("npm-latest", target)
    status, body = (404, {}) if ver is None else (200, package(ver))
elif url == prefix + target:
    status = take("npm-exact", 200)
    body = package(target)
    body.update(fixture.get("metadata", {}))
elif url == package(target)["dist"]["tarball"]:
    status, body = take("tarball", 200), {}
elif url == registry + "latest":
    ver = take("registry-latest", "7.211.0")
    status, body = (404, {}) if ver is None else (200, registry_entry(ver))
elif url == registry + target:
    status = take("registry-exact", 200 if published else 404)
    body = registry_entry(target)
    if fixture.get("wrong-entry"):
        body["server"]["packages"][0]["packageArguments"].append({"type": "named", "name": "--write"})
elif url == "https://github.com/modelcontextprotocol/registry/releases/download/v1.8.23/mcp-publisher_linux_amd64.tar.gz":
    status, body = 200, {}
else:
    raise SystemExit(f"Unexpected URL: {url}")
with calls.open("a") as f:
    f.write(url + "\n")
if "-o" in args:
    pathlib.Path(args[args.index("-o")+1]).write_text(json.dumps(body))
else:
    print(json.dumps(body), end="")
if "-w" in args:
    print(status, end="")
if status >= 400 and any(a.startswith("-f") for a in args):
    sys.exit(22)
'''
PUBLISHER = r"""#!/bin/bash
set -eu
printf '%s\n' "$*" >> "$STATE/publisher"
case "$*" in
  validate|login\ github-oidc) exit 0 ;;
  publish)
    if [[ "${FAIL_PUBLISH:-}" == 1 ]]; then exit 1; fi
    touch "$STATE/published"
    ;;
  *) exit 1 ;;
esac
"""


class RegistryPublisherTest(unittest.TestCase):
    def run_workflow(self, fixture=None, *, automatic=True, version=VERSION, wait=1800, fail_publish=False):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            tools = state / "bin"
            tools.mkdir()
            commands = {
                "curl": "#!/usr/bin/env python3\n" + CURL,
                "sleep": "#!/bin/bash\nexit 0\n",
                "sha256sum": "#!/bin/bash\ncat >/dev/null\n",
                "tar": '#!/bin/bash\ncp "$STATE/fake-publisher" mcp-publisher\n',
                "fake-publisher": PUBLISHER,
            }
            for name, source in commands.items():
                path = (state if name == "fake-publisher" else tools) / name
                path.write_text(source)
                path.chmod(0o700)
            env = {
                "PATH": str(tools) + os.pathsep + os.environ["PATH"],
                "VERSION": version,
                "AUTOMATIC": str(automatic).lower(),
                "NPM_WAIT_SECONDS": str(wait),
                "STATE": str(state),
                "FIXTURE": json.dumps(fixture or {}),
                "FAIL_PUBLISH": str(int(fail_publish)),
            }
            result = subprocess.run(["bash", "-c", SCRIPT], env=env, capture_output=True, text=True, timeout=20)
            calls = (state / "calls").read_text().splitlines() if (state / "calls").exists() else []
            publisher = (state / "publisher").read_text().splitlines() if (state / "publisher").exists() else []
            return result, calls, publisher

    def test_success_with_delayed_metadata_and_tarball(self):
        result, calls, publisher = self.run_workflow({
            "npm-latest": [OLDER, VERSION], "npm-exact": [404, 200], "tarball": [404, 200],
        })
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Waiting for public npm", result.stdout)
        self.assertIn("Verified", result.stdout)
        self.assertGreaterEqual(sum(url.endswith("/latest") for url in calls), 4)
        self.assertEqual(publisher, ["validate", "login github-oidc", "publish"])

    def test_already_listed_does_not_authenticate_or_publish(self):
        result, _, publisher = self.run_workflow({"registry-exact": [200]})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Already listed", result.stdout)
        self.assertEqual(publisher, [])

    def test_existing_entry_with_extra_arguments_fails_closed(self):
        result, _, publisher = self.run_workflow({"registry-exact": [200], "wrong-entry": True})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(publisher, [])

    def test_automatic_stale_rerun_and_registry_ahead_do_not_publish(self):
        for fixture in ({"npm-latest": [NEWER]}, {"registry-latest": [NEWER]}):
            with self.subTest(fixture=fixture):
                result, _, publisher = self.run_workflow(fixture)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("SUPERSEDED", result.stdout)
                self.assertEqual(publisher, [])

    def test_manual_stale_version_fails(self):
        result, _, publisher = self.run_workflow({"npm-latest": [NEWER]}, automatic=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(publisher, [])

    def test_invalid_metadata_fails_closed(self):
        for metadata in ({"name": "wrong"}, {"version": OLDER}, {"license": "UNLICENSED"},
                         {"mcpName": "wrong"}, {"bin": {"canonry-mcp": ""}},
                         {"dist": {"tarball": "https://wrong.invalid/package.tgz"}}):
            with self.subTest(metadata=metadata):
                result, _, publisher = self.run_workflow({"metadata": metadata})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(publisher, [])

    def test_newer_npm_latest_before_write_skips(self):
        result, _, publisher = self.run_workflow({"npm-latest": [VERSION, VERSION, NEWER]})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("SUPERSEDED", result.stdout)
        self.assertEqual(publisher, ["validate", "login github-oidc"])

    def test_stale_version_before_login_never_requests_token(self):
        result, _, publisher = self.run_workflow({"npm-latest": [VERSION, NEWER]})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("SUPERSEDED", result.stdout)
        self.assertEqual(publisher, ["validate"])

    def test_malformed_latest_fails_closed(self):
        result, _, publisher = self.run_workflow({"npm-latest": ["bogus"]})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(publisher, [])

    def test_newer_registry_latest_before_write_skips(self):
        result, _, publisher = self.run_workflow({"registry-latest": [OLDER, NEWER]})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("SUPERSEDED", result.stdout)
        self.assertEqual(publisher, ["validate", "login github-oidc"])

    def test_timeout_and_manual_unpublished_version_fail_before_authentication(self):
        for automatic in (True, False):
            result, _, publisher = self.run_workflow({"npm-latest": [OLDER]}, automatic=automatic, wait=0)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("manual dispatch", result.stdout)
            self.assertEqual(publisher, [])

    def test_invalid_input_never_reads_public_endpoints(self):
        result, calls, publisher = self.run_workflow(version="not-a-version")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(calls, [])
        self.assertEqual(publisher, [])

    def test_registry_error_fails_closed(self):
        result, _, publisher = self.run_workflow({"registry-exact": [503]})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(publisher, [])

    def test_publish_or_verification_failure_is_visible(self):
        for fixture, fail in (({}, True), ({"registry-exact": [404]}, False)):
            with self.subTest(fixture=fixture, fail=fail):
                result, _, publisher = self.run_workflow(fixture, fail_publish=fail)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(publisher, ["validate", "login github-oidc", "publish"])

    def test_verification_waits_for_registry_propagation(self):
        result, _, publisher = self.run_workflow({"registry-exact": [404, 404, 404, 200]})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Verified", result.stdout)
        self.assertEqual(publisher, ["validate", "login github-oidc", "publish"])


if __name__ == "__main__":
    unittest.main()
