if __name__ == "__main__":
    import os
    from pathlib import Path
    from anima_studio.studio_dependencies import activate
    activate(Path(__file__).resolve().parents[1],
             installing=bool(os.getenv("ANIMA_UPDATE_INSTANCE") and os.getenv("ANIMA_UPDATE_JOB")))

import logging
import os

from anima_studio.config import load_config
from anima_studio.app_factory import create_app
from anima_studio.local_controls import ROOT
from anima_studio.studio_update import serve
from anima_studio import local_controls
from pathlib import Path


def main():
    """Start the local Studio using this installation's launch settings."""
    config = load_config()
    if os.environ.get("ANIMA_BASE_MODEL"):
        local_controls.BASE = Path(os.environ["ANIMA_BASE_MODEL"]).resolve()
    server = config.get("server") or {}
    host = os.getenv("ANIMA_HOST") or server.get("host") or "127.0.0.1"
    port = int(os.getenv("ANIMA_PORT") or server.get("port", 7862))
    app = create_app(config)
    logging.getLogger("werkzeug").setLevel("ERROR")
    serve(app, host, port, ROOT)


if __name__ == "__main__":
    main()
