# The session image: a plain Linux machine with the stock Claude Code CLI. No harness code runs in it.
FROM mirror.gcr.io/library/node:24-trixie-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends \
		ca-certificates curl git jq less procps python3 python3-venv ripgrep tini unzip zip \
	&& rm -rf /var/lib/apt/lists/*

RUN npm install -g @anthropic-ai/claude-code@2.1.337 && claude --version

# GitHub's CLI. It has no credential here: GitHubEgress adds the session's GitHub connection to what it sends.
RUN curl -fsSL -o /tmp/gh.deb "https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_linux_$(dpkg --print-architecture).deb" \
	&& dpkg -i /tmp/gh.deb && rm /tmp/gh.deb && gh --version

# Playwright with its Chromium, so a session can open and screenshot a web page without installing a browser,
# which takes a minute and adds about 850 MB to every snapshot of that session. /node_modules points at the
# global packages, so Node finds Playwright from every directory: commands in the container do not get this
# image's environment variables, so NODE_PATH would not reach them, and `import` ignores it anyway.
# The browser goes to Playwright's default place under /root.
RUN npm install -g playwright@1.65.2 \
	&& ln -s /usr/local/lib/node_modules /node_modules \
	&& playwright install --with-deps chromium \
	&& rm -rf /var/lib/apt/lists/* /root/.npm

WORKDIR /workspace
# tini collects finished orphan processes, which a turn and the agent's background commands leave behind.
ENTRYPOINT ["tini", "--"]
CMD ["sleep", "infinity"]
