# A real Chrome on a virtual screen, for machines without one. You watch and use it through noVNC; agents
# drive the same window through its debugging port. See browser/README.md.
FROM debian:bookworm-slim
ARG TARGETARCH
# Google Chrome on x86; Google ships no Chrome for ARM Linux, so ARM gets Chromium (the same engine).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg tini procps xvfb fluxbox x11vnc \
      novnc websockify fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
 && if [ "$TARGETARCH" = "amd64" ]; then \
      curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
      && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" \
           > /etc/apt/sources.list.d/google-chrome.list \
      && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable; \
    else \
      apt-get install -y --no-install-recommends chromium; \
    fi \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 1000 browser && mkdir /profile && chown browser:browser /profile
COPY entrypoint.sh /entrypoint.sh
USER browser
ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
