using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Windows.Devices.Enumeration;
using Windows.Devices.WiFiDirect;
using Windows.Networking;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DualPhoneRecorderShell
{
    internal static class Program
    {
        internal const string DefaultUrl = "https://riacaya.github.io/DP-Recorder/";
        internal static string AppUrl = DefaultUrl;
        internal const string AppName = "Dual Phone Recorder";
        internal const int LanPort = 8765;
        private static string _logFile;

        [STAThread]
        static void Main(string[] args)
        {
            if (args != null && args.Length > 0 && args[0].StartsWith("http"))
                AppUrl = args[0];
            string dataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DualPhoneRecorder");
            try { Directory.CreateDirectory(dataDir); } catch { }
            _logFile = Path.Combine(dataDir, "shell.log");
            Log("start");
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                Application.Run(new MainForm());
            }
            catch (Exception ex)
            {
                Log("fatal: " + ex);
                MessageBox.Show(ex.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        internal static void Log(string text)
        {
            try
            {
                if (_logFile == null) return;
                File.AppendAllText(_logFile, DateTime.Now.ToString("HH:mm:ss") + "  " + text + "\r\n");
            }
            catch { }
        }
    }

    /// <summary>Objek bridge yang dipakai halaman web lewat window.DPLan.</summary>
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public class LanHost
    {
        private readonly MainForm _form;

        public LanHost(MainForm form) { _form = form; }

        public string available() { return "true"; }
        public string startServer() { return _form.StartServer(); }
        public string send(string message) { return _form.SendToPeer(message) ? "true" : "false"; }
        public string discover() { return _form.Discover(); }
        public string connect(string host, int port) { return _form.ConnectPeer(host, port) ? "true" : "false"; }
        public string stop() { _form.StopLan(); return "true"; }
        public string startWifiDirect(string role) { return _form.StartWifiDirect(role) ? "true" : "false"; }
        public string stopWifiDirect() { _form.StopWifiDirect(); return "true"; }
    }

    public class MainForm : Form
    {
        private readonly WebView2 _web;
        private LanServer _lan;
        private MdnsResponder _mdns;
        private MdnsDiscovery _discovery;
        private ClientWebSocket _client;
        // Epoch koneksi: menambah tiap connect baru agar event close dari socket
        // lama yang digantikan tidak mereset koneksi baru (penyebab putus-nyambung).
        private int _clientEpoch = 0;

        /* Wi-Fi Direct native P2P (tanpa router); transport lokal tetap LAN + WebRTC. */
        private WiFiDirectAdvertisementPublisher _wifiDirectPublisher;
        private WiFiDirectConnectionListener _wifiDirectListener;
        private WiFiDirectDevice _wifiDirectDevice;
        private volatile bool _wifiDirectActive = false;
        private volatile string _wifiDirectRole = "";

        public MainForm()
        {
            Text = Program.AppName;
            Width = 480;
            Height = 880;
            MinimumSize = new Size(360, 560);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(22, 13, 18);
            _web = new WebView2();
            _web.Dock = DockStyle.Fill;
            Controls.Add(_web);
            Load += OnLoad;
            FormClosing += delegate { StopLan(); };
        }

        private async void OnLoad(object sender, EventArgs e)
        {
            try
            {
                string dataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "DualPhoneRecorder", "WebView2");
                var env = await CoreWebView2Environment.CreateAsync(null, dataDir);
                await _web.EnsureCoreWebView2Async(env);
                var core = _web.CoreWebView2;

                core.AddHostObjectToScript("DPLan", new LanHost(this));
                core.AddScriptToExecuteOnDocumentCreatedAsync(ShimJs);
                core.PermissionRequested += OnPermissionRequested;
                core.NavigationStarting += OnNavigationStarting;
                core.NewWindowRequested += OnNewWindowRequested;
                core.NavigationCompleted += delegate (object s, CoreWebView2NavigationCompletedEventArgs ev)
                {
                    Program.Log("navigasi selesai: " + ev.IsSuccess + " (" + core.Source + ")");
                };
                core.DownloadStarting += OnDownloadStarting;

                // Halaman dibundel di folder "web" sebelah exe: bisa offline.
                string localWeb = Path.Combine(
                    Path.GetDirectoryName(Application.ExecutablePath) ?? ".",
                    "web", "index.html");
                if (File.Exists(localWeb) && Program.AppUrl == Program.DefaultUrl)
                {
                    string webRoot = Path.GetDirectoryName(localWeb);
                    core.SetVirtualHostNameToFolderMapping(
                        "app.local",
                        webRoot,
                        CoreWebView2HostResourceAccessKind.Allow);
                    // Cache-bust agar update web lokal tidak tertahan cache profil WebView2.
                    string ver = File.GetLastWriteTimeUtc(localWeb).Ticks.ToString();
                    Program.Log("memuat web lokal: " + localWeb + " (v=" + ver + ")");
                    core.Navigate("https://app.local/index.html?v=" + ver);
                }
                else
                {
                    core.Navigate(Program.AppUrl);
                }
            }
            catch (Exception ex)
            {
                Program.Log("init gagal: " + ex);
                MessageBox.Show("WebView2 gagal dimulai:\n" + ex.Message, Program.AppName);
            }
        }

        /// <summary>Unduhan (video/foto) langsung ke Download/DPR di Windows.</summary>
        private void OnDownloadStarting(object sender, CoreWebView2DownloadStartingEventArgs e)
        {
            try
            {
                string name = Path.GetFileName(e.ResultFilePath);
                string dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "Downloads", "DPR");
                Directory.CreateDirectory(dir);
                e.ResultFilePath = Path.Combine(dir, name);
                var operation = e.DownloadOperation;
                operation.StateChanged += delegate
                {
                    Program.Log("unduhan " + operation.State + ": " + e.ResultFilePath);
                };
            }
            catch (Exception ex)
            {
                Program.Log("download gagal: " + ex.Message);
            }
        }

        private void OnPermissionRequested(object sender, CoreWebView2PermissionRequestedEventArgs e)
        {
            if (e.PermissionKind == CoreWebView2PermissionKind.Camera ||
                e.PermissionKind == CoreWebView2PermissionKind.Microphone ||
                e.PermissionKind == CoreWebView2PermissionKind.Geolocation)
            {
                e.State = CoreWebView2PermissionState.Allow;
            }
        }

        private void OnNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            if (e.Uri.StartsWith(Program.AppUrl, StringComparison.OrdinalIgnoreCase)) return;
            if (e.Uri.StartsWith("https://app.local/", StringComparison.OrdinalIgnoreCase)) return;
            e.Cancel = true;
            try { System.Diagnostics.Process.Start(e.Uri); } catch { }
        }

        private void OnNewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            try { System.Diagnostics.Process.Start(e.Uri); } catch { }
        }

        /* ---------------- LAN ---------------- */

        public string StartServer()
        {
            try
            {
                if (_lan == null)
                {
                    _lan = new LanServer(
                        delegate (string message) { Post("dplan:message", JsonQuote(message)); },
                        delegate (bool open)
                        {
                            Post(open ? "dplan:open" : "dplan:close", "{\"role\":\"server\"}");
                        });
                }
                _lan.Start(Program.LanPort);
                string ip = LocalP2pIp();
                if (string.IsNullOrEmpty(ip)) ip = LocalIp();
                if (_mdns == null) _mdns = new MdnsResponder(Program.LanPort, ip);
                _mdns.Start();
                Program.Log("LAN server: " + ip + ":" + Program.LanPort);
                return "{\"ok\":true,\"ip\":" + JsonQuote(ip) + ",\"port\":" + Program.LanPort + "}";
            }
            catch (Exception ex)
            {
                Program.Log("startServer gagal: " + ex.Message);
                return "{\"ok\":false}";
            }
        }

        public bool SendToPeer(string message)
        {
            if (_lan != null && _lan.Send(message)) return true;
            try
            {
                if (_client != null && _client.State == WebSocketState.Open)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(message);
                    _client.SendAsync(
                        new ArraySegment<byte>(bytes),
                        WebSocketMessageType.Text,
                        true,
                        CancellationToken.None).Wait(2000);
                    return true;
                }
            }
            catch (Exception ex) { Program.Log("send gagal: " + ex.Message); }
            return false;
        }

        public string Discover()
        {
            try
            {
                if (_discovery == null)
                {
                    _discovery = new MdnsDiscovery(delegate (string ip, int port) { ConnectPeer(ip, port); });
                }
                _discovery.Start();
                return "true";
            }
            catch (Exception ex)
            {
                Program.Log("discover gagal: " + ex.Message);
                return "false";
            }
        }

        public bool ConnectPeer(string host, int port)
        {
            try
            {
                if (_client != null) { try { _client.Dispose(); } catch { } _client = null; }
                var ws = new ClientWebSocket();
                _client = ws;
                int epoch = ++_clientEpoch;
                var uri = new Uri("ws://" + host + ":" + port);
                Task.Run(async delegate
                {
                    try
                    {
                        await ws.ConnectAsync(uri, CancellationToken.None);
                        if (epoch != _clientEpoch) return; // sudah digantikan connect lain
                        Post("dplan:open", "{\"role\":\"client\"}");
                        var buffer = new byte[16384];
                        while (ws.State == WebSocketState.Open)
                        {
                            var result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
                            if (result.MessageType == WebSocketMessageType.Close) break;
                            string text = Encoding.UTF8.GetString(buffer, 0, result.Count);
                            if (epoch != _clientEpoch) break;
                            Post("dplan:message", JsonQuote(text));
                        }
                    }
                    catch (Exception ex) { Program.Log("client LAN: " + ex.Message); }
                    finally { if (epoch == _clientEpoch) Post("dplan:close", "{\"role\":\"client\"}"); }
                });
                return true;
            }
            catch (Exception ex)
            {
                Program.Log("connect gagal: " + ex.Message);
                return false;
            }
        }

        public void StopLan()
        {
            StopWifiDirect();
            try { if (_lan != null) _lan.Stop(); } catch { }
            _lan = null;
            try { if (_mdns != null) _mdns.Stop(); } catch { }
            _mdns = null;
            try { if (_discovery != null) _discovery.Stop(); } catch { }
            _discovery = null;
            try { if (_client != null) _client.Dispose(); } catch { }
            _client = null;
        }

        /* ──────────────────── Windows Wi-Fi Direct ──────────────────── */
        public bool StartWifiDirect(string role)
        {
            string selectedRole = (role ?? "").Trim().ToLowerInvariant();
            if (selectedRole != "camera" && selectedRole != "mic")
            {
                DispatchP2pError(selectedRole, "bad-role");
                return false;
            }

            try
            {
                StopWifiDirect();
                _wifiDirectActive = true;
                _wifiDirectRole = selectedRole;
                if (selectedRole == "camera") return StartWifiDirectScreen();

                var micTask = StartWifiDirectMicAsync(); // async; JS menunggu event dplan:p2p-ready / dplan:p2p-error
                return true;
            }
            catch (Exception ex)
            {
                Program.Log("wifi-direct start gagal: " + ex.Message);
                DispatchP2pError(selectedRole, ex.Message);
                _wifiDirectActive = false;
                _wifiDirectRole = "";
                return false;
            }
        }

        private bool StartWifiDirectScreen()
        {
            _wifiDirectPublisher = new WiFiDirectAdvertisementPublisher();
            _wifiDirectPublisher.Advertisement.IsAutonomousGroupOwnerEnabled = true;

            _wifiDirectListener = new WiFiDirectConnectionListener();
            _wifiDirectListener.ConnectionRequested += OnWifiDirectConnectionRequested;

            _wifiDirectPublisher.Start();
            var screenTask = PollWifiDirectScreenAsync(30); // jangan tunggu peer; QR tetap bisa disiapkan
            return true;
        }

        private async Task PollWifiDirectScreenAsync(int attempts)
        {
            while (_wifiDirectActive && _wifiDirectRole == "camera" && attempts-- > 0)
            {
                string screenIp = DeviceEndpointIp(_wifiDirectDevice, false);
                if (string.IsNullOrEmpty(screenIp)) screenIp = LocalP2pIp();
                if (!string.IsNullOrEmpty(screenIp))
                {
                    DispatchP2pReady("camera", screenIp);
                    return;
                }
                await Task.Delay(500);
            }
        }

        private async void OnWifiDirectConnectionRequested(WiFiDirectConnectionListener sender, WiFiDirectConnectionRequestedEventArgs args)
        {
            var request = args.GetConnectionRequest();
            try
            {
                if (!_wifiDirectActive || _wifiDirectRole != "camera") return;
                var peer = await WiFiDirectDevice.FromIdAsync(request.DeviceInformation.Id);
                if (!_wifiDirectActive || _wifiDirectRole != "camera") { try { peer.Dispose(); } catch { } return; }

                if (_wifiDirectDevice != null) { try { _wifiDirectDevice.Dispose(); } catch { } }
                _wifiDirectDevice = peer;
                string screenIp = DeviceEndpointIp(peer, false);
                if (string.IsNullOrEmpty(screenIp)) screenIp = LocalP2pIp();
                if (string.IsNullOrEmpty(screenIp)) screenIp = LocalIp();
                DispatchP2pReady("camera", screenIp);
            }
            catch (Exception ex)
            {
                Program.Log("wifi-direct incoming gagal: " + ex.Message);
                DispatchP2pError("camera", ex.Message);
            }
            finally
            {
                try { request.Dispose(); } catch { }
            }
        }

        private async Task StartWifiDirectMicAsync()
        {
            int attempts = 24;
            string lastError = "";
            while (_wifiDirectActive && _wifiDirectRole == "mic" && attempts-- > 0)
            {
                try
                {
                    var devices = await DeviceInformation.FindAllAsync(WiFiDirectDevice.GetDeviceSelector());
                    if (_wifiDirectDevice != null) return; // attempt lain sudah terhubung

                    foreach (var info in devices)
                    {
                        if (info == null || string.IsNullOrEmpty(info.Id)) continue;
                        WiFiDirectDevice candidate = null;
                        try
                        {
                            candidate = await WiFiDirectDevice.FromIdAsync(info.Id);
                            if (!_wifiDirectActive || _wifiDirectRole != "mic") { candidate.Dispose(); return; }

                            string screenIp = DeviceEndpointIp(candidate, true);
                            if (!string.IsNullOrEmpty(screenIp))
                            {
                                _wifiDirectDevice = candidate;
                                candidate = null; // ownership pindah; di-dispose StopWifiDirect
                                DispatchP2pReady("mic", screenIp);
                                return;
                            }
                        }
                        catch (Exception ex) { lastError = ex.Message; }
                        finally { if (candidate != null) { try { candidate.Dispose(); } catch { } } }
                    }
                }
                catch (Exception ex) { lastError = ex.Message; }

                await Task.Delay(500);
            }

            if (_wifiDirectActive && _wifiDirectRole == "mic" && _wifiDirectDevice == null)
            {
                Program.Log("wifi-direct no-peers: " + lastError);
                DispatchP2pError("mic", string.IsNullOrEmpty(lastError) ? "no-peers" : lastError);
            }
        }

        private string DeviceEndpointIp(WiFiDirectDevice device, bool remote)
        {
            if (device == null) return "";
            try
            {
                foreach (var pair in device.GetConnectionEndpointPairs())
                {
                    HostName host = remote ? pair.RemoteHostName : pair.LocalHostName;
                    string ip = HostNameIp(host);
                    if (!string.IsNullOrEmpty(ip)) return ip;
                }
            }
            catch { }
            return "";
        }

        private string HostNameIp(HostName host)
        {
            if (host == null) return "";
            string value = host.DisplayName ?? "";
            IPAddress parsed;
            if (IPAddress.TryParse(value, out parsed) && parsed.AddressFamily == AddressFamily.InterNetwork) return value;
            value = host.CanonicalName ?? "";
            if (IPAddress.TryParse(value, out parsed) && parsed.AddressFamily == AddressFamily.InterNetwork) return value;
            return "";
        }

        internal static string LocalP2pIp()
        {
            var upInterfaces = new List<NetworkInterface>();
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    upInterfaces.Add(ni);
                }
            }
            catch { return ""; }

            // Nama interface P2P / Wi-Fi Direct lebih dipercaya daripada IPv4 pertama.
            foreach (var ni in upInterfaces)
            {
                string name = ((ni.Name ?? "") + " " + (ni.Description ?? "")).ToLowerInvariant();
                bool namedP2p = name.IndexOf("p2p", StringComparison.OrdinalIgnoreCase) >= 0
                    || name.IndexOf("wi-fi direct", StringComparison.OrdinalIgnoreCase) >= 0
                    || name.IndexOf("wifi direct", StringComparison.OrdinalIgnoreCase) >= 0
                    || name.IndexOf("wireless direct", StringComparison.OrdinalIgnoreCase) >= 0;
                if (!namedP2p) continue;
                string ip = FirstIpv4(ni);
                if (!string.IsNullOrEmpty(ip)) return ip;
            }

            // Prefix umum Windows Mobile Hotspot / Wi-Fi Direct; daftar ini hanya fallback.
            string[] knownPrefixes = { "192.168.49.", "192.168.137.", "192.168.173." };
            foreach (var ni in upInterfaces)
            {
                string ip = FirstIpv4(ni);
                if (string.IsNullOrEmpty(ip)) continue;
                foreach (string prefix in knownPrefixes) if (ip.StartsWith(prefix)) return ip;
            }
            return "";
        }

        private static string FirstIpv4(NetworkInterface ni)
        {
            try
            {
                foreach (var addr in ni.GetIPProperties().UnicastAddresses)
                {
                    if (addr.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(addr.Address))
                        return addr.Address.ToString();
                }
            }
            catch { }
            return "";
        }

        private void DispatchP2pReady(string role, string screenIp)
        {
            if (string.IsNullOrEmpty(screenIp)) return;
            string payload =
                "{\"role\":" + JsonQuote(role) +
                ",\"screenIp\":" + JsonQuote(screenIp) +
                ",\"host\":" + JsonQuote(screenIp) +
                ",\"ip\":" + JsonQuote(screenIp) +
                ",\"port\":" + Program.LanPort + "}";
            Post("dplan:p2p-ready", payload);
        }

        private void DispatchP2pError(string role, string reason)
        {
            string payload = "{\"role\":" + JsonQuote(role ?? "") + ",\"reason\":" + JsonQuote(reason ?? "unknown") + ",\"message\":" + JsonQuote(reason ?? "unknown") + "}";
            Post("dplan:p2p-error", payload);
        }

        public void StopWifiDirect()
        {
            _wifiDirectActive = false;
            _wifiDirectRole = "";

            if (_wifiDirectPublisher != null)
            {
                try { _wifiDirectPublisher.Stop(); } catch { }
                _wifiDirectPublisher = null;
            }
            if (_wifiDirectListener != null)
            {
                try { _wifiDirectListener.ConnectionRequested -= OnWifiDirectConnectionRequested; } catch { }
                _wifiDirectListener = null;
            }
            if (_wifiDirectDevice != null)
            {
                try { _wifiDirectDevice.Dispose(); } catch { }
                _wifiDirectDevice = null;
            }
        }

        private void Post(string eventName, string detailJson)
        {
            try
            {
                if (InvokeRequired)
                {
                    BeginInvoke(new Action(delegate { Post(eventName, detailJson); }));
                    return;
                }
                var core = _web.CoreWebView2;
                if (core == null) return;
                string payload = "{\"event\":" + JsonQuote(eventName) + ",\"detail\":" + detailJson + "}";
                core.PostWebMessageAsJson(payload);
            }
            catch (Exception ex) { Program.Log("post gagal: " + ex.Message); }
        }

        internal static string LocalIp()
        {
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (var addr in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (addr.Address.AddressFamily == AddressFamily.InterNetwork &&
                            !IPAddress.IsLoopback(addr.Address))
                            return addr.Address.ToString();
                    }
                }
            }
            catch { }
            return "127.0.0.1";
        }

        internal static string JsonQuote(string value)
        {
            if (value == null) return "null";
            var sb = new StringBuilder("\"");
            foreach (char c in value)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append("\"");
            return sb.ToString();
        }

        /// <summary>
        /// Shim yang disuntik sebelum skrip halaman. Membungkus host object
        /// menjadi API window.DPLan yang sama seperti di Android.
        /// </summary>
        private const string ShimJs = @"
(function(){
  if(!window.chrome||!window.chrome.webview||!window.chrome.webview.hostObjects)return;
  var host=window.chrome.webview.hostObjects.DPLan;
  if(!host)return;
  function fire(p){ if(p&&p.then)p.then(null,function(){}); return p; }
  window.DPLan={
    available:function(){return true;},
    startServer:function(){return host.startServer();},
    send:function(m){try{fire(host.send(m));}catch(e){}return true;},
    discover:function(){try{fire(host.discover());}catch(e){}return true;},
    connect:function(h,p){try{fire(host.connect(h,p));}catch(e){}return true;},
    stop:function(){try{fire(host.stop());}catch(e){}},
    startWifiDirect:function(role){try{return host.startWifiDirect(role || """");}catch(e){return ""false"";}},
    stopWifiDirect:function(){try{fire(host.stopWifiDirect());}catch(e){}return true;}
  };
  window.chrome.webview.addEventListener('message',function(event){
    try{
      var data=typeof event.data==='string'?JSON.parse(event.data):event.data;
      if(!data||!data.event)return;
      window.dispatchEvent(new CustomEvent(data.event,{detail:data.detail}));
    }catch(e){}
  });
})();
";
    }

    /// <summary>
    /// WebSocket server minimal di atas TcpListener (tanpa URL ACL HttpListener).
    /// Satu klien, pesan teks JSON.
    /// </summary>
    internal class LanServer
    {
        private readonly Action<string> _onMessage;
        private readonly Action<bool> _onOpenClose;
        private TcpListener _listener;
        private Thread _thread;
        private volatile bool _running;
        private TcpClient _client;
        private NetworkStream _stream;

        public LanServer(Action<string> onMessage, Action<bool> onOpenClose)
        {
            _onMessage = onMessage;
            _onOpenClose = onOpenClose;
        }

        public void Start(int port)
        {
            if (_running) return;
            _listener = new TcpListener(IPAddress.Any, port);
            _listener.Start();
            _running = true;
            _thread = new Thread(AcceptLoop);
            _thread.IsBackground = true;
            _thread.Start();
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    var worker = new Thread(delegate () { HandleClient(client); });
                    worker.IsBackground = true;
                    worker.Start();
                }
                catch
                {
                    if (_running) Thread.Sleep(120);
                }
            }
        }

        private void HandleClient(TcpClient client)
        {
            try
            {
                NetworkStream stream = client.GetStream();
                var reader = new StreamReader(stream, Encoding.ASCII, false, 1024, true);
                string line = reader.ReadLine();
                if (line == null || !line.StartsWith("GET")) { client.Close(); return; }
                string key = null;
                while (!string.IsNullOrEmpty(line = reader.ReadLine()))
                {
                    if (line.StartsWith("Sec-WebSocket-Key:", StringComparison.OrdinalIgnoreCase))
                        key = line.Substring(18).Trim();
                }
                if (key == null) { client.Close(); return; }
                string accept;
                using (var sha = SHA1.Create())
                {
                    accept = Convert.ToBase64String(sha.ComputeHash(
                        Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
                }
                string response =
                    "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                byte[] head = Encoding.ASCII.GetBytes(response);
                stream.Write(head, 0, head.Length);
                stream.Flush();

                _client = client;
                _stream = stream;
                _onOpenClose(true);
                ReadFrames(stream);
            }
            catch (Exception ex)
            {
                Program.Log("lan client: " + ex.Message);
            }
            finally
            {
                try { client.Close(); } catch { }
                if (_client == client)
                {
                    _client = null;
                    _stream = null;
                    _onOpenClose(false);
                }
            }
        }

        private void ReadFrames(NetworkStream stream)
        {
            byte[] header = new byte[2];
            while (_running)
            {
                ReadExact(stream, header, 2);
                int opcode = header[0] & 0x0F;
                bool masked = (header[1] & 0x80) != 0;
                long length = header[1] & 0x7F;
                if (length == 126)
                {
                    byte[] b = new byte[2];
                    ReadExact(stream, b, 2);
                    length = (b[0] << 8) | b[1];
                }
                else if (length == 127)
                {
                    byte[] b = new byte[8];
                    ReadExact(stream, b, 8);
                    length = 0;
                    for (int i = 0; i < 8; i++) length = (length << 8) | b[i];
                }
                byte[] mask = new byte[4];
                if (masked) ReadExact(stream, mask, 4);
                byte[] payload = new byte[length];
                ReadExact(stream, payload, (int)length);
                if (masked)
                {
                    for (int i = 0; i < payload.Length; i++) payload[i] ^= mask[i % 4];
                }
                if (opcode == 0x8) return;            // close
                if (opcode == 0x9) { SendFrame(0xA, payload); continue; } // ping
                if (opcode == 0x1) _onMessage(Encoding.UTF8.GetString(payload));
            }
        }

        private static void ReadExact(Stream stream, byte[] buffer, int count)
        {
            int read = 0;
            while (read < count)
            {
                int n = stream.Read(buffer, read, count - read);
                if (n <= 0) throw new IOException("koneksi tertutup");
                read += n;
            }
        }

        public bool Send(string text)
        {
            try
            {
                SendFrame(0x1, Encoding.UTF8.GetBytes(text));
                return true;
            }
            catch { return false; }
        }

        private void SendFrame(int opcode, byte[] payload)
        {
            NetworkStream stream = _stream;
            if (stream == null) throw new IOException("belum tersambung");
            var header = new List<byte>();
            header.Add((byte)(0x80 | opcode));
            if (payload.Length < 126)
            {
                header.Add((byte)payload.Length);
            }
            else if (payload.Length <= 0xFFFF)
            {
                header.Add(126);
                header.Add((byte)(payload.Length >> 8));
                header.Add((byte)(payload.Length & 0xFF));
            }
            else
            {
                header.Add(127);
                for (int i = 7; i >= 0; i--) header.Add((byte)((long)payload.Length >> (8 * i)));
            }
            lock (this)
            {
                byte[] head = header.ToArray();
                stream.Write(head, 0, head.Length);
                stream.Write(payload, 0, payload.Length);
                stream.Flush();
            }
        }

        public void Stop()
        {
            _running = false;
            try { _listener.Stop(); } catch { }
            try { _client.Close(); } catch { }
            _client = null;
            _stream = null;
        }
    }

    /// <summary>
    /// mDNS responder minimal agar HP Android (NsdManager) menemukan
    /// layanan _dprecorder._tcp tanpa PeerJS.
    /// </summary>
    internal class MdnsResponder
    {
        private const string ServiceType = "_dprecorder._tcp.local";
        private const string Instance = "DualPhoneRecorder";
        private const string InstanceFull = Instance + "." + ServiceType;
        private const string HostName = "dprecorder.local";
        private static readonly IPAddress Multicast = IPAddress.Parse("224.0.0.251");

        private readonly int _port;
        private readonly string _ip;
        private UdpClient _udp;
        private Thread _thread;
        private volatile bool _running;

        public MdnsResponder(int port, string ip)
        {
            _port = port;
            _ip = ip;
        }

        public void Start()
        {
            if (_running) return;
            _udp = new UdpClient();
            _udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _udp.ExclusiveAddressUse = false;
            _udp.Client.Bind(new IPEndPoint(IPAddress.Any, 5353));
            try { _udp.JoinMulticastGroup(Multicast, IPAddress.Parse(_ip)); }
            catch { _udp.JoinMulticastGroup(Multicast); }
            try
            {
                _udp.Client.SetSocketOption(
                    SocketOptionLevel.IP,
                    SocketOptionName.MulticastInterface,
                    IPAddress.Parse(_ip).GetAddressBytes());
            }
            catch { }
            _udp.MulticastLoopback = true;
            _running = true;
            _thread = new Thread(Loop);
            _thread.IsBackground = true;
            _thread.Start();
            Program.Log("mDNS: " + InstanceFull + " -> " + _ip + ":" + _port);
        }

        public void Stop()
        {
            _running = false;
            try { _udp.Close(); } catch { }
            _udp = null;
        }

        private void Loop()
        {
            var remote = new IPEndPoint(IPAddress.Any, 0);
            while (_running)
            {
                try
                {
                    byte[] data = _udp.Receive(ref remote);
                    Handle(data);
                }
                catch
                {
                    if (_running) Thread.Sleep(80);
                }
            }
        }

        private void Handle(byte[] data)
        {
            if (data.Length < 12) return;
            if ((data[2] & 0x80) != 0) return; // abaikan respons
            int questions = (data[4] << 8) | data[5];
            if (questions <= 0) return;
            int offset = 12;
            bool match = false;
            for (int i = 0; i < questions; i++)
            {
                string name;
                int type;
                int cls;
                if (!ReadQuestion(data, ref offset, out name, out type, out cls)) return;
                string lower = name.ToLowerInvariant().TrimEnd('.');
                if (lower == ServiceType && (type == 12 || type == 255)) match = true;
                else if (lower == InstanceFull.ToLowerInvariant() && (type == 33 || type == 16 || type == 255)) match = true;
                else if (lower == HostName && (type == 1 || type == 255)) match = true;
                else if (lower == "_services._dns-sd._udp.local" && type == 12) match = true;
            }
            if (!match) return;
            byte[] packet = Build();
            try { _udp.Send(packet, packet.Length, new IPEndPoint(Multicast, 5353)); }
            catch (Exception ex) { Program.Log("mDNS kirim gagal: " + ex.Message); }
        }

        private static bool ReadQuestion(byte[] data, ref int offset, out string name, out int type, out int cls)
        {
            name = "";
            type = 0;
            cls = 0;
            var labels = new List<string>();
            while (offset < data.Length)
            {
                int length = data[offset++];
                if (length == 0) break;
                if ((length & 0xC0) != 0) return false;
                if (offset + length > data.Length) return false;
                labels.Add(Encoding.ASCII.GetString(data, offset, length));
                offset += length;
            }
            if (offset + 4 > data.Length) return false;
            type = (data[offset] << 8) | data[offset + 1];
            cls = (data[offset + 2] << 8) | data[offset + 3];
            offset += 4;
            name = string.Join(".", labels.ToArray());
            return true;
        }

        private byte[] Build()
        {
            var answers = new List<byte[]>();
            answers.Add(Record(ServiceType, 12, 120, false, NameBytes(InstanceFull)));

            var srv = new List<byte>();
            srv.Add(0); srv.Add(0); // priority
            srv.Add(0); srv.Add(0); // weight
            srv.Add((byte)(_port >> 8)); srv.Add((byte)(_port & 0xFF));
            srv.AddRange(NameBytes(HostName));
            answers.Add(Record(InstanceFull, 33, 120, true, srv.ToArray()));
            answers.Add(Record(InstanceFull, 16, 120, true, new byte[] { 0 }));
            answers.Add(Record(HostName, 1, 120, true, IPAddress.Parse(_ip).GetAddressBytes()));

            var packet = new List<byte>();
            packet.Add(0); packet.Add(0);          // ID
            packet.Add(0x84); packet.Add(0x00);    // respons, authoritative
            packet.Add(0); packet.Add(0);          // questions
            packet.Add((byte)(answers.Count >> 8));
            packet.Add((byte)(answers.Count & 0xFF));
            packet.Add(0); packet.Add(0);          // authority
            packet.Add(0); packet.Add(0);          // additional
            foreach (var answer in answers) packet.AddRange(answer);
            return packet.ToArray();
        }

        private static byte[] Record(string name, int type, int ttl, bool flush, byte[] rdata)
        {
            var list = new List<byte>();
            list.AddRange(NameBytes(name));
            list.Add((byte)(type >> 8));
            list.Add((byte)(type & 0xFF));
            list.Add((byte)(flush ? 0x80 : 0x00));
            list.Add(1); // class IN
            list.Add((byte)(ttl >> 24));
            list.Add((byte)(ttl >> 16));
            list.Add((byte)(ttl >> 8));
            list.Add((byte)(ttl & 0xFF));
            list.Add((byte)(rdata.Length >> 8));
            list.Add((byte)(rdata.Length & 0xFF));
            list.AddRange(rdata);
            return list.ToArray();
        }

        private static byte[] NameBytes(string name)
        {
            var list = new List<byte>();
            foreach (string part in name.Split('.'))
            {
                if (part.Length == 0) continue;
                byte[] bytes = Encoding.ASCII.GetBytes(part);
                list.Add((byte)bytes.Length);
                list.AddRange(bytes);
            }
            list.Add(0);
            return list.ToArray();
        }
    }

    /// <summary>
    /// Query mDNS untuk menemukan layanan _dprecorder._tcp milik HP kamera
    /// (APK Android mengiklankannya lewat NsdManager).
    /// </summary>
    internal class MdnsDiscovery
    {
        private const string ServiceType = "_dprecorder._tcp.local";
        private static readonly IPAddress Multicast = IPAddress.Parse("224.0.0.251");
        private readonly Action<string, int> _onFound;
        private UdpClient _udp;
        private Thread _thread;
        private volatile bool _running;

        public MdnsDiscovery(Action<string, int> onFound) { _onFound = onFound; }

        private string _instance;
        private string _target;
        private int _port;
        private readonly Dictionary<string, string> _addresses =
            new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        public void Start()
        {
            if (_running) return;
            _instance = null;
            _target = null;
            _port = 0;
            _addresses.Clear();
            _udp = new UdpClient();
            _udp.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _udp.ExclusiveAddressUse = false;
            _udp.Client.Bind(new IPEndPoint(IPAddress.Any, 5353));
            string ip = MainForm.LocalIp();
            try { _udp.JoinMulticastGroup(Multicast, IPAddress.Parse(ip)); }
            catch { _udp.JoinMulticastGroup(Multicast); }
            try
            {
                _udp.Client.SetSocketOption(
                    SocketOptionLevel.IP,
                    SocketOptionName.MulticastInterface,
                    IPAddress.Parse(ip).GetAddressBytes());
            }
            catch { }
            _udp.Client.ReceiveTimeout = 1000;
            _running = true;
            _thread = new Thread(Loop);
            _thread.IsBackground = true;
            _thread.Start();
            Program.Log("mDNS cari: " + ServiceType);
        }

        public void Stop()
        {
            _running = false;
            try { _udp.Close(); } catch { }
            _udp = null;
        }

        private void Loop()
        {
            var remote = new IPEndPoint(IPAddress.Any, 0);
            DateTime next = DateTime.MinValue;
            while (_running)
            {
                if (DateTime.UtcNow >= next)
                {
                    try
                    {
                        byte[] query = Query();
                        _udp.Send(query, query.Length, new IPEndPoint(Multicast, 5353));
                    }
                    catch { }
                    next = DateTime.UtcNow.AddSeconds(2);
                }

                try
                {
                    byte[] data = _udp.Receive(ref remote);
                    if (data.Length < 12 || (data[2] & 0x80) == 0) continue;
                    if (Parse(data)) return;
                }
                catch (SocketException) { }
                catch { if (_running) Thread.Sleep(120); }
            }
        }

        private byte[] Query()
        {
            // Bertahap: PTR -> SRV instance -> A host. Menangani jawaban mDNS
            // yang tidak menyertakan record tambahan sekaligus.
            string name = _target ?? _instance ?? ServiceType;
            int type = _target != null ? 1 : (_instance != null ? 33 : 12);
            var packet = new List<byte> { 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0 };
            foreach (string part in name.Split('.'))
            {
                byte[] bytes = Encoding.ASCII.GetBytes(part);
                packet.Add((byte)bytes.Length);
                packet.AddRange(bytes);
            }
            packet.Add(0);
            packet.Add((byte)(type >> 8));
            packet.Add((byte)(type & 0xFF));
            packet.Add(0); packet.Add(1); // IN
            return packet.ToArray();
        }

        private bool Parse(byte[] data)
        {
            int questions = (data[4] << 8) | data[5];
            int answers = ((data[6] << 8) | data[7]) +
                ((data[8] << 8) | data[9]) +
                ((data[10] << 8) | data[11]);
            int offset = 12;
            for (int i = 0; i < questions; i++)
            {
                ReadName(data, ref offset);
                offset += 4;
                if (offset > data.Length) return false;
            }
            for (int i = 0; i < answers; i++)
            {
                if (offset + 10 > data.Length) break;
                string name = ReadName(data, ref offset);
                if (offset + 10 > data.Length) break;
                int type = (data[offset] << 8) | data[offset + 1];
                int length = (data[offset + 8] << 8) | data[offset + 9];
                int rdata = offset + 10;
                offset = rdata + length;
                if (offset > data.Length) break;
                if (type == 1 && length == 4)
                {
                    _addresses[name] = data[rdata] + "." + data[rdata + 1] + "." +
                        data[rdata + 2] + "." + data[rdata + 3];
                }
                else if (type == 33 && length >= 6)
                {
                    int srvPort = (data[rdata + 4] << 8) | data[rdata + 5];
                    int targetOffset = rdata + 6;
                    string srvTarget = ReadName(data, ref targetOffset);
                    if (!string.IsNullOrEmpty(srvTarget))
                    {
                        _target = srvTarget;
                        _port = srvPort;
                    }
                }
                else if (type == 12)
                {
                    int instanceOffset = rdata;
                    string instance = ReadName(data, ref instanceOffset);
                    if (!string.IsNullOrEmpty(instance) &&
                        instance.EndsWith("." + ServiceType, StringComparison.OrdinalIgnoreCase))
                        _instance = instance;
                }
            }
            if (_target == null || _port <= 0 || !_addresses.ContainsKey(_target)) return false;
            string ip = _addresses[_target];
            Program.Log("mDNS ditemukan: " + ip + ":" + _port);
            _onFound(ip, _port);
            // Izinkan Start() berikutnya memakai query yang benar-benar baru.
            _running = false;
            try { _udp.Close(); } catch { }
            return true;
        }

        private static string ReadName(byte[] data, ref int offset)
        {
            var labels = new List<string>();
            int position = offset;
            bool jumped = false;
            int jumps = 0;
            while (position < data.Length)
            {
                int length = data[position];
                if (length == 0) { position++; break; }
                if ((length & 0xC0) == 0xC0)
                {
                    if (position + 1 >= data.Length) break;
                    int pointer = ((length & 0x3F) << 8) | data[position + 1];
                    if (!jumped) offset = position + 2;
                    jumped = true;
                    position = pointer;
                    if (++jumps > 20) break;
                    continue;
                }
                position++;
                if (position + length > data.Length) break;
                labels.Add(Encoding.ASCII.GetString(data, position, length));
                position += length;
            }
            if (!jumped) offset = position;
            return string.Join(".", labels.ToArray());
        }
    }
}
