# Codex hook payloads

`owner-turn.json`: one owner turn of a Codex Agent007 as Codex 0.172 sends it to
its hooks (SessionStart, UserPromptSubmit, a shell call, an apply_patch, an MCP
tool, Stop), in the order they came. The shape (field names, `turn_id`, the
`Bash` tool with only `command`, apply_patch's patch in `tool_input.command`,
`mcp__<server with - as _>__<tool>`, Stop's `last_assistant_message`) is from a
captured run of `codex exec` with `-c hooks.*` flags; every value is made up.
