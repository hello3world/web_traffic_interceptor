FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
# --trusted-host — запасной вариант для сетей с перехватом TLS,
# где pip не может проверить сертификат pypi.org.
RUN pip install --no-cache-dir \
    --trusted-host pypi.org \
    --trusted-host files.pythonhosted.org \
    --trusted-host pypi.python.org \
    -r requirements.txt

COPY app ./app
COPY static ./static

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
