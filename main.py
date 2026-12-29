"""Single-command entry point: run from the repository root with `uvicorn main:app --reload`."""
from backend.main import app

__all__ = ["app"]
