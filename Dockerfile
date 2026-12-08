# The session image: a plain Linux machine with the stock Claude Code CLI. No harness code runs in it.
FROM node:24-trixie-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends \
		ca-certificates curl git jq less procps python3 python3-venv ripgrep tini unzip zip \
	&& rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code@2.1.337 && claude --version

WORKDIR /workspace
# tini collects finished orphan processes, which a turn and the agent's background commands leave behind.
ENTRYPOINT ["tini", "--"]
CMD ["sleep", "infinity"]
