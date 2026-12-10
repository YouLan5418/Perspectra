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

public sealed class UnityActivityLab : MonoBehaviour
{
    [Serializable] sealed class Request
    {
        public int id;
        public string token, method, scope, actionId, outcome, admission, observationId;
        public string activityId, operation; public bool wakeCharacter, online, dropBeforeReceipt;
    }
    [Serializable] sealed class Receipt
    {
        public string actionId, outcome, text;
        public bool wakeCharacter;
    }
    [Serializable] sealed class ReceiptFrame { public string type = "receipt", activityId; public Receipt receipt; }
    [Serializable] sealed class Job
    {
        public string actionId, activityId, operation, phase = "queued";
        public int executions;
        public List<string> deliveries = new List<string>();
        [NonSerialized] public Receipt receipt;
    }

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
    TcpListener server;
    string token, scope, status = "Offline: supply the temporary lab token";
    int port, queueRequests;
    volatile bool stopping;

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void StartLab()
    {
        var host = new GameObject("Perspectra Unity bridge lab");
        host.AddComponent<UnityActivityLab>();
    }

    void Start()
    {
        Application.runInBackground = true;
        token = Environment.GetEnvironmentVariable("PERSPECTRA_UNITY_ACTIVITY_TOKEN");
        if (token == null || !System.Text.RegularExpressions.Regex.IsMatch(token, "^[0-9a-fA-F]{64}$")) return;
        var portText = Environment.GetEnvironmentVariable("PERSPECTRA_UNITY_ACTIVITY_PORT");
        if (!int.TryParse(portText ?? "0", out int listen) || listen < 0 || listen > 65535) { status = "Invalid local port"; return; }
        try
        {
            server = new TcpListener(IPAddress.Loopback, listen);
            server.Start(16);
            port = ((IPEndPoint)server.LocalEndpoint).Port;
            status = "Listening on 127.0.0.1:" + port;
            Debug.Log("PERSPECTRA_UNITY_ACTIVITY_READY {\"port\":" + port + ",\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id + "}");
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
        if (data != null && request.method == "subscribe")
            foreach (Job j in jobs.Values) if (j.receipt != null) peer.Send(ReceiptJson(j));
    }

    [Serializable] sealed class Reservation { public string actionId, activityId, operation, phase; }
    sealed class Room { public string aligned="", sealedId=""; }
    readonly Dictionary<string,Room> rooms = new Dictionary<string,Room>();
    string selected = "";
    bool online = true, drop, wake;
    int binds, alignCount, sealCount;
    string Progress(string id) {
        rooms.TryGetValue(id, out Room room);
        return JsonUtility.ToJson(new State { activityId = id, aligned = room != null && room.aligned.Length > 0, sealedFlag = room != null && room.sealedId.Length > 0, alignActionId=room?.aligned ?? "", sealActionId=room?.sealedId ?? "" }).Replace("\"sealedFlag\"", "\"sealed\"");
    }
    [Serializable] sealed class State { public bool aligned, sealedFlag; public string activityId, alignActionId, sealActionId; }
    string ReceiptJson(Job job) => JsonUtility.ToJson(new ReceiptFrame { activityId = job.activityId, receipt = job.receipt });
    string Apply(Peer peer, Request r) {
        if (r.method == "subscribe") {
            if (!online || string.IsNullOrEmpty(r.scope) || r.scope.Length > 1024 || (scope != null && scope != r.scope)
                || peers.Any(p => p != peer && !p.closed && p.scope == r.scope)) return null;
            scope = peer.scope = r.scope;
            binds++;
            status = "Perspectra connected";

            return "{\"subscribed\":true,\"reservations\":[" + string.Join(",", jobs.Values.Select(j => JsonUtility.ToJson(j))) + "]}";
        }
        if (peer.scope == null) {
            if (r.method == "inspect") {
                rooms.TryGetValue(selected, out Room current);
                return "{\"unity\":true,\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id
                    + ",\"binds\":" + binds + ",\"online\":" + (online ? "true" : "false")
                    + ",\"aligned\":" + (current != null && current.aligned.Length > 0 ? "true" : "false")
                    + ",\"sealed\":" + (current != null && current.sealedId.Length > 0 ? "true" : "false")
                    + ",\"alignCount\":" + alignCount + ",\"sealCount\":" + sealCount + ",\"queueRequests\":" + queueRequests
                    + ",\"jobs\":[" + string.Join(",", jobs.Values.Select(j => JsonUtility.ToJson(j))) + "]}";
            }
            if (r.method == "link") { SetLink(r.online); return Ok("changed"); }
            if (!Find(r, out Job controlled)) return null;
            if (r.method == "settle")
                return Settle(controlled, r.outcome == "not-executed", r.dropBeforeReceipt, r.wakeCharacter) ? Ok("settled") : null;
            if (r.method == "replay" && controlled.receipt != null) { Broadcast(ReceiptJson(controlled)); return Ok("replayed"); }
            return null;
        }
        if (!Id(r.activityId)) return null;
        if (r.method == "progress") return Progress(r.activityId);
        if (!Id(r.actionId)) return null;
        if (r.method == "queue") {
            if (r.operation != "align" && r.operation != "seal") return null;
            if (jobs.TryGetValue(r.actionId, out Job prior))
                return prior.activityId == r.activityId && prior.operation == r.operation ? Ok("queued") : null;
            if (jobs.Count >= 16) return null;
            if (!rooms.ContainsKey(r.activityId)) rooms.Add(r.activityId,new Room());
            selected = r.activityId;
            jobs.Add(r.actionId, new Job { actionId = r.actionId, activityId = r.activityId, operation = r.operation });
            queueRequests++;
            status = "Reserved; waiting for durable Host queue";
            return Ok("queued");
        }
        if (!Find(r, out Job job)) return null;
        if (r.method == "arm") {
            if (job.phase == "queued") job.phase = "armed";
            return Ok("armed");
        }
        if (r.method == "replay" && job.receipt != null) { peer.Send(ReceiptJson(job)); return Ok("replayed"); }
        if (r.method == "record-delivery" && Admission(r.admission) && job.receipt != null && job.deliveries.Count < 16) {
            job.deliveries.Add(r.admission);
            status = "Last receipt: " + r.admission;
            return Ok("recorded");
        }
        return null;
    }
    bool Find(Request r, out Job job) {
        job = null;
        return Id(r.activityId) && Id(r.actionId) && jobs.TryGetValue(r.actionId, out job) && job.activityId == r.activityId;
    }
    void SetLink(bool value) {
        online = value;
        if (!online) foreach (Peer p in peers) if (p.scope != null) p.Stop();
        status = online ? "Ready to reconnect" : "Host link disabled (test)";
    }
    bool Settle(Job job, bool refused, bool dropBeforeReceipt, bool wakeCharacter) {
        if (job.receipt != null) return true;
        if (job.phase != "armed") return false;
        var room = rooms[job.activityId];
        bool applied = !refused;
        if (job.operation == "align") {
            applied &= room.aligned.Length == 0;
            if (applied) { room.aligned=job.actionId; alignCount++; }
        } else {
            applied &= room.aligned.Length != 0 && room.sealedId.Length == 0;
            if (applied) { room.sealedId=job.actionId; sealCount++; }
        }
        if (applied) job.executions++;
        job.phase = applied ? "applied" : "not-executed";
        job.receipt = new Receipt { actionId=job.actionId, outcome=job.phase,
            wakeCharacter=applied && job.operation=="seal" && wakeCharacter,
            text=applied ? (job.operation=="align" ? "The brass mirror is aligned." : "The relay is sealed.") : "Unity confirmed that the mechanism was not operated." };
        status = job.phase + ": " + job.operation;
        if (dropBeforeReceipt) SetLink(false);
        else Broadcast(ReceiptJson(job));
        return true;
    }
    void Broadcast(string frame) {
        foreach (Peer peer in peers) if (!peer.closed && peer.scope != null && peer.scope == scope) peer.Send(frame);
    }
    void OnGUI() {
        rooms.TryGetValue(selected, out Room room);
        GUILayout.BeginArea(new Rect(24,24,480,412),GUI.skin.box);
        GUILayout.Label("THE BRASS ROOM  |  PERSPECTRA x UNITY");
        GUILayout.Label("Player: align the mirror   /   NPC: seal the relay");
        GUILayout.Label(status);
        Color color=GUI.color;
        GUI.color=room!=null && room.aligned.Length>0 ? new Color(1f,.83f,.34f) : Color.gray;
        GUILayout.Box("BRASS MIRROR   /   " + (room!=null && room.aligned.Length>0 ? "ALIGNED" : "NOT ALIGNED"), GUILayout.Height(50));
        GUI.color=room!=null && room.sealedId.Length>0 ? Color.green : Color.gray;
        GUILayout.Box("RELAY   /   " + (room!=null && room.sealedId.Length>0 ? "SEALED" : "OPEN"), GUILayout.Height(50));
        GUI.color=color;
        foreach (string op in new[]{"align","seal"}) {
            Job pending=jobs.Values.FirstOrDefault(j=>j.activityId==selected && j.phase=="armed" && j.operation==op);
            GUI.enabled=pending!=null;
            if(GUILayout.Button(op=="align" ? "Apply player mirror alignment" : "Apply NPC relay seal") && pending!=null) {
                Settle(pending,false,drop,wake); drop=false;
            }
        }
        GUI.enabled=true;
        drop=GUILayout.Toggle(drop,"Test: disconnect after next application, before receipt");
        wake=GUILayout.Toggle(wake,"Request optional NPC wake for next seal receipt");
        if(GUILayout.Button(online ? "Disconnect Host link (test)" : "Allow Host to reconnect")) SetLink(!online);
        if(GUILayout.Button("Replay verified receipts")) foreach(Job j in jobs.Values) if(j.receipt!=null) Broadcast(ReceiptJson(j));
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
