"""Database-free backend regression tests."""

# These take execute_query by name when they load. Loaded first while a test replaces it, they would keep the replacement.
import dashboard.api  # noqa: F401
import dashboard.ssis  # noqa: F401
