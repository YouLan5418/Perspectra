using System;
using System.Linq;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

public sealed partial class CarrierPlayer
{
    const string ObservatoryId = "unity-observatory", ObservatoryVersion = "0.1.0";
    sealed class DeviceJob {
        public string Action, Method, Activity, Check, Ack;
        public JObject Terminal;
        public JArray Expected;
        public double ContextDeadline;
        public int ContextGeneration;
        public long ContextEpoch;
        public float CheckAt, ReceiptAt;
        public int Checks, Receipts;
    }
    sealed class DeviceRoom { public string Align = "", Seal = ""; }
    sealed class DeviceMemory {
        public readonly Dictionary<string, DeviceJob> Jobs = new Dictionary<string, DeviceJob>();
        public readonly Dictionary<string, DeviceRoom> Rooms = new Dictionary<string, DeviceRoom>();
        public readonly HashSet<string> Acked = new HashSet<string>();
        public int AlignCount, SealCount;
        public readonly HashSet<string> QueueDenied = new HashSet<string>();
    }
    readonly Dictionary<string, DeviceMemory> deviceMemory = new Dictionary<string, DeviceMemory>();
    string deviceScope, dropBeforeCheck, dropAfterApply;
    bool wake, observatory;
    DeviceMemory Device => deviceScope != null && deviceMemory.TryGetValue(deviceScope, out var current) ? current : null;
    DeviceMemory LastDevice => Device ?? (deviceScope == null && deviceMemory.Count == 1 ? deviceMemory.Values.First() : null);
    JObject DeviceFrame(string type, string id) => new JObject {
        ["type"] = type, ["id"] = id, ["capabilityId"] = ObservatoryId,
        ["version"] = ObservatoryVersion, ["deviceScope"] = deviceScope
    };
    static string Serial() => Guid.NewGuid().ToString("N");
    static bool DeviceKey(string value) => !string.IsNullOrWhiteSpace(value) && value.Length <= 256;
    void ObservatoryReady(JObject readyFrame) {
        if (!observatory) return;
        var binding = (readyFrame["capabilities"] as JArray)?.OfType<JObject>().FirstOrDefault(row =>
            (string)row["id"] == ObservatoryId && (string)row["version"] == ObservatoryVersion &&
            (bool?)row["registered"] == true && (bool?)row["online"] == true);
        string scope = (string)binding?["deviceScope"];
        if (!DeviceKey(scope)) return;
        if (!deviceMemory.ContainsKey(scope)) {
            if (deviceMemory.Count >= 16) return;
            deviceMemory.Add(scope, new DeviceMemory());
        }
        deviceScope = scope;
        foreach (var job in Device.Jobs.Values) {
            job.Check = job.Ack = null;
            job.CheckAt = job.ReceiptAt = 0;
            job.Checks = job.Receipts = 0;
        }
        ReplayReceipts(false);
    }
    JObject DeviceProgress(DeviceMemory memory, string activity) {
        memory.Rooms.TryGetValue(activity, out var room);
        return new JObject { ["activityId"]=activity, ["aligned"]=!string.IsNullOrEmpty(room?.Align),
            ["sealed"]=!string.IsNullOrEmpty(room?.Seal), ["alignActionId"]=room?.Align ?? "",
            ["sealActionId"]=room?.Seal ?? "" };
    }
    bool HoldsActivity(string id) =>
        !resync && view?["activity"] is JObject activity &&
        (bool?)activity["active"] == true && (string)activity["id"] == id;

    const int MaxQueueChecks = 10, MaxReceiptAttempts = 6;
    static float DeviceBackoff(int attempt) => Mathf.Min(4f, 0.25f * Mathf.Pow(2f, attempt - 1));

    void DispatchDevice(JObject frame) {
        if (!observatory || !ready || Device == null ||
            (string)frame["deviceScope"] != deviceScope ||
            (string)frame["capabilityId"] != ObservatoryId || (string)frame["version"] != ObservatoryVersion) return;
        var memory = Device;
        string id = (string)frame["id"];
        switch ((string)frame["type"]) {
            case "capability.invoke":
                string method = (string)frame["method"], action = (string)frame["actionId"];
                string activity = (string)(frame["arguments"] as JObject)?["activityId"];
                double receivedAt = Time.realtimeSinceStartupAsDouble;
                var expected = frame["expectedContext"] as JArray;
                double deadline = MenuDeadline(frame["expectedContext"],receivedAt);
                var response = DeviceFrame("capability.result",id);
                response["completion"] = "rejected"; response["data"] = JValue.CreateNull();
                if (DeviceKey(activity) && method == "progress") {
                    response["completion"] = "completed"; response["data"] = DeviceProgress(memory, activity);
                } else if (DeviceKey(activity) && DeviceKey(action) && (method == "align" || method == "seal") && deadline > Time.realtimeSinceStartupAsDouble && MatchMenus(expected,activity)) {
                    if (!memory.Jobs.TryGetValue(action,out var old) && memory.Jobs.Count < 512) {
                        old = new DeviceJob { Action = action, Activity = activity, Method = method, Expected = (JArray)expected?.DeepClone(), ContextDeadline = deadline, ContextGeneration = generation, ContextEpoch = menuEpoch };
                        memory.Jobs.Add(action,old);
                    }
                    if (old != null && old.Activity == activity && old.Method == method && JToken.DeepEquals(old.Expected,expected)) {
                        if (dropBeforeCheck == method) {
                            dropBeforeCheck = null;
                            socket.Abort(); // Reservation exists only at the device; no queued response and no effect.
                            return;
                        }
                        response["completion"] = "queued"; response["data"] = new JObject {["queued"]=true};
                    }
                }
                Send(response);
                break;
            case "capability.queued_result":
                var pending = memory.Jobs.Values.FirstOrDefault(job => job.Check == id && job.Check != null);
                if (pending == null || pending.Terminal != null) return;
                pending.Check = null;
                if ((bool?)frame["queued"] == false) memory.QueueDenied.Add(pending.Action);
                if ((bool?)frame["queued"] == true && HoldsActivity(pending.Activity)) ApplyDevice(memory,pending);
                break;
            case "capability.context_ack":
                if (menuEnabled && id == menuRequest) menuAdmission = (string)frame["admission"];
                break;
            case "capability.receipt_ack":
                var terminal = memory.Jobs.Values.FirstOrDefault(job => job.Ack == id && job.Ack != null);
                if (terminal == null) return;
                terminal.Ack = null;
                var admission = (string)frame["admission"];
                if (admission == "accepted" || admission == "duplicate") memory.Acked.Add(terminal.Action);
                break;
        }
    }
    void CheckDevice() {
        if (!ready || Device == null || socket?.State != System.Net.WebSockets.WebSocketState.Open) return;
        foreach (var job in Device.Jobs.Values) {
            float now = Time.realtimeSinceStartup;
            if (job.Terminal != null) {
                if (!Device.Acked.Contains(job.Action) && job.Receipts < MaxReceiptAttempts && now >= job.ReceiptAt)
                    SendReceipt(job);
                continue;
            }
            if (job.Checks >= MaxQueueChecks || now < job.CheckAt || !HoldsActivity(job.Activity)) continue;
            job.Check = Serial();
            job.CheckAt = now + DeviceBackoff(++job.Checks);
            var frame = DeviceFrame("capability.queued_check",job.Check);
            frame["actionId"]=job.Action; frame["activityId"]=job.Activity; frame["method"]=job.Method;
            Send(frame);
        }
    }
    void ApplyDevice(DeviceMemory memory,DeviceJob job) {
        if (!memory.Rooms.TryGetValue(job.Activity,out var room))
            memory.Rooms[job.Activity] = room = new DeviceRoom();
        bool align = job.Method == "align";
        bool contextValid = job.Expected == null || job.Expected.Count == 0 ||
            (job.ContextGeneration == generation && job.ContextEpoch == menuEpoch &&
                Time.realtimeSinceStartupAsDouble < job.ContextDeadline && MatchMenus(job.Expected,job.Activity));
        bool applied = contextValid && (align ? room.Align.Length == 0 :
            room.Align.Length > 0 && room.Seal.Length == 0 && room.Align != job.Action);
        if (applied) {
            if (align) { room.Align = job.Action; memory.AlignCount++; }
            else { room.Seal = job.Action; memory.SealCount++; }
        }
        job.Terminal = new JObject { ["actionId"]=job.Action,
            ["outcome"]=applied ? "applied" : "not-executed",
            ["text"]=applied ? (align ? "The brass mirror is aligned." : "The relay is sealed.") :
                "Unity confirmed that the mechanism was not operated." };
        if (applied && align) ConsumeMenus(job.Expected,job.Activity);
        if (applied && align) job.Terminal["data"] = new JObject { ["activityId"] = job.Activity };
        if (applied && !align) {
            if (wake) job.Terminal["wakeCharacter"]=true;
            job.Terminal["data"]=DeviceProgress(memory,job.Activity);
        }
        if (applied && dropAfterApply == job.Method) { dropAfterApply = null; socket.Abort(); return; }
        SendReceipt(job);
    }
    void SendReceipt(DeviceJob job) {
        job.Ack = Serial();
        job.ReceiptAt = Time.realtimeSinceStartup + DeviceBackoff(++job.Receipts);
        var frame = DeviceFrame("capability.receipt",job.Ack);
        frame["receipt"] = job.Terminal.DeepClone();
        Send(frame);
    }
    void ReplayReceipts(bool all) {
        if (Device == null) return;
        foreach (var job in Device.Jobs.Values)
            if (job.Terminal != null && (all || !Device.Acked.Contains(job.Action))) {
                if (all) job.Receipts = 0;
                SendReceipt(job);
            }
    }
    bool DeviceExercise(string op,JObject row) {
        switch (op) {
            case "device-config":
                dropBeforeCheck = (string)row["dropBeforeCheck"];
                dropAfterApply = (string)row["dropAfterApply"];
                wake = (bool?)row["wake"] == true; consumeMenu = (bool?)row["consumeMenu"] == true;
                return true;
            case "device-wait":
                var device = LastDevice;
                return (row["alignCount"] == null || device?.AlignCount == (int?)row["alignCount"]) &&
                    (row["sealCount"] == null || device?.SealCount == (int?)row["sealCount"]) &&
                    (row["reservations"] == null || device?.Jobs.Count == (int?)row["reservations"]) &&
                    (row["queueDenied"] == null || device?.QueueDenied.Count == (int?)row["queueDenied"]) &&
                    (row["receiptAcks"] == null || device?.Acked.Count == (int?)row["receiptAcks"]) &&
                    (row["disconnected"] == null || (!ready) == (bool?)row["disconnected"]);
            case "device-replay": if (Device == null) return false; ReplayReceipts(true); return true;
            case "device-observe":
                if (Device == null) return false;
                var frame = DeviceFrame("world.observe",Serial());
                frame["observation"]=row["observation"]?.DeepClone();
                Send(frame);
                return true;
            default: return MenuExercise(op,row);
        }
    }
    void DrawDevice() {
        if (!observatory) return;
        var d = LastDevice;
        DrawMenu();
        GUILayout.Label("Observatory device / " + (Device != null ? "connected" : "offline"));
        GUILayout.Label("Mirror alignments: " + (d?.AlignCount ?? 0) + "     Relay seals: " + (d?.SealCount ?? 0));
        wake = GUILayout.Toggle(wake,"Request an authored NPC wake for seal receipt");
        if (ready && Device != null && GUILayout.Button("Replay terminal receipts")) ReplayReceipts(true);
    }
}
