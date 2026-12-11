"""Checks the OpenAI plugin package against the rules in OpenAI's plugin docs (Package your plugin, Upload and submit,
Submission errors) and the Agent Plugins 1.0.0 schemas, before it's zipped. No dependencies.

Usage: python3 -I validate.py [plugin-root]   (default: matter-mail next to this file)
"""

import json
import os
import re
import struct
import sys

root = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "matter-mail")
problems, notes = [], []


def problem(text):
    problems.append(text)


def load(name):
    try:
        with open(os.path.join(root, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception as error:  # noqa: BLE001
        problem(f"{name}: {error}")
        return {}


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return struct.unpack(">II", head[16:24])


plugin = load("plugin.json")
mcp = load("mcp.json")

# Agent Plugins manifest schema.
allowed = {"$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"}
for key in plugin:
    if key not in allowed:
        problem(f"plugin.json: '{key}' isn't allowed at the top level")
if plugin.get("$schema") != "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json":
    problem("plugin.json: $schema must be the Agent Plugins 1.0.0 plugin schema")
name = plugin.get("name", "")
if not re.fullmatch(r"(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", name) or len(name) > 64:
    problem("plugin.json: name must be lowercase letters, numbers and single hyphens, at most 64 characters")
if not re.fullmatch(r"\d+\.\d+\.\d+", plugin.get("version", "")):
    problem("plugin.json: use a semantic version for submission")
if len(plugin.get("description", "")) > 4000:
    problem("plugin.json: description is over 4000 characters")
if len(plugin.get("keywords", [])) > 25:
    problem("plugin.json: at most 25 keywords")
author = plugin.get("author", {})
if set(author) - {"name", "email", "url"} or len(author.get("name", "")) > 120:
    problem("plugin.json: author takes name (≤120), email and url only")

openai = plugin.get("extensions", {}).get("com.openai", {})
interface = openai.get("interface", {})
limits = {"displayName": 30, "shortDescription": 30, "longDescription": 4000, "developerName": 80}
for field, limit in limits.items():
    value = interface.get(field)
    if not value:
        problem(f"interface.{field} is required")
    elif len(value) > limit:
        problem(f"interface.{field} is {len(value)} characters; the limit is {limit}")
if not interface.get("category"):
    problem("interface.category is required")
caps = interface.get("capabilities", [])
if len(caps) > 20 or any(len(c) > 120 for c in caps):
    problem("interface.capabilities: at most 20, each at most 120 characters")
for field in ("websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"):
    url = interface.get(field, "")
    if not url.startswith("https://") or len(url) > 1024 or "@" in url.split("/")[2]:
        problem(f"interface.{field} must be an https URL without credentials (needed for MCP review)")
    else:
        notes.append(f"{field}: {url} (check it loads before submitting)")
prompts = interface.get("defaultPrompt", [])
prompts = [prompts] if isinstance(prompts, str) else prompts
if len(prompts) > 3 or any(len(p) > 128 for p in prompts) or len(set(prompts)) != len(prompts) or any("@" in p for p in prompts):
    problem("interface.defaultPrompt: up to three unique prompts, at most 128 characters, no @mentions")
for field in ("logo", "composerIcon", "logoDark", "composerIconDark"):
    value = interface.get(field)
    if value is None:
        if field in ("logo", "composerIcon"):
            problem(f"interface.{field} is required for distribution")
        continue
    if not value.startswith("./"):
        problem(f"interface.{field} must start with ./")
        continue
    path = os.path.normpath(os.path.join(root, value))
    if not path.startswith(os.path.abspath(root)) or not os.path.isfile(path):
        problem(f"interface.{field}: {value} is missing")
        continue
    if os.path.getsize(path) > 5 * 1024 * 1024:
        problem(f"interface.{field}: over 5 MiB")
    size = png_size(path) if path.endswith(".png") else None
    if size and (size[0] != size[1] or size[0] < 48 or size[0] > 4096):
        problem(f"interface.{field}: must be square, 48 to 4096 pixels (is {size[0]}×{size[1]})")
for field in ("brandColor", "brandColorDark"):
    if field in interface and not re.fullmatch(r"#[0-9A-Fa-f]{6}", interface[field]):
        problem(f"interface.{field} must be #RRGGBB")
for field in ("apps", "hooks"):
    if field in openai:
        problem(f"extensions.com.openai.{field}: packages with {field} can't be submitted")
onboarding = openai.get("onboardingSkill")
if onboarding and not os.path.isfile(os.path.join(root, onboarding)):
    problem(f"onboardingSkill {onboarding} is missing")

review = openai.get("review", {})
for forbidden in ("test_credentials", "reviewer_instructions"):
    if forbidden in review:
        problem(f"review.{forbidden} isn't allowed in the package; use the dashboard")
cases = review.get("test_cases", {})
if cases:
    positive, negative = cases.get("positive", []), cases.get("negative", [])
    if len(positive) != 5 or len(negative) != 3:
        problem(f"review needs exactly 5 positive and 3 negative cases (has {len(positive)} and {len(negative)})")
    for case in positive:
        for field in ("description", "prompt", "tools_triggered", "expected_behavior"):
            if not case.get(field):
                problem(f"positive case '{case.get('description')}' needs {field}")
    for case in negative:
        if not case.get("description") or not case.get("prompt"):
            problem("each negative case needs description and prompt")
if "demo_recording_url" not in review:
    notes.append("review.demo_recording_url is missing: needed before MCP review (can also go in the dashboard)")

# MCP configuration.
if mcp.get("$schema") != "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json":
    problem("mcp.json: $schema must be the Agent Plugins 1.0.0 MCP schema")
servers = mcp.get("mcpServers", {})
if len(servers) != 1:
    problem("mcp.json: plugin-level review cases need exactly one MCP server")
for server_name, server in servers.items():
    if not server_name.strip():
        problem("mcp.json: empty server name")
    if server.get("type") == "stdio":
        if set(server) - {"type", "command", "args", "env", "cwd"}:
            problem(f"mcp.json: {server_name} has fields a stdio server doesn't take")
        if any(k in ("PLUGIN_ROOT", "PLUGIN_DATA") for k in server.get("env", {})):
            problem(f"mcp.json: {server_name} must not set PLUGIN_ROOT or PLUGIN_DATA")
        cwd = server.get("cwd")
        if cwd and not re.match(r"^(?:\./|\$\{PLUGIN_ROOT\}(?:/|$)|\$\{PLUGIN_DATA\}(?:/|$))", cwd):
            problem(f"mcp.json: {server_name} cwd must be ./, ${{PLUGIN_ROOT}} or ${{PLUGIN_DATA}} rooted")
        command = "${PLUGIN_ROOT}/server/matter-mail-bridge"
        if True:
            binary = os.path.join(root, "server", "matter-mail-bridge")
            if not os.path.isfile(binary) or not os.access(binary, os.X_OK):
                problem(f"mcp.json: {command} isn't an executable in the package (run openai/bridge/build.sh)")
            else:
                import subprocess
                archs = subprocess.run(["lipo", "-archs", binary], capture_output=True, text=True).stdout.split()
                if set(archs) != {"arm64", "x86_64"}:
                    problem(f"{command}: should be universal (arm64 and x86_64), is {archs}")
                sig = subprocess.run(["codesign", "-dvv", binary], capture_output=True, text=True).stderr
                if "Authority=Developer ID Application" not in sig:
                    problem(f"{command}: isn't signed with a Developer ID (SIGN_IDENTITY=… openai/bridge/build.sh)")
        for arg in server.get("args", []):
            if arg.startswith("${PLUGIN_ROOT}/") and not os.path.isfile(os.path.join(root, arg[len("${PLUGIN_ROOT}/"):])):
                problem(f"mcp.json: {arg} isn't in the package")
        notes.append(f"{server_name}: local stdio server, so the organisation must be allowlisted for local MCP submissions")

# Skills.
skills_dir = os.path.join(root, "skills")
names = set()
for entry in sorted(os.listdir(skills_dir)):
    folder = os.path.join(skills_dir, entry)
    if not os.path.isdir(folder):
        continue
    if entry.startswith("."):
        problem(f"skills/{entry}: hidden skill folders aren't allowed")
    path = os.path.join(folder, "SKILL.md")
    if not os.path.isfile(path):
        problem(f"skills/{entry}: SKILL.md is missing")
        continue
    text = open(path, encoding="utf-8").read()
    match = re.match(r"---\n(.*?)\n---\n(.*)", text, re.S)
    if not match:
        problem(f"skills/{entry}: front matter between --- lines is missing")
        continue
    front = dict(line.split(":", 1) for line in match.group(1).splitlines() if ":" in line)
    skill_name = front.get("name", "").strip()
    description = front.get("description", "").strip()
    if not skill_name or not description:
        problem(f"skills/{entry}: name and description are required")
    if len(description) > 1024:
        problem(f"skills/{entry}: description is over 1024 characters")
    if len(f"{name}:{skill_name}") > 64:
        problem(f"skills/{entry}: '{name}:{skill_name}' is over 64 characters")
    if skill_name in names:
        problem(f"skills/{entry}: duplicate name {skill_name}")
    names.add(skill_name)
    if not match.group(2).strip():
        problem(f"skills/{entry}: instructions are empty")
    for word in ("$ARGUMENTS", "Claude"):
        if word in text:
            problem(f"skills/{entry}: mentions {word}")
if not names:
    problem("no skills")

# Things that must never be in the zip.
for folder, dirs, files in os.walk(root):
    for file in files:
        if file.startswith(".") or file.endswith((".pem", ".key", ".hex", ".env")):
            problem(f"{os.path.relpath(os.path.join(folder, file), root)} shouldn't be packaged")
        path = os.path.join(folder, file)
        if file.endswith((".js", ".json", ".md", ".sh")):
            text = open(path, encoding="utf-8").read()
            if re.search(r"(sk-[A-Za-z0-9]{20,}|Bearer [A-Za-z0-9_-]{30,})", text):
                problem(f"{os.path.relpath(path, root)} looks like it holds a secret")

for note in notes:
    print(f"note: {note}")
for p in problems:
    print(f"PROBLEM: {p}")
print(f"{len(problems)} problem(s)")
sys.exit(1 if problems else 0)
