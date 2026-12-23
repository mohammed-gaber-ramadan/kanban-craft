# Starts the private Kanban Craft PostgreSQL cluster (127.0.0.1, port from .env).
. "$PSScriptRoot\common.ps1"
Import-TcEnv
Start-TcPg
