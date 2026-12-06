using System;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace DualPhoneRecorderSetup
{
    /// <summary>
    /// Pemasang kecil: salin aplikasi ke %LOCALAPPDATA%\DualPhoneRecorder\app,
    /// buat shortcut desktop berikon logo, lalu jalankan.
    /// </summary>
    internal static class Program
    {
        static void CopyFolder(string from, string to)
        {
            Directory.CreateDirectory(to);
            foreach (string file in Directory.GetFiles(from))
            {
                File.Copy(file, Path.Combine(to, Path.GetFileName(file)), true);
            }
            foreach (string folder in Directory.GetDirectories(from))
            {
                CopyFolder(folder, Path.Combine(to, Path.GetFileName(folder)));
            }
        }

        [STAThread]
        static void Main()
        {
            try
            {
                string source = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                string target = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "DualPhoneRecorder", "app");
                Directory.CreateDirectory(target);

                string[] files = {
                    "DualPhoneRecorder.exe",
                    "Microsoft.Web.WebView2.Core.dll",
                    "Microsoft.Web.WebView2.WinForms.dll",
                    "WebView2Loader.dll",
                    "dprecorder.ico",
                };
                foreach (string name in files)
                {
                    string from = Path.Combine(source, name);
                    if (File.Exists(from)) File.Copy(from, Path.Combine(target, name), true);
                }
                string webSource = Path.Combine(source, "web");
                if (Directory.Exists(webSource))
                {
                    CopyFolder(webSource, Path.Combine(target, "web"));
                }

                string exe = Path.Combine(target, "DualPhoneRecorder.exe");
                if (!File.Exists(exe)) throw new FileNotFoundException("DualPhoneRecorder.exe tidak ada di paket.");
                string ico = Path.Combine(target, "dprecorder.ico");

                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string shortcutPath = Path.Combine(desktop, "Dual Phone Recorder.lnk");
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember(
                    "CreateShortcut",
                    BindingFlags.InvokeMethod,
                    null,
                    shell,
                    new object[] { shortcutPath });
                Type shortcutType = shortcut.GetType();
                shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { exe });
                shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { target });
                shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "Dual Phone Recorder" });
                if (File.Exists(ico))
                {
                    shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { ico + ",0" });
                }
                shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);

                MessageBox.Show(
                    "Dual Phone Recorder terpasang.\nShortcut dibuat di Desktop.\n\n" + target,
                    "Dual Phone Recorder",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
                System.Diagnostics.Process.Start(exe);
            }
            catch (Exception error)
            {
                MessageBox.Show(
                    "Instalasi gagal:\n" + error.Message,
                    "Dual Phone Recorder",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }
    }
}
