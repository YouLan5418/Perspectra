
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Perspectra.Carrier;
using UnityEngine;

public sealed partial class CarrierPlayer : MonoBehaviour
{
    static string Env(string key) => Environment.GetEnvironmentVariable("PERSPECTRA_CARRIER_" + key);
    static string Serial() => Guid.NewGuid().ToString("N");
    static readonly System.Text.UTF8Encoding Utf8 = CarrierClient.Utf8;
    readonly CarrierClient client = new CarrierClient("unity-carrier");
    readonly Dictionary<string,JObject> results = new Dictionary<string,JObject>();
    JObject view;
    JArray steps;
    int step;
    float expiry;
    string trace, speech="", last="", status="Connecting";
    Vector2 scroll;
    Font interfaceFont;
    GameObject[] scenePreviews=Array.Empty<GameObject>();
    Camera previewCamera;
    RenderTexture previewTexture;
    bool directorPresentation;
    [RuntimeInitializeOnLoadMethod]
    static void Boot() => new GameObject("Perspectra Carrier").AddComponent<CarrierPlayer>();
    void Start()
    {
        trace=Env("TRACE");observatory=Env("OBSERVATORY")=="1";menuEnabled=observatory&&Env("MENU")=="1";
        if(!Application.isBatchMode)
            interfaceFont=Font.CreateDynamicFontFromOSFont(new[] {"Microsoft YaHei","Segoe UI"},16);
        client.Disconnected+=()=>status="Disconnected or authorization failed";
        client.Ready+=()=>{status="Connected";if(observatory) menuAdmission=null;};
        client.ViewChanged+=(current,_)=>view=current;
        client.InputChanged+=frame=>{
            string id=(string)frame["inputId"];
            if(id==null)return;
            last=id;
            if((string)frame["type"]!="player.ack")results[id]=frame;
            status=(string)frame["state"]??(string)frame["status"]??"Connected";
        };
        if(observatory) WireObservatory();
        directorPresentation=Env("DIRECTOR_PRESENTATION")=="1";
        if(directorPresentation){
            client.EnablePresentation(new[]{"garden.greenhouse"});
            client.PresentationChanged+=RenderArchetypes;
        }
        try{
            if(Env("SCRIPT") is string script)steps=(JArray)JObject.Parse(File.ReadAllText(script))["steps"];
            expiry=Time.realtimeSinceStartup+40;
            Connect();
        }catch{Fail("Invalid local configuration");}
    }
    void Connect()
    {
        status="Connecting";
        client.Connect(new CarrierClient.Grant(Env("URL"),Env("TOKEN"),Env("INSTANCE"),Env("WORLD"),Env("BRANCH"),Env("PLAYER")));
    }
    void Input(string id,string kind,JObject payload)
    {
        results.Remove(id);
        if(client.SubmitInput(kind,payload,id)!=null)last=id;
    }
    void Query(string id)
    {
        results.Remove(id);client.QueryInput(id);
    }
    JObject Option(string label)=>(view?["actions"] as JArray)?.OfType<JObject>()
        .FirstOrDefault(a=>(string)a["label"]==label&&(string)a["kind"]!="manage");
    void Select(JObject option,string id,JObject arg=null)
    {
        var payload=new JObject{["optionId"]=option["id"]};
        if(arg!=null)foreach(var name in new[]{"arguments","npcIds","say","order"})
            if(arg[name] is JToken value)payload[name]=value.DeepClone();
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
        client.Pump();
        if (steps == null || step >= steps.Count) return;
        if (Time.realtimeSinceStartup > expiry) { Fail("timeout"); return; }

        try {
            var row = (JObject)steps[step];
            string id = (string)row["inputId"];
            string op = (string)row["op"];
            if ((!client.IsOnline || view == null) && op != "reconnect" && op != "disconnected" && !(observatory && op.StartsWith("device-"))) return;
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
                case "disconnected": if(client.IsOnline)return;break;
                case "presentation":
                    if(!client.HasPresentation || scenePreviews.Length!=(int)row["count"] ||
                        client.Presentation.OfType<JObject>().Count(v=>(bool?)v["fallback"]==true)!=(int)row["fallback"])return;
                    break;
                case "query": Query(id); break;
                case "result":
                    if (!results.TryGetValue(id,out var found) || (string)found["state"] != (string)row["state"]
                        || row["committed"] != null && !JToken.DeepEquals(row["committed"],found["committed"])) return;
                    break;
                case "reconnect":
                    // Scripted integration only: a disconnect fences the old mount, not proof that the next one is ready.
                    if ((bool?)row["afterPublication"] == true &&
                        (trace == null || !File.Exists(Path.Combine(Path.GetDirectoryName(trace), "director-publication.ready")))) return;
                    Connect();
                    break;
                case "quit": Record("ok"); ++step; Application.Quit(0); return;
                default: if (!observatory || !DeviceExercise(op, row)) return; break;
            }
            Record("ok"); ++step;
            expiry = Time.realtimeSinceStartup + 40;
        } catch { Fail("invalid exercise state"); }
    }
    void RenderArchetypes(JArray entities)
    {
        foreach(var before in scenePreviews)if(before!=null)Destroy(before);
        int count=0;
        scenePreviews=entities.OfType<JObject>().Select(row=>{
            bool fallback=(bool?)row["fallback"]==true;
            var preview=GameObject.CreatePrimitive(fallback?PrimitiveType.Sphere:PrimitiveType.Cube);
            preview.name=fallback?"Director placeholder":"Local greenhouse";
            preview.layer=31;
            preview.transform.position=new Vector3((count++-0.5f)*1.6f,0,0);
            preview.transform.localScale=fallback?Vector3.one*0.85f:new Vector3(1.4f,0.65f,0.85f);
            return preview;
        }).ToArray();
        if(!Application.isBatchMode&&previewCamera==null){
            previewTexture=new RenderTexture(400,120,16);
            previewCamera=new GameObject("Director preview camera").AddComponent<Camera>();
            previewCamera.transform.position=new Vector3(0,2,-5);
            previewCamera.transform.LookAt(Vector3.zero);
            previewCamera.orthographic=true;previewCamera.orthographicSize=1.25f;
            previewCamera.clearFlags=CameraClearFlags.SolidColor;previewCamera.backgroundColor=new Color(0.16f,0.24f,0.26f);
            previewCamera.cullingMask=1<<31;previewCamera.targetTexture=previewTexture;
            var light=new GameObject("Director preview light").AddComponent<Light>();
            light.transform.SetParent(previewCamera.transform);light.type=LightType.Directional;
            light.transform.rotation=Quaternion.Euler(36,-30,0);light.cullingMask=1<<31;
        }
    }
    void OnDestroy(){
        client.Dispose(); foreach(var item in scenePreviews)if(item!=null)Destroy(item);
        if(previewCamera!=null)Destroy(previewCamera.gameObject);
        if(previewTexture!=null){previewTexture.Release();Destroy(previewTexture);}
    }
    void OnGUI()
    {
        if (interfaceFont != null) GUI.skin.font = interfaceFont;
        GUILayout.BeginArea(new Rect(14,14,Math.Max(300,Screen.width-28),Math.Max(240,Screen.height-28)), GUI.skin.box);
        GUILayout.Label("Perspectra / Native Unity Carrier");
        GUILayout.Label(status); DrawDevice();
        GUILayout.BeginHorizontal();
        if (GUILayout.Button("Reconnect")) Connect();
        if (client.MayInput && last.Length > 0 && GUILayout.Button("Check last input")) Query(last);
        GUILayout.EndHorizontal();
        if (view != null)
        {
            GUILayout.Label((string)view.SelectToken("scene.locationName") ?? "");
            GUILayout.Label(string.Join(", ",(view.SelectToken("scene.visibleCharacters") as JArray)?.Values<string>() ?? Enumerable.Empty<string>()));
            GUILayout.Label(((string)view.SelectToken("activity.title") ?? "") + " " + ((string)view.SelectToken("activity.phase") ?? ""));
            GUILayout.Label((string)view["externalCapabilityNotice"] ?? "");
            if(directorPresentation&&scenePreviews.Length>0){
                if(previewTexture!=null)GUILayout.Box(previewTexture,GUILayout.Width(400),GUILayout.Height(120));
                GUILayout.Label(string.Join(" · ",client.Presentation.OfType<JObject>().Select(row=>
                    ((bool?)row["fallback"]==true?"占位：":"本地原型：")+(string)row["visualArchetypeId"])));
            }
            scroll = GUILayout.BeginScrollView(scroll);
            foreach (var line in (view["history"] as JArray ?? new JArray()).TakeLast(50))
                GUILayout.Label((string)line["speaker"] + ": " + (string)line["text"]);
            GUILayout.EndScrollView();
            if (client.MayInput)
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
