"""Check that the native tests' SQL Server can be reached, before running them.

  python -m tests.native.preflight [CONFIG]

CONFIG defaults to SSIS_DASHBOARD_NATIVE_TEST_CONFIG. Exits 0 when SSISDB answers and 1 with the reason. For an
instance on this machine it reads the Windows service first, so a stopped one is reported at once instead of as a login
timeout in every test. It never starts a service and never prints the connection string or driver messages.
"""

import os
from pathlib import Path
import re
import socket
import subprocess
import sys

import pyodbc

from dashboard import create_app


VARIABLE = 'SSIS_DASHBOARD_NATIVE_TEST_CONFIG'
# One keyword and its value, which may stand in braces: there a semicolon is text and }} a brace.
FIELD = re.compile(r'\s*(?:([^=;{}]+)=\s*(?:\{((?:[^}]|\}\})*)\}|([^;{}]*))\s*)?(?:;|$)')
STATES = {1: 'stopped', 2: 'starting', 3: 'stopping', 4: 'running', 5: 'resuming', 6: 'pausing', 7: 'paused'}


def server_name(connection_string):
    """The server the string names, or '' when it does not name exactly one or cannot be read for certain, so that no
    other part of it, such as a password, is taken for the name."""
    names, position = [], 0
    while position < len(connection_string):
        field = FIELD.match(connection_string, position)
        if not field:
            return ''
        if (field[1] or '').strip().lower() in {'server', 'address', 'addr'}:
            names.append((field[3] if field[2] is None else field[2]).strip())
        position = field.end()
    return names[0] if len(names) == 1 else ''


def local_service(connection_string):
    """The Windows service of the instance the string names, or None when it is remote or names no instance (a port, a
    pipe): then only the connection can tell."""
    server = re.sub(r'^(?:lpc|tcp):', '', server_name(connection_string), flags=re.I)
    host, _, instance = server.partition('\\')
    if ',' in server or host.lower() not in {'.', '(local)', 'localhost', '127.0.0.1', '::1', socket.gethostname().lower()}:
        return None
    return f'MSSQL${instance}' if instance else 'MSSQLSERVER'


def service_state(name):
    """The service's state, or None when it cannot be read (no such service, not Windows)."""
    try:
        done = subprocess.run(['sc.exe', 'query', name], capture_output=True, text=True, errors='replace', timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    # The state's number does not depend on the Windows display language.
    found = re.search(r'^\s*STATE\s*:\s*(\d)', done.stdout, re.M)
    return STATES.get(int(found[1])) if found else None


def problem(connection_string):
    """Why the native tests cannot run, or None when SSISDB answers."""
    service = local_service(connection_string)
    state = service_state(service) if service else None
    if state == 'stopped':
        return (f"SQL Server is stopped ({service}). Start it in an administrator PowerShell, and stop it afterwards "
                f"if it is kept on manual start:\n  Start-Service '{service}'")
    if state not in (None, 'running'):
        return f'SQL Server is {state} ({service}). Try again when it is running.'
    try:
        connection = pyodbc.connect(connection_string, timeout=5)
        try:
            connection.timeout = 5
            # A row is not needed: an empty catalog is still reachable.
            connection.cursor().execute('SELECT TOP (1) execution_id FROM SSISDB.catalog.executions').fetchall()
        finally:
            connection.close()
    except pyodbc.Error as error:
        code = error.args[0] if error.args and re.fullmatch(r'[A-Z0-9]{5}', str(error.args[0])) else 'unknown'
        return (f'SSISDB did not answer (SQLSTATE {code}; service {state or "not checked"}). A service that has just '
                'started may need a few seconds; 08001 can also mean that a sandbox blocks the connection.')
    return None


def main(args):
    config = args[0] if args else os.environ.get(VARIABLE)
    if len(args) > 1 or not config:
        print(f'Give a configuration file or set {VARIABLE}.', file=sys.stderr)
        return 1
    app = create_app({'LOG_LEVEL': 'CRITICAL'}, config_path=str(Path(config).resolve()))
    reason = problem(app.config['CONNECTION_STRING']['main'])
    print(reason or 'SSISDB is ready for the native tests.', file=sys.stderr if reason else sys.stdout)
    return 1 if reason else 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
