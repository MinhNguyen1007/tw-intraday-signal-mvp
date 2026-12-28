#!/bin/sh
# Starts the server with Docker in the background and opens the dashboard in the browser.
cd "$(dirname "$0")" || exit 1

fail() {
    printf '\n%s\n' "$1" >&2
    exit 1
}

command -v docker >/dev/null || fail "Docker is not installed. See https://docs.docker.com/get-started/get-docker/"
if ! output=$(docker info 2>&1); then
    echo "$output" | tail -n 1 >&2
    fail "Docker is not running, or you are not allowed to use it. Start it and try again."
fi

# "docker compose up --build" in two steps, to tell a failed build from a port that is taken.
docker compose build || fail "The build failed. The lines above say why."
printf '\nStarting the server...\n'
if ! output=$(docker compose up --detach --wait 2>&1); then
    case $output in
    *"already allocated"* | *"already in use"* | *"ports are not available"*)
        echo "$output" | tail -n 1 >&2
        fail "Another program is using the port of the dashboard. Close it, or choose another port:
APP_PORT=8080 ./start.sh"
        ;;
    esac
    echo "$output" >&2
    docker compose logs --tail 20 >&2
    fail "The server did not start. The lines above say why."
fi

# Docker knows the port, wherever it was set.
link="http://$(docker compose port app 8000)/"
if [ "$(uname)" = Darwin ]; then
    open "$link"
elif command -v xdg-open >/dev/null; then
    xdg-open "$link" >/dev/null 2>&1 &
fi
printf '\n  Open the dashboard: %s\n\n' "$link"
echo "To stop it, run this in the same folder: docker compose down"
