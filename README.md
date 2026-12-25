# lawn

Video review platform for creative teams. Built by Theo.

## IMPORTANT NOTICE

I am, effectively, not accepting PRs at this time. This may change in the future. My preferred "PR" method is to describe problems in the issues tab and give me detailed prompts I can quickly copy/paste into my agent of choice.

## ...why did you build this?

I got tired of Frame.io slowly regressing. I wanted something simple, fast and reliable.

I don't know how much time I'll have to maintain this long term, so I decided to open source it. I have no idea where this project is going long term.

My team is using lawn every day already. We intend to continue, and we intend to keep adding things we need throughout.

## CLI and agents

You can drive lawn from a terminal or coding agent with the `lawn` CLI:

```sh
curl -fsSL https://lawn.video/install.sh | sh
~/.local/bin/lawn login
```

Works on macOS and Linux (including WSL) and installs to `~/.local/bin`. Add `~/.local/bin` to `PATH` to run `lawn` without the full path. `lawn login` prints an approval URL you open in your browser to grant full or read-only access.

For chat apps and other MCP clients, connect to the hosted MCP server at `https://lawn.video/mcp` (OAuth sign-in). Local uploads need the CLI.

Read the [agent guide](https://lawn.video/skill.md) (also available via `lawn skill`) for commands and usage, or [docs/agents.md](docs/agents.md) for how it works under the hood.

## Docs

- [Setup](docs/setup.md)
- [Deployment](docs/deployment.md)
- [Design language](CLAUDE.md#design-language)
- [Agents](docs/agents.md)
