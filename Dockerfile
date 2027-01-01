FROM node:22-bookworm-slim AS node
FROM python:3.11-slim-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOME=/home/app \
    LYRICS_HOST=0.0.0.0 LYRICS_PORT=8000
WORKDIR /app
RUN groupadd --gid 1000 app && useradd --uid 1000 --gid app --create-home app
COPY requirements.txt requirements.lock ./
RUN pip install --no-cache-dir -r requirements.txt -c requirements.lock
ARG INSTALL_WHISPER_MODEL=0
ARG WHISPER_MODEL=base.en
RUN mkdir -p /app/data /app/models && \
    if [ "$INSTALL_WHISPER_MODEL" = "1" ]; then \
      python -c "from faster_whisper.utils import download_model; download_model('${WHISPER_MODEL}', output_dir='/app/models/${WHISPER_MODEL}', use_auth_token=False)"; \
    fi
ARG INSTALL_VOICE=0
RUN if [ "$INSTALL_VOICE" = "1" ]; then \
      pip install --no-cache-dir "piper-tts>=1.9,<2" -c requirements.lock && \
      python -m piper_tts.download_voices --download-dir /app/models/voice-en en_US-lessac-medium; \
    fi
COPY --chown=app:app *.py *.mjs *.js *.html *.css *.svg *.png *.ico *.webmanifest ./
RUN chown -R app:app /app/data /app/models
USER 1000:1000
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os, urllib.request; p = os.environ.get('PORT') or os.environ.get('LYRICS_PORT') or '8000'; urllib.request.urlopen(f'http://127.0.0.1:{p}/healthz', timeout=3)" || exit 1
CMD ["python", "server.py"]
