# The machine that connects a person's Claude plan: the stock Claude Code CLI and nothing else, so it starts
# quickly. It runs `claude setup-token` once per connection and is deleted afterwards. No session runs here.
FROM mirror.gcr.io/library/node:24-trixie-slim

RUN npm install -g @anthropic-ai/claude-code@2.1.337 && claude --version && rm -rf /root/.npm

ENTRYPOINT ["sleep", "infinity"]
