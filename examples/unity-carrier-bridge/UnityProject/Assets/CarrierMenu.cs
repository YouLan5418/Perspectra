using System;
using System.Linq;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

public sealed partial class CarrierPlayer
{
    sealed class LocalMenu{public string Activity;public JObject Value;}
    bool menuEnabled,consumeMenu;
    string menuAdmission;
    readonly Dictionary<(string,string),LocalMenu> menus=new Dictionary<(string,string),LocalMenu>();
    string ActiveDeviceActivity()=>client.ActivityId;
    bool PublishMenu(string key,string actor,long revision,JObject value)
    {
        if(!menuEnabled||value==null)return false;
        menuAdmission=null;
        var minimum=client.NextMenuRevision(ObservatoryId,ObservatoryVersion,key,actor);
        var request=client.PublishMenu(ObservatoryId,ObservatoryVersion,key,actor,value,revision);
        if(request!=null&&revision>=minimum)
            menus[(key,actor)]=new LocalMenu{Activity=client.ActivityId,Value=(JObject)value.DeepClone()};
        return request!=null;
    }
    void ConsumeMenus(JArray claims,string activity)
    {
        if(!menuEnabled||!consumeMenu||claims==null)return;
        foreach(var row in claims.OfType<JObject>()){
            string key=(string)row["key"],actor=(string)row["characterId"];
            if(key!="battle-menu"||!menus.TryGetValue((key,actor),out var old)||old.Activity!=activity)continue;
            var value=(JObject)old.Value.DeepClone();value["skills"]=new JArray();
            PublishMenu(key,actor,client.NextMenuRevision(ObservatoryId,ObservatoryVersion,key,actor),value);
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
        if (!menuEnabled || Scope == null || ActiveDeviceActivity() == null) return;
        GUILayout.BeginHorizontal();
        foreach (var actor in new[] {"character:player","character:companion"}) {
            if (!GUILayout.Button("Publish " + actor + " menu")) continue;
            var next = client.NextMenuRevision(ObservatoryId,ObservatoryVersion,"battle-menu",actor);
            PublishMenu("battle-menu",actor,next,new JObject {["skills"]=new JArray("align","seal")});
        }
        GUILayout.EndHorizontal();
        if (menuAdmission != null) GUILayout.Label("Menu delivery: " + menuAdmission);
    }
}
