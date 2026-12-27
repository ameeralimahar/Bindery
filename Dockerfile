FROM node:22-bookworm-slim AS site
WORKDIR /src
COPY site/package.json site/package-lock.json ./site/
RUN cd site && npm ci
COPY site ./site
RUN cd site && npm run build

FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1

# OCR (Tesseract + Ghostscript for ocrmypdf) and Office conversion (LibreOffice)
RUN apt-get update && apt-get install -y --no-install-recommends \
      tesseract-ocr tesseract-ocr-eng ghostscript unpaper \
      libreoffice-writer libreoffice-calc libreoffice-impress \
      fonts-dejavu fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

COPY backend ./backend
COPY --from=site /src/site/dist ./site/dist

# Hugging Face Spaces runs containers as user 1000 and expects port 7860.
# Other hosts (Render, Railway) set PORT themselves, which overrides this default.
RUN useradd -m -u 1000 app && mkdir -p /data && chown -R app /app /data
USER app
ENV PORT=7860

EXPOSE 7860
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT} --workers 1 --proxy-headers --forwarded-allow-ips='127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16'"]
