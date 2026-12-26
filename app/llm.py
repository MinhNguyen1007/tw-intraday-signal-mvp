"""Connect the language model chosen in .env: Gemini, Ollama or none.

Both are asked in the same way: one prompt, one HTTP request, one answer. There is no
switch to the other provider. Whatever goes wrong during a request is raised, and the
workflow in report.py then asks again or writes the template report.
"""

import json
import logging
import math
import os
from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import dotenv_values

from app.report import LLM, NO_API_KEY, NO_MODEL, Unavailable

logger = logging.getLogger(__name__)

GEMINI = "gemini"
OLLAMA = "ollama"

DEFAULT_TIMEOUT_SEC = 60
DEFAULT_OLLAMA_URL = "http://localhost:11434"

# With less than 24 GB of GPU memory Ollama reads only 4,096 tokens unless told otherwise.
# A rewrite prompt, with the old answer and its problems, can be longer than that.
OLLAMA_CONTEXT_TOKENS = 8192


class InvalidSettings(ValueError):
    """A setting is wrong, not just missing. The message never repeats its value,
    because somebody may have pasted the API key into the wrong line."""


def read_env(path: Path) -> dict[str, str | None]:
    """The settings of a .env file. A real environment variable wins, as in Docker.

    They are returned and not put into os.environ, so the key goes only where it is needed.
    """
    return {**dotenv_values(path, interpolate=False), **os.environ}


def connect_llm(env: Mapping[str, str | None]) -> LLM | Unavailable | None:
    """The LLM to write reports with, or None if no provider is chosen. The log says which.

    Nothing is sent yet. A mistyped setting raises InvalidSettings, so the program can
    stop at the start instead of quietly writing template reports all day.
    """

    def setting(name: str) -> str:
        return (env.get(name) or "").strip()

    provider = setting("LLM_PROVIDER").lower()
    if provider not in ("", GEMINI, OLLAMA):
        raise InvalidSettings(f"LLM_PROVIDER must be {GEMINI}, {OLLAMA} or empty")
    timeout_sec = _seconds(setting("LLM_TIMEOUT_SEC"))
    # WARNING, because Python hides INFO unless logging has been configured.
    if not provider:
        logger.warning("Reports: no AI, every report is a template")
        return None

    key = setting("GOOGLE_API_KEY")
    if provider == GEMINI and not key:
        logger.warning("Reports: no AI, because GOOGLE_API_KEY is missing in .env")
        return Unavailable(provider, NO_API_KEY)
    model_name = "GEMINI_MODEL" if provider == GEMINI else "OLLAMA_MODEL"
    model = setting(model_name)
    if not model:
        logger.warning("Reports: no AI, because %s is missing in .env", model_name)
        return Unavailable(provider, NO_MODEL)

    # The schema differs from alert to alert, so it goes with each request.
    if provider == GEMINI:
        chat, schema_option = _gemini(model, key), "response_json_schema"
    else:
        chat, schema_option = _ollama(model, _address(setting("OLLAMA_BASE_URL"))), "format"

    # Somebody may have pasted the key into the line of the model, and then it must not be
    # shown. Every key has capital letters, while the names of Gemini models have none.
    if (key and key in model) or (provider == GEMINI and model != model.lower()):
        logger.warning(
            "Reports: written by %s, but %s in .env does not look like a model",
            provider,
            model_name,
        )
    else:
        logger.warning("Reports: written by %s, model %s", provider, model)

    async def write(prompt: str, schema: dict) -> object:
        return read_answer((await chat.ainvoke(prompt, **{schema_option: schema})).text)

    return LLM(provider, write, timeout_sec, takes_schema=True)


def _seconds(text: str) -> float:
    try:
        seconds = float(text or DEFAULT_TIMEOUT_SEC)
    except ValueError:
        seconds = 0
    if not 0 < seconds < math.inf:
        raise InvalidSettings("LLM_TIMEOUT_SEC must be a number of seconds above 0")
    return seconds


def _address(text: str) -> str:
    # Checked here, because ChatOllama quietly uses localhost if it cannot read the address.
    url = text or DEFAULT_OLLAMA_URL
    try:
        parts = urlsplit(url)
        valid = parts.scheme in ("http", "https") and parts.hostname and parts.port != 0
    except ValueError:
        valid = False
    if not valid:
        raise InvalidSettings(f"OLLAMA_BASE_URL must look like {DEFAULT_OLLAMA_URL}")
    return url


# The libraries are imported only when they are needed: together they take seconds to load.
#
# Neither of the two asks again on its own. The workflow does that, and two layers would
# multiply: 3 requests of ours times 6 of the Google library are 18.
#
# Neither gets a time limit of its own. The workflow stops the whole request after
# LLM_TIMEOUT_SEC, while a limit in the library may only count the silence between two pieces.
#
# Neither gets a temperature. Google asks not to send one, and an Ollama model can bring
# the value its makers recommend.


def _gemini(model: str, key: str):
    from langchain_google_genai import ChatGoogleGenerativeAI

    return ChatGoogleGenerativeAI(
        model=model,
        google_api_key=key,
        max_retries=1,  # one request in total, the library's own default is 6
        temperature=None,  # otherwise the library sends 0.7 for some models
        client_args={"follow_redirects": False},  # a redirect would be a second request
        use_interactions_api=False,  # still in beta, and a variable could switch it on
        response_mime_type="application/json",
    )


def _ollama(model: str, url: str):
    from langchain_ollama import ChatOllama

    return ChatOllama(
        model=model,
        base_url=url,
        num_ctx=OLLAMA_CONTEXT_TOKENS,
        reasoning=False,  # thinking first would use up the time limit on a small GPU
        client_kwargs={"follow_redirects": False},
    )


def read_answer(text: str) -> object:
    """The JSON object with the claims, or the text itself if there is not exactly one.

    Small models put it into a ```json block or add a few words. Finding it is harmless:
    the gate still checks every number in it.
    """
    decoder = json.JSONDecoder()
    found = []
    position = text.find("{")
    while position != -1:
        try:
            value, end = decoder.raw_decode(text, position)
        except ValueError:
            end = position + 1  # a brace that belongs to the words around the JSON
        else:
            if "claims" in value:
                found.append(value)
        position = text.find("{", end)
    return found[0] if len(found) == 1 else text
