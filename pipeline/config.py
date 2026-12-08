"""Shared configuration for internal automation."""
import os
from pathlib import Path


def automation_token():
    configured = os.getenv("BACKUP_TOKEN")
    if configured and configured.strip():
        return configured.strip()
    path = Path(os.getenv("BACKUP_TOKEN_FILE", "/run/secrets/backup_token"))
    return path.read_text().strip() if path.is_file() else ""
