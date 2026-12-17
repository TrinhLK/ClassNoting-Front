FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates chromium chromium-driver ffmpeg pulseaudio pulseaudio-utils \
    python3 python3-requests python3-selenium tini xauth x11vnc xvfb \
    fonts-liberation libnss3-tools && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin meetbot \
    && install -d -o meetbot -g meetbot -m 700 /data \
    && install -d -m 1777 /tmp/.X11-unix
WORKDIR /app
COPY worker.py /app/
USER meetbot
ENV HOME=/home/meetbot DISPLAY=:99 XDG_RUNTIME_DIR=/tmp/meetbot LANGUAGE=en_US
ENTRYPOINT ["/usr/bin/tini","--","python3","/app/worker.py"]
CMD ["run"]
