# Walmart.ca MCP server: headed Chrome on a virtual display (Xvfb), so the site does not see a headless browser.
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates unzip xvfb xauth fonts-liberation fonts-noto-color-emoji \
      x11vnc fluxbox novnc websockify python3 python3-pip tini \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 \
      libgtk-3-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libx11-xcb1 libxcb1 libxcomposite1 libxdamage1 \
      libxext6 libxfixes3 libxkbcommon0 libxrandr2 libxshmfence1 \
    && rm -rf /var/lib/apt/lists/*

# Optional HTTP transport (streamable HTTP / SSE) around the stdio server.
RUN pip3 install --no-cache-dir --break-system-packages mcp-proxy==0.13.0

# Pin one Chrome build: the profile, and the site's view of the browser, stay consistent across rebuilds.
ARG CHROME_VERSION=158.0.8127.107
RUN npx -y @puppeteer/browsers@3.3.1 install chrome@${CHROME_VERSION} --path /opt/chrome \
    && ln -s "$(find /opt/chrome -type f -name chrome -path '*chrome-linux64*' | head -1)" /usr/local/bin/chrome

WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --no-audit --no-fund
COPY src ./src
RUN npm run build && npm prune --omit=dev

COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && mkdir -p /profile && chown node:node /profile

ENV CHROME_PATH=/usr/local/bin/chrome \
    WALMART_PROFILE_DIR=/profile \
    DISPLAY=:99
USER node
VOLUME /profile
EXPOSE 3000 6080
ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
CMD ["stdio"]
