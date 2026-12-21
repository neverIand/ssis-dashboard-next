"""Application construction and configuration, without database access."""

from copy import deepcopy
import os
from pathlib import Path

from flask import Flask

from dashboard import config as defaults


_PROJECT_ROOT = Path(__file__).resolve().parent.parent


def validate_trusted_hosts(value):
    """Require an explicit Host allowlist; Flask treats None or [] as allow-all."""
    if (type(value) not in (list, tuple) or not value
            or any(not isinstance(name, str) or not name.strip() for name in value)):
        raise ValueError('TRUSTED_HOSTS must be a non-empty list of host names.')


def validate_runtime(config):
    """Fail at startup, not on the first query: every SQL route needs CONNECTION_STRING['main']; a
    non-Boolean DEBUG such as 'false' is truthy and would enable the debugger and reloader."""
    if type(config['DEBUG']) is not bool:
        raise ValueError('DEBUG must be a Boolean.')
    connections = config['CONNECTION_STRING']
    if (not isinstance(connections, dict) or not isinstance(connections.get('main'), str)
            or not connections['main'].strip()):
        raise ValueError("CONNECTION_STRING must be a mapping with a non-empty string 'main'.")


def create_app(config_overrides=None, *, config_path=None):
    """Create an independent app with retained HTML and versioned API routes.

    An explicit file takes precedence over DASHBOARD_CONFIG. Relative explicit
    and environment paths retain Flask's package-relative convention. With
    neither, the optional config.cfg lives at the project root, regardless of
    the working directory. A supplied mapping skips automatic file loading;
    an explicitly supplied file still loads before the mapping overrides it.
    """
    app = Flask(__name__)
    app.config.from_mapping(deepcopy({
        name: value for name, value in vars(defaults).items()
        if name.isupper()
    }))

    if config_path is not None:
        app.config.from_pyfile(os.fspath(config_path))
    elif config_overrides is None:
        environment_path = os.environ.get('DASHBOARD_CONFIG')
        if environment_path is not None:
            if not environment_path:
                raise ValueError('DASHBOARD_CONFIG must name a configuration file.')
            app.config.from_pyfile(environment_path)
        else:
            app.config.from_pyfile(str(_PROJECT_ROOT / 'config.cfg'), silent=True)

    if config_overrides is not None:
        app.config.from_mapping(deepcopy(config_overrides))

    from dashboard.db import validate_timeouts
    from dashboard.timezones import validate_display_timezone
    from dashboard.api import register_api, validate_config

    validate_runtime(app.config)
    validate_trusted_hosts(app.config['TRUSTED_HOSTS'])
    validate_timeouts(app.config['DB_LOGIN_TIMEOUT_SECONDS'], app.config['DB_QUERY_TIMEOUT_SECONDS'])
    validate_display_timezone(app.config['DISPLAY_TIMEZONE'])
    validate_config(app.config)

    from dashboard import filters, processors
    from dashboard.browser_policy import register_browser_policy
    from dashboard.errors import register_error_handlers
    from dashboard.observability import register_observability
    from dashboard.views import register_views
    from dashboard.frontend import register_frontend
    from dashboard.legacy_navigation import register_legacy_navigation
    from dashboard.stream import register_stream

    register_views(app)
    register_frontend(app)
    register_observability(app)
    # The change-stream admission runs before the Fetch Metadata and API input checks.
    register_stream(app)
    # Before API input checks and every route's SQL; after request timing starts.
    register_browser_policy(app)
    register_legacy_navigation(app)
    register_api(app)
    register_error_handlers(app)

    from dashboard.detector import attach as attach_change_detector

    attach_change_detector(app)
    app.context_processor(processors.utility_processor)
    app.add_template_filter(filters.project, 'project')
    app.add_template_filter(filters.folder, 'folder')
    return app
