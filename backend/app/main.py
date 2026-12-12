from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.core import config  # noqa: F401
from app.api.routes.api import router
app = FastAPI(title="APEX", description="F1 driver intelligence & race engineering platform")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])
app.include_router(router)
@app.get("/health")
def health(): return {"ok": True}
