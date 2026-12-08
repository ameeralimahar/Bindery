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
COPY frontend ./frontend

# Hugging Face Spaces runs containers as user 1000 and expects port 7860.
# Other hosts (Render, Railway) set PORT themselves, which overrides this default.
RUN useradd -m -u 1000 app && chown -R app /app
USER app
ENV PORT=7860

EXPOSE 7860
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers"]
