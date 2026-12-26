# 1. Build the dashboard. Only its folder dist gets into the final image, Node does not.
FROM node:22.24.0-trixie-slim AS dashboard
WORKDIR /frontend
# The libraries come first: as long as these two files stay the same, Docker reuses this layer.
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2. The image that runs: the API, which also serves the dashboard.
FROM python:3.11.18-slim-trixie
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
# One by one instead of "COPY . .", so nothing gets in by accident.
COPY docker-entrypoint.sh config.json ./
COPY data/ data/
COPY app/ app/
COPY --from=dashboard /frontend/dist/ frontend/dist/
RUN mkdir logs var

EXPOSE 8000
# The list of alerts needs the server and the database. http.client ignores proxy settings.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["python", "-c", "\
from http.client import HTTPConnection; \
server = HTTPConnection('127.0.0.1', 8000, timeout=4); \
server.request('GET', '/alerts'); \
exit(server.getresponse().status != 200)"]

ENTRYPOINT ["sh", "/app/docker-entrypoint.sh"]
# 0.0.0.0 is needed inside a container. docker-compose.yml opens the port only to this computer.
CMD ["python", "-m", "uvicorn", "app.api:app", "--host", "0.0.0.0", "--timeout-graceful-shutdown", "3"]
