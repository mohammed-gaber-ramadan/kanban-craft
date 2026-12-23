# Stops the private Kanban Craft PostgreSQL cluster. Other PostgreSQL servers on
# this computer are not affected.
. "$PSScriptRoot\common.ps1"
Import-TcEnv
Stop-TcPg
