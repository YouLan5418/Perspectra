using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using Perspectra.Carrier;
using UnityEngine;

public sealed partial class CarrierPlayer
{
    const string ObservatoryId="unity-observatory",ObservatoryVersion="0.1.0";
    sealed class Room{public string Align="",Seal="";}
    sealed class Progress
    {
        public readonly Dictionary<string,Room> Rooms=new Dictionary<string,Room>();
        public int AlignCount,SealCount;
    }
    readonly Dictionary<string,Progress> progress=new Dictionary<string,Progress>();
    string lastScope,dropBeforeCheck,dropAfterApply;
    bool wake,observatory;
    string Scope=>client.DeviceScope(ObservatoryId,ObservatoryVersion);

    void WireObservatory()
    {
        client.RegisterHandler(ObservatoryId,ObservatoryVersion,"progress",false,call=>
            call.ActivityId==null?null:ReadProgress(call.Scope,call.ActivityId));
        client.RegisterHandler(ObservatoryId,ObservatoryVersion,"align",true,Operate);
        client.RegisterHandler(ObservatoryId,ObservatoryVersion,"seal",true,Operate);
        client.Ready+=()=>{if(Scope!=null)lastScope=Scope;};
        client.DeviceReserved+=call=>{
            if(dropBeforeCheck!=call.Method)return;
            dropBeforeCheck=null;client.Disconnect();
        };
        client.TerminalRecorded+=(call,receipt)=>{
            if((string)receipt["outcome"]=="applied"&&dropAfterApply==call.Method){
                dropAfterApply=null;client.Disconnect();
            }
        };
        client.MenuDelivered+=(_,admission)=>menuAdmission=admission;
    }
    JObject ReadProgress(string scope,string activity)
    {
        Room room=null;
        if(progress.TryGetValue(scope,out var state))state.Rooms.TryGetValue(activity,out room);
        return new JObject{["activityId"]=activity,["aligned"]=(room?.Align??"")!="",["sealed"]=(room?.Seal??"")!="",
            ["alignActionId"]=room?.Align??"",["sealActionId"]=room?.Seal??""};
    }
    JObject Operate(CarrierClient.Invocation call)
    {
        if(!progress.TryGetValue(call.Scope,out var state))progress[call.Scope]=state=new Progress();
        if(!state.Rooms.TryGetValue(call.ActivityId,out var room))state.Rooms[call.ActivityId]=room=new Room();
        bool align=call.Method=="align",applied=align?room.Align.Length==0:
            room.Align.Length>0&&room.Seal.Length==0&&room.Align!=call.ActionId;
        var terminal=new JObject{["outcome"]=applied?"applied":"not-executed",
            ["text"]=applied?(align?"The brass mirror is aligned.":"The relay is sealed."):
                "Unity confirmed that the mechanism was not operated."};
        if(!applied)return terminal;
        if(align){
            room.Align=call.ActionId;state.AlignCount++;
            ConsumeMenus(call.ExpectedContext,call.ActivityId);
            terminal["data"]=new JObject{["activityId"]=call.ActivityId};
        }else{
            room.Seal=call.ActionId;state.SealCount++;
            if(wake)terminal["wakeCharacter"]=true;
            terminal["data"]=ReadProgress(call.Scope,call.ActivityId);
        }
        return terminal;
    }

    bool DeviceExercise(string op,JObject row)
    {
        switch(op){
            case "device-config":
                dropBeforeCheck=(string)row["dropBeforeCheck"];dropAfterApply=(string)row["dropAfterApply"];
                wake=(bool?)row["wake"]==true;consumeMenu=(bool?)row["consumeMenu"]==true;
                return true;
            case "device-wait":
                progress.TryGetValue(lastScope??"",out var state);
                return (row["alignCount"]==null||(state?.AlignCount??0)==(int?)row["alignCount"])&&
                    (row["sealCount"]==null||(state?.SealCount??0)==(int?)row["sealCount"])&&
                    (row["reservations"]==null||client.PendingReservations(ObservatoryId,ObservatoryVersion)==(int?)row["reservations"])&&
                    (row["queueDenied"]==null||client.DeniedReservations(ObservatoryId,ObservatoryVersion)==(int?)row["queueDenied"])&&
                    (row["receiptAcks"]==null||client.AcknowledgedReceipts(ObservatoryId,ObservatoryVersion)==(int?)row["receiptAcks"])&&
                    (row["disconnected"]==null||!client.IsOnline==(bool?)row["disconnected"]);
            case "device-replay":
                if(Scope==null)return false;
                client.ReplayReceipts(ObservatoryId,ObservatoryVersion);return true;
            case "device-observe":
                return client.SubmitObservation(ObservatoryId,ObservatoryVersion,row["observation"] as JObject)!=null;
            default:return MenuExercise(op,row);
        }
    }
    void DrawDevice()
    {
        if(!observatory)return;
        progress.TryGetValue(lastScope??"",out var state);
        DrawMenu();
        GUILayout.Label("Observatory device / "+(Scope!=null?"connected":"offline"));
        GUILayout.Label("Mirror alignments: "+(state?.AlignCount??0)+"     Relay seals: "+(state?.SealCount??0));
        wake=GUILayout.Toggle(wake,"Request an authored NPC wake for seal receipt");
        if(Scope!=null&&GUILayout.Button("Replay terminal receipts"))client.ReplayReceipts(ObservatoryId,ObservatoryVersion);
    }
}
