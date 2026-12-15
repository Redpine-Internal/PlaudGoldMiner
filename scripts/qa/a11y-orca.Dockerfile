FROM node:22-bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends orca firefox-esr dbus-x11 xvfb xauth xdotool python3-pyatspi speech-dispatcher openbox fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
USER node
