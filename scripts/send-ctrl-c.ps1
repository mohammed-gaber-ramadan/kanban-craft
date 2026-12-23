# Sends Ctrl+C to the console of one process, the same as pressing Ctrl+C in its
# window, so the Kanban Craft server shuts down gracefully (it handles Ctrl+C).
# Used by Stop-TcServer in common.ps1, which runs this helper in its own hidden
# console so the caller's console is never affected.
#
#   powershell -File scripts\send-ctrl-c.ps1 <process id>

param([Parameter(Mandatory = $true)][int]$TargetId)

Add-Type -Namespace KanbanCraft -Name Console -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint processId);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError = true)] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint processGroupId);
'@

[void][KanbanCraft.Console]::FreeConsole()
if (-not [KanbanCraft.Console]::AttachConsole([uint32]$TargetId)) { exit 2 }
# Ignore the event in this helper itself, then signal everything on that console.
[void][KanbanCraft.Console]::SetConsoleCtrlHandler([System.IntPtr]::Zero, $true)
$ok = [KanbanCraft.Console]::GenerateConsoleCtrlEvent(0, 0)
Start-Sleep -Milliseconds 500
[void][KanbanCraft.Console]::FreeConsole()
if ($ok) { exit 0 } else { exit 3 }
