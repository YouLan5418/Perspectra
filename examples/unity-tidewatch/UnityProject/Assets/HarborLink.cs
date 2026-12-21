using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using UnityEngine;

// The Player gets a public picture and its own conversation receipts only.
// The model, private goals, writer and World Event Log stay inside the child host.
namespace Tidewatch
{
    [Serializable]
    public class Footprint
    {
        public string kind; public float x, z, w, d;
    }
    [Serializable]
    public class Site
    {
        public string id, name; public float x, z; public Vector3 Point => new Vector3(x, 0, z);
    }
    [Serializable]
    public class Layout
    {
        public Footprint[] obstacles; public Site[] places; public float dayLength, sailing, dockedUntil;
    }
    [Serializable]
    public class Person
    {
        public string id, name, task, item, speech;
        public float x, z, yaw;
        public bool moving, working, thinking, canTalk;
        public Vector3 Point => new Vector3(x, 0, z);
    }
    [Serializable]
    public class Entry
    {
        public int serial; public float time; public string who, kind, text, name;
    }
    [Serializable]
    public class Frame
    {
        public float time, tide, tx, tz;
        public int day, speed, ships, missed, shipped, cargo, fruit, whistle;
        public int calls, automatic, ok, failed, cancelled, discarded, limit, latency, habits, meetings, applied, spoken, exchanges, attention;
        public bool lit, docked, wick, wickAtTower, hasPath;
        public string model, station, action, focus, hint, toast, result;
        public Person[] bodies;
        public Entry[] log;
        public Person Find(string id) => Array.Find(bodies, b => b.id == id);
        public Person Player => bodies[0];
    }
    [Serializable]
    public class InputMessage
    {
        public string op, target, text;
        public float x, z;
        public bool run;
    }

    internal sealed class HarborLink : IDisposable
    {
        readonly Process child;
        readonly TcpClient tcp = new TcpClient();
        readonly Thread thread;
        volatile bool closed;
        volatile StreamWriter writer;
        public volatile string Error;
        public volatile string LayoutJson;
        string latest;
        public string Receive() => Interlocked.Exchange(ref latest, null);

        public HarborLink(bool offline)
        {
            string script = Path.Combine(Application.streamingAssetsPath, "Tidewatch", "host.mjs");
            if (!File.Exists(script))
                throw new FileNotFoundException("请先运行 node bundle.mjs 生成港口宿主");
            string secret = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
            string node = Path.Combine(Path.GetDirectoryName(Application.dataPath), "runtime", "node.exe");
            if (!File.Exists(node))
            {
                foreach (string directory in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
                {
                    if (!Path.IsPathRooted(directory))
                        continue;
                    string exe = Path.Combine(directory, "node.exe");
                    if (File.Exists(exe))
                    {
                        node = exe;
                        break;
                    }
                }
            }
            if (!File.Exists(node))
                throw new FileNotFoundException("请安装 Node.js 24，或使用含 runtime 文件夹的完整版");
            var start = new ProcessStartInfo
            {
                FileName = node,
                Arguments = "--disable-warning=ExperimentalWarning \"" + script + "\"" + (offline ? " --offline" : ""),
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            start.EnvironmentVariables["TIDEWATCH_PAIR"] = secret;
            child = new Process { StartInfo = start };
            child.ErrorDataReceived += (_, e) => { if (e.Data != null && e.Data.StartsWith("Tidewatch host stopped:")) Error = "宿主未能完成本次结算，请重新启动游戏"; };
            child.Start();
            child.BeginErrorReadLine();
            thread = new Thread(() => Connect(secret)) { IsBackground = true, Name = "Tidewatch / world" };
            thread.Start();
        }
        void Connect(string secret)
        {
            try
            {
                string banner = child.StandardOutput.ReadLine();
                if (banner == null || !banner.StartsWith("TIDEWATCH ") || !int.TryParse(banner.Substring(10), NumberStyles.None, CultureInfo.InvariantCulture, out int port))
                    throw new IOException("Host did not start");
                tcp.NoDelay = true;
                tcp.Connect("127.0.0.1", port);
                using (var stream = tcp.GetStream())
                using (var send = new StreamWriter(stream, new UTF8Encoding(false), 4096, true) { AutoFlush = true, NewLine = "\n" })
                using (var reader = new StreamReader(stream, Encoding.UTF8, false, 16384, true))
                {
                    send.WriteLine(secret);
                    LayoutJson = reader.ReadLine();
                    writer = send;
                    while (!closed)
                    {
                        string json = reader.ReadLine();
                        if (json == null)
                            break;
                        Interlocked.Exchange(ref latest, json);
                    }
                }
                if (!closed)
                    Error = "与本地世界的连接已关闭";
            }
            catch (Exception error) when (error is IOException || error is SocketException || error is InvalidOperationException)
            {
                if (!closed)
                    Error = "无法连接本地宿主，请检查 Node.js 24 和游戏文件";
            }
            finally { writer = null; }
        }
        public void Send(InputMessage message)
        {
            if (closed || writer == null)
                return;
            try
            {
                writer?.WriteLine(JsonUtility.ToJson(message));
            }
            catch (IOException) { Error = "连接中断，操作没有自动重发"; }
            catch (ObjectDisposedException) { Error = "连接已关闭"; }
        }
        public void Dispose()
        {
            if (closed)
                return;
            closed = true;
            tcp.Close();
            if (!child.WaitForExit(1800))
                child.Kill();
            thread.Join(1000);
            child.Dispose();
        }
    }
}
