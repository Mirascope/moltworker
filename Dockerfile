FROM docker.io/cloudflare/sandbox:0.7.0

# Install Node.js 22 (required by openclaw) and rsync (for R2 backup sync)
# The base image has Node 20, we need to replace it with Node 22
# Using direct binary download for reliability
ENV NODE_VERSION=22.13.1
RUN ARCH="$(dpkg --print-architecture)" \
    && case "${ARCH}" in \
         amd64) NODE_ARCH="x64" ;; \
         arm64) NODE_ARCH="arm64" ;; \
         *) echo "Unsupported architecture: ${ARCH}" >&2; exit 1 ;; \
       esac \
    && apt-get update && apt-get install -y xz-utils ca-certificates rsync \
    && curl -fsSLk https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz -o /tmp/node.tar.xz \
    && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 \
    && rm /tmp/node.tar.xz \
    && node --version \
    && npm --version

# Install pnpm globally
RUN npm install -g pnpm

# Install openclaw 
# Pin to specific version for reproducible builds
RUN npm install -g openclaw \
    && openclaw --version

# Create openclaw directories
# Config: ~/.openclaw, Workspace: ~/.openclaw/workspace, Skills: ~/.openclaw/workspace/skills
RUN mkdir -p /root/.openclaw \
    && mkdir -p /root/.openclaw/workspace \
    && mkdir -p /root/.openclaw/workspace/skills \
    && mkdir -p /root/.openclaw-templates

# Copy startup script
# Build cache bust: 2026-01-28-v26-browser-skill
COPY start-moltbot.sh /usr/local/bin/start-moltbot.sh
RUN chmod +x /usr/local/bin/start-moltbot.sh

# Copy default configuration template
COPY moltbot.json.template /root/.openclaw-templates/openclaw.json.template

# Copy custom skills
COPY skills/ /root/.openclaw/workspace/skills/

# Set working directory
WORKDIR /root/.openclaw/workspace

# Expose the gateway port
EXPOSE 18789
