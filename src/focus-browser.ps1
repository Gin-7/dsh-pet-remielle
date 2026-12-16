param(
    [long]$PetHandle,
    [uint32]$PetProcess,
    [ValidatePattern('^[0-9a-f]{16}$')][string]$FocusId,
    [switch]$NewWindow,
    [switch]$ForegroundOnly
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class DshBrowserFocus {
    private delegate bool Visit(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr state);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder buffer, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder buffer, int size);

    private static bool Matches(IntPtr window, string marker) {
        if (!IsWindowVisible(window)) return false;
        var name = new StringBuilder(80);
        GetClassName(window, name, name.Capacity);
        var className = name.ToString();
        if (className != "Chrome_WidgetWin_1" && className != "MozillaWindowClass") return false;
        var title = new StringBuilder(1024);
        GetWindowText(window, title, title.Capacity);
        return title.ToString().Contains(marker);
    }

    public static bool IsForeground(string marker) {
        IntPtr window = GetForegroundWindow();
        return Matches(window, marker) && !IsIconic(window) && GetForegroundWindow() == window;
    }

    public static bool ActivateOrReportMissing(IntPtr pet, uint petProcess, string marker) {
        uint owner;
        GetWindowThreadProcessId(pet, out owner);
        if (owner != petProcess || GetForegroundWindow() != pet) return false;
        IntPtr target = IntPtr.Zero;
        if (!EnumWindows(delegate(IntPtr window, IntPtr state) {
            if (window == pet || !Matches(window, marker)) return true;
            if (target != IntPtr.Zero) return false;
            target = window;
            return true;
        }, IntPtr.Zero)) return false;
        if (GetForegroundWindow() != pet) return false;
        if (target == IntPtr.Zero) return true;
        if (!Matches(target, marker) || GetForegroundWindow() != pet) return false;
        if (IsIconic(target)) ShowWindowAsync(target, 9);
        if (GetForegroundWindow() == pet) SetForegroundWindow(target);
        return false;
    }
}
'@
$marker = if ($NewWindow) { " [DSH-new-$FocusId]" } else { " [DSH-$FocusId]" }
if ($ForegroundOnly) {
    if ([DshBrowserFocus]::IsForeground($marker)) { Write-Output 'foreground' }
    return
}
$timer = [Diagnostics.Stopwatch]::StartNew()
while ([DshBrowserFocus]::ActivateOrReportMissing([IntPtr]::new($PetHandle), $PetProcess, $marker)) {
    if (!$NewWindow) {
        Write-Output 'missing'
        break
    }
    if ($timer.ElapsedMilliseconds -ge 4000) { break }
    Start-Sleep -Milliseconds 100
}
