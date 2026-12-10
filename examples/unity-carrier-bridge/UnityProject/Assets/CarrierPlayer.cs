using System;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;

public sealed partial class CarrierPlayer : MonoBehaviour
{
    static string Env(string key) => Environment.GetEnvironmentVariable("PERSPECTRA_CARRIER_" + key);
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    const int Limit = 256 * 1024;
    readonly Dictionary<string,JObject> results = new Dictionary<string,JObject>();
    ClientWebSocket socket;
    CancellationTokenSource life;
    JObject view;
    JArray steps;
    int step, generation;
    float expiry;
    bool ready, resync, inputEnabled;
    long epochVersion;
    JToken epoch;
    string token, instance, world, branch, player, endpoint, trace;
    string speech = "", last = "", status = "Connecting";
    Vector2 scroll;
    Font interfaceFont;
    Task write = Task.CompletedTask;
    [RuntimeInitializeOnLoadMethod]
    static void Boot() => new GameObject("Perspectra Carrier").AddComponent<CarrierPlayer>();
    void Start()
    {
        endpoint = Env("URL"); token = Env("TOKEN"); instance = Env("INSTANCE");
        world = Env("WORLD"); branch = Env("BRANCH"); player = Env("PLAYER");
        trace = Env("TRACE"); observatory = Env("OBSERVATORY") == "1"; menuEnabled = observatory && Env("MENU") == "1";
        if (!Application.isBatchMode)
            interfaceFont = Font.CreateDynamicFontFromOSFont(new[] { "Microsoft YaHei", "Segoe UI" }, 16);
        try
        {
            if (Env("SCRIPT") is string script) steps = (JArray)JObject.Parse(File.ReadAllText(script))["steps"];
            expiry = Time.realtimeSinceStartup + 40;
            Connect();
        }
        catch { Fail("Invalid local configuration"); }
    }
    async void Connect()
    {
        int current = ++generation;
        ClearMenus();
        life?.Cancel(); socket?.Dispose(); life?.Dispose();
        view = null; ready = false; deviceScope = null; resync = false; inputEnabled = false; write = Task.CompletedTask;
        status = "Connecting";
        try
        {
            if (!Uri.TryCreate(endpoint, UriKind.Absolute, out var uri) || uri.Scheme != "ws" ||
                uri.Host != "127.0.0.1" || uri.AbsolutePath != "/carrier/v1" ||
                uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0)
                throw new ArgumentException();
            var client = socket = new ClientWebSocket();
            life = new CancellationTokenSource();
            var ct = life.Token;
            client.Options.SetRequestHeader("Authorization", "Bearer " + token);
            client.Options.SetRequestHeader("X-Perspectra-Instance", instance);
            using (var opening = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                opening.CancelAfter(TimeSpan.FromSeconds(8));
                await client.ConnectAsync(uri, opening.Token);
            }
            if (current != generation) return;
            Send(new JObject {
                ["type"]="session.hello", ["protocolVersion"]=1, ["instanceId"]=instance, ["worldId"]=world,
                ["branchId"]=branch, ["playerId"]=player, ["capabilities"]=observatory ? new JArray(ObservatoryId+"@"+ObservatoryVersion) : new JArray(),
                ["client"]=new JObject {["name"]="unity-carrier",["version"]="0.1.0"}
            });
            var buffer = new byte[8192];
            while (client.State == WebSocketState.Open && !ct.IsCancellationRequested)
            {
                using var message = new MemoryStream();
                WebSocketReceiveResult part;
                do {
                    part = await client.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
                    if (current != generation) return;
                    if (part.MessageType == WebSocketMessageType.Close) { status = "Disconnected"; return; }
                    if (part.MessageType != WebSocketMessageType.Text || message.Length + part.Count > Limit)
                        throw new InvalidDataException();
                    message.Write(buffer,0,part.Count);
                } while (!part.EndOfMessage);
                Receive(JObject.Parse(Utf8.GetString(message.ToArray())));
            }
        }
        catch (Exception) { if (current == generation) status = "Disconnected or authorization failed"; }
        finally {
            if (current == generation) { view = null; ready = false; inputEnabled = false; deviceScope = null; socket?.Dispose(); }
        }
    }
    void Send(JObject message)
    {
        var current = generation;
        if (socket?.State == WebSocketState.Open)
            write = SendAfter(write, socket, life.Token, current, Utf8.GetBytes(message.ToString(Formatting.None)));
    }
    async Task SendAfter(Task previous, ClientWebSocket client, CancellationToken ct, int current, byte[] bytes)
    {
        try {
            await previous;
            if (current == generation && !ct.IsCancellationRequested)
                await client.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct);
        } catch (Exception) { if (current == generation) { status = "Disconnected; query last input after reconnect"; client.Abort(); } }
    }
    void Receive(JObject message)
    {
        switch ((string)message["type"])
        {
            case "session.ready":
                if ((string)message["instanceId"] != instance || (string)message["worldId"] != world ||
                    (string)message["branchId"] != branch || (string)message["playerId"] != player) {
                    socket.Abort(); return;
                }
                ready = true;
                inputEnabled = (message["permissions"] as JArray)?.Values<string>().Contains("player-input") == true;
                status = "Connected"; ObservatoryReady(message);
                break;
            case "view.snapshot":
                if (!ready || !(message["view"] is JObject snapshot)) return;
                string previousSnapshotActivity = ActiveDeviceActivity();
                view = snapshot;
                if (menuEnabled && ActiveDeviceActivity() != previousSnapshotActivity) ClearMenus();
                epoch = message["viewEpoch"];
                epochVersion = (long)message["version"];
                resync = false;
                break;
            case "view.patch":
                if (!ready || resync) return;
                if (view == null || !JToken.DeepEquals(epoch, message["viewEpoch"]) ||
                    (long?)message["fromVersion"] != epochVersion ||
                    (long?)message["toVersion"] != epochVersion + 1 ||
                    !(message["patch"] is JObject patch)) {
                    resync = true; if (menuEnabled) ClearMenus(); view = null; Send(new JObject { ["type"]="view.resync" }); return;
                }
                string previousPatchActivity = ActiveDeviceActivity();
                foreach (var field in patch.Properties())
                {
                    if (field.Name == "historyAppend" && field.Value is JArray added && view["history"] is JArray history)
                        foreach (var line in added) history.Add(line.DeepClone());
                    else if (field.Value.Type == JTokenType.Null) view.Remove(field.Name);
                    else view[field.Name] = field.Value.DeepClone();
                }
                if (menuEnabled && ActiveDeviceActivity() != previousPatchActivity) ClearMenus();
                ++epochVersion;
                break;
            case "player.ack": case "player.result": case "player.status":
                if (message["inputId"]?.Type != JTokenType.String) break;
                string id = (string)message["inputId"];
                last = id;
                if ((string)message["type"] != "player.ack") results[id] = message;
                status = (string)message["state"] ?? (string)message["status"] ?? "Connected";
                break;
            default: DispatchDevice(message);
                break;
        }
    }
    void Input(string id, string kind, JObject payload)
    {
        if (!ready || !inputEnabled) return;
        var message = new JObject {["type"]="player.input",["id"]=Guid.NewGuid().ToString("N"),
            ["inputId"]=id,["kind"]=kind,["payload"]=payload.DeepClone()};
        last = id;
        results.Remove(id);
        Send(message);
    }
    void Query(string id)
    {
        if (!ready || !inputEnabled || string.IsNullOrEmpty(id)) return;
        results.Remove(id);
        Send(new JObject {["type"]="player.query",["id"]=Guid.NewGuid().ToString("N"),["inputId"]=id});
    }
    JObject Option(string label) => (view?["actions"] as JArray)?.OfType<JObject>()
        .FirstOrDefault(a => (string)a["label"] == label && (string)a["kind"] != "manage");
    void Select(JObject option, string id, JObject arg = null)
    {
        var payload = new JObject { ["optionId"] = option["id"] };
        if (arg != null)
            foreach (var field in new[] {"arguments","npcIds","say","order"})
                if (arg[field] is JToken value) payload[field] = value.DeepClone();
        Input(id,"perform",payload);
    }
    void Record(string result)
    {
        if (trace != null)
            File.AppendAllText(trace, new JObject {["step"]=step,["result"]=result}.ToString(Formatting.None) + "\n", Utf8);
    }
    void Fail(string reason)
    {
        status = reason;
        if (steps != null || Env("SCRIPT") != null) { Record("failed: " + reason); Application.Quit(3); }
    }
    void Update()
    {
        CheckDevice();
        if (steps == null || step >= steps.Count) return;
        if (Time.realtimeSinceStartup > expiry) { Fail("timeout"); return; }

        try {
            var row = (JObject)steps[step];
            string id = (string)row["inputId"];
            string op = (string)row["op"];
            if ((!ready || view == null) && !(observatory && (op == "reconnect" || op.StartsWith("device-")))) return;
            switch (op)
            {
                case "wait":
                    var observed = view.SelectToken((string)row["path"], false);
                    if (row["contains"] is JToken needle) {
                        if (observed is JArray list) {
                            if (!list.Any(line => line is JObject obj && ((string)obj["text"] ?? "").Contains((string)needle))) return;
                        } else if (!((string)observed ?? "").Contains((string)needle)) return;
                    } else if (!JToken.DeepEquals(observed, row["equals"])) return;
                    break;
                case "input": Input(id, (string)row["kind"], (JObject)row["payload"]); break;
                case "option":
                    var option = Option((string)row["label"]);
                    if (option == null) return;
                    Select(option, id, row);
                    break;
                case "query": Query(id); break;
                case "result":
                    if (!results.TryGetValue(id,out var found) || (string)found["state"] != (string)row["state"]
                        || row["committed"] != null && !JToken.DeepEquals(row["committed"],found["committed"])) return;
                    break;
                case "reconnect": Connect(); break;
                case "quit": Record("ok"); ++step; Application.Quit(0); return;
                default: if (!observatory || !DeviceExercise(op, row)) return; break;
            }
            Record("ok"); ++step;
            expiry = Time.realtimeSinceStartup + 40;
        } catch { Fail("invalid exercise state"); }
    }
    void OnDestroy() { ++generation; life?.Cancel(); socket?.Dispose(); life?.Dispose(); }
    void OnGUI()
    {
        if (interfaceFont != null) GUI.skin.font = interfaceFont;
        GUILayout.BeginArea(new Rect(14,14,Math.Max(300,Screen.width-28),Math.Max(240,Screen.height-28)), GUI.skin.box);
        GUILayout.Label("Perspectra / Native Unity Carrier");
        GUILayout.Label(status); DrawDevice();
        GUILayout.BeginHorizontal();
        if (GUILayout.Button("Reconnect")) Connect();
        if (inputEnabled && last.Length > 0 && GUILayout.Button("Check last input")) Query(last);
        GUILayout.EndHorizontal();
        if (view != null)
        {
            GUILayout.Label((string)view.SelectToken("scene.locationName") ?? "");
            GUILayout.Label(string.Join(", ",(view.SelectToken("scene.visibleCharacters") as JArray)?.Values<string>() ?? Enumerable.Empty<string>()));
            GUILayout.Label(((string)view.SelectToken("activity.title") ?? "") + " " + ((string)view.SelectToken("activity.phase") ?? ""));
            GUILayout.Label((string)view["externalCapabilityNotice"] ?? "");
            scroll = GUILayout.BeginScrollView(scroll);
            foreach (var line in (view["history"] as JArray ?? new JArray()).TakeLast(50))
                GUILayout.Label((string)line["speaker"] + ": " + (string)line["text"]);
            GUILayout.EndScrollView();
            if (inputEnabled)
            {
                GUILayout.BeginHorizontal();
                speech = GUILayout.TextField(speech,2000);
                if (GUILayout.Button("Speak") && !string.IsNullOrWhiteSpace(speech)) {
                    Input(Guid.NewGuid().ToString("N"),"speak",new JObject {["text"]=speech}); speech = "";
                }
                GUILayout.EndHorizontal();
                foreach (var option in (view["actions"] as JArray ?? new JArray()).OfType<JObject>())
                {
                    if ((string)option["kind"] == "manage" || DrawMenuOption(option)) continue;
                    GUI.enabled = option["participantSelection"] == null &&
                        !(option.SelectToken("argumentSchema.required") is JArray required && required.Count > 0);
                    if (GUILayout.Button((string)option["label"] ?? (string)option["id"])) Select(option,Guid.NewGuid().ToString("N"));
                    GUI.enabled = true;
                }
            }
        }
        GUILayout.EndArea();
    }
}
