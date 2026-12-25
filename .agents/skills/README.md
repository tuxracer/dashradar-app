# Skills

One directory holding every agent skill for this repo.

Coding agents each look for skills in their own tool-specific path, so those paths are symlinks
pointing here:

| Path             | Target            |
| ---------------- | ----------------- |
| `.claude/skills` | `.agents/skills`  |
| `.cursor/skills` | `.agents/skills`  |

Claude Code, Cursor, opencode, and anything else that reads `.agents/skills` directly all end up
with the same set. Add a skill once, in this directory, and every agent picks it up. Adding support
for another tool means adding another symlink, not another copy.

## Naming

Name a skill as a verb phrase, verb first: `update-model`, `verify-in-browser`, `write-docs`. A skill is
something you do, and it gets asked for as a command, so the name should read like one. Not a noun
(`model-release`) and not a gerund (`writing-docs`). The rule covers the directory name and the
`name:` field, which are what a person types and what a tool lists. The heading inside the file can
use whatever wording reads best.
