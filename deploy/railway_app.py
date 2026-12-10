"""Serve the compiled frontend and analysis API from one Railway service."""

from pathlib import Path

from app.main import app

frontend_dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
app.frontend("/", directory=frontend_dist, fallback=None, check_dir=True)
