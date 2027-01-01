"""Local interface for the Studio web application."""

__all__ = ("create_app",)


def create_app(*args, **kwargs):
    # Catalog-only consumers do not have to initialize an HTTP server.
    from . import app_factory

    return app_factory.create_app(*args, **kwargs)
