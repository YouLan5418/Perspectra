using System;
using System.Linq;
using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;

public sealed partial class CarrierPlayer
{
    sealed class LocalMenu {
        public string Key, Character, Activity;
        public long Revision;
        public JObject Value;
    }
    bool menuEnabled, consumeMenu;
    string menuRequest, menuAdmission;
    long menuEpoch;
    readonly Dictionary<(string, string), LocalMenu> menus = new Dictionary<(string, string), LocalMenu>();
    string ActiveDeviceActivity() => (bool?)view?.SelectToken("activity.active") == true ?
        (string)view.SelectToken("activity.id") : null;

    void ClearMenus() { ++menuEpoch; menus.Clear(); menuRequest = menuAdmission = null; }

    bool PublishMenu(string key, string character, long revision, JObject value)
    {
        var activity = ActiveDeviceActivity();
        if (!menuEnabled || Device == null || activity == null || revision < 0 || value == null ||
            !(value["skills"] is JArray skills) || skills.Count > 16 ||
            skills.Any(x => x.Type != JTokenType.String || ((string)x).Length > 256) ||
            Utf8.GetByteCount(value.ToString(Formatting.None)) > 16 * 1024) return false;
        if (key == "battle-menu") {
            if (character != "character:player" && character != "character:companion") return false;
        } else if (key != "base-menu" || character != null) return false;
        var index = (key, character);
        if (!menus.TryGetValue(index, out var local) || local.Activity != activity || local.Revision < revision)
            menus[index] = new LocalMenu {Key=key,Character=character,Activity=activity,Revision=revision,
                Value=(JObject)value.DeepClone()};
        menuRequest = Serial(); menuAdmission = null;
        var frame = DeviceFrame("capability.context",menuRequest);
        frame["key"] = key;
        if (character != null) frame["characterId"] = character;
        frame["revision"] = revision; frame["value"] = value.DeepClone();
        Send(frame);
        return true;
    }

    double MenuDeadline(JToken raw, double receivedAt)
    {
        if (raw == null) return double.PositiveInfinity;
        if (!(raw is JArray list) || list.Count > 16) return double.NegativeInfinity;
        double deadline = double.PositiveInfinity;
        foreach (var item in list) {
            if (!(item is JObject row) || row["validForMs"]?.Type != JTokenType.Integer) return double.NegativeInfinity;
            long ms = (long)row["validForMs"];
            if (ms < 1 || ms > 60000) return double.NegativeInfinity;
            deadline = Math.Min(deadline,receivedAt + ms / 1000d);
        }
        return deadline;
    }

    bool MatchMenus(JArray expected, string activity)
    {
        if (expected == null || expected.Count == 0) return true;
        if (!menuEnabled || expected.Count > 16 || !HoldsActivity(activity)) return false;
        return expected.All(row => row is JObject claim &&
            (string)claim["activityId"] == activity && (string)claim["key"] is string key &&
            menus.TryGetValue((key,(string)claim["characterId"]),out var menu) &&
            menu.Activity == activity && menu.Revision == (long?)claim["revision"]);
    }

    void ConsumeMenus(JArray expected, string activity)
    {
        if (!menuEnabled || !consumeMenu || expected == null) return;
        foreach (var row in expected.OfType<JObject>()) {
            string key = (string)row["key"], character = (string)row["characterId"];
            if (key != "battle-menu" || !menus.TryGetValue((key,character),out var state) || state.Activity != activity)
                continue;
            var value = (JObject)state.Value.DeepClone();
            value["skills"] = new JArray();
            PublishMenu(key,character,state.Revision + 1,value);
        }
    }

    bool MenuExercise(string op, JObject row)
    {
        if (!menuEnabled) return false;
        if (op == "device-menu")
            return PublishMenu((string)row["key"],(string)row["characterId"],(long)row["revision"],row["value"] as JObject);
        if (op == "device-menu-ack") return menuAdmission != null && menuAdmission == (string)row["admission"];
        return false;
    }

    bool DrawMenuOption(JObject option)
    {
        if (!menuEnabled || option["participantSelection"] != null ||
            !(option.SelectToken("argumentSchema.required") is JArray required) || required.Count != 1 ||
            !(option.SelectToken("argumentSchema.properties") is JObject props) ||
            !(props[(string)required[0]]?["enum"] is JArray values) || values.Count > 16)
            return false;

        string field = (string)required[0];
        GUILayout.BeginHorizontal();
        GUILayout.Label((string)option["label"] ?? (string)option["id"]);
        foreach (var v in values.Where(x => x.Type == JTokenType.String))
        {
            if (GUILayout.Button((string)v))
                Select(option,Serial(),new JObject {["arguments"]=new JObject { [field] = v.DeepClone() }});
        }
        GUILayout.EndHorizontal();
        return true;
    }

    void DrawMenu()
    {
        if (!menuEnabled || Device == null || ActiveDeviceActivity() == null) return;
        GUILayout.BeginHorizontal();
        foreach (var actor in new[] {"character:player","character:companion"}) {
            if (!GUILayout.Button("Publish " + actor + " menu")) continue;
            string activity = ActiveDeviceActivity();
            var next = menus.TryGetValue(("battle-menu",actor),out var prior) && prior.Activity == activity ?
                prior.Revision + 1 : 1;
            PublishMenu("battle-menu",actor,next,new JObject {["skills"]=new JArray("align","seal")});
        }
        GUILayout.EndHorizontal();
        if (menuAdmission != null) GUILayout.Label("Menu delivery: " + menuAdmission);
    }
}
