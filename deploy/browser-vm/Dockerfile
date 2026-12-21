# The agent's browser as a container: a virtual desktop with a real headed Google Chrome, a profile volume,
# and the DevTools port. NOT built or run by the author (no Docker where it was written); entrypoint.sh, which
# does the work, was tested natively. Build: docker build -t astra-browser deploy/browser-vm
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg xvfb x11vnc novnc websockify socat fonts-liberation fonts-noto-color-emoji \
      libasound2t64 libnss3 libgbm1 libxss1 libgtk-3-0 \
 && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google.list \
 && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
 && rm -rf /var/lib/apt/lists/*
COPY entrypoint.sh /entrypoint.sh
# Chrome's own sandbox needs privileges a container usually lacks; the container is the sandbox.
ENV CHROME_FLAGS="--no-sandbox" PROFILE_DIR=/profile
VOLUME /profile
EXPOSE 9222 6080
ENTRYPOINT ["/entrypoint.sh"]
