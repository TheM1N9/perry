using System;
using System.Threading.Channels;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Threading;

// Listen only. Discard injected events before they can pause Perry or count
// towards Esc Esc. No coordinates, text or key codes leave this process.
record Hint(string app, double x, double y, double width, double height);

static class OwnerInput {
    delegate nint Hook(int code, nint message, nint data);
    [DllImport("user32")] static extern nint SetWindowsHookExW(int type, Hook hook, nint module, uint thread);
    [DllImport("user32")] static extern bool UnhookWindowsHookEx(nint handle);
    [DllImport("user32")] static extern nint CallNextHookEx(nint handle, int code, nint message, nint data);
    [DllImport("kernel32")] static extern nint GetModuleHandleW(nint name);

    public static void Watch(Hint? hint = null, Func<int, int, bool>? current = null) {
        var loop = Dispatcher.CurrentDispatcher;
        var events = Channel.CreateBounded<byte>(64);
        // Never wait for a pipe write on the global input thread. Losing the
        // reader or overflowing the queue disarms control.
        void Notify(char kind) {
            if (!events.Writer.TryWrite((byte)kind)) loop.BeginInvokeShutdown(DispatcherPriority.Send);
        }
        bool held = false;
        Hook keyboard = (code, message, data) => {
            // KBDLLHOOKSTRUCT.flags, LLKHF_INJECTED
            if (code == 0 && (Marshal.ReadInt32(data, 8) & 0x10) == 0) {
                bool escape = Marshal.ReadInt32(data) == 27;
                if (message == 0x100 || message == 0x104) {
                    Notify(escape && !held ? 'E' : 'I');
                    if (escape) held = true;
                } else if (escape) held = false;
            }
            return CallNextHookEx(0, code, message, data);
        };
        Hook mouse = (code, message, data) => {
            // MSLLHOOKSTRUCT.flags, LLMHF_INJECTED. Ignore button releases.
            if (code == 0 && (Marshal.ReadInt32(data, 12) & 1) == 0 &&
                (int)message is 0x200 or 0x201 or 0x204 or 0x207 or 0x20A or 0x20B or 0x20E)
            {
                if (hint == null) Notify(message == 0x200 ? 'M' : 'I');
                else if (message == 0x201) {
                    int x = Marshal.ReadInt32(data), y = Marshal.ReadInt32(data, 4);
                    bool hit = x >= hint.x && x < hint.x + hint.width && y >= hint.y && y < hint.y + hint.height;
                    Notify(!hit ? 'X' : current!(x, y) ? 'C' : 'I');
                } else if (message != 0x200) Notify('I');
            }
            return CallNextHookEx(0, code, message, data);
        };
        var module = GetModuleHandleW(0);
        var keys = SetWindowsHookExW(13, keyboard, module, 0);
        var pointer = SetWindowsHookExW(14, mouse, module, 0);
        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(250) };
        void Check(object? sender, EventArgs e) {
            if (!current!((int)(hint!.x + hint.width / 2), (int)(hint.y + hint.height / 2)))
                loop.BeginInvokeShutdown(DispatcherPriority.Send);
        }
        try {
            if (hint != null) { timer.Tick += Check; timer.Start(); }
            if (keys == 0 || pointer == 0) return;
            _ = System.Threading.Tasks.Task.Run(async () => {
                using var output = Console.OpenStandardOutput();
                try {
                    await foreach (var kind in events.Reader.ReadAllAsync()) output.WriteByte(kind);
                } catch (System.IO.IOException) { loop.BeginInvokeShutdown(DispatcherPriority.Send); }
            });
            // Parent exit closes stdin, including after an Electron crash.
            new Thread(() => {
                Console.OpenStandardInput().ReadByte();
                loop.BeginInvokeShutdown(DispatcherPriority.Send);
            }) { IsBackground = true }.Start();
            Notify('R');
            Dispatcher.Run();
        } finally {
            timer.Stop();
            timer.Tick -= Check;
            if (keys != 0) UnhookWindowsHookEx(keys);
            if (pointer != 0) UnhookWindowsHookEx(pointer);
            events.Writer.TryComplete();
            GC.KeepAlive(keyboard);
            GC.KeepAlive(mouse);
        }
    }
}
