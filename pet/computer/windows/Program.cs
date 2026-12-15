// Opt-in prototype. One JSON request on stdin, no shell or clipboard.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Automation;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;
using WinRT;

record Request(string action, string? app, string? which, string? text, string? key, string? button, int x, int y, int lines, int frames = 0);

static class Computer {
    [DllImport("user32")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32")] static extern nint GetForegroundWindow();
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32")] static extern bool SetForegroundWindow(nint window);
    [DllImport("user32")] static extern nint WindowFromPoint(Point point);
    [DllImport("user32")] static extern nint GetAncestor(nint window, uint flags);
    [DllImport("user32")] static extern nint MonitorFromPoint(Point point, uint flags);
    [DllImport("user32")] static extern bool GetWindowRect(nint window, out Rect bounds);
    [DllImport("user32")] static extern int GetSystemMetrics(int metric);
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(nint context);
    [DllImport("user32", SetLastError=true)] static extern uint SendInput(uint count, Input[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Keyboard { public ushort key, scan; public uint flags, time; public nuint extra; }
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x, y, data; public uint flags, time; public nuint extra; }
    [StructLayout(LayoutKind.Explicit)] struct Payload {
        [FieldOffset(0)] public Keyboard keyboard;
        [FieldOffset(0)] public Mouse mouse;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Payload payload; }

    static int Owner(nint window) {
        GetWindowThreadProcessId(window, out var pid);
        if (pid == 0) throw new Exception("Window unavailable.");
        return pid;
    }

    static object Tree(nint window, string app) {
        var nodes = new List<object>();
        var walker = TreeWalker.ControlViewWalker;
        void Walk(AutomationElement element, int depth) {
            var properties = element.Current;
            var rect = properties.BoundingRectangle;
            var text = properties.IsPassword ? "" : properties.Name ?? "";
            nodes.Add(new { depth, focused = properties.HasKeyboardFocus, role = properties.ControlType.ProgrammaticName, name = text[..Math.Min(160, text.Length)],
                bounds = rect.IsEmpty ? null : new { x = rect.X, y = rect.Y, width = rect.Width, height = rect.Height } });
            if (depth >= 12 || properties.IsPassword) return;
            for (var child = walker.GetFirstChild(element); child != null && nodes.Count < 200; child = walker.GetNextSibling(child))
                Walk(child, depth + 1);
        }
        Walk(AutomationElement.FromHandle(window), 0);
        return new { app, nodes };
    }

    static ushort Key(string name) => name switch {
        "ctrl"=>17,"shift"=>16,"alt"=>18,"cmd"=>91,"enter"=>13,"escape"=>27,"tab"=>9,"space"=>32,
        "backspace"=>8,"delete"=>46,"left"=>37,"up"=>38,"right"=>39,"down"=>40,"home"=>36,"end"=>35,
        "pageup"=>33,"pagedown"=>34,
        _ when name.Length == 1 && char.IsAsciiLetterOrDigit(name[0]) => char.ToUpperInvariant(name[0]),
        _ => throw new Exception("Invalid shortcut.")
    };

    static void InputFor(Request r, nint window) {
        if (GetForegroundWindow() != window) throw new Exception("Bring the requested window to the front.");
        var inputs = new List<Input>();
        void K(ushort vk, ushort scan, uint flags) => inputs.Add(new Input { type = 1, payload = new Payload {
            keyboard = new Keyboard { key = vk, scan = scan, flags = flags } } });
        void M(uint flags, int x = 0, int y = 0, int data = 0) => inputs.Add(new Input { payload = new Payload {
            mouse = new Mouse { flags = flags, x = x, y = y, data = data } } });
        switch (r.action) {
            case "type":
                foreach (char c in r.text!) { K(0, c, 4); K(0, c, 6); }
                break;
            case "key":
                var keys = r.key!.ToLowerInvariant().Split('+').Select(Key).ToArray();
                foreach (var key in keys) K(key, 0, 0);
                foreach (var key in keys.Reverse()) K(key, 0, 2);
                break;
            case "click": case "scroll":
                if (Owner(WindowFromPoint(new Point { x = r.x, y = r.y })) != Owner(window)) throw new Exception("Point belongs to another app.");
                int Absolute(int value, int offset, int size) =>
                    checked((int)Math.Round((value - GetSystemMetrics(offset)) * 65535d / (GetSystemMetrics(size) - 1)));
                if (r.frames > 0 && GetCursorPos(out var start)) {
                    for (int i = 1; i <= r.frames; i++) {
                        M(0xC001, Absolute(start.x + (r.x - start.x) * i / r.frames, 76, 78),
                            Absolute(start.y + (r.y - start.y) * i / r.frames, 77, 79));
                        if (GetForegroundWindow() != window || SendInput(1, inputs.ToArray(), Marshal.SizeOf<Input>()) != 1)
                            throw new Exception("Pointer movement interrupted.");
                        inputs.Clear();
                        System.Threading.Thread.Sleep(16);
                    }
                    if (Owner(WindowFromPoint(new Point { x = r.x, y = r.y })) != Owner(window)) throw new Exception("Target changed.");
                }
                M(0xC001, Absolute(r.x, 76, 78), Absolute(r.y, 77, 79));
                if (r.action == "scroll") M(0x800, data: -120 * r.lines);
                else if (r.button == "right") { M(8); M(16); }
                else { M(2); M(4); }
                break;
            default: throw new Exception("Unsupported input.");
        }
        if (GetForegroundWindow() != window || SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf<Input>()) != inputs.Count)
            throw new Exception("Input interrupted. Verify the result.");
    }

    [ComImport, Guid("3628e81b-3cac-4c60-b7f4-23ce0e0c3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICapture {
        nint CreateForWindow(nint window, ref Guid iid);
        nint CreateForMonitor(nint monitor, ref Guid iid);
    }
    [DllImport("d3d11")] static extern int D3D11CreateDevice(nint adapter, int type, nint software, uint flags,
        nint levels, uint count, uint sdk, out nint device, out int level, out nint context);
    [DllImport("d3d11")] static extern int CreateDirect3D11DeviceFromDXGIDevice(nint dxgi, out nint device);

    static IDirect3DDevice Device() {
        Marshal.ThrowExceptionForHR(D3D11CreateDevice(0, 1, 0, 32, 0, 0, 7, out var device, out _, out var context));
        nint dxgi = 0, direct = 0;
        try {
            var iid = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(device, ref iid, out dxgi));
            Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dxgi, out direct));
            return MarshalInterface<IDirect3DDevice>.FromAbi(direct);
        } finally {
            foreach (var pointer in new[] { direct, dxgi, context, device }) if (pointer != 0) Marshal.Release(pointer);
        }
    }

    static async Task<object> Capture(nint window, string app) {
        if (!GraphicsCaptureSession.IsSupported()) throw new Exception("Graphics capture unavailable.");
        using var factory = ActivationFactory.Get("Windows.Graphics.Capture.GraphicsCaptureItem");
        var interop = (ICapture)Marshal.GetObjectForIUnknown(factory.ThisPtr);
        var iid = new Guid("79c3f95b-31f7-4ec2-a464-632ef5d30760");
        var pointer = window == 0 ? interop.CreateForMonitor(MonitorFromPoint(default, 1), ref iid) : interop.CreateForWindow(window, ref iid);
        var item = GraphicsCaptureItem.FromAbi(pointer);
        Marshal.Release(pointer);
        using var device = Device();
        using var pool = Direct3D11CaptureFramePool.CreateFreeThreaded(device, DirectXPixelFormat.B8G8R8A8UIntNormalized, 1, item.Size);
        using var session = pool.CreateCaptureSession(item);
        var ready = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Received(Direct3D11CaptureFramePool _, object args) => ready.TrySetResult(true);
        pool.FrameArrived += Received;
        try {
            session.StartCapture();
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(5));
            using var frame = pool.TryGetNextFrame();
            using var bitmap = await SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface);
            using var stream = new InMemoryRandomAccessStream();
            var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
            encoder.SetSoftwareBitmap(bitmap);
            await encoder.FlushAsync();
            using var reader = new DataReader(stream.GetInputStreamAt(0));
            var bytes = new byte[checked((int)stream.Size)];
            await reader.LoadAsync((uint)bytes.Length);
            reader.ReadBytes(bytes);
            Rect rect = default;
            if (window != 0 && !GetWindowRect(window, out rect)) throw new Exception("Window closed.");
            return new { app, image = Convert.ToBase64String(bytes), bounds = new { x = rect.left, y = rect.top, width = bitmap.PixelWidth, height = bitmap.PixelHeight } };
        } finally { pool.FrameArrived -= Received; }
    }

    static async Task<object> Perform(Request r) {
        var foreground = GetForegroundWindow();
        using var process = r.app == null ? Process.GetProcessById(Owner(foreground)) :
            Process.GetProcessesByName(r.app).FirstOrDefault(p => p.MainWindowHandle != 0);
        if (r.action == "open_app") {
            if (process != null) {
                if (!SetForegroundWindow(process.MainWindowHandle)) throw new Exception("Could not activate the app.");
            } else {
                if (r.app == null || !r.app.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_')) throw new Exception("Use a system app name.");
                var path = System.IO.Path.Combine(Environment.SystemDirectory, r.app + ".exe");
                Process.Start(new ProcessStartInfo(path) { UseShellExecute = false })?.Dispose();
            }
            return new { ok = true };
        }
        if (process == null) throw new Exception("App not found.");
        var window = r.app == null ? foreground : process.MainWindowHandle;
        if (r.action == "read_ui") return Tree(window, process.ProcessName);
        if (r.action == "screenshot") return await Capture(r.which == "screen" ? 0 : window, process.ProcessName);
        InputFor(r, window);
        return new { ok = true };
    }

    static async Task Main(string[] args) {
        if (args is ["--watch"]) { OwnerInput.Watch(); return; }
        try {
            SetProcessDpiAwarenessContext(-4);
            if (args is ["--point"]) {
                var hint = JsonSerializer.Deserialize<Hint>(Console.ReadLine()!)!;
                var window = GetForegroundWindow();
                using var process = Process.GetProcessById(Owner(window));
                bool valid = GetWindowRect(window, out var initial);
                bool Current(int x, int y) => GetForegroundWindow() == window &&
                    GetWindowRect(window, out var frame) && frame.Equals(initial) &&
                    GetAncestor(WindowFromPoint(new Point { x = x, y = y }), 2) == window;
                if (!valid || !process.ProcessName.Equals(hint.app, StringComparison.OrdinalIgnoreCase) ||
                    !Current((int)(hint.x + hint.width / 2), (int)(hint.y + hint.height / 2))) {
                    Console.Write("W");
                    return;
                }
                OwnerInput.Watch(hint, Current);
                return;
            }
            var r = JsonSerializer.Deserialize<Request>(Console.OpenStandardInput())!;
            Console.Write(JsonSerializer.Serialize(await Perform(r)));
        } catch (Exception) when (args is ["--point"]) { Console.Write("W"); }
        catch (Exception e) { Console.Write(JsonSerializer.Serialize(new { error = e.Message })); }
    }
}
