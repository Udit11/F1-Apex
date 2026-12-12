import logging
import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[2]
load_dotenv(BACKEND_DIR / ".env")

DATA = Path(os.getenv("APEX_DATA_DIR", Path(__file__).resolve().parents[2] / "data"))
CACHE, RAW, PROCESSED = DATA / "cache", DATA / "raw", DATA / "processed"
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "gemini").strip().lower()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "").strip() or "gemini-3.8-flash"
GEMINI_TEMPERATURE = float(os.getenv("GEMINI_TEMPERATURE", "0.2"))
GEMINI_MAX_OUTPUT_TOKENS = int(os.getenv("GEMINI_MAX_OUTPUT_TOKENS", "2048"))
GEMINI_TIMEOUT_S = float(os.getenv("GEMINI_TIMEOUT_S", "60"))
GEMINI_FALLBACK_MODEL = os.getenv("GEMINI_FALLBACK_MODEL", "").strip() or None
GEMINI_MAX_EVIDENCE_CHARS = int(os.getenv("GEMINI_MAX_EVIDENCE_CHARS", "60000"))
GRID_STEP_M = 5.0
SESSION_COMPLETION_MARGINS_MINUTES = {
    "practice": 60,
    "qualifying": 60,
    "sprint_qualifying": 45,
    "sprint_shootout": 45,
    "sprint": 30,
    "race": 120,
}
SESSION_PUBLISH_BUFFER_MINUTES = 10
WEEKEND_CLOSE_HOURS = 48
INGEST_SESSION_TIMEOUT_SECONDS = int(os.getenv("APEX_INGEST_SESSION_TIMEOUT_SECONDS", "900"))
SESSION_PUBLISH_RETRY_BACKOFF_SECONDS = (60, 120, 300)
SOURCE_ORDER = tuple(
    source.strip().lower()
    for source in os.getenv("SOURCE_ORDER", "openf1,fastf1").split(",")
    if source.strip()
)
FASTF1_AUTH_TIMEOUT_SECONDS = int(os.getenv("APEX_FASTF1_AUTH_TIMEOUT_SECONDS", "60"))
AUTH_RETRY_BACKOFF_SECONDS = (300, 900, 3600)
LIVE_DATA_RETRY_BACKOFF_SECONDS = (300, 900, 900)
SESSION_STATUS_CACHE_SECONDS = int(os.getenv("APEX_SESSION_STATUS_CACHE_SECONDS", "60"))
PUSH_LAP_MAX_TYRE_AGE = float(os.getenv("APEX_PUSH_LAP_MAX_TYRE_AGE", "2"))
for p in (CACHE, RAW, PROCESSED): p.mkdir(parents=True, exist_ok=True)
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
