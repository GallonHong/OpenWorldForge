// A test-only launcher for the local Windows build. No switch to the private desktop.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

public static class TestWindow {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Startup {
        public int cb;
        public string reserved, desktop, title;
        public uint x, y, width, height, cols, rows, fill, flags;
        public ushort show, reservedBytes;
        public IntPtr reserved2, stdin, stdout, stderr;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Child {
        public IntPtr process, thread;
        public uint pid, tid;
    }

    delegate bool Visitor(IntPtr handle, IntPtr context);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desktop, Visitor callback, IntPtr context);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcess(string file, StringBuilder args, IntPtr processSecurity, IntPtr threadSecurity,
        bool inherit, uint flags, IntPtr environment, string cwd, ref Startup info, out Child child);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    static IntPtr NewDesktop(out string name) {
        name = "OWF-Test-" + Guid.NewGuid().ToString("N");
        // READOBJECTS | CREATEWINDOW | CREATEMENU | ENUMERATE | WRITEOBJECTS. No SWITCHDESKTOP.
        var desktop = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, 0xC7, IntPtr.Zero);
        if (desktop == IntPtr.Zero) throw new Win32Exception();
        return desktop;
    }

    static IntPtr FindWindow(IntPtr desk, uint owner) {
        IntPtr found = IntPtr.Zero;
        EnumDesktopWindows(desk, delegate(IntPtr handle, IntPtr ignored) {
            uint pid;
            GetWindowThreadProcessId(handle, out pid);
            if (pid != owner) return true;
            var name = new StringBuilder(256);
            GetWindowText(handle, name, name.Capacity);
            if (name.ToString() != "OpenWorldForge") return true;
            found = handle;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    static void CloseEditor(IntPtr desk, uint owner) {
        var window = FindWindow(desk, owner);
        if (window == IntPtr.Zero) throw new InvalidOperationException("No matching editor window on test desktop");
        if (!PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception();
    }

    // The GitHub VM runs the application on the runner desktop. A floating
    // tool window can be above the editor, so Process.MainWindowHandle is
    // ambiguous. EnumDesktopWindows(NULL, ...) uses the calling desktop.
    public static void CloseHostedEditor(uint owner) {
        if (owner == 0 || Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true"
            || Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT") != "github-hosted")
            throw new InvalidOperationException("Hosted runner required");
        CloseEditor(IntPtr.Zero, owner);
    }

    public static void Probe() {
        string name;
        var desk = NewDesktop(out name);
        try {
            if (FindWindow(desk, (uint)Process.GetCurrentProcess().Id) != IntPtr.Zero) throw new InvalidOperationException();
            Console.WriteLine("Private test desktop created without an input switch");
        } finally { CloseDesktop(desk); }
    }

    public static int Run(string file, string cwd) {
        string name;
        var desk = NewDesktop(out name);
        Child child = new Child();
        try {
            var info = new Startup { cb = Marshal.SizeOf(typeof(Startup)), desktop = name };
            if (!CreateProcess(file, new StringBuilder("\"" + file + "\""), IntPtr.Zero, IntPtr.Zero, false,
                               0x08000000, IntPtr.Zero, cwd, ref info, out child)) throw new Win32Exception();
            using (var app = Process.GetProcessById((int)child.pid)) {
                try {
                    // EOF means the runner failed or the particular test was cancelled.
                    var input = Task.Run(() => Console.ReadLine());
                    while (!app.WaitForExit(50)) {
                        if (!input.IsCompleted) continue;
                        var line = input.Result;
                        if (line == null) return 2; // Test failed. Release only this instance in finally.
                        if (line != "close") throw new InvalidOperationException("Unexpected test action");
                        CloseEditor(desk, child.pid);
                        input = Task.Run(() => Console.ReadLine());
                    }
                    uint code;
                    if (!GetExitCodeProcess(child.process, out code)) throw new Win32Exception();
                    return (int)code;
                } finally {
                    if (!app.HasExited) app.Kill();
                }
            }
        } finally {
            if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
            if (child.process != IntPtr.Zero) CloseHandle(child.process);
            CloseDesktop(desk);
        }
    }
}
