using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;

public sealed class UnityLab : MonoBehaviour
{
    [Serializable] sealed class Request
    {
        public int id;
        public string token, method, scope, actionId, outcome, admission, observationId;
        public bool wakeCharacter, requestWake;
    }
    [Serializable] sealed class Receipt
    {
        public string actionId, outcome, text;
        public bool wakeCharacter;
    }
    [Serializable] sealed class Observation
    {
        public string id, type = "unity.console-sounded@1", text = "Unity 控制台响了一声。";
        public string[] stimulateCharacterIds;
    }
    [Serializable] sealed class ReceiptFrame { public string type = "receipt"; public Receipt receipt; }
    [Serializable] sealed class ObservationFrame { public string type = "observation"; public Observation observation; }
    [Serializable] sealed class Job
    {
        public string actionId, phase = "queued";
        public int executions;
        public List<string> deliveries = new List<string>();
        [NonSerialized] public Receipt receipt;
    }
    [Serializable] sealed class Delivery { public string id; public bool requestWake; public List<string> deliveries = new List<string>(); }

    sealed class Peer
    {
        public TcpClient socket;
        public string scope;
        public volatile bool closed;
        public readonly ConcurrentQueue<byte[]> writes = new ConcurrentQueue<byte[]>();
        public readonly SemaphoreSlim signal = new SemaphoreSlim(0);
        public void Send(string frame)
        {
            byte[] line = Encoding.UTF8.GetBytes(frame + "\n");
            if (closed) return;
            if (line.Length > 8193 || writes.Count >= 64) { Stop(); return; }
            writes.Enqueue(line);
            signal.Release();
        }
        public void Stop()
        {
            closed = true;
            socket.Close();
            signal.Release();
        }
    }
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    readonly ConcurrentQueue<Action> dispatch = new ConcurrentQueue<Action>();
    readonly List<Peer> peers = new List<Peer>();
    readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
    readonly Dictionary<string, Delivery> observations = new Dictionary<string, Delivery>();
    TcpListener server;
    string token, scope, status = "Offline: supply the temporary lab token";
    int port, queueRequests, lampFlashes, nextObservation;
    float litUntil;
    GameObject lamp;
    bool stopping;

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void StartLab()
    {
        var host = new GameObject("Perspectra Unity bridge lab");
        host.AddComponent<UnityLab>();
    }

    void Start()
    {
        Application.runInBackground = true;
        lamp = new GameObject("Confirmation lamp");
        lamp.transform.SetParent(transform);
        lamp.SetActive(false);
        token = Environment.GetEnvironmentVariable("PERSPECTRA_UNITY_LAB_TOKEN");
        if (token == null || !System.Text.RegularExpressions.Regex.IsMatch(token, "^[0-9a-fA-F]{64}$")) return;
        var portText = Environment.GetEnvironmentVariable("PERSPECTRA_UNITY_LAB_PORT");
        if (!int.TryParse(portText ?? "0", out int listen) || listen < 0 || listen > 65535) { status = "Invalid local port"; return; }
        try
        {
            server = new TcpListener(IPAddress.Loopback, listen);
            server.Start(16);
            port = ((IPEndPoint)server.LocalEndpoint).Port;
            status = "Listening on 127.0.0.1:" + port;
            Debug.Log("PERSPECTRA_UNITY_LAB_READY {\"port\":" + port + ",\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id + "}");
            _ = Accept(server);
        }
        catch (SocketException) { status = "Local listener unavailable"; }
    }

    async Task Accept(TcpListener listener)
    {
        try
        {
            while (!stopping)
            {
                var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                if (dispatch.Count >= 128) { client.Close(); continue; }
                dispatch.Enqueue(() => {
                    if (stopping || peers.Count >= 16) { client.Close(); return; }
                    var peer = new Peer { socket = client };
                    peers.Add(peer);
                    _ = Task.Run(() => Read(peer));
                    _ = Task.Run(() => Write(peer));
                });
            }
        }
        catch (SocketException) { }
        catch (ObjectDisposedException) { }
    }

    async Task Read(Peer peer)
    {
        try
        {
            var stream = peer.socket.GetStream();
            var chunk = new byte[4096];
            var frame = new byte[8192];
            int used = 0, count;
            while (!peer.closed && (count = await stream.ReadAsync(chunk, 0, chunk.Length).ConfigureAwait(false)) > 0)
                for (int index = 0; index < count; index++)
                {
                    byte value = chunk[index];
                    if (value == 10)
                    {
                        string line = Utf8.GetString(frame, 0, used);
                        used = 0;
                        if (dispatch.Count >= 128) return;
                        dispatch.Enqueue(() => Handle(peer, line));
                    }
                    else if (used == frame.Length) return;
                    else frame[used++] = value;
                }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        catch (InvalidOperationException) { }
        catch (DecoderFallbackException) { }
        finally { peer.Stop(); }
    }

    async Task Write(Peer peer)
    {
        try
        {
            var stream = peer.socket.GetStream();
            while (!peer.closed)
            {
                await peer.signal.WaitAsync().ConfigureAwait(false);
                if (!peer.closed && peer.writes.TryDequeue(out byte[] line))
                    await stream.WriteAsync(line, 0, line.Length).ConfigureAwait(false);
            }
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        catch (InvalidOperationException) { }
        finally { peer.Stop(); }
    }

    void Update()
    {
        for (int i = 0; i < 16 && dispatch.TryDequeue(out Action action); i++) action();
        peers.RemoveAll(p => p.closed);
        if (lamp.activeSelf && Time.unscaledTime >= litUntil) lamp.SetActive(false);
    }

    bool ValidToken(string input)
    {
        if (input == null || input.Length != token.Length) return false;
        int difference = 0;
        for (int i = 0; i < token.Length; i++) difference |= char.ToLowerInvariant(token[i]) ^ char.ToLowerInvariant(input[i]);
        return difference == 0;
    }
    static bool Id(string value) => !string.IsNullOrEmpty(value) && value.Length <= 400 && value.All(c => c >= '!' && c <= '~');
    static bool Admission(string value) => value == "accepted" || value == "duplicate" || value == "busy" || value == "unavailable";
    static string Ok(string key) => "{\"" + key + "\":true}";
    void Handle(Peer peer, string frame)
    {
        if (peer.closed) return;
        Request request;
        try { request = JsonUtility.FromJson<Request>(frame); }
        catch (ArgumentException) { peer.Stop(); return; }
        if (request == null || request.id < 1 || !ValidToken(request.token)) { peer.Stop(); return; }
        string prefix = "{\"id\":" + request.id;
        string data = Apply(peer, request);
        peer.Send(data == null ? prefix + ",\"ok\":false,\"error\":\"REQUEST_REFUSED\"}"
            : prefix + ",\"ok\":true,\"data\":" + data + "}");
    }

    string Apply(Peer peer, Request r)
    {
        if (r.method == "subscribe")
        {
            if (string.IsNullOrEmpty(r.scope) || r.scope.Length > 1024 || (scope != null && scope != r.scope)
                || peers.Any(p => p != peer && !p.closed && p.scope == r.scope)) return null;
            scope = peer.scope = r.scope;
            status = "Perspectra connected";
            return Ok("subscribed");
        }
        if (peer.scope == null)
        {
            if (r.method == "inspect")
                return "{\"unity\":true,\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id
                    + ",\"lampFlashes\":" + lampFlashes + ",\"appliedCount\":" + lampFlashes
                    + ",\"lampActive\":" + (lamp.activeSelf ? "true" : "false") + ",\"queueRequests\":" + queueRequests
                    + ",\"jobs\":[" + string.Join(",", jobs.Values.Select(j => JsonUtility.ToJson(j)))
                    + "],\"observations\":[" + string.Join(",", observations.Values.Select(o => JsonUtility.ToJson(o))) + "]}";
            if (r.method == "send-observation") return SendObservation(r.observationId, r.requestWake) ? Ok("sent") : null;
            if (!Id(r.actionId) || !jobs.TryGetValue(r.actionId, out Job job)) return null;
            if (r.method == "settle")
                return Settle(job, r.outcome, r.wakeCharacter) ? Ok("settled") : null;
            if (r.method == "replay" && job.receipt != null)
            {
                Broadcast(JsonUtility.ToJson(new ReceiptFrame { receipt = job.receipt }));
                return Ok("replayed");
            }
            return null;
        }
        if (r.method == "record-observation" && Id(r.observationId) && Admission(r.admission)
            && observations.TryGetValue(r.observationId, out Delivery observation) && observation.deliveries.Count < 64)
        {
            observation.deliveries.Add(r.admission);
            status = "Observation " + r.admission;
            return Ok("recorded");
        }
        if (!Id(r.actionId)) return null;
        if (r.method == "queue")
        {
            if (!jobs.ContainsKey(r.actionId))
            {
                if (jobs.Count >= 16) return null;
                jobs.Add(r.actionId, new Job { actionId = r.actionId });
            }
            queueRequests++;
            status = "Queued: lamp unchanged";
            return Ok("queued");
        }
        if (r.method == "record-delivery" && Admission(r.admission)
            && jobs.TryGetValue(r.actionId, out Job completed) && completed.receipt != null && completed.deliveries.Count < 64)
        {
            completed.deliveries.Add(r.admission);
            status = "Receipt " + r.admission;
            return Ok("recorded");
        }
        return null;
    }

    bool Settle(Job job, string outcome, bool wake)
    {
        if (job.phase != "queued" || (outcome != "applied" && outcome != "not-executed")) return false;
        if (outcome == "applied")
        {
            litUntil = Time.unscaledTime + 1.4f;
            lamp.SetActive(true);
            if (!lamp.activeSelf) return false;
            job.executions++;
            lampFlashes++;
        }
        job.phase = outcome;
        job.receipt = new Receipt { actionId = job.actionId, outcome = outcome, wakeCharacter = wake,
            text = outcome == "applied" ? "Unity lamp flashed." : "Unity confirmed the lamp did not flash." };
        status = outcome == "applied" ? "Lamp applied" : "Lamp not executed";
        Broadcast(JsonUtility.ToJson(new ReceiptFrame { receipt = job.receipt }));
        return true;
    }

    void Broadcast(string frame)
    {
        foreach (Peer peer in peers)
            if (!peer.closed && peer.scope != null && peer.scope == scope) peer.Send(frame);
    }

    bool SendObservation(string id, bool wake)
    {
        if (!Id(id) || !peers.Any(p => !p.closed && p.scope != null)) return false;
        if (observations.TryGetValue(id, out Delivery found))
        {
            if (found.requestWake != wake) return false;
        }
        else
        {
            if (observations.Count >= 16) return false;
            observations.Add(id, new Delivery { id = id, requestWake = wake });
        }
        string frame = JsonUtility.ToJson(new ObservationFrame { observation = new Observation {
            id = id, text = "Unity 控制台响了一声。 [" + id + "]", stimulateCharacterIds = wake ? new[] { "character:companion" } : new string[0]
        }});
        Broadcast(frame);
        status = "Observation sent, awaiting Host acknowledgement";
        return true;
    }

    void OnGUI()
    {
        GUILayout.BeginArea(new Rect(24, 24, 415, 285), GUI.skin.box);
        GUILayout.Label("PERSPECTRA / UNITY BRIDGE LAB");
        GUILayout.Label(status);
        Color color = GUI.color;
        GUI.color = lamp != null && lamp.activeSelf ? Color.yellow : Color.gray;
        GUILayout.Box("LAMP   |   FLASHES: " + lampFlashes, GUILayout.Height(54));
        GUI.color = color;
        Job pending = jobs.Values.FirstOrDefault(j => j.phase == "queued");
        GUI.enabled = pending != null;
        if (GUILayout.Button("Apply pending lamp command") && pending != null) Settle(pending, "applied", false);
        GUI.enabled = peers.Any(p => !p.closed && p.scope != null);
        if (GUILayout.Button("Send console observation (quiet)")) SendObservation("unity-ui-" + Guid.NewGuid().ToString("N") + "-" + ++nextObservation, false);
        if (GUILayout.Button("Send console observation (request wake)")) SendObservation("unity-ui-" + Guid.NewGuid().ToString("N") + "-" + ++nextObservation, true);
        GUI.enabled = true;
        GUILayout.EndArea();
    }

    void OnDestroy()
    {
        stopping = true;
        server?.Stop();
        foreach (Peer peer in peers) peer.Stop();
        peers.Clear();
    }
}
